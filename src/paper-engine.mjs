/** Polylolz paper simulation — no wallets, no orders, no predicted fills. */
export const INITIAL_EUR = 800;
export const DURATION_DAYS = 14;
export const MAX_POSITION_EUR = 40;
export const MAX_EXPOSURE_EUR = 160;
export const MIN_SCENARIO_EDGE = 0.05;
export const MAX_PAPER_POSITIONS = 100;
export const MAX_PAPER_DECISIONS = 300;
const DAY_MS = 86_400_000;
const validTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const validUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
};
const money = (n) => Math.round((n + Number.EPSILON) * 1e8) / 1e8;
// Rates are observations of a market, never category defaults. Provider precision is five decimals.
export const marketFee = (shares, price, rate, exponent = 1) =>
  Math.round((shares * rate * (price * (1 - price)) ** exponent + Number.EPSILON) * 1e5) / 1e5;
export function verifiedFee({
  feeRate,
  feeSource,
  feeSchedule,
  feesEnabled,
  feeReceivedAt,
  now,
  requireVerifiedFees = false,
}) {
  if (!validUrl(feeSource)) return null;
  if (feeSchedule !== undefined || feesEnabled !== undefined || requireVerifiedFees) {
    if (
      !validTime(feeReceivedAt) ||
      !validTime(now) ||
      Date.parse(feeReceivedAt) > Date.parse(now) ||
      Date.parse(now) - Date.parse(feeReceivedAt) > 3_600_000
    )
      return null;
    if (feesEnabled === false)
      return { rate: 0, exponent: 1, source: feeSource, receivedAt: feeReceivedAt };
    if (
      ![feeSchedule?.rate, feeSchedule?.exponent].every(
        (x) => typeof x === 'number' || (typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x)),
      )
    )
      return null;
    const rate = Number(feeSchedule.rate),
      exponent = Number(feeSchedule.exponent);
    if (
      feesEnabled !== true ||
      feeSchedule?.takerOnly !== true ||
      !finite(rate) ||
      rate < 0 ||
      rate > 0.1 ||
      !finite(exponent) ||
      exponent <= 0 ||
      exponent > 4
    )
      return null;
    return { rate, exponent, source: feeSource, receivedAt: feeReceivedAt };
  }
  // Compatibility for the separately reviewed general paper trial. Weather always requires observed fees.
  return finite(feeRate) && feeRate >= 0 && feeRate <= 0.1
    ? { rate: feeRate, exponent: 1, source: feeSource, receivedAt: null }
    : null;
}

export function createTrial({
  startedAt,
  usdPerEur,
  fxSource,
  fxObservedAt,
  durationDays = DURATION_DAYS,
  endsAt,
}) {
  if (
    !validTime(startedAt) ||
    !finite(usdPerEur) ||
    usdPerEur <= 0 ||
    !validUrl(fxSource) ||
    !validTime(fxObservedAt) ||
    Date.parse(fxObservedAt) > Date.parse(startedAt) ||
    Date.parse(startedAt) - Date.parse(fxObservedAt) > DAY_MS * 4
  ) {
    throw new Error('FX initial : taux USD/EUR, source HTTPS et observation datée obligatoires.');
  }
  if (
    !Number.isInteger(durationDays) ||
    durationDays < 1 ||
    durationDays > 31 ||
    (endsAt !== undefined && (!validTime(endsAt) || Date.parse(endsAt) <= Date.parse(startedAt)))
  )
    throw new Error('Invalid trial window.');
  return {
    startedAt,
    endsAt: endsAt || new Date(Date.parse(startedAt) + durationDays * DAY_MS).toISOString(),
    startingEur: INITIAL_EUR,
    usdPerEur,
    fxSource,
    fxObservedAt,
    initialUsd: money(INITIAL_EUR * usdPerEur),
    cashUsd: money(INITIAL_EUR * usdPerEur),
    positions: [],
    decisions: [],
    settlements: [],
  };
}

export function assessBuy({
  trial,
  signal,
  book,
  feeRate,
  feeSource,
  feeSchedule,
  feesEnabled,
  feeReceivedAt,
  requireVerifiedFees = false,
  maxPrice = 1,
  now,
}) {
  const reject = (reason, detail = {}) => ({ status: 'rejected', reason, ...detail });
  if (
    !trial ||
    !validTime(now) ||
    Date.parse(now) < Date.parse(trial.startedAt) ||
    Date.parse(now) >= Date.parse(trial.endsAt)
  )
    return reject('outside_14_day_window');
  if (
    !signal ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(signal.id || '') ||
    !/^\d{1,40}$/.test(signal.marketId || '') ||
    !/^\d{1,100}$/.test(signal.tokenId || '')
  )
    return reject('invalid_market_or_signal_id');
  if (trial.decisions.some((x) => x.signalId === signal.id)) return reject('duplicate_signal');
  if (
    trial.positions.length >= MAX_PAPER_POSITIONS ||
    trial.decisions.length >= MAX_PAPER_DECISIONS
  )
    return reject('paper_storage_limit');
  if (
    !validUrl(signal.ruleUrl) ||
    !validUrl(signal.catalystUrl) ||
    !validTime(signal.catalystPublishedAt) ||
    !validTime(signal.detectedAt) ||
    typeof signal.ruleExcerpt !== 'string' ||
    signal.ruleExcerpt.trim().length < 12 ||
    !finite(signal.scenarioPayout) ||
    signal.scenarioPayout <= 0 ||
    signal.scenarioPayout > 1 ||
    !['source_verified', 'human_reviewed'].includes(signal.verification)
  )
    return reject('evidence_or_review_missing');
  if (
    Date.parse(signal.catalystPublishedAt) > Date.parse(signal.detectedAt) ||
    Date.parse(signal.detectedAt) > Date.parse(now)
  )
    return reject('future_information');
  const fee = verifiedFee({
    feeRate,
    feeSource,
    feeSchedule,
    feesEnabled,
    feeReceivedAt,
    now,
    requireVerifiedFees,
  });
  if (!fee) return reject('fee_not_verified');
  if (!finite(maxPrice) || maxPrice <= 0 || maxPrice > 1) return reject('invalid_price_cap');
  if (
    !book ||
    String(book.asset_id) !== signal.tokenId ||
    !validTime(book.receivedAt) ||
    !validTime(book.timestampIso)
  )
    return reject('missing_orderbook');
  const captured = Date.parse(book.receivedAt),
    exchangeTime = Date.parse(book.timestampIso),
    decision = Date.parse(now);
  if (
    captured < Date.parse(signal.detectedAt) ||
    captured > decision ||
    decision - captured > 15_000 ||
    exchangeTime > captured ||
    captured - exchangeTime > 20_000
  )
    return reject('stale_or_pre_signal_orderbook');
  if (
    !Array.isArray(book.asks) ||
    !Array.isArray(book.bids) ||
    book.asks.length > 1000 ||
    book.bids.length > 1000
  )
    return reject('invalid_orderbook');
  if (trial.positions.some((x) => x.marketId === signal.marketId && x.status === 'open'))
    return reject('already_exposed_to_market');
  const openStake = trial.positions
    .filter((x) => x.status === 'open')
    .reduce((s, x) => s + x.totalPaidUsd, 0);
  const capUsd = Math.min(
    trial.cashUsd,
    MAX_POSITION_EUR * trial.usdPerEur,
    MAX_EXPOSURE_EUR * trial.usdPerEur - openStake,
  );
  if (capUsd < 1) return reject('bankroll_or_exposure_cap');
  const unitCost = (price) => price + fee.rate * (price * (1 - price)) ** fee.exponent;
  const maxUnitCost = signal.scenarioPayout / (1 + MIN_SCENARIO_EDGE);
  const asks = book.asks
    .map((x) => ({ price: Number(x.price), size: Number(x.size) }))
    .filter((x) => finite(x.price) && x.price > 0 && x.price < 1 && finite(x.size) && x.size > 0)
    .sort((a, b) => a.price - b.price);
  if (!asks.length) return reject('no_asks');
  let shares = 0,
    grossUsd = 0,
    feesUsd = 0;
  const fills = [];
  for (const level of asks) {
    if (level.price > maxPrice || unitCost(level.price) > maxUnitCost) break;
    const availableUsd = capUsd - grossUsd - feesUsd;
    if (availableUsd <= 0.000001) break;
    let quantity = Math.min(level.size, availableUsd / unitCost(level.price));
    let levelFee = marketFee(quantity, level.price, fee.rate, fee.exponent);
    if (quantity * level.price + levelFee > availableUsd) {
      quantity = Math.max(0, (availableUsd - levelFee) / level.price);
      levelFee = marketFee(quantity, level.price, fee.rate, fee.exponent);
    }
    if (quantity <= 0) continue;
    shares += quantity;
    grossUsd += quantity * level.price;
    feesUsd += levelFee;
    fills.push({ price: level.price, shares: quantity, feeUsd: levelFee });
  }
  const minOrderSize = Number(book.minimumOrderNotional ?? book.min_order_size);
  const minOrderUnit =
    book.minimumOrderNotional !== undefined
      ? 'usd'
      : book.minOrderUnit || (requireVerifiedFees ? null : 'shares');
  if (!finite(minOrderSize) || minOrderSize <= 0 || !['usd', 'shares'].includes(minOrderUnit))
    return reject('minimum_order_size_not_verified');
  if ((minOrderUnit === 'usd' ? grossUsd : shares) < minOrderSize || grossUsd < 1)
    return reject('insufficient_executable_depth');
  const feeUsd = money(feesUsd),
    totalPaidUsd = money(grossUsd + feeUsd);
  const scenarioProceedsUsd = shares * signal.scenarioPayout;
  const scenarioProfitUsd = scenarioProceedsUsd - totalPaidUsd;
  return {
    status: 'paper_fill_estimate',
    signalId: signal.id,
    marketId: signal.marketId,
    tokenId: signal.tokenId,
    at: now,
    sourceReceivedAt: book.receivedAt,
    exchangeTimestamp: book.timestampIso,
    shares: money(shares),
    avgAsk: money(grossUsd / shares),
    grossUsd: money(grossUsd),
    feeUsd: money(feeUsd),
    totalPaidUsd: money(totalPaidUsd),
    feeRate: fee.rate,
    feeExponent: fee.exponent,
    feeSource: fee.source,
    feeReceivedAt: fee.receivedAt,
    fills,
    maxPrice,
    scenarioPayout: signal.scenarioPayout,
    scenarioProfitUsd: money(scenarioProfitUsd),
    scenarioEdgePct: money(scenarioProfitUsd / totalPaidUsd),
    scenarioMeaning: 'conditional_payout_not_expected_return',
    caveat:
      'Estimation de prise immédiate sur carnet observé, jamais une preuve de remplissage réel.',
  };
}

export function applyDecision(trial, signal, assessment) {
  const next = structuredClone(trial);
  if (next.decisions.some((x) => x.signalId === signal.id))
    throw new Error('Signal déjà enregistré.');
  if (next.decisions.length >= MAX_PAPER_DECISIONS)
    throw new Error('Paper decision storage limit.');
  next.decisions.push({
    signalId: signal.id,
    marketId: signal.marketId,
    detectedAt: signal.detectedAt,
    assessedAt: assessment.at || null,
    status: assessment.status,
    reason: assessment.reason || null,
    ruleUrl: signal.ruleUrl,
    catalystUrl: signal.catalystUrl,
    catalystPublishedAt: signal.catalystPublishedAt,
    ruleExcerpt: signal.ruleExcerpt,
    verification: signal.verification,
    scenarioPayout: signal.scenarioPayout,
    bookReceivedAt: assessment.sourceReceivedAt || null,
  });
  if (assessment.status === 'paper_fill_estimate') {
    const exposure = next.positions
      .filter((p) => p.status === 'open')
      .reduce((s, p) => s + p.totalPaidUsd, 0);
    if (
      next.positions.length >= MAX_PAPER_POSITIONS ||
      !finite(assessment.totalPaidUsd) ||
      assessment.totalPaidUsd <= 0 ||
      assessment.totalPaidUsd > next.cashUsd + 0.000001 ||
      assessment.totalPaidUsd > MAX_POSITION_EUR * next.usdPerEur + 0.000001 ||
      exposure + assessment.totalPaidUsd > MAX_EXPOSURE_EUR * next.usdPerEur + 0.000001 ||
      assessment.signalId !== signal.id ||
      assessment.tokenId !== signal.tokenId
    )
      throw new Error('Solde ou exposition invalide.');
    next.cashUsd = money(next.cashUsd - assessment.totalPaidUsd);
    next.positions.push({ ...assessment, status: 'open' });
  }
  return next;
}

export function assessSell({
  trial,
  signalId,
  book,
  feeRate,
  feeSource,
  feeSchedule,
  feesEnabled,
  feeReceivedAt,
  requireVerifiedFees = false,
  now,
}) {
  const reject = (reason) => ({ status: 'rejected', reason });
  const position = trial?.positions.find((x) => x.signalId === signalId && x.status === 'open');
  if (!position) return reject('no_open_position');
  const fee = verifiedFee({
    feeRate,
    feeSource,
    feeSchedule,
    feesEnabled,
    feeReceivedAt,
    now,
    requireVerifiedFees,
  });
  if (!fee) return reject('fee_not_verified');
  if (
    !book ||
    String(book.asset_id) !== position.tokenId ||
    !validTime(book.receivedAt) ||
    !validTime(book.timestampIso) ||
    !validTime(now)
  )
    return reject('missing_orderbook');
  const captured = Date.parse(book.receivedAt),
    stamp = Date.parse(book.timestampIso),
    decision = Date.parse(now);
  if (
    captured < Date.parse(position.at) ||
    captured > decision ||
    decision - captured > 15_000 ||
    stamp > captured ||
    captured - stamp > 20_000
  )
    return reject('stale_exit_book');
  if (!Array.isArray(book.bids) || book.bids.length > 1000) return reject('invalid_orderbook');
  const bids = book.bids
    .map((x) => ({ price: Number(x.price), size: Number(x.size) }))
    .filter((x) => finite(x.price) && x.price > 0 && x.price < 1 && finite(x.size) && x.size > 0)
    .sort((a, b) => b.price - a.price);
  let left = position.shares,
    grossUsd = 0,
    feesUsd = 0;
  for (const level of bids) {
    const q = Math.min(level.size, left);
    grossUsd += q * level.price;
    feesUsd += marketFee(q, level.price, fee.rate, fee.exponent);
    left -= q;
    if (left < 0.000001) break;
  }
  if (left > 0.000001) return reject('insufficient_exit_depth');
  const feeUsd = money(feesUsd),
    proceedsUsd = money(grossUsd - feeUsd);
  return {
    status: 'paper_exit_estimate',
    signalId,
    at: now,
    sourceReceivedAt: book.receivedAt,
    exchangeTimestamp: book.timestampIso,
    grossUsd: money(grossUsd),
    feeUsd,
    feeRate: fee.rate,
    feeExponent: fee.exponent,
    feeSource: fee.source,
    feeReceivedAt: fee.receivedAt,
    proceedsUsd,
    realizedPnlUsd: money(proceedsUsd - position.totalPaidUsd),
    caveat: 'Sortie estimée sur carnet disponible, non observée comme ordre réellement exécuté.',
  };
}

export function applySell(trial, assessment) {
  if (assessment?.status !== 'paper_exit_estimate')
    throw new Error('Aucune sortie simulée valide.');
  const next = structuredClone(trial),
    position = next.positions.find(
      (x) => x.signalId === assessment.signalId && x.status === 'open',
    );
  if (!position || !finite(assessment.proceedsUsd) || assessment.proceedsUsd < 0)
    throw new Error('Sortie ou position invalide.');
  position.status = 'sold';
  position.exit = assessment;
  position.proceedsUsd = assessment.proceedsUsd;
  position.realizedPnlUsd = assessment.realizedPnlUsd;
  next.cashUsd = money(next.cashUsd + assessment.proceedsUsd);
  return next;
}

export function settlePaperPosition(trial, { signalId, payout, resolvedAt, proofUrl }) {
  if (!finite(payout) || payout < 0 || payout > 1 || !validTime(resolvedAt) || !validUrl(proofUrl))
    throw new Error('Règlement documenté obligatoire.');
  const next = structuredClone(trial),
    position = next.positions.find((x) => x.signalId === signalId);
  if (!position || position.status !== 'open' || Date.parse(resolvedAt) < Date.parse(position.at))
    throw new Error('Position ouverte ou chronologie introuvable.');
  const proceedsUsd = money(position.shares * payout),
    pnlUsd = money(proceedsUsd - position.totalPaidUsd);
  position.status = 'settled';
  position.payout = payout;
  position.resolvedAt = resolvedAt;
  position.proofUrl = proofUrl;
  position.proceedsUsd = proceedsUsd;
  position.realizedPnlUsd = pnlUsd;
  next.cashUsd = money(next.cashUsd + proceedsUsd);
  next.settlements.push({ signalId, payout, resolvedAt, proofUrl, proceedsUsd, pnlUsd });
  return next;
}

export function trialReport(trial) {
  const open = trial.positions.filter((x) => x.status === 'open');
  const settled = trial.positions.filter((x) => ['settled', 'sold'].includes(x.status));
  const realizedPnlUsd = money(settled.reduce((a, x) => a + x.realizedPnlUsd, 0));
  const investedUsd = money(open.reduce((a, x) => a + x.totalPaidUsd, 0));
  const rejected = trial.decisions.filter((x) => x.status === 'rejected').length;
  return {
    trialStartedAt: trial.startedAt,
    trialEndsAt: trial.endsAt,
    initialEur: INITIAL_EUR,
    initialUsd: trial.initialUsd,
    fxUsdPerEur: trial.usdPerEur,
    cashUsd: trial.cashUsd,
    detectedSignals: trial.decisions.length,
    paperFills: trial.positions.length,
    rejected,
    openPositions: open.length,
    investedUsd,
    settledPositions: settled.filter((x) => x.status === 'settled').length,
    exitedPositions: settled.filter((x) => x.status === 'sold').length,
    realizedPnlUsd,
    realizedRoiPctOfInitial: money((100 * realizedPnlUsd) / trial.initialUsd),
    totalPnl: null,
    totalPnlReason: open.length
      ? 'Positions ouvertes : valorisation à prix de sortie et FX final non vérifiés.'
      : 'FX final non vérifié.',
    executionCaveat:
      'Aucune exécution réelle observée : carnet pris comme estimation d’un ordre taker.',
  };
}
