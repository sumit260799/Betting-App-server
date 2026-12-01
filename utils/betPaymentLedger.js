import { normalizeOddsConfig, settleMarketBets } from './oddsCalculator.js';

/**
 * Allocates newly credited real funds (approved deposits, settled winnings/refunds,
 * or reclaimed paid portions of revoked bets) across active unpaid/partial bets in FIFO order.
 * Maintains the ledger invariant:
 *   users.balance = Available Real Cash - SUM(active bet amount - active bet paid_amount)
 */
export async function allocateFundsToUnpaidBets(client, userId, availableFunds) {
  let remaining = Number(Number(availableFunds || 0).toFixed(2));
  if (remaining <= 0) {
    return { allocatedAmount: 0, remainingUnallocated: 0 };
  }

  const unpaidRes = await client.query(
    `SELECT id, amount, COALESCE(paid_amount, 0) AS paid_amount
     FROM bets
     WHERE user_id = $1
       AND status = 'active'
       AND COALESCE(paid_amount, 0) < amount
     ORDER BY created_at ASC, id ASC
     FOR UPDATE`,
    [userId]
  );

  let allocated = 0;
  for (const row of unpaidRes.rows) {
    if (remaining <= 0) break;
    const amount = Number(row.amount);
    const paid = Number(row.paid_amount || 0);
    const needed = Number(Math.max(0, amount - paid).toFixed(2));
    if (needed <= 0) continue;

    const apply = Number(Math.min(remaining, needed).toFixed(2));
    if (apply <= 0) continue;

    const nextPaid = Number((paid + apply).toFixed(2));
    await client.query('UPDATE bets SET paid_amount = $1 WHERE id = $2', [nextPaid, row.id]);
    allocated = Number((allocated + apply).toFixed(2));
    remaining = Number((remaining - apply).toFixed(2));
  }

  return { allocatedAmount: allocated, remainingUnallocated: remaining };
}

/**
 * Eliminates/revokes unpaid active bets (`COALESCE(paid_amount, 0) < amount`) for a scope:
 * - scope = 'all': all active unpaid bets
 * - scope = 'stage': all active unpaid stage bets (or a specific stage targetId if provided)
 * - scope = 'match': all active unpaid bets for a specific match targetId
 * - scope = 'bet': a specific unpaid bet by betId
 *
 * Cancels the bet debit from `users.balance` and reallocates any reclaimed `paid_amount`
 * FIFO to any remaining active unpaid bets of that player.
 */
export async function revokeUnpaidBets(client, { scope = 'all', targetId = null, betId = null } = {}) {
  const conditions = ["status = 'active'", 'COALESCE(paid_amount, 0) < amount'];
  const params = [];

  if (scope === 'bet') {
    if (!betId) {
      return { revokedCount: 0, totalRevokedStake: 0, totalRevokedDebt: 0, affectedUserIds: [], revokedBets: [] };
    }
    params.push(betId);
    conditions.push(`id = $${params.length}`);
  } else if (scope === 'match') {
    if (!targetId) {
      return { revokedCount: 0, totalRevokedStake: 0, totalRevokedDebt: 0, affectedUserIds: [], revokedBets: [] };
    }
    params.push(targetId);
    conditions.push(`type = 'match' AND target_id = $${params.length}`);
  } else if (scope === 'stage') {
    conditions.push("type = 'stage'");
    if (targetId) {
      params.push(targetId);
      conditions.push(`target_id = $${params.length}`);
    }
  }

  const betsRes = await client.query(
    `SELECT id, user_id, user_name, type, target_id, team_id, stage, amount,
            COALESCE(paid_amount, 0) AS paid_amount,
            COALESCE(paid_from_winnings, 0) AS paid_from_winnings
     FROM bets
     WHERE ${conditions.join(' AND ')}
     ORDER BY user_id ASC, created_at ASC
     FOR UPDATE`,
    params
  );

  if (betsRes.rows.length === 0) {
    return {
      revokedCount: 0,
      totalRevokedStake: 0,
      totalRevokedDebt: 0,
      affectedUserIds: [],
      revokedBets: [],
    };
  }

  const betIds = betsRes.rows.map((b) => b.id);
  await client.query(
    "UPDATE bets SET status = 'revoked', payout = 0 WHERE id = ANY($1)",
    [betIds]
  );

  const byUser = new Map();
  let totalRevokedStake = 0;
  let totalRevokedDebt = 0;

  for (const row of betsRes.rows) {
    const amount = Number(row.amount || 0);
    const paidAmount = Number(row.paid_amount || 0);
    const paidFromWinnings = Number(row.paid_from_winnings || 0);
    const unpaidDebt = Number(Math.max(0, amount - paidAmount).toFixed(2));
    totalRevokedStake = Number((totalRevokedStake + amount).toFixed(2));
    totalRevokedDebt = Number((totalRevokedDebt + unpaidDebt).toFixed(2));

    const prev = byUser.get(row.user_id) || { totalAmount: 0, totalPaid: 0, totalWinningsUsed: 0 };
    byUser.set(row.user_id, {
      totalAmount: Number((prev.totalAmount + amount).toFixed(2)),
      totalPaid: Number((prev.totalPaid + paidAmount).toFixed(2)),
      totalWinningsUsed: Number((prev.totalWinningsUsed + paidFromWinnings).toFixed(2)),
    });
  }

  const sortedUserIds = Array.from(byUser.keys()).sort();
  for (const userId of sortedUserIds) {
    const { totalAmount, totalPaid, totalWinningsUsed } = byUser.get(userId);
    await client.query(
      `UPDATE users
       SET balance = balance + $1,
           winnings_balance = LEAST(
             GREATEST(0, balance + $1),
             COALESCE(winnings_balance, 0) + $2
           )
       WHERE id = $3`,
      [totalAmount, totalWinningsUsed, userId]
    );
    if (totalPaid > 0) {
      await allocateFundsToUnpaidBets(client, userId, totalPaid);
    }
  }

  return {
    revokedCount: betsRes.rows.length,
    totalRevokedStake,
    totalRevokedDebt,
    affectedUserIds: sortedUserIds,
    revokedBets: betsRes.rows,
  };
}

/**
 * Credits a settled bet payout (`won`, `refunded`, or `disqualified`) to `users.balance`
 * while keeping `users.winnings_balance` strictly tracking winning returns (never disqualified principal).
 */
export async function creditSettledBetPayout(client, settledBet) {
  const payout = Number(settledBet?.payout || 0);
  if (payout <= 0 || !['won', 'refunded', 'disqualified'].includes(settledBet?.status)) {
    return;
  }
  const winningsDelta = settledBet.status === 'won'
    ? payout
    : Number(settledBet.paid_from_winnings || 0);

  await client.query(
    `UPDATE users
     SET balance = balance + $1,
         winnings_balance = LEAST(
           GREATEST(0, balance + $1),
           COALESCE(winnings_balance, 0) + $2
         )
     WHERE id = $3`,
    [payout, winningsDelta, settledBet.user_id]
  );
  await allocateFundsToUnpaidBets(client, settledBet.user_id, payout);
}

/**
 * Atomically crowns the tournament champion, closes all betting gates,
 * revokes unpaid stage bets, and settles active stage bets across phases.
 */
export async function finalizeTournamentChampion(client, championId) {
  const revokedSummary = await revokeUnpaidBets(client, { scope: 'stage' });

  const stateRes = await client.query('SELECT odds_config FROM tournament_state WHERE id = $1', ['apl_2026']);
  const oddsConfig = normalizeOddsConfig(stateRes.rows[0]?.odds_config);

  const stageBetsRes = await client.query(
    "SELECT * FROM bets WHERE type = 'stage' AND status = 'active' FOR UPDATE"
  );

  const betsByStage = new Map();
  for (const bet of stageBetsRes.rows) {
    const key = bet.stage || bet.target_id || 'league';
    if (!betsByStage.has(key)) betsByStage.set(key, []);
    betsByStage.get(key).push(bet);
  }

  let totalStageDistributed = 0;
  let disqualifiedStageCount = 0;
  for (const groupBets of betsByStage.values()) {
    const settledGroup = settleMarketBets({
      bets: groupBets,
      winnerId: championId,
      isTie: false,
      oddsConfig,
      requireOpposingPlayers: true,
    });
    for (const settled of settledGroup) {
      await client.query('UPDATE bets SET status = $1, payout = $2 WHERE id = $3', [
        settled.status,
        settled.payout,
        settled.id,
      ]);
      if (settled.status === 'disqualified') {
        disqualifiedStageCount += 1;
      }
      if (['won', 'refunded', 'disqualified'].includes(settled.status) && settled.payout > 0) {
        totalStageDistributed = Number((totalStageDistributed + settled.payout).toFixed(2));
        await creditSettledBetPayout(client, settled);
      }
    }
  }

  await client.query(
    "UPDATE tournament_state SET current_stage = 'completed', champion_id = $1, team_betting_open = false WHERE id = 'apl_2026'",
    [championId]
  );

  await client.query('UPDATE matches SET betting_open = false WHERE betting_open = true');

  return {
    revokedStageCount: revokedSummary.revokedCount,
    totalStageDistributed,
    disqualifiedStageCount,
  };
}
