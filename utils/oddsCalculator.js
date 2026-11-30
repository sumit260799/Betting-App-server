export const DEFAULT_ODDS_CONFIG = {
  mode: 'dynamic', // 'dynamic' | 'fixed'
  settlementMode: 'pool', // 'pool' | 'odds'
  minOdds: 1.15,
  maxOdds: 5.0,
  zeroBetOdds: 2.5,
  houseMarginPct: 5, // Admin book margin % retained from pool (0 - 40%)
  liquidityAnchor: 500, // Virtual depth per team (₹) controlling gradual ratio shift
  withdrawFeePct: 10, // Platform fee % applied on withdraw (0-50)
  stageOdds: {}, // { [teamId]: number }
  matchOdds: {}, // { [matchId]: { [teamId]: number } }
};

function toPositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseBoundedNumber(raw, fallback, min, max, decimals = 2) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Number(clampNumber(parsed, min, max).toFixed(decimals));
}

export function normalizeOddsConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.mode === 'fixed' ? 'fixed' : 'dynamic';
  const settlementMode = src.settlementMode === 'odds' ? 'odds' : 'pool';

  const minRaw = toPositiveNumber(src.minOdds);
  const minOdds = minRaw !== null ? Math.max(1.01, minRaw) : DEFAULT_ODDS_CONFIG.minOdds;

  const maxRaw = toPositiveNumber(src.maxOdds);
  const maxOdds = maxRaw !== null ? Math.max(minOdds, maxRaw) : Math.max(minOdds, DEFAULT_ODDS_CONFIG.maxOdds);

  const zeroRaw = toPositiveNumber(src.zeroBetOdds);
  const zeroBetOdds = zeroRaw !== null
    ? clampNumber(zeroRaw, minOdds, maxOdds)
    : clampNumber(DEFAULT_ODDS_CONFIG.zeroBetOdds, minOdds, maxOdds);

  const houseMarginPct = parseBoundedNumber(
    src.houseMarginPct,
    DEFAULT_ODDS_CONFIG.houseMarginPct,
    0,
    40,
    2
  );

  const liquidityAnchor = parseBoundedNumber(
    src.liquidityAnchor,
    DEFAULT_ODDS_CONFIG.liquidityAnchor,
    50,
    100000,
    0
  );

  const withdrawFeePct = parseBoundedNumber(
    src.withdrawFeePct,
    DEFAULT_ODDS_CONFIG.withdrawFeePct,
    0,
    50,
    2
  );

  const stageOdds = {};
  if (src.stageOdds && typeof src.stageOdds === 'object') {
    for (const [teamId, val] of Object.entries(src.stageOdds)) {
      const n = toPositiveNumber(val);
      if (n !== null && n >= 1.01) {
        stageOdds[teamId] = Number(n.toFixed(2));
      }
    }
  }

  const matchOdds = {};
  if (src.matchOdds && typeof src.matchOdds === 'object') {
    for (const [matchId, teamMap] of Object.entries(src.matchOdds)) {
      if (!teamMap || typeof teamMap !== 'object') continue;
      const cleanedTeams = {};
      for (const [teamId, val] of Object.entries(teamMap)) {
        const n = toPositiveNumber(val);
        if (n !== null && n >= 1.01) {
          cleanedTeams[teamId] = Number(n.toFixed(2));
        }
      }
      if (Object.keys(cleanedTeams).length > 0) {
        matchOdds[matchId] = cleanedTeams;
      }
    }
  }

  return {
    mode,
    settlementMode,
    minOdds: Number(minOdds.toFixed(2)),
    maxOdds: Number(maxOdds.toFixed(2)),
    zeroBetOdds: Number(zeroBetOdds.toFixed(2)),
    houseMarginPct,
    liquidityAnchor,
    withdrawFeePct,
    stageOdds,
    matchOdds,
  };
}

function resolveAnchorOdds(type, targetId, teamId, cfg) {
  const override = type === 'stage'
    ? cfg.stageOdds[teamId]
    : cfg.matchOdds[targetId]?.[teamId];

  if (override !== undefined && override !== null && override >= 1.01) {
    return Number(override);
  }
  return clampNumber(cfg.zeroBetOdds, cfg.minOdds, cfg.maxOdds);
}

/**
 * Computes balanced dynamic odds for both 2-team Match markets and N-team Stage markets.
 */
export function calculatePoolWithConfig({ type, targetId, eligibleTeamIds = [], bets = [], oddsConfig }) {
  const cfg = normalizeOddsConfig(oddsConfig);
  const totalPool = bets.reduce((sum, b) => sum + Number(b.amount || 0), 0);

  const teamBets = {};
  const teamPercentages = {};
  const teamOdds = {};
  const openingOdds = {};

  if (!eligibleTeamIds || eligibleTeamIds.length === 0) {
    return {
      totalPool,
      teamBets,
      teamPercentages,
      teamOdds,
      openingOdds,
      betsCount: bets.length,
      houseMarginPct: cfg.houseMarginPct,
      adminProjectedProfit: { minProfit: 0, maxProfit: 0, marginAmount: 0 },
    };
  }

  let eligibleTotalPool = 0;
  eligibleTeamIds.forEach((id) => {
    const teamTotal = bets
      .filter((b) => b.team_id === id || b.teamId === id)
      .reduce((sum, b) => sum + Number(b.amount || 0), 0);
    teamBets[id] = teamTotal;
    eligibleTotalPool += teamTotal;
    openingOdds[id] = resolveAnchorOdds(type, targetId, id, cfg).toFixed(2);
  });

  eligibleTeamIds.forEach((id) => {
    const teamTotal = teamBets[id];
    teamPercentages[id] = eligibleTotalPool > 0
      ? ((teamTotal / eligibleTotalPool) * 100).toFixed(1)
      : (100 / eligibleTeamIds.length).toFixed(1);
  });

  const marginFactor = 1 - cfg.houseMarginPct / 100;

  if (cfg.mode === 'fixed' || eligibleTeamIds.length === 1) {
    eligibleTeamIds.forEach((id) => {
      teamOdds[id] = openingOdds[id];
    });
  } else {
    const invMap = {};
    let invSum = 0;
    eligibleTeamIds.forEach((id) => {
      const anchor = Number(openingOdds[id]);
      const inv = 1 / anchor;
      invMap[id] = inv;
      invSum += inv;
    });

    const totalVirtualLiquidity = eligibleTeamIds.length * cfg.liquidityAnchor;
    const anchorPoolFactor = invSum > 0 ? 1 / invSum : 1;
    const numerator = totalVirtualLiquidity * anchorPoolFactor + eligibleTotalPool * marginFactor;

    eligibleTeamIds.forEach((id) => {
      const weight = invSum > 0 ? invMap[id] / invSum : 1 / eligibleTeamIds.length;
      const virtualStake = weight * totalVirtualLiquidity;
      const realStake = teamBets[id];
      const anchor = Number(openingOdds[id]);

      const rawOdds = numerator / (virtualStake + realStake);
      const effectiveMin = Math.min(cfg.minOdds, anchor);
      const effectiveMax = Math.max(cfg.maxOdds, anchor);
      teamOdds[id] = clampNumber(rawOdds, effectiveMin, effectiveMax).toFixed(2);
    });
  }

  const profits = eligibleTeamIds.map((id) => {
    const teamTotal = teamBets[id];
    if (cfg.settlementMode === 'odds') {
      const liability = bets
        .filter((b) => (b.team_id === id || b.teamId === id) && (b.status === undefined || b.status === 'active'))
        .reduce((sum, b) => sum + Number(b.amount || 0) * Number(b.odds || teamOdds[id]), 0);
      return Math.round(totalPool - liability);
    }
    const payout = teamTotal > 0 ? Math.max(teamTotal, totalPool * marginFactor) : 0;
    return Math.round(totalPool - payout);
  });

  const adminProjectedProfit = {
    minProfit: profits.length > 0 ? Math.min(...profits) : 0,
    maxProfit: profits.length > 0 ? Math.max(...profits) : 0,
    marginAmount: Math.round(totalPool * (cfg.houseMarginPct / 100)),
  };

  return {
    totalPool,
    teamBets,
    teamPercentages,
    teamOdds,
    openingOdds,
    betsCount: bets.length,
    houseMarginPct: cfg.houseMarginPct,
    adminProjectedProfit,
  };
}

/**
 * Simulates the live ratio impact of placing a bet of `amount` on `teamId`.
 */
export function simulateBetImpact({
  type,
  targetId,
  eligibleTeamIds = [],
  bets = [],
  oddsConfig,
  teamId,
  amount,
}) {
  const cfg = normalizeOddsConfig(oddsConfig);
  const before = calculatePoolWithConfig({ type, targetId, eligibleTeamIds, bets, oddsConfig: cfg });
  const numericAmount = Number(amount);

  if (!teamId || !Number.isFinite(numericAmount) || numericAmount <= 0 || !eligibleTeamIds.includes(teamId)) {
    const fallbackOdds = Number(before.teamOdds[teamId] || cfg.zeroBetOdds);
    return {
      before,
      after: before,
      beforeOdds: fallbackOdds,
      afterOdds: fallbackOdds,
      executionOdds: fallbackOdds,
      opposingMovements: [],
    };
  }

  const simulatedBet = {
    type,
    target_id: targetId,
    targetId,
    stage: targetId,
    team_id: teamId,
    teamId,
    amount: numericAmount,
    status: 'active',
  };

  const after = calculatePoolWithConfig({
    type,
    targetId,
    eligibleTeamIds,
    bets: [...bets, simulatedBet],
    oddsConfig: cfg,
  });

  const beforeOdds = Number(before.teamOdds[teamId] || cfg.zeroBetOdds);
  const afterOdds = Number(after.teamOdds[teamId] || beforeOdds);
  const executionOdds = cfg.mode === 'fixed' ? beforeOdds : afterOdds;

  const opposingMovements = eligibleTeamIds
    .filter((id) => id !== teamId)
    .map((id) => {
      const bOdds = Number(before.teamOdds[id] || cfg.zeroBetOdds);
      const aOdds = Number(after.teamOdds[id] || bOdds);
      return {
        teamId: id,
        beforeOdds: bOdds,
        afterOdds: aOdds,
        delta: Number((aOdds - bOdds).toFixed(2)),
      };
    });

  return {
    before,
    after,
    beforeOdds,
    afterOdds,
    executionOdds,
    opposingMovements,
  };
}

/**
 * Settles a list of market bets according to oddsConfig (respecting houseMarginPct & zero-winner-loss protection).
 */
export function settleMarketBets({ bets = [], winnerId, isTie = false, oddsConfig }) {
  const cfg = normalizeOddsConfig(oddsConfig);
  const activeBets = bets.filter((b) => b.status === 'active');
  const totalPool = activeBets.reduce((sum, b) => sum + Number(b.amount || 0), 0);
  const winningPool = isTie
    ? 0
    : activeBets
      .filter((b) => b.team_id === winnerId || b.teamId === winnerId)
      .reduce((sum, b) => sum + Number(b.amount || 0), 0);

  const marginFactor = 1 - cfg.houseMarginPct / 100;
  const distributablePool = winningPool > 0
    ? Math.max(winningPool, totalPool * marginFactor)
    : 0;

  return bets.map((bet) => {
    if (bet.status !== 'active') return bet;
    const stake = Number(bet.amount || 0);
    if (isTie) {
      return { ...bet, status: 'refunded', payout: stake };
    }
    const betTeamId = bet.team_id || bet.teamId;
    if (betTeamId === winnerId) {
      if (cfg.settlementMode === 'odds') {
        return { ...bet, status: 'won', payout: Math.round(stake * Number(bet.odds || 1)) };
      }
      const payoutShare = winningPool > 0
        ? (stake / winningPool) * distributablePool
        : stake * Number(bet.odds || 1);
      return { ...bet, status: 'won', payout: Math.round(payoutShare) };
    }
    return { ...bet, status: 'lost', payout: 0 };
  });
}
