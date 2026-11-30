import { query, pool } from '../config/db.js';
import { calculatePoolWithConfig, simulateBetImpact } from '../utils/oddsCalculator.js';

// Calculate dynamic or admin-managed odds for a given target and eligible teams
export async function calculateDynamicOdds(type, targetId, eligibleTeamIds, oddsConfig = null, dbClient = null) {
  const runner = dbClient ? (text, params) => dbClient.query(text, params) : query;
  const betsRes = await runner(
    'SELECT team_id, amount, odds, status FROM bets WHERE type = $1 AND target_id = $2 AND status = $3',
    [type, targetId, 'active']
  );

  return calculatePoolWithConfig({
    type,
    targetId,
    eligibleTeamIds,
    bets: betsRes.rows,
    oddsConfig,
  });
}

// Place a bet
export const placeBet = async (req, res) => {
  const client = await pool.connect();
  try {
    const userId = req.user.id;
    const { type, targetId, teamId, amount, stage } = req.body;

    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount < 20) {
      return res.status(400).json({ success: false, message: 'Minimum bet amount is ₹20.' });
    }

    await client.query('BEGIN');

    // 1. Check tournament global betting status
    const stateRes = await client.query('SELECT * FROM tournament_state WHERE id = $1', ['apl_2026']);
    const state = stateRes.rows[0];
    if (!state || !state.global_betting_open) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Betting is currently closed globally by the tournament admin.'
      });
    }

    if (type === 'stage') {
      if (state.current_stage === 'completed') {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Tournament is already completed. Stage betting is closed.'
        });
      }
      if (state.team_betting_open === false) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Team betting is currently stopped by the tournament admin.'
        });
      }
    }

    // 2. If match bet, validate match status & opposing team rule
    if (type === 'match') {
      const matchRes = await client.query('SELECT * FROM matches WHERE id = $1', [targetId]);
      if (matchRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Match not found.' });
      }

      const match = matchRes.rows[0];
      if (match.status !== 'upcoming' || !match.betting_open) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'Betting has closed for this match because the match has started or concluded.'
        });
      }

      // Verify the team belongs to this match
      if (teamId !== match.team1_id && teamId !== match.team2_id) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'The selected team is not playing in this match.' });
      }

      // =========================================================================
      // CRITICAL BUSINESS RULE:
      // "player cannot bet in a particular match both teams, like team a and team b match cannot bet on both team"
      // =========================================================================
      const opposingTeamId = teamId === match.team1_id ? match.team2_id : match.team1_id;

      const opposingBetRes = await client.query(
        `SELECT b.*, t.name as opposing_team_name 
         FROM bets b 
         LEFT JOIN teams t ON b.team_id = t.id
         WHERE b.user_id = $1 
           AND b.target_id = $2 
           AND b.type = 'match' 
           AND b.team_id = $3 
           AND b.status = 'active'`,
        [userId, targetId, opposingTeamId]
      );

      if (opposingBetRes.rows.length > 0) {
        const oppTeamName = opposingBetRes.rows[0].opposing_team_name || 'the opposing team';
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          isOpposingTeamConflict: true,
          message: `Forbidden: You have already placed an active bet on ${oppTeamName} in Match #${match.match_number}. You cannot bet on both teams in the same match!`
        });
      }
    }

    // 3. Check user wallet balance with row-level lock
    const userRes = await client.query('SELECT balance, name FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const user = userRes.rows[0];
    const currentBalance = parseFloat(user.balance);

    if (currentBalance < numAmount) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Insufficient wallet balance. You have ₹${currentBalance}, needed ₹${numAmount}.`
      });
    }

    // 4. Calculate Execution Odds (post-bet balanced ratio impact)
    const teamRes = await client.query('SELECT name FROM teams WHERE id = $1', [teamId]);
    const teamName = teamRes.rows[0]?.name || teamId;

    let eligibleTeams = [];
    let effectiveStage = stage || state.current_stage;
    if (type === 'stage') {
      const targetStage = targetId || stage || state.current_stage;
      effectiveStage = targetStage;
      if (targetStage === 'league') {
        const allTeams = await client.query('SELECT id FROM teams');
        eligibleTeams = allTeams.rows.map(r => r.id);
      } else if (targetStage === 'semi-final') {
        eligibleTeams = state.top4_teams || [];
      } else {
        eligibleTeams = state.finalists || [];
      }

      if (!eligibleTeams.includes(teamId)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: 'The selected team is not eligible for betting in this stage.'
        });
      }
    } else {
      const match = (await client.query('SELECT team1_id, team2_id, stage FROM matches WHERE id = $1', [targetId])).rows[0];
      effectiveStage = match.stage || effectiveStage;
      eligibleTeams = [match.team1_id, match.team2_id].filter(Boolean);
    }

    const existingMarketBetsRes = await client.query(
      'SELECT team_id, amount, odds, status FROM bets WHERE type = $1 AND target_id = $2 AND status = $3',
      [type, targetId, 'active']
    );
    const impact = simulateBetImpact({
      type,
      targetId,
      eligibleTeamIds: eligibleTeams,
      bets: existingMarketBetsRes.rows,
      oddsConfig: state.odds_config,
      teamId,
      amount: numAmount,
    });
    const estimatedOdds = Number(impact.executionOdds || 2.5);

    // 5. Deduct balance
    const newBalance = currentBalance - numAmount;
    await client.query('UPDATE users SET balance = $1 WHERE id = $2', [newBalance, userId]);

    // 6. Insert new bet
    const betId = `bet_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const betInsertRes = await client.query(
      `INSERT INTO bets (id, user_id, user_name, type, target_id, team_id, stage, amount, odds, status, payout)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', 0)
       RETURNING *`,
      [betId, userId, user.name, type, targetId, teamId, effectiveStage, numAmount, estimatedOdds]
    );

    await client.query('COMMIT');

    return res.json({
      success: true,
      message: `Successfully placed ₹${numAmount} bet on ${teamName}!`,
      bet: betInsertRes.rows[0],
      newBalance
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('placeBet error:', err);
    return res.status(500).json({ success: false, message: 'Failed to place bet. Server error.' });
  } finally {
    client.release();
  }
};

// Get current user's bets
export const getUserBets = async (req, res) => {
  try {
    const userId = req.user.id;
    const betsRes = await query(
      `SELECT b.*, t.name as team_name, t.short_name as team_short_name, t.badge_bg
       FROM bets b
       LEFT JOIN teams t ON b.team_id = t.id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC`,
      [userId]
    );

    return res.json({
      success: true,
      bets: betsRes.rows
    });
  } catch (err) {
    console.error('getUserBets error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch your bets.' });
  }
};

// Get all bets for pool calculation & odds
export const getAllBets = async (req, res) => {
  try {
    const betsRes = await query(
      `SELECT id, user_id, user_name, type, target_id, team_id, stage, amount, odds, status, payout, created_at
       FROM bets
       ORDER BY created_at DESC`
    );

    return res.json({
      success: true,
      bets: betsRes.rows
    });
  } catch (err) {
    console.error('getAllBets error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch bets.' });
  }
};
