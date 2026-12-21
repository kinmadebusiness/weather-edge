import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAviationResolutionSource,
  parseMetarDay,
  evaluateWeatherContract,
  decodeMetarTemperature,
} from '../src/weather-detector.mjs';

const source =
  'https://aviationweather.gov/api/data/metar?ids=LFPB&format=raw&date=2026-11-17T02:00:00Z&hours=30';
const day = '2026-11-16',
  zone = 'Europe/Paris',
  asOf = '2026-11-16T13:00:00.000Z';
const raw = [
  'METAR LFPB 160700Z AUTO 27008KT 7000 RA BKN019 10/09 Q1008',
  'METAR LFPB 160630Z AUTO 24009KT 9999 BKN026 11/09 Q1007',
  'METAR LFPG 161200Z AUTO 27005KT 9999 BKN020 20/12 Q1009',
  'METAR LFPB 161430Z AUTO 27008KT 9999 BKN020 18/12 Q1008',
  'METAR LFPB 152230Z AUTO 27008KT 9999 BKN020 19/12 Q1008',
].join('\n');
const market = (groupItemTitle, question = 'Highest temperature in Paris on November 16?') => ({
  question,
  groupItemTitle,
  resolutionSource: source,
});
const run = (outcome, options = {}) =>
  evaluateWeatherContract({
    market: market(outcome),
    rawMetar: raw,
    marketDay: day,
    timeZone: zone,
    asOf,
    ...options,
  });

test('source is exact station and host; not confused with obsolete Wunderground claims', () => {
  assert.equal(parseAviationResolutionSource(source).station, 'LFPB');
  assert.equal(
    parseAviationResolutionSource('https://wunderground.com/history/daily/us/ny/new-york/KLGA'),
    null,
  );
  assert.equal(
    parseAviationResolutionSource(
      'https://aviationweather.gov.evil.example/api/data/metar?ids=LFPB&format=raw',
    ),
    null,
  );
});
test('METAR only from station/date and available by decision time', () => {
  const observed = parseMetarDay({ raw, station: 'LFPB', marketDay: day, timeZone: zone, asOf });
  assert.equal(observed.count, 2);
  assert.equal(observed.maxC, 11);
  assert.equal(observed.minC, 10);
});
test('low-price EXACT YES is not called guaranteed before end of day', () => {
  const v = run('14°C');
  assert.equal(v.status, 'unresolved');
  assert.equal(v.side, null);
});
test('observation above exact high forces NO candidate, but not fake YES', () => {
  const v = run('10°C');
  assert.equal(v.side, 'NO');
  assert.equal(v.status, 'observation_based_candidate');
});
test('upper bound condition becomes candidate YES only once crossed', () => {
  const input = { ...market('14°C or higher') };
  const v = evaluateWeatherContract({
    market: input,
    rawMetar: raw + '\nMETAR LFPB 161200Z AUTO 27008KT 9999 BKN020 14/09 Q1008',
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(v.status, 'observation_based_candidate');
  assert.equal(v.side, 'YES');
  assert.equal(v.observedExtremeC, 14);
});
test('lower bound and exact low follow opposite inequality', () => {
  const r = run('11°C or below', {
    market: market('11°C or below', 'Lowest temperature in Paris on November 16?'),
  });
  assert.equal(r.side, 'YES');
  const exact = run('12°C', {
    market: market('12°C', 'Lowest temperature in Paris on November 16?'),
  });
  assert.equal(exact.side, 'NO');
});
test('mismatched station and Fahrenheit bins do not invent a signal', () => {
  const v = run('54-55°F');
  assert.equal(v.status, 'unresolved');
  const other = run('10°C', {
    market: {
      ...market('10°C'),
      resolutionSource: 'https://aviationweather.gov/api/data/metar?ids=NZWN&format=raw',
    },
  });
  assert.equal(other.status, 'no_verified_day_observations');
});
test('a future METAR is never treated as available at the time of decision', () => {
  const v = run('14°C or higher');
  assert.equal(v.status, 'unresolved');
});

test('T remark takes priority over rounded main temperature', () => {
  const v = decodeMetarTemperature('AUTO 27008KT 9999 SCT020 13/10 Q1008 RMK T01390133');
  assert.deepEqual(v, { celsius: 13.9, precision: 'tenths_remark' });
  assert.equal(decodeMetarTemperature('AUTO M02/M08 Q1010 RMK T10171022').celsius, -1.7);
});
test('special SPECI is excluded; unlabelled routine accepted', () => {
  const data =
    raw +
    '\nSPECI LFPB 161100Z AUTO 27008KT 9999 40/10 Q1008' +
    '\nLFPB 161100Z AUTO 27008KT 9999 12/10 Q1008';
  const result = parseMetarDay({
    raw: data,
    station: 'LFPB',
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(result.maxC, 12);
  assert.equal(result.count, 3);
});
test('13.9 C rounds to 14 C for threshold; exact bracket remains uncertain', () => {
  const data = raw + '\nMETAR LFPB 161200Z AUTO 27008KT 9999 13/10 Q1008 RMK T01390133';
  const exact = evaluateWeatherContract({
    market: market('14°C'),
    rawMetar: data,
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(exact.roundedExtreme, 14);
  assert.equal(exact.status, 'unresolved');
  const above = evaluateWeatherContract({
    market: market('14°C or higher'),
    rawMetar: data,
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(above.side, 'YES');
  const below = evaluateWeatherContract({
    market: market('13°C or below'),
    rawMetar: data,
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(below.side, 'NO');
});
test('US Fahrenheit conversion rounds 72.5 to 73 F', () => {
  const data = raw + '\nMETAR LFPB 161200Z AUTO 27008KT 9999 22/10 Q1008 RMK T02250120';
  const result = evaluateWeatherContract({
    market: market('73°F or higher'),
    rawMetar: data,
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(result.observedExtremeC, 22.5);
  assert.equal(result.roundedExtreme, 73);
  assert.equal(result.side, 'YES');
});
test('duplicate timestamp with incompatible corrections blocks any signal', () => {
  const data = raw + '\nMETAR LFPB 160700Z COR AUTO 27008KT 9999 12/10 Q1008';
  const v = evaluateWeatherContract({
    market: market('10°C'),
    rawMetar: data,
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(v.status, 'ambiguous_corrections_same_timestamp');
  assert.equal(v.side, undefined);
});
test('exactly -8.5 C rounds to -8 C under contractual half-up rule', () => {
  const data = 'METAR LFPB 160700Z AUTO 27008KT 9999 M08/M11 Q1008 RMK T10851094';
  const v = evaluateWeatherContract({
    market: market('-8°C or below', 'Lowest temperature in Paris on November 16?'),
    rawMetar: data,
    marketDay: day,
    timeZone: zone,
    asOf,
  });
  assert.equal(v.roundedExtreme, -8);
  assert.equal(v.side, 'YES');
});
