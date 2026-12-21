import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseMetarDay, parseWeatherBracket } from './weather-detector.mjs';
import {
  canonicalWeatherToken,
  cityDay,
  cityHour,
  maxCToBucket,
  selectPeakSignal,
  verifyWeatherRules,
  weatherSlug,
  WEEK_CITIES,
} from './weather-week-core.mjs';
import { assessBuy, verifiedFee, marketFee } from './paper-engine.mjs';

export const EDGE_PROTOCOL = Object.freeze({
  version: 'weather-edge-shadow-v1',
  strategies: [
    'peak-decline-v1',
    'observation-reaction',
    'forecast-distribution',
    'observation-and-forecast',
  ],
  maxMarkets: 30,
  maxDayReports: 160,
  maxArchiveDays: 180,
  maxInputBytes: 786432,
  maxEvents: 6720,
  maxFileBytes: 33554432,
  maxResultBytes: 49152,
  maxBookAgeMs: 15000,
  comparison:
    'separate portfolios; each result holds to documented resolution; peak-decline signal reference only',
  initialEur: 800,
  maxPositionEur: 40,
  maxExposureEur: 160,
  maxAsk: 0.35,
  minScenarioEdge: 0.05,
  empiricalMinDays: 20,
  minTrain: 30,
  minValidation: 15,
  sampleSplit:
    'First contiguous two thirds training; remaining dates strictly before decision for validation',
});
const hashedFiles = [
  'weather-edge-engine.mjs',
  'weather-edge-nowcast.mjs',
  'weather-week-core.mjs',
  'weather-detector.mjs',
  'weather-book-freshness.mjs',
  'paper-engine.mjs',
  '../public/ui-helpers.mjs',
];
const protocolDigest = createHash('sha256').update(JSON.stringify(EDGE_PROTOCOL));
for (const name of hashedFiles) {
  const source = readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  protocolDigest.update(name).update('\0').update(source).update('\0');
}
export const protocolHash = protocolDigest.digest('hex');
export const evidenceHash = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const stamp = (value) =>
  typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const hours = 3600000;
const finite = Number.isFinite;
const delta = (to, from) =>
  finite(stamp(to)) && finite(stamp(from)) ? stamp(to) - stamp(from) : null;
const sorted = (list) => list.toSorted((a, b) => a - b);
const med = (list) => {
  const s = sorted(list);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
};
const iso = (time) => new Date(time).toISOString();
const civilFormatters = new Map(
  WEEK_CITIES.map((c) => [
    c.zone,
    new Intl.DateTimeFormat('en-CA', {
      timeZone: c.zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
  ]),
);
function civilParts(epoch, zone) {
  const parts = Object.fromEntries(
    civilFormatters
      .get(zone)
      .formatToParts(epoch)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: parts.year + '-' + parts.month + '-' + parts.day,
    hour: Number(parts.hour) + Number(parts.minute) / 60,
  };
}

function officialWeatherSource(url, station) {
  try {
    const u = new URL(url);
    return (
      u.origin === 'https://aviationweather.gov' &&
      !u.username &&
      !u.password &&
      u.pathname === '/api/data/metar' &&
      u.searchParams.getAll('ids').length === 1 &&
      u.searchParams.get('ids').split(',').includes(station)
    );
  } catch {
    return false;
  }
}

export function decodeEdgeObservation(input) {
  const city = WEEK_CITIES.find((c) => c.key === input?.city);
  if (!city?.station || !officialWeatherSource(input.source, city.station))
    throw Error('unsupported_station_or_source');
  const seen = stamp(input.firstReceivedAt),
    observed = stamp(input.observedAt);
  if (
    !finite(seen) ||
    !finite(observed) ||
    observed > seen ||
    typeof input.raw !== 'string' ||
    input.raw.length > 2048
  )
    throw Error('invalid_observation');
  for (const t of [input.providerReceivedAt, input.publishedAt])
    if (t != null && (!finite(stamp(t)) || stamp(t) < observed || stamp(t) > seen))
      throw Error('invalid_source_clock');
  const day = cityDay(input.observedAt, city.zone);
  const parsed = parseMetarDay({
    raw: input.raw,
    station: city.station,
    marketDay: day,
    timeZone: city.zone,
    asOf: input.firstReceivedAt,
  });
  const reading = parsed.readings?.[0];
  if (!reading || parsed.count !== 1 || stamp(reading.at) !== observed || /[\n\r]/.test(input.raw))
    throw Error('invalid_routine_report');
  return {
    key: evidenceHash([city.station, reading.at, reading.raw]),
    city: city.key,
    station: city.station,
    day,
    zone: city.zone,
    source: input.source,
    raw: reading.raw,
    observedAt: reading.at,
    temperatureC: reading.temperatureC,
    precision: reading.precision,
    publishedAt: input.publishedAt ?? null,
    providerReceivedAt: input.providerReceivedAt ?? null,
    firstReceivedAt: iso(seen),
  };
}

function forecastMaxima(models, observation, at) {
  const byName = new Map();
  for (const m of models) {
    if (
      !['ecmwf_ifs025', 'gfs_seamless', 'icon_global', 'met_norway_locationforecast'].includes(
        m.model,
      ) ||
      !finite(stamp(m.receivedAt)) ||
      stamp(m.receivedAt) > at ||
      at - stamp(m.receivedAt) > 4 * hours ||
      (m.issuedAt != null &&
        (!finite(stamp(m.issuedAt)) || stamp(m.issuedAt) > stamp(m.receivedAt))) ||
      !Array.isArray(m.forecast) ||
      m.forecast.length > 72
    )
      continue;
    const valid = m.forecast
      .filter(
        (p) =>
          finite(stamp(p.at)) &&
          finite(p.tempC) &&
          p.tempC >= -100 &&
          p.tempC <= 70 &&
          stamp(p.at) >= at &&
          cityDay(p.at, observation.zone) === observation.day,
      )
      .toSorted((a, b) => stamp(a.at) - stamp(b.at));
    if (
      !valid.length ||
      stamp(valid[0].at) - at > hours ||
      cityHour(valid.at(-1).at, observation.zone) < 23 ||
      valid.some((p, i) => i > 0 && stamp(p.at) - stamp(valid[i - 1].at) !== hours)
    )
      continue;
    const old = byName.get(m.model);
    if (!old || stamp(m.receivedAt) > stamp(old.receivedAt))
      byName.set(m.model, {
        model: m.model,
        receivedAt: m.receivedAt,
        issuedAt: m.issuedAt ?? null,
        maxRemainingC: Math.max(...valid.map((p) => p.tempC)),
      });
  }
  return [...byName.values()];
}

// Fixed-vintage errors require independent, date-ordered, fully resolved station-days.
// The empirical pool for climatology only is not a forecast-ensemble calibration.
function historicalSamples(archive, o, at) {
  const cutoffHour = cityHour(o.firstReceivedAt, o.zone),
    h = Math.floor(cutoffHour),
    rows = [];
  const receiptOffsetMs = stamp(o.firstReceivedAt) % 60000;
  if (
    !archive ||
    archive.city !== o.city ||
    archive.station !== o.station ||
    !finite(stamp(archive.availableAt)) ||
    stamp(archive.availableAt) > at
  )
    return rows;
  if (!Array.isArray(archive.days) || archive.days.length > EDGE_PROTOCOL.maxArchiveDays)
    throw Error('archive_limit');
  const dates = new Set();
  for (const day of archive.days) {
    if (
      day.date >= o.day ||
      day.quality !== 'eligible' ||
      !finite(day.maxC) ||
      dates.has(day.date) ||
      !Array.isArray(day.observations) ||
      day.observations.length > 160
    )
      continue;
    const before = day.observations.filter(([epoch, c]) => {
      if (!finite(epoch) || !finite(c) || Math.abs(epoch) > 8.64e12) return false;
      const local = civilParts(epoch * 1000, o.zone);
      return local.day === day.date && local.hour <= cutoffHour;
    });
    if (!before.length) continue;
    dates.add(day.date);
    const observedMax = Math.max(...before.map((p) => p[1]));
    const rise = day.maxC - observedMax;
    if (rise < 0) continue;
    const v = day.forecastVintage;
    const cutoffMs = stamp(v?.cutoff);
    const vintageHour = finite(cutoffMs) ? cityHour(v.cutoff, o.zone) : null;
    const forecastEligible =
      v?.station === o.station &&
      v.localHour === h &&
      v.method === 'median_remaining_models' &&
      finite(v.predictedC) &&
      finite(stamp(v.firstReceivedAt)) &&
      finite(cutoffMs) &&
      stamp(v.firstReceivedAt) <= cutoffMs &&
      cityDay(v.cutoff, o.zone) === day.date &&
      Math.floor(vintageHour) === h &&
      (vintageHour < cutoffHour ||
        (vintageHour === cutoffHour && cutoffMs % 60000 <= receiptOffsetMs));
    const asOfPeak =
      forecastEligible &&
      finite(v.observedMaxAsOfC) &&
      finite(stamp(v.observationsReceivedAt)) &&
      stamp(v.observationsReceivedAt) <= stamp(v.cutoff)
        ? v.observedMaxAsOfC
        : null;
    rows.push({
      date: day.date,
      actual: day.maxC,
      rise,
      asOfPeak,
      ...(forecastEligible ? { prediction: v.predictedC } : {}),
    });
  }
  return rows.toSorted((a, b) => a.date.localeCompare(b.date));
}

function bracketProbability(values, b) {
  if (!values?.length) return null;
  return (
    values.filter((c) => {
      const rounded = maxCToBucket(c, b.unit);
      return rounded >= b.lower && rounded <= b.upper;
    }).length / values.length
  );
}

function empiricalInterval(p, n) {
  if (!n || !finite(p)) return null;
  const z = 1.96,
    scale = 1 + (z * z) / n,
    center = (p + (z * z) / (2 * n)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / scale;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function modelDistribution(history, modelTemperatures, unit) {
  const days = history.filter((d) => finite(d.prediction));
  if (
    days.length < EDGE_PROTOCOL.minTrain + EDGE_PROTOCOL.minValidation ||
    modelTemperatures.length < 2
  )
    return null;
  const split = Math.floor((days.length * 2) / 3),
    train = days.slice(0, split),
    test = days.slice(split);
  const errors = train.map((d) => d.actual - d.prediction),
    climo = train.map((d) => d.actual);
  // One score per degree-valued distribution and day. Same categories and scoring for the reference.
  const score = (samples, result) => {
    const mass = new Map(),
      actual = maxCToBucket(result, unit);
    for (const s of samples) {
      const k = maxCToBucket(s, unit);
      mass.set(k, (mass.get(k) || 0) + 1 / samples.length);
    }
    return 1 - 2 * (mass.get(actual) || 0) + [...mass.values()].reduce((a, p) => a + p * p, 0);
  };
  let modelLoss = 0,
    combinedLoss = 0,
    combinedBaseLoss = 0,
    combinedDays = 0,
    baseLoss = 0;
  for (const day of test) {
    const values = errors.map((e) => day.prediction + e);
    const reference = score(climo, day.actual);
    modelLoss += score(values, day.actual);
    baseLoss += reference;
    if (finite(day.asOfPeak)) {
      combinedLoss += score(
        values.map((c) => Math.max(day.asOfPeak, c)),
        day.actual,
      );
      combinedBaseLoss += reference;
      combinedDays++;
    }
  }
  return {
    values: errors.map((e) => med(modelTemperatures) + e),
    train: train.length,
    holdout: test.length,
    through: days.at(-1).date,
    modelBrier: modelLoss / test.length,
    combinedBrier: combinedDays ? combinedLoss / combinedDays : null,
    combinedHoldout: combinedDays,
    referenceBrier: baseLoss / test.length,
    beatsReference: modelLoss < baseLoss,
    combinedBeatsReference:
      combinedDays >= EDGE_PROTOCOL.minValidation && combinedLoss < combinedBaseLoss,
  };
}

function validatedBands(markets, o, at) {
  const city = WEEK_CITIES.find((x) => x.key === o.city),
    expected = 'https://gamma-api.polymarket.com/events/slug/' + weatherSlug(city, o.day);
  const tokens = new Set(),
    ids = new Set();
  return markets.map((m) => {
    const contract = verifyWeatherRules({
      source: m.source,
      rules: m.rules,
      question: m.question,
      bracket: m.bracket,
      city,
      day: o.day,
    });
    const yes = canonicalWeatherToken(m.yesToken),
      no = canonicalWeatherToken(m.noToken);
    const valid =
      m.eligible === true &&
      finite(stamp(m.receivedAt)) &&
      stamp(m.receivedAt) <= at &&
      m.feeSource === expected &&
      m.url === 'https://polymarket.com/event/' + weatherSlug(city, o.day) &&
      /^\d{1,40}$/.test(m.id) &&
      yes &&
      no &&
      yes !== no &&
      !tokens.has(yes) &&
      !tokens.has(no) &&
      !ids.has(m.id) &&
      contract.verified;
    if (!valid) return { ...m, verified: false };
    ids.add(m.id);
    tokens.add(yes);
    tokens.add(no);
    return { ...m, yesToken: yes, noToken: no, contract, verified: true };
  });
}

function validLevels(side) {
  return (
    Array.isArray(side) &&
    side.length <= 20 &&
    side.every(
      (level) =>
        level &&
        finite(Number(level.price)) &&
        Number(level.price) > 0 &&
        Number(level.price) < 1 &&
        finite(Number(level.size)) &&
        Number(level.size) > 0,
    )
  );
}

function observedAsk(book) {
  if (!validLevels(book?.asks) || !validLevels(book?.bids) || !book.asks.length) return null;
  const ask = Math.min(...book.asks.map((row) => Number(row.price)));
  return book.bids.some((row) => Number(row.price) >= ask) ? null : ask;
}

function bookView(quotes, token, signalAt, decisionAt, probability, market) {
  const all = quotes
    .filter(
      (q) =>
        q?.source === 'https://clob.polymarket.com/books' &&
        q.asset_id === token &&
        finite(stamp(q.timestampIso)) &&
        finite(stamp(q.receivedAt)) &&
        stamp(q.timestampIso) <= stamp(q.receivedAt) &&
        stamp(q.receivedAt) <= decisionAt,
    )
    .toSorted((a, b) => stamp(a.receivedAt) - stamp(b.receivedAt));
  const q = all.at(-1);
  if (!q || !validLevels(q.asks) || !validLevels(q.bids))
    return { reason: 'missing_orderbook', price: null, depth: null };
  const asks = q.asks.map((l) => Number(l.price)),
    price = asks.length ? Math.min(...asks) : null;
  const depth = q.asks.reduce((s, x) => s + Number(x.size), 0);
  const fee =
    q.feeSource === market.feeSource
      ? verifiedFee({ ...q, now: iso(decisionAt), requireVerifiedFees: true })
      : null;
  const exchange = stamp(q.timestampIso),
    receipt = stamp(q.receivedAt);
  const crossed =
    q.bids.length && price !== null && Math.max(...q.bids.map((x) => Number(x.price))) >= price;
  let reason = null;
  if (
    exchange < signalAt ||
    receipt < signalAt ||
    decisionAt - receipt > EDGE_PROTOCOL.maxBookAgeMs ||
    receipt - exchange > 20000
  )
    reason = 'stale_or_pre_signal_orderbook';
  else if (crossed) reason = 'crossed_orderbook';
  else if (price === null) reason = 'no_asks';
  else if (!fee) reason = 'fee_not_verified';
  const previous = all.filter((x) => stamp(x.receivedAt) < signalAt).at(-1);
  const bestBefore = observedAsk(previous);
  const firstChange =
    bestBefore === null
      ? null
      : all.find((x) => {
          if (stamp(x.receivedAt) < signalAt || stamp(x.timestampIso) < signalAt) return false;
          const ask = observedAsk(x);
          return ask !== null && ask !== bestBefore;
        });
  const lost =
    previous &&
    signalAt - stamp(previous.receivedAt) <= 15000 &&
    stamp(previous.receivedAt) - stamp(previous.timestampIso) <= 20000 &&
    firstChange &&
    bestBefore <= EDGE_PROTOCOL.maxAsk &&
    Math.min(...firstChange.asks.map((y) => Number(y.price))) > EDGE_PROTOCOL.maxAsk;
  return {
    q,
    reason,
    price,
    depth,
    fee,
    edge:
      !reason && finite(probability)
        ? probability - price - marketFee(1, price, fee.rate, fee.exponent)
        : null,
    firstChangeAt: firstChange?.receivedAt ?? null,
    lost: !!lost,
    priorAsk: bestBefore,
    priorReceivedAt: previous?.receivedAt ?? null,
  };
}

export function evaluateEdge({
  observation: o,
  readings,
  markets = [],
  books = [],
  models = [],
  archive = null,
  detectedAt,
  signalAt,
  decisionAt,
  trials,
  timingMode = 'replay',
  conflicting = false,
  dependencyFailure = null,
}) {
  const at = stamp(signalAt),
    decided = stamp(decisionAt),
    detected = stamp(detectedAt);
  if (
    !(stamp(o.firstReceivedAt) <= detected && detected <= at && at <= decided) ||
    markets.length > 30 ||
    books.length > 120 ||
    models.length > 16 ||
    readings.length > 160
  )
    throw Error('invalid_edge_chronology_or_limits');
  const scoped = readings
    .filter((r) => r.day === o.day && r.city === o.city && stamp(r.firstReceivedAt) <= at)
    .toSorted((a, b) => stamp(a.observedAt) - stamp(b.observedAt));
  const previous = scoped.filter((r) => stamp(r.observedAt) < stamp(o.observedAt)),
    prev = previous.at(-1);
  const peak = Math.max(...scoped.map((r) => r.temperatureC)),
    earlier = previous.length ? Math.max(...previous.map((r) => r.temperatureC)) : null;
  const change =
    earlier === null
      ? 'first_observation'
      : o.temperatureC > earlier
        ? 'new_maximum'
        : o.temperatureC === prev.temperatureC
          ? 'stable'
          : o.temperatureC < prev.temperatureC
            ? 'decline'
            : 'rise_below_maximum';
  const covered =
    !!scoped.length &&
    cityHour(scoped[0].observedAt, o.zone) <= 1.5 &&
    scoped.every(
      (r, i) => !i || stamp(r.observedAt) - stamp(scoped[i - 1].observedAt) <= 1.5 * hours,
    );
  const eligible = validatedBands(markets, o, at);
  const maxima = forecastMaxima(models, o, at),
    hist = historicalSamples(archive, o, at);
  const units = new Set(eligible.filter((m) => m.verified).map((m) => m.contract.unit));
  const cal =
    units.size === 1
      ? modelDistribution(
          hist,
          maxima.map((m) => m.maxRemainingC),
          [...units][0],
        )
      : null;
  const empirical =
    hist.length >= EDGE_PROTOCOL.empiricalMinDays ? hist.map((d) => peak + d.rise) : null;
  const modelOnly = cal?.values ?? null,
    combined = cal?.values.map((c) => Math.max(c, peak)) ?? null;
  const records = [],
    options = [],
    opportunities = [];
  for (const m of eligible) {
    const b = parseWeatherBracket(m.bracket);
    if (!m.verified || !b) {
      records.push({ marketId: m.id, bracket: m.bracket, reason: 'rules_unverified' });
      continue;
    }
    const observed = maxCToBucket(peak, b.unit);
    const impossible = observed > b.upper,
      guaranteedTop = b.upper === Infinity && observed >= b.lower;
    const structural = impossible ? 0 : guaranteedTop ? 1 : null;
    const pModel = bracketProbability(modelOnly, b),
      pCombined = structural ?? bracketProbability(combined, b);
    const p = pCombined ?? bracketProbability(empirical, b);
    const yes = bookView(books, m.yesToken, at, decided, p, m),
      no = bookView(books, m.noToken, at, decided, p === null ? null : 1 - p, m);
    records.push({
      marketId: m.id,
      bracket: m.bracket,
      yesProbability: p,
      noProbability: p === null ? null : 1 - p,
      modelOnlyProbability: pModel,
      empiricalSupport:
        structural === null && pCombined === null && empirical ? empirical.length : null,
      empiricalWilson95:
        structural === null && pCombined === null && empirical
          ? empiricalInterval(p, empirical.length)
          : null,
      confidence:
        structural !== null
          ? 'conditional_on_contract_corrections'
          : cal
            ? 'holdout_scored'
            : empirical
              ? 'uncalibrated_empirical'
              : 'insufficient_history',
      yesAsk: yes.price,
      noAsk: no.price,
      yesDepthShares: yes.depth,
      noDepthShares: no.depth,
      yesEdge: yes.edge ?? null,
      noEdge: no.edge ?? null,
      yesBookAt: yes.q?.timestampIso ?? null,
      noBookAt: no.q?.timestampIso ?? null,
      yesBookReceivedAt: yes.q?.receivedAt ?? null,
      noBookReceivedAt: no.q?.receivedAt ?? null,
      yesPriorAsk: yes.priorAsk ?? null,
      noPriorAsk: no.priorAsk ?? null,
      yesPriorReceivedAt: yes.priorReceivedAt ?? null,
      noPriorReceivedAt: no.priorReceivedAt ?? null,
      yesFirstObservedChangeAt: yes.firstChangeAt ?? null,
      noFirstObservedChangeAt: no.firstChangeAt ?? null,
      yesReason: yes.reason,
      noReason: no.reason,
      feeRate: yes.fee?.rate ?? no.fee?.rate ?? null,
      reason: (!covered ? 'incomplete_day' : null) ?? yes.reason ?? no.reason ?? null,
    });
    for (const [side, quote] of [
      ['YES', yes],
      ['NO', no],
    ]) {
      if (quote.lost)
        opportunities.push({
          marketId: m.id,
          side,
          status: 'observed_window_closed',
          firstChangedAt: quote.firstChangeAt,
        });
      options.push({
        m,
        side,
        quote,
        structural: structural === null ? null : side === 'YES' ? structural : 1 - structural,
        model: pModel === null ? null : side === 'YES' ? pModel : 1 - pModel,
        combined: pCombined === null ? null : side === 'YES' ? pCombined : 1 - pCombined,
      });
    }
  }
  const baseline = selectPeakSignal({
    city: WEEK_CITIES.find((c) => c.key === o.city),
    day: o.day,
    receivedAt: signalAt,
    readings: scoped.map((r) => ({
      at: r.observedAt,
      receivedAt: r.firstReceivedAt,
      temperatureC: r.temperatureC,
    })),
    models,
    markets: eligible.filter((m) => m.verified),
    firstDay: o.day,
    lastDay: o.day,
  });
  const strategies = [],
    fills = [];
  for (const id of EDGE_PROTOCOL.strategies) {
    const common =
      dependencyFailure ||
      (conflicting
        ? 'conflicting_correction'
        : !covered
          ? 'incomplete_day'
          : cityDay(signalAt, o.zone) !== o.day
            ? 'outside_local_day'
            : at - stamp(o.observedAt) > 90 * 60000
              ? 'stale_observation'
              : !eligible.some((m) => m.verified)
                ? 'rules_unverified'
                : null);
    let reason = common,
      opinion;
    if (!reason) {
      if (id === 'peak-decline-v1') {
        opinion = options
          .filter((x) => x.m.id === baseline.market?.id && x.side === 'YES')
          .map((x) => ({ ...x, p: 1 }));
        if (!opinion.length) reason = baseline.reason || 'no_peak_signal';
      } else if (id === 'observation-reaction')
        opinion = options.filter((x) => x.structural === 1).map((x) => ({ ...x, p: 1 }));
      else if (
        !(id === 'forecast-distribution' ? cal?.beatsReference : cal?.combinedBeatsReference)
      )
        reason = 'forecast_calibration_unavailable_or_unskilled';
      else
        opinion = options
          .map((x) => ({ ...x, p: id === 'forecast-distribution' ? x.model : x.combined }))
          .filter((x) => finite(x.p) && x.p > 0);
    }
    const candidates = (opinion || []).toSorted(
      (a, b) =>
        Number(!!a.quote.reason) - Number(!!b.quote.reason) ||
        Number(!a.quote.q) - Number(!b.quote.q) ||
        b.p - (b.quote.price ?? 1) - (a.p - (a.quote.price ?? 1)) ||
        a.m.id.localeCompare(b.m.id),
    );
    let selected, assessment, signal;
    for (const x of candidates) {
      if (x.quote.reason) {
        reason ??= x.quote.reason;
        continue;
      }
      const token = x.side === 'YES' ? x.m.yesToken : x.m.noToken,
        q = x.quote.q;
      // Gamma's orderMinSize is a USDC notional. A bare CLOB size with unknown units cannot replace it.
      if (decided - stamp(x.m.receivedAt) > hours) {
        reason ??= 'market_open_status_stale';
        continue;
      }
      if (!finite(q.minimumOrderNotional) || q.minimumOrderNotional <= 0) {
        reason ??= 'minimum_order_size_not_verified';
        continue;
      }
      const tick = Number(q.tick_size);
      if (
        !finite(tick) ||
        tick <= 0 ||
        tick >= 1 ||
        q.asks.some(
          (l) => Math.abs(Number(l.price) / tick - Math.round(Number(l.price) / tick)) > 1e-6,
        )
      ) {
        reason ??= 'tick_size_unverified';
        continue;
      }
      signal = {
        id: evidenceHash([o.key, id, x.m.id, x.side]),
        marketId: x.m.id,
        tokenId: token,
        ruleUrl: x.m.url,
        catalystUrl: o.source,
        catalystPublishedAt: o.publishedAt ?? o.firstReceivedAt,
        detectedAt: signalAt,
        ruleExcerpt: x.m.rules.slice(0, 400),
        scenarioPayout: x.p,
        verification: 'source_verified',
      };
      assessment = assessBuy({
        trial: trials[id],
        signal,
        book: q,
        feeSchedule: q.feeSchedule,
        feeSource: q.feeSource,
        feesEnabled: q.feesEnabled,
        feeReceivedAt: q.feeReceivedAt,
        requireVerifiedFees: true,
        maxPrice: EDGE_PROTOCOL.maxAsk,
        now: decisionAt,
      });
      if (assessment.status === 'paper_fill_estimate') {
        selected = x;
        break;
      }
      reason ??= assessment.reason;
    }
    const status = selected ? 'paper_fill_estimate' : 'refused';
    if (selected) fills.push({ id, signal, assessment, side: selected.side, market: selected.m });
    strategies.push({
      id,
      status,
      reason: selected ? null : (reason ?? 'no_structural_candidate'),
      candidates: candidates.length,
      marketId: selected?.m.id ?? null,
    });
  }
  const tokens = new Set(
    eligible.filter((m) => m.verified).flatMap((m) => [m.yesToken, m.noToken]),
  );
  const receivedBooks = books
    .filter(
      (q) =>
        q?.source === 'https://clob.polymarket.com/books' &&
        tokens.has(q.asset_id) &&
        validLevels(q.asks) &&
        validLevels(q.bids) &&
        stamp(q.timestampIso) <= stamp(q.receivedAt) &&
        stamp(q.receivedAt) >= at &&
        stamp(q.receivedAt) <= decided,
    )
    .toSorted((a, b) => stamp(a.receivedAt) - stamp(b.receivedAt));
  return {
    fills,
    view: {
      city: o.city,
      station: o.station,
      zone: o.zone,
      day: o.day,
      observedAt: o.observedAt,
      publishedAt: o.publishedAt,
      providerReceivedAt: o.providerReceivedAt,
      firstReceivedAt: o.firstReceivedAt,
      detectedAt,
      signalAt,
      decisionAt,
      timingMode,
      temperatureC: o.temperatureC,
      observedMaxC: peak,
      dayCoverage: covered,
      change,
      latencies: {
        measurementToFirstReceiptMs: delta(o.firstReceivedAt, o.observedAt),
        providerReceiptToFirstReceiptMs: delta(o.firstReceivedAt, o.providerReceivedAt),
        publicationToFirstReceiptMs: delta(o.firstReceivedAt, o.publishedAt),
        receiptToDetectionMs: delta(detectedAt, o.firstReceivedAt),
        signalToBookMs: receivedBooks.length ? delta(receivedBooks[0].receivedAt, signalAt) : null,
        signalToDecisionMs: delta(decisionAt, signalAt),
      },
      models: maxima,
      calibration: cal
        ? {
            train: cal.train,
            holdout: cal.holdout,
            combinedHoldout: cal.combinedHoldout,
            through: cal.through,
            modelBrier: cal.modelBrier,
            combinedBrier: cal.combinedBrier,
            referenceBrier: cal.referenceBrier,
          }
        : null,
      empiricalDays: hist.length,
      bands: records,
      strategies,
      opportunities,
    },
  };
}
