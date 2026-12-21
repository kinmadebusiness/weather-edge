/** Polylolz weather-week pilot: 7 calendar days, read-only and fixed ex-ante rules. */
import { parseAviationResolutionSource, parseWeatherBracket } from './weather-detector.mjs';
import { canonicalAssetId } from '../public/ui-helpers.mjs';
// Match the existing app's uint256 contract; invalid provider identities fail closed.
export function canonicalWeatherToken(value) {
  try {
    return canonicalAssetId(value);
  } catch {
    return null;
  }
}
export const WEEK_CITIES = Object.freeze([
  {
    key: 'taipei',
    name: 'Taipei',
    slug: 'taipei',
    zone: 'Asia/Taipei',
    station: 'RCSS',
    authority: 'AWC_METAR',
    lat: 25.0694,
    lon: 121.5525,
    priority: 1,
  },
  {
    key: 'tokyo',
    name: 'Tokyo',
    slug: 'tokyo',
    zone: 'Asia/Tokyo',
    station: 'RJTT',
    authority: 'AWC_METAR',
    lat: 35.5494,
    lon: 139.7798,
    priority: 1,
  },
  {
    key: 'new-york',
    name: 'New York',
    slug: 'nyc',
    zone: 'America/New_York',
    station: 'KLGA',
    authority: 'AWC_METAR',
    lat: 40.7769,
    lon: -73.874,
    priority: 1,
  },
  {
    key: 'paris',
    name: 'Paris',
    slug: 'paris',
    zone: 'Europe/Paris',
    station: 'LFPB',
    authority: 'AWC_METAR',
    lat: 48.9694,
    lon: 2.4414,
    priority: 2,
  },
  {
    key: 'london',
    name: 'London',
    slug: 'london',
    zone: 'Europe/London',
    station: 'EGLC',
    authority: 'AWC_METAR',
    lat: 51.5053,
    lon: 0.0553,
    priority: 2,
  },
  {
    key: 'hong-kong',
    name: 'Hong Kong',
    slug: 'hong-kong',
    zone: 'Asia/Hong_Kong',
    station: null,
    authority: 'HKO_DAILY_EXTRACT',
    lat: 22.3019,
    lon: 114.1741,
    priority: 1,
  },
]);
const DAY_MS = 86400000;
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const isTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
export function cityDay(instant, zone) {
  if (!isTime(instant)) throw new Error('Invalid clock');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day;
}
export function cityHour(instant, zone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return Number(p.hour) + Number(p.minute) / 60;
}
export function weatherSlug(city, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day + 'T00:00:00Z')))
    throw new Error('Invalid market day');
  const [year, month, date] = day.split('-').map(Number);
  if (new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10) !== day)
    throw new Error('Invalid calendar day');
  return (
    'highest-temperature-in-' + city.slug + '-on-' + MONTHS[month - 1] + '-' + date + '-' + year
  );
}
export function withinWeek(day, first = '2026-11-17', last = '2026-11-23') {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= first && day <= last;
}
export function verifyWeatherRules({ source, rules, question, bracket, city, day }) {
  const fail = (reason) => ({ verified: false, reason });
  if (typeof rules !== 'string' || rules.length < 40 || rules.length > 16000)
    return fail('missing_contract_rules');
  if (city.authority !== 'AWC_METAR') return fail('hko_distinct_resolver_not_verified');
  const parsedSource = parseAviationResolutionSource(source),
    bucket = parseWeatherBracket(bracket);
  if (!parsedSource || parsedSource.station !== city.station)
    return fail('wrong_resolution_station');
  if (!bucket) return fail('unsupported_temperature_bracket');
  const [year, month, date] = day.split('-').map(Number),
    dateText = MONTHS[month - 1] + ' ' + date;
  const text = rules.toLowerCase().replace(/[’‘]/g, "'"),
    title = String(question || '').toLowerCase();
  const dated =
    (text.includes(dateText) && text.includes(String(year))) ||
    text.includes(date + ' ' + MONTHS[month - 1].slice(0, 3) + " '" + String(year).slice(-2));
  if (!title.includes('highest temperature') || !title.includes(dateText) || !dated)
    return fail('contract_date_or_metric_not_verified');
  if (!new RegExp('\\b' + city.station + '\\b', 'i').test(rules) || !/\bMETAR\b/i.test(rules))
    return fail('contract_station_not_asserted');
  const publishedTemplate =
    /time stamp, converted to the station's local time \(including any daylight-saving shift in effect\), falls on the observation date/i.test(
      text,
    );
  if (
    !publishedTemplate &&
    (!/local\s+(?:calendar\s+)?(?:day|date|time)/i.test(rules) ||
      !/(?:00:00|midnight)/i.test(rules) ||
      !/(?:23:59|next\s+midnight|following\s+midnight)/i.test(rules))
  )
    return fail('contract_day_boundary_not_verified');
  if (!(bucket.unit === 'C' ? /\bCelsius\b|°C/i : /\bFahrenheit\b|°F/i).test(rules))
    return fail('contract_unit_not_verified');
  const publishedTemperature =
    /group beginning with the letter T followed by exactly eight digits/i.test(rules) &&
    /If a routine observation does not carry the hourly temperature remark, the temperature group in the body of that observation governs/i.test(
      rules,
    );
  if (
    !publishedTemperature &&
    (!/(?:T[- ]?(?:group|remark)|\bT\s+remarks?)/i.test(rules) ||
      !/(?:tenths?|tenth[- ]degree|decimal)/i.test(rules) ||
      !/(?:priorit|prefer|use|take precedence)/i.test(rules))
  )
    return fail('contract_t_group_not_verified');
  if (
    !/(?:round[^.]{0,100}(?:half[- ]up|\.5[^.]{0,40}(?:up|higher))|half[- ]up|exactly half rounded up to the next higher whole degree)/i.test(
      rules,
    )
  )
    return fail('contract_rounding_not_verified');
  const excludeSpeci =
    /(?:exclud|ignor|not\s+(?:include|count|use))[^.]{0,70}\bSPECI\b|\bSPECI\b[^.]{0,70}(?:exclud|ignor|not\s+(?:include|count|use))/i.test(
      rules,
    );
  if (!excludeSpeci) return fail('contract_speci_policy_not_verified');
  // This extended template was observed in the public Taipei 17-Nov-2026 contract.
  // Forecast decisions may use its current observations; only final Gamma evidence settles.
  const hasFallback =
    /(?:instead|fallback|alternative source|if[^.]{0,50}unavailable|Weather Underground|lowest bracket)/i.test(
      rules,
    );
  if (publishedTemplate) {
    const clauses = [
      /Every other report is routine, including one issued off the nominal hour and one that carries no METAR or SPECI label/i,
      /An observation that reports no temperature in either place is disregarded/i,
      /first METAR observation for the station on the day following the observation date or by 11:59 PM ET on the day following the observation date, whichever comes first/i,
      /no routine observation reporting a temperature[^.]+11:59 PM ET[^.]+Weather Underground Daily Observations table/i,
      /neither source has published data sufficient[^.]+11:59 PM ET[^.]+resolve to the lowest bracket/i,
      /report the resolution source shows for a given observation time is the one that counts, whether or not it is marked as a correction \(COR\)/i,
      /until the first datapoint for the following date has been published, after which any alterations will not be considered/i,
      /up to seven \(7\) calendar days \(ET\)/i,
      /If no corrected value is published within that period, Polymarket will issue a Clarification/i,
    ];
    if (!publishedTemperature || clauses.some((clause) => !clause.test(rules)))
      return fail('published_contract_clause_requires_review');
  } else if (hasFallback) return fail('contract_fallback_requires_review');
  return {
    verified: true,
    station: city.station,
    day,
    timeZone: city.zone,
    unit: bucket.unit,
    metric: 'highest',
    excludeSpeci: true,
    tRemark: true,
    rounding: 'half_up',
    lower: Number.isFinite(bucket.lower) ? bucket.lower : null,
    upper: Number.isFinite(bucket.upper) ? bucket.upper : null,
    correctionPolicy: publishedTemplate
      ? 'source_current_until_next_day_first_then_technical_error_7d'
      : 'conflicting_observations_block',
    fallbackPolicy: publishedTemplate
      ? 'awc_then_wu_then_lowest_bracket_after_deadline'
      : 'none_asserted',
    settlementPolicy: 'gamma_final_status_and_outcome_tokens_only',
    source: parsedSource.source,
  };
}
export function validatedMarketEvent(raw, city, day) {
  if (
    !raw ||
    raw.slug !== weatherSlug(city, day) ||
    !Array.isArray(raw.markets) ||
    raw.markets.length < 1 ||
    raw.markets.length > 30
  )
    return { eligible: false, reason: 'wrong_event_or_markets' };
  const markets = [],
    rejectedMarkets = [];
  for (const m of raw.markets) {
    const source = String(m.resolutionSource || raw.resolutionSource || '');
    const description = String(m.description || raw.description || '');
    const contract = verifyWeatherRules({
      source,
      rules: description,
      question: m.question,
      bracket: m.groupItemTitle,
      city,
      day,
    });
    const reject = (reason) =>
      rejectedMarkets.push({
        id: String(m.id || ''),
        question: String(m.question || '').slice(0, 500),
        bracket: String(m.groupItemTitle || '').slice(0, 100),
        source: source.slice(0, 1000),
        reason,
      });
    if (!contract.verified) {
      reject(contract.reason);
      continue;
    }
    if (m.version !== undefined && !['v1', 'v2'].includes(m.version)) {
      reject('unsupported_protocol');
      continue;
    }
    const tokenField = m.version === 'v2' ? m.positionIds : m.clobTokenIds;
    const rawTokens = Array.isArray(tokenField)
      ? tokenField
      : typeof tokenField === 'string'
        ? (() => {
            try {
              return JSON.parse(tokenField);
            } catch {
              return [];
            }
          })()
        : [];
    const tokens = Array.isArray(rawTokens) ? rawTokens.map(canonicalWeatherToken) : [];
    const outcomes = Array.isArray(m.outcomes)
      ? m.outcomes
      : typeof m.outcomes === 'string'
        ? (() => {
            try {
              return JSON.parse(m.outcomes);
            } catch {
              return [];
            }
          })()
        : [];
    if (
      !/^\d{1,40}$/.test(String(m.id)) ||
      tokens.length !== 2 ||
      tokens.some((x) => x === null) ||
      tokens[0] === tokens[1] ||
      outcomes.map((x) => String(x).toLowerCase()).join(',') !== 'yes,no'
    ) {
      reject('invalid_outcome_identifiers');
      continue;
    }
    if (
      m.closed === true ||
      m.archived === true ||
      m.active === false ||
      m.acceptingOrders !== true ||
      m.enableOrderBook === false ||
      m.resolutionStatus === 'resolved' ||
      m.umaResolutionStatus === 'resolved'
    ) {
      reject('market_not_open');
      continue;
    }
    markets.push({
      id: String(m.id),
      eventId: String(raw.id),
      question: String(m.question || ''),
      bracket: String(m.groupItemTitle || ''),
      yesToken: String(tokens[0]),
      noToken: String(tokens[1]),
      protocol: m.version === 'v2' ? 'v2' : 'v1',
      rules: description,
      source,
      contract,
      url: 'https://polymarket.com/event/' + raw.slug,
      feesEnabled: m.feesEnabled,
      feeSchedule: m.feeSchedule || null,
      minimumOrderNotional:
        Number.isFinite(Number(m.orderMinSize)) && Number(m.orderMinSize) > 0
          ? Number(m.orderMinSize)
          : null,
    });
  }
  return {
    eligible: markets.length > 0,
    reason: markets.length ? 'verified' : 'missing_exact_resolution_source_or_contract',
    markets,
    rejectedMarkets,
  };
}
export function extractModels(response, receivedAt) {
  if (!isTime(receivedAt) || !response || !response.hourly || !Array.isArray(response.hourly.time))
    return [];
  const hour = response.hourly,
    times = hour.time,
    out = [];
  for (const [key, values] of Object.entries(hour)) {
    if (
      !key.startsWith('temperature_2m_') ||
      !Array.isArray(values) ||
      values.length !== times.length
    )
      continue;
    const forecast = [];
    for (let i = 0; i < times.length; i++) {
      const at = times[i].endsWith('Z') ? times[i] : times[i] + 'Z';
      if (!isTime(at) || Date.parse(at) < Date.parse(receivedAt) || !finite(values[i])) continue;
      forecast.push({ at, tempC: values[i] });
    }
    if (forecast.length)
      out.push({ model: key.slice('temperature_2m_'.length), receivedAt, forecast });
  }
  return out;
}
export function parseExactBucket(bucket) {
  const match = /^(-?\d{1,3})\s*°([CF])$/.exec(String(bucket || '').trim());
  return match ? { degree: Number(match[1]), unit: match[2] } : null;
}
export function maxCToBucket(t, unit) {
  return Math.floor((unit === 'F' ? (t * 9) / 5 + 32 : t) + 0.5 + 1e-9);
}
function currentReadings(readings, city, day, receivedAt) {
  if (!Array.isArray(readings) || readings.length > 2000) return [];
  return readings
    .filter(
      (x) =>
        isTime(x.at) &&
        Date.parse(x.at) <= Date.parse(receivedAt) &&
        cityDay(x.at, city.zone) === day &&
        finite(x.temperatureC) &&
        (!x.receivedAt ||
          (isTime(x.receivedAt) && Date.parse(x.receivedAt) <= Date.parse(receivedAt))),
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}
export function selectPeakSignal({
  city,
  day,
  receivedAt,
  readings,
  models,
  markets,
  firstDay = '2026-11-17',
  lastDay = '2026-11-23',
}) {
  const rejected = (reason) => ({ status: 'no_signal', reason });
  if (city.authority !== 'AWC_METAR') return rejected('contract_not_metar');
  if (
    !withinWeek(day, firstDay, lastDay) ||
    !isTime(receivedAt) ||
    cityDay(receivedAt, city.zone) !== day
  )
    return rejected('outside_day');
  const hour = cityHour(receivedAt, city.zone);
  if (hour < 11 || hour > 17.5) return rejected('outside_peak_window');
  if (
    !Array.isArray(readings) ||
    readings.length < 4 ||
    !Array.isArray(models) ||
    models.length < 2
  )
    return rejected('insufficient_sources');
  const ordered = currentReadings(readings, city, day, receivedAt);
  if (ordered.length < 4) return rejected('insufficient_metar');
  const peak = Math.max(...ordered.map((x) => x.temperatureC)),
    last = ordered.at(-1),
    previous = ordered.at(-2);
  if (Date.parse(receivedAt) - Date.parse(last.at) > 90 * 60_000) return rejected('stale_metar');
  if (last.temperatureC >= previous.temperatureC || peak - last.temperatureC < 0.5)
    return rejected('peak_not_past');
  const futureEnds = new Date(Date.parse(day + 'T12:00:00Z') + DAY_MS * 2).getTime();
  const modelNames = new Set();
  const maxima = models
    .slice(0, 10)
    .map((model) => {
      if (
        typeof model.model !== 'string' ||
        modelNames.has(model.model) ||
        !isTime(model.receivedAt) ||
        Date.parse(model.receivedAt) > Date.parse(receivedAt) ||
        Date.parse(receivedAt) - Date.parse(model.receivedAt) > 4 * 3_600_000
      )
        return null;
      modelNames.add(model.model);
      const forecast = (model.forecast || [])
        .filter(
          (x) =>
            isTime(x.at) &&
            Date.parse(x.at) >= Date.parse(receivedAt) &&
            Date.parse(x.at) < futureEnds &&
            cityDay(x.at, city.zone) === day &&
            finite(x.tempC),
        )
        .sort((a, b) => a.at.localeCompare(b.at));
      // Missing late-day hours must not masquerade as a forecast of the remaining maximum.
      if (
        !forecast.length ||
        Date.parse(forecast[0].at) - Date.parse(receivedAt) > 3_600_000 ||
        cityHour(forecast.at(-1).at, city.zone) < 23 ||
        forecast.some((x, i) => i && Date.parse(x.at) - Date.parse(forecast[i - 1].at) > 3_600_000)
      )
        return null;
      return Math.max(peak, ...forecast.map((x) => x.tempC));
    })
    .filter(finite);
  if (maxima.length < 2) return rejected('insufficient_future_forecasts');
  const forecastHigh = Math.max(...maxima),
    forecastLow = Math.min(...maxima);
  // Conservative, pre-declared heuristic, NOT a calibrated probability forecast.
  if (forecastHigh > peak + 0.4) return rejected('models_allow_higher_peak');
  if (forecastHigh - forecastLow > 1.2) return rejected('model_disagreement');
  const eligible = markets.filter((m) => {
    const bucket = parseWeatherBracket(m.bracket),
      contract = m.contract;
    return (
      contract?.verified === true &&
      contract.day === day &&
      contract.station === city.station &&
      bucket &&
      maxCToBucket(peak, bucket.unit) >= bucket.lower &&
      maxCToBucket(peak, bucket.unit) <= bucket.upper
    );
  });
  if (eligible.length !== 1) return rejected('missing_unique_exact_bucket');
  return {
    status: 'experimental_candidate',
    city: city.key,
    day,
    market: eligible[0],
    side: 'YES',
    contractVerified: true,
    observedPeakC: peak,
    latestMetarAt: last.at,
    forecastMaximaC: maxima,
    forecastHigh,
    forecastLow,
    detectedAt: receivedAt,
    firstSeenAt: receivedAt,
    source: eligible[0].source,
    method: 'peak-decline-v1',
    confidence: 'uncalibrated',
    note: 'Heuristique expérimentale ; aucune probabilité calibrée ni rentabilité attendue annoncée.',
  };
}

export function selectImpossibleSignals({
  city,
  day,
  receivedAt,
  readings,
  markets,
  firstDay = '2026-11-17',
  lastDay = '2026-11-23',
}) {
  if (
    city?.authority !== 'AWC_METAR' ||
    !isTime(receivedAt) ||
    !withinWeek(day, firstDay, lastDay) ||
    cityDay(receivedAt, city.zone) !== day
  )
    return [];
  const observations = currentReadings(readings, city, day, receivedAt);
  if (
    !observations.length ||
    Date.parse(receivedAt) - Date.parse(observations.at(-1).at) > 90 * 60_000
  )
    return [];
  const peak = Math.max(...observations.map((x) => x.temperatureC));
  return (markets || []).slice(0, 30).flatMap((m) => {
    const c = m.contract,
      b = parseWeatherBracket(m.bracket);
    if (
      c?.verified !== true ||
      c.day !== day ||
      c.station !== city.station ||
      !b ||
      !Number.isFinite(b.upper) ||
      maxCToBucket(peak, b.unit) <= b.upper
    )
      return [];
    return [
      {
        status: 'observation_based_candidate',
        city: city.key,
        day,
        market: m,
        side: 'NO',
        contractVerified: true,
        deterministicPayout: 1,
        observedPeakC: peak,
        latestMetarAt: observations.at(-1).at,
        source: m.source,
        firstSeenAt: receivedAt,
        detectedAt: receivedAt,
        method: 'contract-impossible-v1',
        confidence: 'conditional_on_contract_and_corrections',
        note: 'Tranche dépassée selon les observations contractuelles reçues ; corrections ultérieures possibles.',
      },
    ];
  });
}
