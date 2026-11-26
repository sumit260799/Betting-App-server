import { pool, query } from '../config/db.js';
import { normalizeOddsConfig } from '../utils/oddsCalculator.js';

const ALLOWED_PAYOUT_METHODS = new Set(['UPI', 'Cash', 'Bank Transfer']);

function mapWithdrawalRow(r) {
  return {
    id: r.id,
    userId: r.user_id,
    playerName: r.player_name,
    playerEmail: r.player_email,
    playerBalance: r.player_balance !== undefined && r.player_balance !== null ? parseFloat(r.player_balance) : null,
    grossAmount: parseFloat(r.gross_amount),
    feePct: parseFloat(r.fee_pct),
    feeAmount: parseFloat(r.fee_amount),
    netAmount: parseFloat(r.net_amount),
    payoutMethod: r.payout_method || 'UPI',
    payoutDetails: r.payout_details || '',
    payoutNote: r.payout_note || '',
    adminNote: r.admin_note || '',
    status: r.status,
    createdAt: r.created_at,
    processedAt: r.processed_at,
  };
}

// Player requests a withdrawal; platform fee applies here (0% during betting)
export const createWithdrawal = async (req, res) => {
  const client = await pool.connect();
  try {
    const userId = req.user.id;
    const rawAmount = Number(req.body?.amount);
    const payoutMethod = ALLOWED_PAYOUT_METHODS.has(req.body?.payoutMethod)
      ? req.body.payoutMethod
      : 'UPI';
    const payoutDetails = String(req.body?.payoutDetails || '').trim().slice(0, 150);
    const payoutNote = String(req.body?.payoutNote || '').trim().slice(0, 200);

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Please enter a valid withdrawal amount greater than ₹0.' });
    }

    if ((payoutMethod === 'UPI' || payoutMethod === 'Bank Transfer') && !payoutDetails) {
      return res.status(400).json({
        success: false,
        message: payoutMethod === 'UPI'
          ? 'Please enter your UPI ID (e.g. name@ybl) to receive payout.'
          : 'Please enter your bank account / IFSC details to receive payout.',
      });
    }

    const grossAmount = Number(rawAmount.toFixed(2));

    await client.query('BEGIN');

    const userRes = await client.query('SELECT id, name, email, balance FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (userRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const user = userRes.rows[0];
    const currentBalance = parseFloat(user.balance);

    if (grossAmount > currentBalance) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Insufficient wallet balance. Available: ₹${currentBalance}, Requested: ₹${grossAmount}.`,
      });
    }

    const stateRes = await client.query('SELECT odds_config FROM tournament_state WHERE id = $1', ['apl_2026']);
    const { withdrawFeePct } = normalizeOddsConfig(stateRes.rows[0]?.odds_config);

    const feeAmount = Number(((grossAmount * withdrawFeePct) / 100).toFixed(2));
    const netAmount = Number((grossAmount - feeAmount).toFixed(2));
    const newBalance = Number((currentBalance - grossAmount).toFixed(2));

    await client.query('UPDATE users SET balance = $1 WHERE id = $2', [newBalance, userId]);

    const withdrawalId = `wd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const insertRes = await client.query(
      `INSERT INTO withdrawals (id, user_id, player_name, player_email, gross_amount, fee_pct, fee_amount, net_amount, payout_method, payout_details, payout_note, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')
       RETURNING *`,
      [withdrawalId, userId, user.name, user.email, grossAmount, withdrawFeePct, feeAmount, netAmount, payoutMethod, payoutDetails, payoutNote]
    );

    await client.query('COMMIT');

    return res.json({
      success: true,
      message: `Withdrawal request submitted! Net receivable: ₹${netAmount} (${withdrawFeePct}% platform fee: ₹${feeAmount}).`,
      withdrawal: mapWithdrawalRow(insertRes.rows[0]),
      newBalance,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createWithdrawal error:', err);
    return res.status(500).json({ success: false, message: 'Failed to submit withdrawal request.' });
  } finally {
    client.release();
  }
};

// Get current player's withdrawal requests
export const getMyWithdrawals = async (req, res) => {
  try {
    const result = await query(
      'SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC',
      [req.user.id]
    );
    return res.json({
      success: true,
      withdrawals: result.rows.map(mapWithdrawalRow),
    });
  } catch (err) {
    console.error('getMyWithdrawals error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch withdrawals.' });
  }
};
