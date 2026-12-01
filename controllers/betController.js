import { query, pool } from '../config/db.js';
import {
  MIN_BID_AMOUNT,
  MAX_BID_AMOUNT,
  calculatePoolWithConfig,
  simulateBetImpact,
  normalizeOddsConfig,
  getTeamBidCapStatus,
} from '../utils/oddsCalculator.js';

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
    const { type, targetId, teamId, amount, stage } = req.body || {};

    if (!['stage', 'match'].includes(type)) {
      return res.status(400).json({ success: false, message: 'Invalid bet type. Must be stage or match.' });
    }
    if (!teamId || typeof teamId !== 'string') {
      return res.status(400).json({ success: false, message: 'Team selection is required.' });
    }
    if (type === 'match' && (!targetId || typeof targetId !== 'string')) {
      return res.status(400).json({ success: false, message: 'Match selection is required.' });
    }

    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount < MIN_BID_AMOUNT) {
      return res.status(400).json({ success: false, message: `Minimum bet amount is ₹${MIN_BID_AMOUNT}.` });
    }
    if (numAmount > MAX_BID_AMOUNT) {
      return res.status(400).json({
        success: false,
        isMaxBetExceeded: true,
        maxBetAmount: MAX_BID_AMOUNT,
        message: `Maximum bet amount is ₹${MAX_BID_AMOUNT.toLocaleString('en-IN')} per bet.`
      });
    }

    await client.query('BEGIN');

    // Determine market targetId cleanly and acquire transaction-scoped market advisory lock
    // so concurrent bets on the same market cannot race past the team/match bid cap or skew odds.
    let resolvedTargetId = targetId;
    if (type === 'stage' && !resolvedTargetId) {
      const preStateRes = await client.query('SELECT current_stage FROM tournament_state WHERE id = $1', ['apl_2026']);
      resolvedTargetId = stage || preStateRes.rows[0]?.current_stage || 'league';
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`market:${type}:${resolvedTargetId}`]);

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

    if (state.current_stage === 'completed' || Boolean(state.champion_id)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Tournament is already completed and the champion has been crowned. Betting is closed.'
      });
    }

    const oddsConfig = normalizeOddsConfig(state.odds_config);
    let match = null;
    let eligibleTeams = [];
    let effectiveStage = stage || state.current_stage;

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

      if (state.current_stage === 'final') {
        const finalDoneRes = await client.query(
          `SELECT id FROM matches WHERE (id = 'final' OR stage = 'final') AND status = 'completed' AND COALESCE(is_tie, false) = false AND winner_id IS NOT NULL LIMIT 1`
        );
        if (finalDoneRes.rows.length > 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            message: 'Grand Final match is already completed. Champion betting is closed.'
          });
        }
      }

      effectiveStage = resolvedTargetId || state.current_stage;
      if (effectiveStage !== state.current_stage) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          message: `Stage betting is currently open only for ${state.current_stage.toUpperCase()}.`
        });
      }

      if (effectiveStage === 'league') {
        const allTeams = await client.query('SELECT id FROM teams');
        eligibleTeams = allTeams.rows.map(r => r.id);
      } else if (effectiveStage === 'semi-final') {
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

      // One-time bet rule for Team (stage) betting:
      // Each player may place only ONE active team bet per stage (cannot bet again on same or another team).
      const existingStageBetRes = await client.query(
        `SELECT b.id, b.team_id, b.amount, b.odds, t.name AS backed_team_name
         FROM bets b
         LEFT JOIN teams t ON b.team_id = t.id
         WHERE b.user_id = $1
           AND b.type = 'stage'
           AND (b.target_id = $2 OR b.stage = $2)
           AND b.status = 'active'
         LIMIT 1`,
        [userId, effectiveStage]
      );

      if (existingStageBetRes.rows.length > 0) {
        const existingBet = existingStageBetRes.rows[0];
        const backedTeamName = existingBet.backed_team_name || existingBet.team_id;
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          isStageBetAlreadyPlaced: true,
          existingBetTeamId: existingBet.team_id,
          existingBetAmount: parseFloat(existingBet.amount),
          message: `One-time bet rule: You already placed a ₹${parseFloat(existingBet.amount)} team bet on ${backedTeamName} for ${effectiveStage.toUpperCase()}. Players can only bet once per stage in Team Betting.`
        });
      }
    }

    // 2. If match bet, lock match row, validate status & opposing team rule
    if (type === 'match') {
      const matchRes = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [resolvedTargetId]);
      if (matchRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Match not found.' });
      }

      match = matchRes.rows[0];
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

      effectiveStage = match.stage || effectiveStage;
      eligibleTeams = [match.team1_id, match.team2_id].filter(Boolean);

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
        [userId, resolvedTargetId, opposingTeamId]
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

    // 3. Enforce per-team / per-match bid cap atomically under market advisory lock
    const teamRes = await client.query('SELECT name FROM teams WHERE id = $1', [teamId]);
    const teamName = teamRes.rows[0]?.name || teamId;

    const existingMarketBetsRes = await client.query(
      'SELECT team_id, amount, odds, status FROM bets WHERE type = $1 AND target_id = $2 AND status = $3',
      [type, resolvedTargetId, 'active']
    );

    const capStatus = getTeamBidCapStatus({
      type,
      targetId: resolvedTargetId,
      teamId,
      bets: existingMarketBetsRes.rows,
      oddsConfig,
    });

    if (capStatus.isCapReached || capStatus.remaining <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        isBidLimitReached: true,
        bidCap: capStatus.cap,
        currentPool: capStatus.used,
        remainingLimit: 0,
        message: `${teamName} bid amount of ₹${capStatus.cap} is full (₹${capStatus.used} / ₹${capStatus.cap}). Players cannot bid on ${teamName}.`
      });
    }

    if (capStatus.remaining < MIN_BID_AMOUNT) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        isBidLimitReached: true,
        bidCap: capStatus.cap,
        currentPool: capStatus.used,
        remainingLimit: capStatus.remaining,
        message: `${teamName} has only ₹${capStatus.remaining} left under its ₹${capStatus.cap} cap (below ₹${MIN_BID_AMOUNT} minimum bet). Please select another team.`
      });
    }

    if (numAmount > capStatus.remaining) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        isBidLimitExceeded: true,
        bidCap: capStatus.cap,
        currentPool: capStatus.used,
        remainingLimit: capStatus.remaining,
        message: `Exceeds ${teamName}'s remaining bid cap! Only ₹${capStatus.remaining} available (₹${capStatus.used} / ₹${capStatus.cap} filled).`
      });
    }

    // 4. Check user wallet balance / pay-later credit limit with row-level lock
    const userRes = await client.query(
      'SELECT balance, COALESCE(winnings_balance, 0) AS winnings_balance, name FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    if (userRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const user = userRes.rows[0];
    const currentBalance = parseFloat(user.balance);
    const currentWinnings = Number(Math.min(Math.max(0, currentBalance), Math.max(0, parseFloat(user.winnings_balance || 0))).toFixed(2));
    const projectedNewBalance = Number((currentBalance - numAmount).toFixed(2));
    const projectedCreditUsed = Number(Math.max(0, -projectedNewBalance).toFixed(2));
    const currentDebt = Number(Math.max(0, -currentBalance).toFixed(2));

    if (!oddsConfig.allowPayLater && currentBalance < numAmount) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: `Insufficient wallet balance. You have ₹${currentBalance}, needed ₹${numAmount}.`
      });
    }

    if (oddsConfig.allowPayLater && projectedCreditUsed > oddsConfig.maxCreditPerPlayer) {
      await client.query('ROLLBACK');
      const remainingCredit = Number(Math.max(0, oddsConfig.maxCreditPerPlayer - currentDebt).toFixed(2));
      return res.status(400).json({
        success: false,
        isCreditLimitExceeded: true,
        creditLimit: oddsConfig.maxCreditPerPlayer,
        currentDebt,
        remainingCredit,
        message: `Pending pay-later limit is ₹${oddsConfig.maxCreditPerPlayer} per player (current due: ₹${currentDebt}). Please add funds via UPI to clear your pending balance.`
      });
    }

    // 5. Calculate Execution Odds (locks displayed odds before subsequent pool shift)
    const impact = simulateBetImpact({
      type,
      targetId: resolvedTargetId,
      eligibleTeamIds: eligibleTeams,
      bets: existingMarketBetsRes.rows,
      oddsConfig,
      teamId,
      amount: numAmount,
    });
    const fallbackMarketOdds = type === 'stage' ? oddsConfig.stageZeroBetOdds : oddsConfig.zeroBetOdds;
    const estimatedOdds = Number(impact.executionOdds || fallbackMarketOdds || (type === 'stage' ? 1.9 : 1.8));

    // 6. Deduct balance (spends non-winning principal/refunds before touching winning returns)
    const coveredFromWallet = Number(Math.min(Math.max(0, currentBalance), numAmount).toFixed(2));
    const principalAvailable = Number(Math.max(0, Math.max(0, currentBalance) - currentWinnings).toFixed(2));
    const principalSpent = Number(Math.min(principalAvailable, coveredFromWallet).toFixed(2));
    const winningsSpent = Number(Math.max(0, coveredFromWallet - principalSpent).toFixed(2));
    const nextWinningsBalance = Number(Math.max(0, currentWinnings - winningsSpent).toFixed(2));
    const unpaidPortion = Number((numAmount - coveredFromWallet).toFixed(2));
    await client.query(
      'UPDATE users SET balance = $1, winnings_balance = $2 WHERE id = $3',
      [projectedNewBalance, nextWinningsBalance, userId]
    );

    // 7. Insert new bet with tracked paid_amount and paid_from_winnings
    const betId = `bet_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const betInsertRes = await client.query(
      `INSERT INTO bets (id, user_id, user_name, type, target_id, team_id, stage, amount, paid_amount, paid_from_winnings, odds, status, payout)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', 0)
       RETURNING *`,
      [betId, userId, user.name, type, resolvedTargetId, teamId, effectiveStage, numAmount, coveredFromWallet, winningsSpent, estimatedOdds]
    );

    await client.query('COMMIT');

    return res.json({
      success: true,
      message: unpaidPortion > 0
        ? `Placed ₹${numAmount} bet on ${teamName}! Pending UPI due: ₹${unpaidPortion} — please pay before betting closes.`
        : `Successfully placed ₹${numAmount} bet on ${teamName}!`,
      bet: betInsertRes.rows[0],
      newBalance: projectedNewBalance,
      newWinningsBalance: nextWinningsBalance,
      paidAmount: coveredFromWallet,
      unpaidAmount: unpaidPortion,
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
      `SELECT b.*, COALESCE(b.paid_amount, b.amount) AS paid_amount, t.name as team_name, t.short_name as team_short_name, t.badge_bg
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
      `SELECT id, user_id, user_name, type, target_id, team_id, stage, amount, COALESCE(paid_amount, amount) AS paid_amount, odds, status, payout, created_at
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
