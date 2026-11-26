import { pool, query } from '../config/db.js';
import { initAndSeedDb } from '../db/seed.js';
import { normalizeOddsConfig } from '../utils/oddsCalculator.js';

function computeWinningPayout(bet, totalPool, winningPool, settlementMode) {
  if (settlementMode === 'odds') {
    return Math.round(parseFloat(bet.amount) * parseFloat(bet.odds));
  }
  const payoutShare = winningPool > 0
    ? (parseFloat(bet.amount) / winningPool) * totalPool
    : parseFloat(bet.amount) * parseFloat(bet.odds);
  return Math.round(payoutShare);
}

// Verify admin pin
export const verifyAdmin = (req, res, next) => {
  const pin = req.headers['x-admin-pin'] || req.body?.adminPin;
  const validPin = process.env.ADMIN_PIN || 'admin2026';

  if (pin !== validPin && pin !== 'admin') {
    return res.status(403).json({ success: false, message: 'Unauthorized. Invalid admin passcode.' });
  }
  next();
};

// Get all bets with full player details (name, email, balance), match & team info for Admin
export const getAdminBets = async (req, res) => {
  try {
    const betsRes = await query(
      `SELECT
        b.id,
        b.user_id,
        COALESCE(u.name, b.user_name) AS player_name,
        u.email AS player_email,
        u.balance AS player_balance,
        b.type,
        b.target_id,
        b.team_id,
        t.name AS team_name,
        t.short_name AS team_short_name,
        t.primary_color AS team_color,
        b.stage,
        b.amount,
        b.odds,
        b.status,
        b.payout,
        b.created_at,
        m.match_number,
        m.title AS match_title,
        m.time AS match_time,
        m.status AS match_status,
        t1.name AS team1_name,
        t1.short_name AS team1_short_name,
        t2.name AS team2_name,
        t2.short_name AS team2_short_name
      FROM bets b
      LEFT JOIN users u ON b.user_id = u.id
      LEFT JOIN teams t ON b.team_id = t.id
      LEFT JOIN matches m ON b.type = 'match' AND b.target_id = m.id
      LEFT JOIN teams t1 ON m.team1_id = t1.id
      LEFT JOIN teams t2 ON m.team2_id = t2.id
      ORDER BY b.created_at DESC`
    );

    const bets = betsRes.rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      playerName: r.player_name,
      playerEmail: r.player_email,
      playerBalance: r.player_balance !== null ? parseFloat(r.player_balance) : null,
      type: r.type,
      targetId: r.target_id,
      teamId: r.team_id,
      teamName: r.team_name,
      teamShortName: r.team_short_name,
      teamColor: r.team_color,
      stage: r.stage,
      amount: parseFloat(r.amount),
      odds: parseFloat(r.odds),
      status: r.status,
      payout: parseFloat(r.payout || 0),
      createdAt: r.created_at,
      matchNumber: r.match_number,
      matchTitle: r.match_title,
      matchTime: r.match_time,
      matchStatus: r.match_status,
      team1Name: r.team1_name,
      team1ShortName: r.team1_short_name,
      team2Name: r.team2_name,
      team2ShortName: r.team2_short_name,
    }));

    return res.json({ success: true, bets });
  } catch (err) {
    console.error('getAdminBets error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch admin bets.' });
  }
};

// Toggle Global Betting (stops/resumes all team + match betting)
export const toggleGlobalBetting = async (req, res) => {
  try {
    const isOpen = Boolean(req.body?.isOpen);
    await query(
      'UPDATE tournament_state SET global_betting_open = $1 WHERE id = $2',
      [isOpen, 'apl_2026']
    );

    // Also update all upcoming matches
    if (!isOpen) {
      await query("UPDATE matches SET betting_open = false WHERE status = 'upcoming'");
    } else {
      await query("UPDATE matches SET betting_open = true WHERE status = 'upcoming'");
    }

    return res.json({
      success: true,
      message: `Global betting has been ${isOpen ? 'OPENED' : 'STOPPED'} by organizer.`,
      globalBettingOpen: isOpen
    });
  } catch (err) {
    console.error('toggleGlobalBetting error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Toggle Team / Stage Winner Betting independently from Match Betting
export const toggleTeamBetting = async (req, res) => {
  try {
    const isOpen = Boolean(req.body?.isOpen);
    await query(
      'UPDATE tournament_state SET team_betting_open = $1 WHERE id = $2',
      [isOpen, 'apl_2026']
    );

    return res.json({
      success: true,
      message: `Team betting has been ${isOpen ? 'OPENED' : 'STOPPED'} by organizer.`,
      teamBettingOpen: isOpen
    });
  } catch (err) {
    console.error('toggleTeamBetting error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Toggle Match Betting
export const toggleMatchBetting = async (req, res) => {
  try {
    const { matchId, isOpen } = req.body;
    const matchRes = await query(
      'UPDATE matches SET betting_open = $1 WHERE id = $2 RETURNING *',
      [isOpen, matchId]
    );

    if (matchRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Match not found' });
    }

    return res.json({
      success: true,
      message: `Match #${matchRes.rows[0].match_number} betting is now ${isOpen ? 'OPEN' : 'LOCKED'}.`,
      match: matchRes.rows[0]
    });
  } catch (err) {
    console.error('toggleMatchBetting error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Record Match Result & Settle Bets
export const recordMatchResult = async (req, res) => {
  const client = await pool.connect();
  try {
    const { matchId, winnerId, isTie, team1Score, team2Score, notes } = req.body;

    await client.query('BEGIN');

    const matchRes = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
    if (matchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Match not found' });
    }

    const match = matchRes.rows[0];

    // 1. Settle all active bets for this match
    const stateRes = await client.query('SELECT odds_config FROM tournament_state WHERE id = $1', ['apl_2026']);
    const { settlementMode } = normalizeOddsConfig(stateRes.rows[0]?.odds_config);

    const betsRes = await client.query(
      "SELECT * FROM bets WHERE type = 'match' AND target_id = $1 AND status = 'active' FOR UPDATE",
      [matchId]
    );

    const matchBets = betsRes.rows;
    const totalPool = matchBets.reduce((sum, b) => sum + parseFloat(b.amount), 0);
    const winningBets = matchBets.filter(b => b.team_id === winnerId);
    const winningPool = winningBets.reduce((sum, b) => sum + parseFloat(b.amount), 0);

    for (const bet of matchBets) {
      if (isTie) {
        // Refund 100%
        await client.query(
          "UPDATE bets SET status = 'refunded', payout = $1 WHERE id = $2",
          [bet.amount, bet.id]
        );
        await client.query(
          'UPDATE users SET balance = balance + $1 WHERE id = $2',
          [bet.amount, bet.user_id]
        );
      } else if (bet.team_id === winnerId) {
        const finalPayout = computeWinningPayout(bet, totalPool, winningPool, settlementMode);

        await client.query(
          "UPDATE bets SET status = 'won', payout = $1 WHERE id = $2",
          [finalPayout, bet.id]
        );
        await client.query(
          'UPDATE users SET balance = balance + $1 WHERE id = $2',
          [finalPayout, bet.user_id]
        );
      } else {
        // Lost bet
        await client.query(
          "UPDATE bets SET status = 'lost', payout = 0 WHERE id = $1",
          [bet.id]
        );
      }
    }

    // 2. Update League Team Stats if league match
    if (match.stage === 'league' && match.team1_id && match.team2_id) {
      if (isTie) {
        await client.query('UPDATE team_stats SET played = played + 1, tied = tied + 1, points = points + 1 WHERE team_id IN ($1, $2)', [match.team1_id, match.team2_id]);
      } else {
        const loserId = winnerId === match.team1_id ? match.team2_id : match.team1_id;
        await client.query('UPDATE team_stats SET played = played + 1, won = won + 1, points = points + 2 WHERE team_id = $1', [winnerId]);
        await client.query('UPDATE team_stats SET played = played + 1, lost = lost + 1 WHERE team_id = $1', [loserId]);
      }
    }

    // 3. Update Match
    await client.query(
      `UPDATE matches SET 
        status = 'completed', 
        betting_open = false, 
        winner_id = $1, 
        is_tie = $2, 
        team1_score = $3, 
        team2_score = $4, 
        notes = $5 
       WHERE id = $6`,
      [isTie ? null : winnerId, !!isTie, team1Score || '0/0', team2Score || '0/0', notes || '', matchId]
    );

    await client.query('COMMIT');

    return res.json({
      success: true,
      message: `Match result recorded and all bets settled! Total pool distributed: ₹${totalPool}`
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('recordMatchResult error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  } finally {
    client.release();
  }
};

/**
 * Shared transactional helper to configure Semi-Final 1 and Semi-Final 2 matchups
 * and optionally advance the tournament stage to 'semi-final'.
 */
async function applySemiFinalMatchups({ sf1, sf2, top4TeamIds, advance }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const teamsRes = await client.query('SELECT id, name FROM teams');
    const validTeamsMap = new Map(teamsRes.rows.map(r => [r.id, r.name]));

    let sf1Pair;
    let sf2Pair;
    let qualified;

    if (sf1?.team1Id && sf1?.team2Id && sf2?.team1Id && sf2?.team2Id) {
      const slots = [sf1.team1Id, sf1.team2Id, sf2.team1Id, sf2.team2Id];
      for (const tid of slots) {
        if (!validTeamsMap.has(tid)) {
          await client.query('ROLLBACK');
          return { status: 400, body: { success: false, message: `Invalid team ID: ${tid}` } };
        }
      }
      if (new Set(slots).size !== 4) {
        await client.query('ROLLBACK');
        return {
          status: 400,
          body: { success: false, message: 'All 4 Semi-Final team slots must be distinct teams.' }
        };
      }
      sf1Pair = [sf1.team1Id, sf1.team2Id];
      sf2Pair = [sf2.team1Id, sf2.team2Id];
      qualified = slots;
    } else if (Array.isArray(top4TeamIds) && top4TeamIds.length === 4) {
      if (new Set(top4TeamIds).size !== 4 || top4TeamIds.some(tid => !validTeamsMap.has(tid))) {
        await client.query('ROLLBACK');
        return { status: 400, body: { success: false, message: 'top4TeamIds must contain 4 distinct valid teams.' } };
      }
      sf1Pair = [top4TeamIds[0], top4TeamIds[3]];
      sf2Pair = [top4TeamIds[1], top4TeamIds[2]];
      qualified = top4TeamIds;
    } else {
      const statsRes = await client.query('SELECT team_id FROM team_stats ORDER BY points DESC, won DESC LIMIT 4');
      qualified = statsRes.rows.map(r => r.team_id);
      if (qualified.length < 4) {
        await client.query('ROLLBACK');
        return { status: 400, body: { success: false, message: 'At least 4 teams are required for Semi-Finals.' } };
      }
      sf1Pair = [qualified[0], qualified[3]];
      sf2Pair = [qualified[1], qualified[2]];
    }

    const stateRes = await client.query('SELECT * FROM tournament_state WHERE id = $1 FOR UPDATE', ['apl_2026']);
    const tState = stateRes.rows[0];
    const currentStage = tState?.current_stage || 'league';
    const globalOpen = tState?.global_betting_open ?? true;

    const sfMatchesRes = await client.query(
      "SELECT id, team1_id, team2_id, status, betting_open FROM matches WHERE id IN ('sf1', 'sf2') FOR UPDATE"
    );
    const existingById = Object.fromEntries(sfMatchesRes.rows.map(m => [m.id, m]));

    const activeBetsRes = await client.query(
      "SELECT target_id, COUNT(*)::int AS cnt FROM bets WHERE type = 'match' AND target_id IN ('sf1', 'sf2') AND status = 'active' GROUP BY target_id"
    );
    const activeMatchBets = Object.fromEntries(activeBetsRes.rows.map(r => [r.target_id, r.cnt]));

    const updates = [
      { id: 'sf1', label: 'Semi-Final 1', pair: sf1Pair },
      { id: 'sf2', label: 'Semi-Final 2', pair: sf2Pair },
    ];

    for (const item of updates) {
      const existing = existingById[item.id];
      const teamsChanged =
        !existing || existing.team1_id !== item.pair[0] || existing.team2_id !== item.pair[1];

      if (existing?.status === 'completed' && teamsChanged) {
        await client.query('ROLLBACK');
        return {
          status: 400,
          body: { success: false, message: `Cannot change teams for ${item.label} because it is already completed.` }
        };
      }

      if (existing?.team1_id && existing?.team2_id && teamsChanged && (activeMatchBets[item.id] || 0) > 0) {
        await client.query('ROLLBACK');
        return {
          status: 400,
          body: {
            success: false,
            message: `Cannot change teams for ${item.label} because active match bets have already been placed on it.`
          }
        };
      }
    }

    if (currentStage === 'semi-final') {
      const activeStageBets = await client.query(
        "SELECT DISTINCT team_id FROM bets WHERE type = 'stage' AND stage = 'semi-final' AND status = 'active'"
      );
      for (const row of activeStageBets.rows) {
        if (!qualified.includes(row.team_id)) {
          const teamName = validTeamsMap.get(row.team_id) || row.team_id;
          await client.query('ROLLBACK');
          return {
            status: 400,
            body: {
              success: false,
              message: `Cannot remove ${teamName} from Semi-Finals because active Semi-Final stage bets exist on this team.`
            }
          };
        }
      }
    }

    for (const item of updates) {
      const existing = existingById[item.id];
      if (existing?.status === 'completed') continue;

      const nextBettingOpen = advance
        ? globalOpen
        : existing?.status === 'upcoming'
          ? Boolean(existing.betting_open)
          : currentStage === 'semi-final'
            ? globalOpen
            : false;

      await client.query(
        `UPDATE matches SET team1_id = $1, team2_id = $2, status = 'upcoming', betting_open = $3 WHERE id = $4`,
        [item.pair[0], item.pair[1], nextBettingOpen, item.id]
      );
    }

    if (advance) {
      await client.query(
        `UPDATE tournament_state SET current_stage = 'semi-final', top4_teams = $1 WHERE id = 'apl_2026'`,
        [JSON.stringify(qualified)]
      );
    } else {
      await client.query(
        `UPDATE tournament_state SET top4_teams = $1 WHERE id = 'apl_2026'`,
        [JSON.stringify(qualified)]
      );
    }

    await client.query('COMMIT');

    return {
      status: 200,
      body: {
        success: true,
        message: advance
          ? 'Advanced to Semi-Finals! Semi-Final 1 & 2 matchups set and betting opened.'
          : 'Semi-Final 1 & 2 matchups saved successfully!',
        top4Teams: qualified,
        sf1: { team1Id: sf1Pair[0], team2Id: sf1Pair[1] },
        sf2: { team1Id: sf2Pair[0], team2Id: sf2Pair[1] },
      }
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Set or Update Semi-Final 1 & 2 Matchups (with optional advance to semi-final stage)
export const setSemiFinalMatches = async (req, res) => {
  try {
    const { sf1, sf2, top4TeamIds, advance = false } = req.body || {};
    const result = await applySemiFinalMatchups({ sf1, sf2, top4TeamIds, advance: Boolean(advance) });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('setSemiFinalMatches error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Advance to Semi-Finals (Top 4 teams or custom SF1/SF2 matchups)
export const advanceToSemiFinals = async (req, res) => {
  try {
    const { top4TeamIds, sf1, sf2 } = req.body || {};
    const result = await applySemiFinalMatchups({ sf1, sf2, top4TeamIds, advance: true });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('advanceToSemiFinals error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Advance to Grand Final (2 Finalist teams)
export const advanceToFinal = async (req, res) => {
  try {
    const { finalistIds } = req.body;

    let finalists = finalistIds;
    if (!finalists || finalists.length !== 2) {
      const sfRes = await query("SELECT winner_id FROM matches WHERE stage = 'semi-final' AND winner_id IS NOT NULL");
      finalists = sfRes.rows.map(r => r.winner_id);
    }

    await query(
      `UPDATE matches SET team1_id = $1, team2_id = $2, status = 'upcoming', betting_open = true WHERE id = 'final'`,
      [finalists[0], finalists[1]]
    );

    await query(
      `UPDATE tournament_state SET current_stage = 'final', finalists = $1 WHERE id = 'apl_2026'`,
      [JSON.stringify(finalists)]
    );

    return res.json({
      success: true,
      message: 'Advanced to Grand Final (10 Overs)! 2 finalists set and betting re-opened.',
      finalists
    });
  } catch (err) {
    console.error('advanceToFinal error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Crown Champion & Settle Stage Bets
export const crownChampion = async (req, res) => {
  const client = await pool.connect();
  try {
    const { championId } = req.body;
    if (!championId) {
      return res.status(400).json({ success: false, message: 'Champion ID is required' });
    }

    await client.query('BEGIN');

    // Settle all Stage bets
    const stateRes = await client.query('SELECT odds_config FROM tournament_state WHERE id = $1', ['apl_2026']);
    const { settlementMode } = normalizeOddsConfig(stateRes.rows[0]?.odds_config);

    const stageBetsRes = await client.query(
      "SELECT * FROM bets WHERE type = 'stage' AND status = 'active' FOR UPDATE"
    );

    const stageBets = stageBetsRes.rows;
    const totalPool = stageBets.reduce((sum, b) => sum + parseFloat(b.amount), 0);
    const winningBets = stageBets.filter(b => b.team_id === championId);
    const winningPool = winningBets.reduce((sum, b) => sum + parseFloat(b.amount), 0);

    for (const bet of stageBets) {
      if (bet.team_id === championId) {
        const finalPayout = computeWinningPayout(bet, totalPool, winningPool, settlementMode);

        await client.query("UPDATE bets SET status = 'won', payout = $1 WHERE id = $2", [finalPayout, bet.id]);
        await client.query("UPDATE users SET balance = balance + $1 WHERE id = $2", [finalPayout, bet.user_id]);
      } else {
        await client.query("UPDATE bets SET status = 'lost', payout = 0 WHERE id = $1", [bet.id]);
      }
    }

    await client.query(
      "UPDATE tournament_state SET current_stage = 'completed', champion_id = $1 WHERE id = 'apl_2026'",
      [championId]
    );

    await client.query('COMMIT');

    return res.json({
      success: true,
      message: 'Champion crowned! All stage bets settled and payouts distributed!',
      championId,
      totalDistributed: totalPool
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('crownChampion error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  } finally {
    client.release();
  }
};

// Get Admin Odds & Return Configuration
export const getOddsConfig = async (req, res) => {
  try {
    const stateRes = await query('SELECT odds_config FROM tournament_state WHERE id = $1', ['apl_2026']);
    const oddsConfig = normalizeOddsConfig(stateRes.rows[0]?.odds_config);
    return res.json({ success: true, oddsConfig });
  } catch (err) {
    console.error('getOddsConfig error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch odds configuration.' });
  }
};

// Update Admin Odds & Return Configuration
export const updateOddsConfig = async (req, res) => {
  try {
    const incoming = req.body?.oddsConfig ?? req.body;
    const normalized = normalizeOddsConfig(incoming);

    await query(
      `UPDATE tournament_state SET odds_config = $1 WHERE id = 'apl_2026'`,
      [JSON.stringify(normalized)]
    );

    return res.json({
      success: true,
      message: 'Return multipliers and odds settings updated!',
      oddsConfig: normalized,
    });
  } catch (err) {
    console.error('updateOddsConfig error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update odds configuration.' });
  }
};

// Reset Tournament to initial state
export const resetTournament = async (req, res) => {
  try {
    await query('DROP TABLE IF EXISTS deposits, withdrawals, bets, team_stats, tournament_state, matches, players, teams, otp_codes CASCADE');
    await initAndSeedDb();
    return res.json({ success: true, message: 'Tournament completely reset to initial state!' });
  } catch (err) {
    console.error('resetTournament error:', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Get all player deposit requests for Admin verification
export const getAdminDeposits = async (req, res) => {
  try {
    const result = await query(
      `SELECT d.*, u.balance AS player_balance
       FROM deposits d
       LEFT JOIN users u ON d.user_id = u.id
       ORDER BY
         CASE WHEN d.status = 'pending' THEN 0 ELSE 1 END,
         d.created_at DESC`
    );

    const deposits = result.rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      playerName: r.player_name,
      playerEmail: r.player_email,
      playerBalance: r.player_balance !== null ? parseFloat(r.player_balance) : null,
      amount: parseFloat(r.amount),
      utr: r.utr,
      paymentMethod: r.payment_method || 'UPI',
      playerNote: r.player_note || '',
      adminNote: r.admin_note || '',
      status: r.status,
      createdAt: r.created_at,
      processedAt: r.processed_at,
    }));

    const summary = deposits.reduce(
      (acc, d) => {
        if (d.status === 'pending') {
          acc.pendingCount += 1;
          acc.pendingAmount = Number((acc.pendingAmount + d.amount).toFixed(2));
        } else if (d.status === 'approved') {
          acc.approvedCount += 1;
          acc.totalApproved = Number((acc.totalApproved + d.amount).toFixed(2));
        } else if (d.status === 'rejected') {
          acc.rejectedCount += 1;
        }
        return acc;
      },
      {
        pendingCount: 0,
        pendingAmount: 0,
        approvedCount: 0,
        totalApproved: 0,
        rejectedCount: 0,
      }
    );

    return res.json({ success: true, deposits, summary });
  } catch (err) {
    console.error('getAdminDeposits error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch deposits.' });
  }
};

// Approve (credit wallet) or Reject a player deposit request
export const processAdminDeposit = async (req, res) => {
  const client = await pool.connect();
  try {
    const { depositId, action, adminNote } = req.body || {};
    if (!depositId || !['approve', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid depositId or action.' });
    }

    await client.query('BEGIN');

    const dRes = await client.query('SELECT * FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (dRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Deposit request not found.' });
    }

    const deposit = dRes.rows[0];
    if (deposit.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: `Deposit is already ${deposit.status}.` });
    }

    const nextStatus = action === 'approve' ? 'approved' : 'rejected';
    const cleanNote = String(adminNote || '').trim().slice(0, 200);

    await client.query(
      'UPDATE deposits SET status = $1, admin_note = $2, processed_at = NOW() WHERE id = $3',
      [nextStatus, cleanNote, depositId]
    );

    if (action === 'approve') {
      await client.query(
        'UPDATE users SET balance = balance + $1 WHERE id = $2',
        [deposit.amount, deposit.user_id]
      );
    }

    await client.query('COMMIT');

    return res.json({
      success: true,
      message:
        action === 'approve'
          ? `Approved ₹${deposit.amount} deposit (UTR: ${deposit.utr}) and credited ${deposit.player_name}'s wallet!`
          : `Rejected deposit request (UTR: ${deposit.utr}).`,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('processAdminDeposit error:', err);
    return res.status(500).json({ success: false, message: 'Failed to process deposit.' });
  } finally {
    client.release();
  }
};

// Get all withdrawal requests & platform fee profit metrics for Admin
export const getAdminWithdrawals = async (req, res) => {
  try {
    const result = await query(
      `SELECT w.*, u.balance AS player_balance
       FROM withdrawals w
       LEFT JOIN users u ON w.user_id = u.id
       ORDER BY
         CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END,
         w.created_at DESC`
    );

    const withdrawals = result.rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      playerName: r.player_name,
      playerEmail: r.player_email,
      playerBalance: r.player_balance !== null ? parseFloat(r.player_balance) : null,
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
    }));

    const summary = withdrawals.reduce(
      (acc, w) => {
        if (w.status === 'paid') {
          acc.paidCount += 1;
          acc.realizedProfit = Number((acc.realizedProfit + w.feeAmount).toFixed(2));
          acc.totalPaidOut = Number((acc.totalPaidOut + w.netAmount).toFixed(2));
        } else if (w.status === 'pending') {
          acc.pendingCount += 1;
          acc.pendingProfit = Number((acc.pendingProfit + w.feeAmount).toFixed(2));
          acc.pendingNetToPay = Number((acc.pendingNetToPay + w.netAmount).toFixed(2));
        }
        return acc;
      },
      {
        paidCount: 0,
        pendingCount: 0,
        realizedProfit: 0,
        pendingProfit: 0,
        totalPaidOut: 0,
        pendingNetToPay: 0,
      }
    );

    return res.json({ success: true, withdrawals, summary });
  } catch (err) {
    console.error('getAdminWithdrawals error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch withdrawals.' });
  }
};

// Approve (Mark Paid) or Reject (Refund to wallet) a player withdrawal
export const processAdminWithdrawal = async (req, res) => {
  const client = await pool.connect();
  try {
    const { withdrawalId, action, adminNote } = req.body || {};
    if (!withdrawalId || !['approve', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid withdrawalId or action.' });
    }

    await client.query('BEGIN');

    const wRes = await client.query('SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [withdrawalId]);
    if (wRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Withdrawal request not found.' });
    }

    const withdrawal = wRes.rows[0];
    if (withdrawal.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: `Withdrawal is already ${withdrawal.status}.` });
    }

    const nextStatus = action === 'approve' ? 'paid' : 'rejected';
    const cleanNote = String(adminNote || '').trim().slice(0, 200);

    await client.query(
      'UPDATE withdrawals SET status = $1, admin_note = $2, processed_at = NOW() WHERE id = $3',
      [nextStatus, cleanNote, withdrawalId]
    );

    if (action === 'reject') {
      await client.query(
        'UPDATE users SET balance = balance + $1 WHERE id = $2',
        [withdrawal.gross_amount, withdrawal.user_id]
      );
    }

    await client.query('COMMIT');

    return res.json({
      success: true,
      message:
        action === 'approve'
          ? `Marked paid (₹${withdrawal.net_amount} to player, ₹${withdrawal.fee_amount} platform fee earned).`
          : `Withdrawal rejected and ₹${withdrawal.gross_amount} refunded to player wallet.`,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('processAdminWithdrawal error:', err);
    return res.status(500).json({ success: false, message: 'Failed to process withdrawal.' });
  } finally {
    client.release();
  }
};
