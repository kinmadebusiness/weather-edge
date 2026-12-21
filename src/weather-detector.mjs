/** Weather resolution candidate detector: no trading; follow exact market rules. */
export function parseAviationResolutionSource(source) {
  try {
    const u = new URL(source);
    if (
      u.protocol !== 'https:' ||
      u.hostname !== 'aviationweather.gov' ||
      u.port ||
      u.username ||
      u.password ||
      u.pathname !== '/api/data/metar'
    )
      return null;
    const ids = u.searchParams.getAll('ids');
    if (ids.length !== 1 || !/^[A-Z0-9]{4}$/.test(ids[0]) || u.searchParams.get('format') !== 'raw')
      return null;
    return { station: ids[0], source: u.href };
  } catch {
    return null;
  }
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REPORT = /^(?:(METAR|SPECI)\s+)?(?:COR\s+)?([A-Z0-9]{4})\s+(\d{2})(\d{2})(\d{2})Z\s+(.+)$/;
const T_REMARK = /\bT([01])(\d{3})([01])(\d{3})\b/;
const BODY_TEMP = /\b(M?\d{2})\/(?:M?\d{2}|\/\/)(?=\s|$)/;
const celsiusPart = (value) => (value.startsWith('M') ? -Number(value.slice(1)) : Number(value));
const roundHalfUp = (value) => Math.floor(value + 0.5 + 1e-9);
const dayInZone = (instant, zone) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return [p.year, p.month, p.day].join('-');
};
function reportInstant(day, hh, mm, marketDay) {
  const ref = Date.parse(marketDay + 'T12:00:00Z'),
    d = new Date(ref);
  const candidates = [-1, 0, 1]
    .map((n) => {
      const date = new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Number(day), Number(hh), Number(mm)),
      );
      return date.getUTCDate() === Number(day) &&
        date.getUTCHours() === Number(hh) &&
        date.getUTCMinutes() === Number(mm)
        ? date
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => Math.abs(a.getTime() - ref) - Math.abs(b.getTime() - ref));
  return candidates[0]?.toISOString() || null;
}
export function decodeMetarTemperature(body) {
  // Per late-2026 Polymarket temperature rules: T remark (tenths) takes priority over body.
  const remark = T_REMARK.exec(body || '');
  if (remark)
    return {
      celsius: ((remark[1] === '1' ? -1 : 1) * Number(remark[2])) / 10,
      precision: 'tenths_remark',
    };
  const fallback = BODY_TEMP.exec(body || '');
  if (fallback) return { celsius: celsiusPart(fallback[1]), precision: 'integer_body' };
  return null;
}
export function parseMetarDay({ raw, station, marketDay, timeZone, asOf, contract }) {
  if (
    typeof raw !== 'string' ||
    raw.length > 512000 ||
    !/^[A-Z0-9]{4}$/.test(station || '') ||
    !DAY.test(marketDay || '') ||
    !Number.isFinite(Date.parse(marketDay + 'T12:00:00Z')) ||
    !Number.isFinite(Date.parse(asOf || '')) ||
    typeof timeZone !== 'string'
  )
    return { error: 'invalid_observation_context' };
  try {
    dayInZone(asOf, timeZone);
  } catch {
    return { error: 'unsupported_timezone' };
  }
  if (
    contract &&
    (contract.verified !== true ||
      contract.station !== station ||
      contract.day !== marketDay ||
      contract.timeZone !== timeZone ||
      typeof contract.excludeSpeci !== 'boolean' ||
      contract.tRemark !== true)
  )
    return { error: 'unverified_contract_parser' };
  const byTime = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const m = REPORT.exec(line.trim());
    if (!m || (m[1] === 'SPECI' && (contract?.excludeSpeci ?? true)) || m[2] !== station) continue;
    const at = reportInstant(m[3], m[4], m[5], marketDay);
    if (!at || Date.parse(at) > Date.parse(asOf) || dayInZone(at, timeZone) !== marketDay) continue;
    const value = decodeMetarTemperature(m[6]);
    if (!value || value.celsius < -100 || value.celsius > 70) continue;
    const previous = byTime.get(at);
    if (previous && previous.temperatureC !== value.celsius)
      return { error: 'ambiguous_corrections_same_timestamp' };
    byTime.set(at, {
      at,
      receivedAt: asOf,
      temperatureC: value.celsius,
      precision: value.precision,
      raw: line.trim(),
    });
  }
  const readings = [...byTime.values()].sort((a, b) => a.at.localeCompare(b.at));
  if (!readings.length) return { error: 'no_verified_day_observations', count: 0 };
  return {
    count: readings.length,
    first: readings[0].at,
    last: readings.at(-1).at,
    maxC: Math.max(...readings.map((x) => x.temperatureC)),
    minC: Math.min(...readings.map((x) => x.temperatureC)),
    readings,
  };
}
export function parseWeatherBracket(label) {
  if (typeof label !== 'string') return null;
  const text = label.trim();
  const range = /^(-?\d{1,3})\s*[-–]\s*(-?\d{1,3})\s*°(C|F)$/i.exec(text);
  if (range) {
    const low = Number(range[1]),
      high = Number(range[2]);
    return low <= high ? { unit: range[3].toUpperCase(), lower: low, upper: high } : null;
  }
  const match = /^(-?\d{1,3})\s*°(C|F)(?:\s+(or above|or higher|or below|or lower))?$/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]),
    unit = match[2].toUpperCase(),
    direction = match[3];
  return direction && /above|higher/i.test(direction)
    ? { unit, lower: value, upper: Infinity }
    : direction
      ? { unit, lower: -Infinity, upper: value }
      : { unit, lower: value, upper: value };
}
export function evaluateWeatherContract({ market, rawMetar, marketDay, timeZone, asOf }) {
  const source = parseAviationResolutionSource(market?.resolutionSource);
  if (!source)
    return {
      status: 'unsupported_resolution_source',
      note: 'The actual contract resolution source is required.',
    };
  const title = String(market?.question || '');
  const metric = /^Highest temperature in\b/i.test(title)
    ? 'highest'
    : /^Lowest temperature in\b/i.test(title)
      ? 'lowest'
      : null;
  const bracket = parseWeatherBracket(market?.groupItemTitle);
  if (!metric || !bracket) return { status: 'unsupported_outcome', station: source.station };
  const observed = parseMetarDay({
    raw: rawMetar,
    station: source.station,
    marketDay,
    timeZone,
    asOf,
    contract: market?.contract,
  });
  if (observed.error) return { status: observed.error, station: source.station };
  const rawExtremeC = metric === 'highest' ? observed.maxC : observed.minC;
  const roundedExtreme = roundHalfUp(
    bracket.unit === 'C' ? rawExtremeC : (rawExtremeC * 9) / 5 + 32,
  );
  const impossible =
    metric === 'highest' ? roundedExtreme > bracket.upper : roundedExtreme < bracket.lower;
  const thresholdReached =
    (metric === 'highest' && bracket.upper === Infinity && roundedExtreme >= bracket.lower) ||
    (metric === 'lowest' && bracket.lower === -Infinity && roundedExtreme <= bracket.upper);
  const side = impossible ? 'NO' : thresholdReached ? 'YES' : null;
  return {
    status: side ? 'observation_based_candidate' : 'unresolved',
    side,
    station: source.station,
    metric,
    bracket,
    observedExtremeC: rawExtremeC,
    roundedExtreme,
    observationCount: observed.count,
    latestObservationAt: observed.last,
    resolutionSource: source.source,
    proofRaw: observed.readings.filter((r) => r.temperatureC === rawExtremeC).at(-1)?.raw || null,
    note: side
      ? 'Candidate only: exact rule text, final corrections, potential fallback, current book and fees must be checked.'
      : 'An exact winning bracket cannot be guaranteed before the contract observation day is final.',
  };
}
