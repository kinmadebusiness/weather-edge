import { cityDay, cityHour, maxCToBucket } from './weather-week-core.mjs';
import { stamp } from './weather-edge-engine.mjs';

const finite = Number.isFinite;
const quantile = (arr, q) =>
  arr.length ? arr.toSorted((a, b) => a - b)[Math.round((arr.length - 1) * q)] : null;
const formats = new Map();
function minuteAt(unix, zone) {
  if (!formats.has(zone))
    formats.set(
      zone,
      new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    );
  const [h, m] = formats
    .get(zone)
    .format(unix * 1000)
    .split(':')
    .map(Number);
  return h * 60 + m;
}
function prefix(temps) {
  if (!temps.length) return null;
  const peak = Math.max(...temps),
    last = temps.at(-1);
  return { peak, drop: peak - last };
}
function analogues(train, state, month, key) {
  if (!state) return [];
  const records = train
    .filter((row) => row[key])
    .map((row) => {
      const distance = Math.abs(row.month - month);
      return {
        delta: row.final - row[key].peak,
        peakMinute: row.peakMinute,
        distance:
          Math.min(distance, 12 - distance) * 0.5 +
          Math.abs(row[key].drop - state.drop) +
          Math.abs(row[key].peak - state.peak) * 0.15,
      };
    })
    .sort((a, b) => a.distance - b.distance);
  // Keep tied neighbours at the cutoff; a station-day has one vote, even if it has more reports.
  const cutoff = records[Math.min(29, records.length - 1)]?.distance;
  return records.filter((r) => r.distance <= cutoff);
}
function distribution(days, state, month, key) {
  const neighbours = analogues(days, state, month, key);
  return {
    values: neighbours.map((r) => state.peak + r.delta),
    minutes: neighbours.map((r) => r.peakMinute).filter(finite),
  };
}
function score(values, actual, unit) {
  const bins = new Map(),
    winner = maxCToBucket(actual, unit);
  for (const c of values) {
    const k = maxCToBucket(c, unit);
    bins.set(k, (bins.get(k) || 0) + 1 / values.length);
  }
  return 1 - 2 * (bins.get(winner) || 0) + [...bins.values()].reduce((s, p) => s + p * p, 0);
}
function validate(train, test, key, unit) {
  let brier = 0,
    reference = 0,
    persistence = 0,
    stillAtPeak = 0,
    bias = 0,
    n = 0;
  const climate = train.map((d) => d.final),
    bins = Array.from({ length: 5 }, () => ({ days: 0, sumProbability: 0, exceeded: 0 }));
  for (const row of test) {
    const { values } = distribution(train, row[key], row.month, key);
    if (values.length < 20) continue;
    brier += score(values, row.final, unit);
    reference += score(climate, row.final, unit);
    persistence += score([row[key].peak], row.final, unit);
    stillAtPeak += Number(maxCToBucket(row[key].peak, unit) === maxCToBucket(row.final, unit));
    bias += values.reduce((s, c) => s + c, 0) / values.length - row.final;
    n++;
    const p = values.filter((c) => c > row[key].peak).length / values.length;
    const bin = bins[Math.min(4, Math.floor(p * 5))];
    bin.days++;
    bin.sumProbability += p;
    bin.exceeded += Number(row.final > row[key].peak);
  }
  return {
    n,
    brier: n ? brier / n : null,
    referenceBrier: n ? reference / n : null,
    persistenceBrier: n ? persistence / n : null,
    persistenceCorrect: stillAtPeak,
    meanBiasC: n ? bias / n : null,
    beatsClimate: n >= 15 && brier < reference,
    beatsPersistence: n >= 15 && brier < persistence,
    beatsReference: n >= 15 && brier < reference && brier < persistence,
    exceedReliability: bins.map(({ days, sumProbability, exceeded }, index) => ({
      from: index / 5,
      to: (index + 1) / 5,
      days,
      predicted: days ? sumProbability / days : null,
      observed: days ? exceeded / days : null,
    })),
    method:
      key === 'previous' ? 'station_prior_report_analogues' : 'station_current_report_analogues',
  };
}

function forecastValidation(train, test, models, observedPeak, unit) {
  const fit = train.filter((d) => d.vintage),
    check = test.filter((d) => d.vintage);
  const out = {
    train: fit.length,
    holdout: check.length,
    models: null,
    C: [],
    D: [],
    basis: 'fixed_vintage_same_minute_station_holdout',
  };
  if (fit.length < 30 || check.length < 15 || models.length < 2 || !finite(observedPeak))
    return out;
  const errors = fit.map((d) => d.final - d.vintage.predictedC),
    climate = fit.map((d) => d.final);
  let lossC = 0,
    lossD = 0,
    climateLoss = 0,
    persistenceLoss = 0;
  for (const row of check) {
    const values = errors.map((e) => row.vintage.predictedC + e),
      peak = row.vintage.observedMaxAsOfC;
    lossC += score(values, row.final, unit);
    lossD += score(
      values.map((v) => Math.max(peak, v)),
      row.final,
      unit,
    );
    climateLoss += score(climate, row.final, unit);
    persistenceLoss += score([peak], row.final, unit);
  }
  const n = check.length;
  const summary = (loss) => ({
    brier: loss / n,
    referenceBrier: climateLoss / n,
    persistenceBrier: persistenceLoss / n,
    beatsClimate: loss < climateLoss,
    beatsPersistence: loss < persistenceLoss,
    beatsReference: loss < climateLoss && loss < persistenceLoss,
  });
  out.models = { C: summary(lossC), D: summary(lossD) };
  const maxima = models.map((m) => m.maxRemainingC).sort((a, b) => a - b),
    middle =
      (maxima[Math.floor((maxima.length - 1) / 2)] + maxima[Math.floor(maxima.length / 2)]) / 2;
  out.C = errors.map((e) => middle + e);
  out.D = out.C.map((v) => Math.max(observedPeak, v));
  return out;
}

export function stationNowcast({
  archive,
  observation: o,
  readings,
  asOf,
  unit,
  forecastHours = [],
  modelMaxima = [],
}) {
  const before = stamp(asOf),
    currentMinute = minuteAt(stamp(o.observedAt) / 1000, o.zone);
  if (
    !archive ||
    archive.city !== o.city ||
    archive.station !== o.station ||
    !(stamp(archive.availableAt) <= before) ||
    !Array.isArray(archive.days) ||
    archive.days.length > 180
  )
    return null;
  const dates = new Set(),
    data = [];
  for (const day of archive.days) {
    if (
      day.quality !== 'eligible' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day.date) ||
      day.date >= o.day ||
      dates.has(day.date) ||
      !finite(day.maxC) ||
      !Array.isArray(day.observations) ||
      day.observations.length > 160
    )
      continue;
    dates.add(day.date);
    const points = day.observations.filter(
      (p) => Array.isArray(p) && finite(p[0]) && p[0] > 0 && p[0] < 4e9 && finite(p[1]),
    );
    if (!points.length || Math.max(...points.map((p) => p[1])) !== day.maxC) continue;
    const temps = points.filter((p) => minuteAt(p[0], o.zone) <= currentMinute).map((p) => p[1]);
    const peakPoint = points.find((p) => p[1] === day.maxC);
    const v = day.forecastVintage,
      cutoff = stamp(v?.cutoff);
    const vintage =
      v?.station === o.station &&
      v.method === 'median_remaining_models' &&
      finite(v.predictedC) &&
      finite(v.observedMaxAsOfC) &&
      v.observedMaxAsOfC <= day.maxC &&
      finite(cutoff) &&
      cityDay(v.cutoff, o.zone) === day.date &&
      minuteAt(cutoff / 1000, o.zone) === minuteAt(before / 1000, o.zone) &&
      cutoff % 60000 <= before % 60000 &&
      stamp(v.firstReceivedAt) <= cutoff &&
      stamp(v.observationsReceivedAt) <= cutoff &&
      cityDay(v.observationsReceivedAt, o.zone) === day.date
        ? v
        : null;
    data.push({
      date: day.date,
      month: Number(day.date.slice(5, 7)),
      final: day.maxC,
      peakMinute: minuteAt(peakPoint[0], o.zone),
      previous: prefix(temps.slice(0, -1)),
      current: prefix(temps),
      vintage,
    });
  }
  data.sort((a, b) => a.date.localeCompare(b.date));
  if (data.length < 2) return null;
  // The PR61 study froze the first sixty calendar days for training. Missing days never shift this boundary.
  const origin = archive.days
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.date < o.day)
    .map((d) => d.date)
    .sort()[0];
  const splitDate = new Date(Date.parse(origin + 'T00:00:00Z') + 60 * 86400000)
    .toISOString()
    .slice(0, 10);
  const train = data.filter((d) => d.date < splitDate),
    holdout = data.filter((d) => d.date >= splitDate);
  const temp = readings
    .filter(
      (r) =>
        r.city === o.city &&
        r.day === o.day &&
        stamp(r.firstReceivedAt) <= before &&
        stamp(r.observedAt) <= stamp(o.observedAt),
    )
    .toSorted((a, b) => stamp(a.observedAt) - stamp(b.observedAt))
    .map((r) => r.temperatureC);
  const month = Number(o.day.slice(5, 7));
  const c = distribution(train, prefix(temp.slice(0, -1)), month, 'previous');
  const d = distribution(train, prefix(temp), month, 'current');
  const models = {
    C: validate(train, holdout, 'previous', unit),
    D: validate(train, holdout, 'current', unit),
  };
  const months = (rows) => [...new Set(rows.map((d) => d.month))].sort((a, b) => a - b);
  const nearMonth = (value) => Math.min(Math.abs(value - month), 12 - Math.abs(value - month)) <= 1;
  const seasonalSupport =
    train.some((d) => nearMonth(d.month)) && holdout.some((d) => nearMonth(d.month));
  if (!seasonalSupport) {
    models.C.beatsReference = false;
    models.D.beatsReference = false;
  }
  const forecast = forecastValidation(train, holdout, modelMaxima, prefix(temp)?.peak, unit);
  if (!seasonalSupport && forecast.models) {
    forecast.models.C.beatsReference = false;
    forecast.models.D.beatsReference = false;
  }
  // Fit the guard band entirely inside the 60 training dates. The last 20 dates calibrate the misses of the first 40.
  const windowCut = new Date(Date.parse(origin + 'T00:00:00Z') + 40 * 86400000)
    .toISOString()
    .slice(0, 10);
  const fit = train.filter((r) => r.date < windowCut),
    guard = train.filter((r) => r.date >= windowCut);
  const historic = fit.map((day) => day.peakMinute);
  const dayWindow = (state, season) => {
    const matched = distribution(fit, state, season, 'current').minutes;
    const points = matched.length >= 20 ? matched : historic;
    return points.length ? [quantile(points, 0.1), quantile(points, 0.9)] : null;
  };
  const misses = [];
  for (const row of guard) {
    const w = dayWindow(row.current, row.month);
    if (w) misses.push(Math.max(0, w[0] - row.peakMinute, row.peakMinute - w[1]));
  }
  const pad =
    misses.length >= 10
      ? misses.sort((a, b) => a - b)[
          Math.min(misses.length - 1, Math.ceil(0.9 * (misses.length + 1)) - 1)
        ]
      : null;
  const widen = (w) =>
    w && pad !== null ? [Math.max(0, w[0] - pad), Math.min(1439, w[1] + pad)] : null;
  const currentWindow = widen(dayWindow(prefix(temp), month));
  const adaptive = d.minutes.length >= 20 ? d.minutes : historic,
    forecastPeakMinutes = forecastHours;
  const [start, end] = currentWindow ?? [null, null];
  const minutes =
    start === null ? null : [Math.min(start, ...forecastHours), Math.max(end, ...forecastHours)];
  // Coverage is measured on each holdout day's own window computed with its then-visible prefix.
  let hits = 0,
    covered = 0;
  for (const row of holdout) {
    const window = widen(dayWindow(row.current, row.month));
    if (!window) continue;
    covered++;
    if (row.peakMinute >= window[0] && row.peakMinute <= window[1]) hits++;
  }
  return {
    C: c.values,
    D: d.values,
    forecast,
    calibration: {
      train: train.length,
      holdout: holdout.length,
      splitDate,
      through: data.at(-1).date,
      models,
      label: 'station_peak_proxy_temporal_holdout',
      reference: 'unconditional_training_maxima',
      archiveAvailableAt: archive.availableAt,
      seasonalSupport,
      localReportMinute: currentMinute,
      remainingCivilMinutes: 1440 - currentMinute,
      trainingMonths: months(train),
      holdoutMonths: months(holdout),
    },
    watch: {
      minutes,
      medianMinute: quantile(adaptive, 0.5),
      trainDays: train.length,
      holdoutHits: hits,
      holdoutDays: covered,
      forecastPeakMinutes,
      fitDays: fit.length,
      guardDays: misses.length,
      guardMinutes: pad,
      method: 'station_analogue_window_train40_guard20_union_forecast_peaks',
      holdoutScope: 'station_only',
    },
    exceedProbability: d.values.length
      ? d.values.filter((x) => x > Math.max(...temp)).length / d.values.length
      : null,
  };
}

export function forecastPeakMinutes(models, qualified, observation, asOf) {
  return qualified.flatMap((available) => {
    const m = models.find(
      (item) => item.model === available.model && item.receivedAt === available.receivedAt,
    );
    const point = m?.forecast.find(
      (p) =>
        p.tempC === available.maxRemainingC &&
        stamp(p.at) >= stamp(asOf) &&
        cityDay(p.at, observation.zone) === observation.day,
    );
    return point ? [Math.round(cityHour(point.at, observation.zone) * 60)] : [];
  });
}

export function probability(values, band) {
  if (!values.length) return null;
  return (
    values.filter((c) => {
      const n = maxCToBucket(c, band.unit);
      return n >= band.lower && n <= band.upper;
    }).length / values.length
  );
}

// Sampling margin conditional on the analogue cohort. Day-to-day weather dependence can widen it.
export function lowerProbability(p, n) {
  if (!n || !finite(p)) return null;
  const z = 1.96,
    den = 1 + (z * z) / n;
  return Math.max(
    0,
    (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den,
  );
}
