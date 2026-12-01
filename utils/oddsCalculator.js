export const MIN_BID_AMOUNT = 20;
export const MAX_BID_AMOUNT = 1000;
export const DEFAULT_BID_LIMIT = 10000;
export const MIN_BID_LIMIT = MIN_BID_AMOUNT;
export const MAX_BID_LIMIT = 10000000;

export const DEFAULT_ODDS_CONFIG = {
  mode: 'dynamic', // 'dynamic' | 'fixed'
  settlementMode: 'odds', // 'odds' | 'pool'
  minOdds: 1.15,
  maxOdds: 5.0,
  zeroBetOdds: 1.8, // Default opening odds for Match markets (₹)
  stageZeroBetOdds: 1.9, // Default opening odds for Team / Stage Winner markets (₹)
  houseMarginPct: 5, // Admin book margin % retained from pool (0 - 40%)
  liquidityAnchor: 500, // Virtual depth per team (₹) controlling gradual ratio shift
  withdrawFeePct: 10, // Platform fee % applied on withdraw (0-50)
  teamBidLimit: DEFAULT_BID_LIMIT, // Default max total bid per team in Stage Winner markets (₹)
  matchBidLimit: DEFAULT_BID_LIMIT, // Default max total bid per team in Match markets (₹)
  allowPayLater: true, // Allow players to bid first and add pending UPI wallet funds before betting closes
  maxCreditPerPlayer: DEFAULT_BID_LIMIT, // Max unpaid active bet credit allowed per player (₹)
  stageOdds: {}, // { [teamId]: number }
  matchOdds: {}, // { [matchId]: { [teamId]: number } }
  stageBidLimits: {}, // { [teamId]: number }
  matchBidLimits: {}, // { [matchId]: { [teamId]: number } }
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
  const settlementMode = ['pool', 'odds'].includes(src.settlementMode)
    ? src.settlementMode
    : DEFAULT_ODDS_CONFIG.settlementMode;

  const minRaw = toPositiveNumber(src.minOdds);
  const minOdds = minRaw !== null ? Math.max(0.01, minRaw) : DEFAULT_ODDS_CONFIG.minOdds;

  const maxRaw = toPositiveNumber(src.maxOdds);
  const maxOdds = maxRaw !== null ? Math.max(minOdds, maxRaw) : Math.max(minOdds, DEFAULT_ODDS_CONFIG.maxOdds);

  const zeroRaw = toPositiveNumber(src.zeroBetOdds);
  const zeroBetOdds = zeroRaw !== null
    ? clampNumber(zeroRaw, minOdds, maxOdds)
    : clampNumber(DEFAULT_ODDS_CONFIG.zeroBetOdds, minOdds, maxOdds);

  const stageZeroRaw = toPositiveNumber(src.stageZeroBetOdds);
  const stageZeroBetOdds = stageZeroRaw !== null
    ? clampNumber(stageZeroRaw, minOdds, maxOdds)
    : clampNumber(DEFAULT_ODDS_CONFIG.stageZeroBetOdds, minOdds, maxOdds);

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

  const teamBidLimit = parseBoundedNumber(
    src.teamBidLimit,
    DEFAULT_ODDS_CONFIG.teamBidLimit,
    MIN_BID_LIMIT,
    MAX_BID_LIMIT,
    0
  );

  const matchBidLimit = parseBoundedNumber(
    src.matchBidLimit,
    DEFAULT_ODDS_CONFIG.matchBidLimit,
    MIN_BID_LIMIT,
    MAX_BID_LIMIT,
    0
  );

  const allowPayLater = src.allowPayLater === undefined ? DEFAULT_ODDS_CONFIG.allowPayLater : Boolean(src.allowPayLater);

  const maxCreditPerPlayer = parseBoundedNumber(
    src.maxCreditPerPlayer,
    DEFAULT_ODDS_CONFIG.maxCreditPerPlayer,
    MIN_BID_LIMIT,
    MAX_BID_LIMIT,
    0
  );

  const cleanTeamBidMap = (mapObj) => {
    const cleaned = {};
    if (!mapObj || typeof mapObj !== 'object') return cleaned;
    for (const [teamId, val] of Object.entries(mapObj)) {
      const n = toPositiveNumber(val);
      if (n !== null) {
        cleaned[teamId] = Math.round(clampNumber(n, MIN_BID_LIMIT, MAX_BID_LIMIT));
      }
    }
    return cleaned;
  };

  const stageBidLimits = cleanTeamBidMap(src.stageBidLimits);
  const matchBidLimits = {};
  if (src.matchBidLimits && typeof src.matchBidLimits === 'object') {
    for (const [matchId, teamMap] of Object.entries(src.matchBidLimits)) {
      const cleanedTeams = cleanTeamBidMap(teamMap);
      if (Object.keys(cleanedTeams).length > 0) {
        matchBidLimits[matchId] = cleanedTeams;
      }
    }
  }

  const stageOdds = {};
  if (src.stageOdds && typeof src.stageOdds === 'object') {
    for (const [teamId, val] of Object.entries(src.stageOdds)) {
      const n = toPositiveNumber(val);
      if (n !== null && n >= 0.01) {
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
        if (n !== null && n >= 0.01) {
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
    stageZeroBetOdds: Number(stageZeroBetOdds.toFixed(2)),
    houseMarginPct,
    liquidityAnchor,
    withdrawFeePct,
    teamBidLimit,
    matchBidLimit,
    allowPayLater,
    maxCreditPerPlayer,
    stageOdds,
    matchOdds,
    stageBidLimits,
    matchBidLimits,
  };
}

/**
 * Computes paid/unpaid breakdown for any bet row (supports legacy rows without paid_amount).
 */
export function getBetPaymentInfo(bet) {
  const amount = Number(bet?.amount || 0);
  const rawPaid = bet?.paid_amount ?? bet?.paidAmount;
  const paidAmount = rawPaid === undefined || rawPaid === null
    ? amount
    : Number(Math.min(amount, Math.max(0, Number(rawPaid) || 0)).toFixed(2));
  const unpaidAmount = Number(Math.max(0, amount - paidAmount).toFixed(2));
  const isPaid = unpaidAmount <= 0.009;
  const paymentStatus = bet?.status === 'revoked'
    ? 'revoked'
    : isPaid
      ? 'paid'
      : paidAmount > 0
        ? 'partial'
        : 'unpaid';

  return {
    amount,
    paidAmount,
    unpaidAmount,
    isPaid,
    paymentStatus,
  };
}

/**
 * Resolves the effective max total bid cap (₹) for a specific team in a stage or match market.
 */
export function resolveTeamBidLimit(type, targetId, teamId, oddsConfig) {
  const cfg = normalizeOddsConfig(oddsConfig);
  if (type === 'stage') {
    const override = cfg.stageBidLimits[teamId];
    return override !== undefined ? override : cfg.teamBidLimit;
  }
  const override = cfg.matchBidLimits[targetId]?.[teamId];
  return override !== undefined ? override : cfg.matchBidLimit;
}

/**
 * Computes active pool utilization and remaining capacity against a team's bid limit.
 */
export function getTeamBidCapStatus({ type, targetId, teamId, bets = [], oddsConfig, minBet = MIN_BID_AMOUNT }) {
  const cap = resolveTeamBidLimit(type, targetId, teamId, oddsConfig);
  const used = Number(
    bets
      .filter((b) => (b.team_id === teamId || b.teamId === teamId) && (b.status === undefined || b.status === 'active'))
      .reduce((sum, b) => sum + Number(b.amount || 0), 0)
      .toFixed(2)
  );
  const remaining = Number(Math.max(0, cap - used).toFixed(2));
  const isCapReached = used >= cap;
  const isFull = remaining < minBet;
  const utilizationPct = cap > 0 ? Math.min(100, Number(((used / cap) * 100).toFixed(1))) : 100;

  return {
    cap,
    used,
    remaining,
    isCapReached,
    isFull,
    utilizationPct,
  };
}

function resolveAnchorOdds(type, targetId, teamId, cfg) {
  const override = type === 'stage'
    ? cfg.stageOdds[teamId]
    : cfg.matchOdds[targetId]?.[teamId];

  if (override !== undefined && override !== null && override > 0) {
    return Number(override);
  }
  const marketDefault = type === 'stage' ? cfg.stageZeroBetOdds : cfg.zeroBetOdds;
  return clampNumber(marketDefault, cfg.minOdds, cfg.maxOdds);
}

/**
 * Computes balanced dynamic odds for both 2-team Match markets and N-team Stage markets.
 */
export function calculatePoolWithConfig({ type, targetId, eligibleTeamIds = [], bets = [], oddsConfig }) {
  const cfg = normalizeOddsConfig(oddsConfig);
  const validBets = bets.filter((b) => b.status !== 'revoked');
  const totalPool = validBets.reduce((sum, b) => sum + Number(b.amount || 0), 0);
  const defaultBidLimit = type === 'stage' ? cfg.teamBidLimit : cfg.matchBidLimit;

  const teamBets = {};
  const teamActiveBets = {};
  const teamPercentages = {};
  const teamOdds = {};
  const openingOdds = {};
  const teamCaps = {};
  const teamRemainingCaps = {};
  const teamFullMap = {};
  const teamCapUtilization = {};

  if (!eligibleTeamIds || eligibleTeamIds.length === 0) {
    return {
      totalPool,
      teamBets,
      teamActiveBets,
      teamPercentages,
      teamOdds,
      openingOdds,
      teamCaps,
      teamRemainingCaps,
      teamFullMap,
      teamCapUtilization,
      defaultBidLimit,
      allTeamsFull: false,
      betsCount: validBets.length,
      houseMarginPct: cfg.houseMarginPct,
      adminProjectedProfit: { minProfit: 0, maxProfit: 0, marginAmount: 0 },
    };
  }

  let eligibleTotalPool = 0;
  eligibleTeamIds.forEach((id) => {
    const teamTotal = validBets
      .filter((b) => b.team_id === id || b.teamId === id)
      .reduce((sum, b) => sum + Number(b.amount || 0), 0);
    teamBets[id] = teamTotal;
    eligibleTotalPool += teamTotal;
    openingOdds[id] = resolveAnchorOdds(type, targetId, id, cfg).toFixed(2);

    const capStatus = getTeamBidCapStatus({ type, targetId, teamId: id, bets: validBets, oddsConfig: cfg });
    teamCaps[id] = capStatus.cap;
    teamActiveBets[id] = capStatus.used;
    teamRemainingCaps[id] = capStatus.remaining;
    teamFullMap[id] = capStatus.isFull;
    teamCapUtilization[id] = capStatus.utilizationPct;
  });

  const allTeamsFull = eligibleTeamIds.every((id) => teamFullMap[id]);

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
      const liability = validBets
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
    teamActiveBets,
    teamPercentages,
    teamOdds,
    openingOdds,
    teamCaps,
    teamRemainingCaps,
    teamFullMap,
    teamCapUtilization,
    defaultBidLimit,
    allTeamsFull,
    betsCount: validBets.length,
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
  const marketDefaultOdds = type === 'stage' ? cfg.stageZeroBetOdds : cfg.zeroBetOdds;
  const before = calculatePoolWithConfig({ type, targetId, eligibleTeamIds, bets, oddsConfig: cfg });
  const numericAmount = Number(amount);

  if (!teamId || !Number.isFinite(numericAmount) || numericAmount <= 0 || !eligibleTeamIds.includes(teamId)) {
    const fallbackOdds = Number(before.teamOdds[teamId] || marketDefaultOdds);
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

  const beforeOdds = Number(before.teamOdds[teamId] || marketDefaultOdds);
  const afterOdds = Number(after.teamOdds[teamId] || beforeOdds);
  // Lock at the currently displayed multiplier (e.g. 1.80x match / 1.90x team);
  // future bettors see the shifted post-bet pool odds when dynamic mode is active.
  const executionOdds = beforeOdds;

  const opposingMovements = eligibleTeamIds
    .filter((id) => id !== teamId)
    .map((id) => {
      const bOdds = Number(before.teamOdds[id] || marketDefaultOdds);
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
 * Checks whether a market has genuine opposing liquidity:
 * at least 2 distinct players betting on at least 2 different teams.
 */
export function hasOpposingPlayerLiquidity(activeBets = [], requireTwoSidedTeams = []) {
  if (!Array.isArray(activeBets) || activeBets.length < 2) return false;
  const enforceTeamSet = Array.isArray(requireTwoSidedTeams) && requireTwoSidedTeams.length === 2
    ? new Set(requireTwoSidedTeams)
    : null;

  for (let i = 0; i < activeBets.length; i += 1) {
    const a = activeBets[i];
    const teamA = a.teamId || a.team_id;
    const userA = a.userId || a.user_id || a.userName || a.user_name;
    if (!teamA || !userA) continue;
    if (enforceTeamSet && !enforceTeamSet.has(teamA)) continue;

    for (let j = i + 1; j < activeBets.length; j += 1) {
      const b = activeBets[j];
      const teamB = b.teamId || b.team_id;
      const userB = b.userId || b.user_id || b.userName || b.user_name;
      if (!teamB || !userB) continue;
      if (enforceTeamSet && !enforceTeamSet.has(teamB)) continue;

      if (teamA !== teamB && userA !== userB) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns a user's existing active stage (team) bet for the given stage, if any.
 * Players may place only ONE active team bet per stage.
 */
export function getUserActiveStageBet(bets = [], userOrId, stage) {
  if (!Array.isArray(bets) || !userOrId || !stage) return null;
  const userId = typeof userOrId === 'object' ? (userOrId.id || userOrId.userId) : userOrId;
  const userName = typeof userOrId === 'object' ? (userOrId.name || userOrId.userName) : null;
  if (!userId && !userName) return null;

  return (
    bets.find((b) => {
      if (!b || b.type !== 'stage' || b.status !== 'active') return false;
      const bTarget = b.targetId || b.target_id || b.stage;
      if (bTarget !== stage && b.stage !== stage) return false;
      const bUserId = b.userId || b.user_id;
      const bUserName = b.userName || b.user_name;
      if (userId && bUserId) return bUserId === userId;
      return Boolean(userName && bUserName && bUserName === userName);
    }) || null
  );
}

/**
 * Computes withdrawal fee breakdown:
 * platform fee ONLY applies to money returned from winning payouts (`winningsBalance`),
 * NEVER to deposited principal or disqualified/refunded stakes.
 */
export function calculateWithdrawalBreakdown({
  grossAmount,
  winningsBalance = 0,
  withdrawFeePct = 10,
}) {
  const gross = Number(Number(grossAmount || 0).toFixed(2));
  const availableWinnings = Number(Math.max(0, Number(winningsBalance || 0)).toFixed(2));
  const feePct = Number(withdrawFeePct ?? 10);
  const feeableAmount = Number(Math.min(gross, availableWinnings).toFixed(2));
  const feeFreeAmount = Number(Math.max(0, gross - feeableAmount).toFixed(2));
  const feeAmount = Number(((feeableAmount * feePct) / 100).toFixed(2));
  const netAmount = Number((gross - feeAmount).toFixed(2));

  return {
    grossAmount: gross,
    feeableAmount,
    feeFreeAmount,
    feePct,
    feeAmount,
    netAmount,
  };
}

/**
 * Settles a list of market bets according to oddsConfig.
 * Enforces minimum 2 distinct players betting on different teams (`requireOpposingPlayers = true`):
 * otherwise active bids are disqualified (`status = 'disqualified'`) and stakes are returned with ₹0 profit.
 */
export function settleMarketBets({
  bets = [],
  winnerId,
  isTie = false,
  oddsConfig,
  requireTwoSidedTeams = [],
  requireOpposingPlayers = true,
}) {
  const cfg = normalizeOddsConfig(oddsConfig);
  const activeBets = bets.filter((b) => b.status === 'active');

  if (requireOpposingPlayers && activeBets.length > 0) {
    const qualified = hasOpposingPlayerLiquidity(activeBets, requireTwoSidedTeams);
    if (!qualified) {
      return bets.map((bet) => {
        if (bet.status !== 'active') return bet;
        return {
          ...bet,
          status: 'disqualified',
          payout: Number(Number(bet.amount || 0).toFixed(2)),
        };
      });
    }
  }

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
        return { ...bet, status: 'won', payout: Number((stake * Number(bet.odds || 1)).toFixed(2)) };
      }
      const payoutShare = winningPool > 0
        ? (stake / winningPool) * distributablePool
        : stake * Number(bet.odds || 1);
      return { ...bet, status: 'won', payout: Number(payoutShare.toFixed(2)) };
    }
    return { ...bet, status: 'lost', payout: 0 };
  });
}
