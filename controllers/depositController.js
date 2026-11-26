import { query } from '../config/db.js';

function mapDepositRow(r) {
  return {
    id: r.id,
    userId: r.user_id,
    playerName: r.player_name,
    playerEmail: r.player_email,
    playerBalance: r.player_balance !== undefined && r.player_balance !== null ? parseFloat(r.player_balance) : null,
    amount: parseFloat(r.amount),
    utr: r.utr,
    paymentMethod: r.payment_method || 'UPI',
    playerNote: r.player_note || '',
    adminNote: r.admin_note || '',
    status: r.status,
    createdAt: r.created_at,
    processedAt: r.processed_at,
  };
}

// Player submits a UPI payment deposit request with UTR for admin verification
export const createDeposit = async (req, res) => {
  try {
    const userId = req.user.id;
    const rawAmount = Number(req.body?.amount);
    const utr = String(req.body?.utr || '').trim();
    const playerNote = String(req.body?.playerNote || '').trim().slice(0, 200);
    const paymentMethod = String(req.body?.paymentMethod || 'UPI').trim().slice(0, 30) || 'UPI';

    if (!Number.isFinite(rawAmount) || rawAmount < 1) {
      return res.status(400).json({ success: false, message: 'Please enter a valid deposit amount (minimum ₹1).' });
    }

    if (!utr || utr.length < 6 || utr.length > 64 || !/^[A-Za-z0-9_-]+$/.test(utr)) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid UTR / UPI Transaction ID (at least 6 letters/numbers).',
      });
    }

    const cleanAmount = Number(rawAmount.toFixed(2));

    const existingUtr = await query(
      "SELECT id FROM deposits WHERE LOWER(utr) = LOWER($1) AND status IN ('pending', 'approved')",
      [utr]
    );
    if (existingUtr.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'This UTR / Transaction ID has already been submitted.',
      });
    }

    const depositId = `dep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const insertRes = await query(
      `INSERT INTO deposits (id, user_id, player_name, player_email, amount, utr, payment_method, player_note, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
       RETURNING *`,
      [depositId, userId, req.user.name, req.user.email, cleanAmount, utr, paymentMethod, playerNote]
    );

    return res.json({
      success: true,
      message: `Deposit request for ₹${cleanAmount} submitted! Wallet points will be credited once Admin verifies UTR ${utr}.`,
      deposit: mapDepositRow(insertRes.rows[0]),
    });
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'This UTR / Transaction ID has already been submitted.',
      });
    }
    console.error('createDeposit error:', err);
    return res.status(500).json({ success: false, message: 'Failed to submit deposit request.' });
  }
};

// Get current player's deposit history
export const getMyDeposits = async (req, res) => {
  try {
    const result = await query(
      'SELECT * FROM deposits WHERE user_id = $1 ORDER BY created_at DESC',
      [req.user.id]
    );
    return res.json({
      success: true,
      deposits: result.rows.map(mapDepositRow),
    });
  } catch (err) {
    console.error('getMyDeposits error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch deposit history.' });
  }
};
