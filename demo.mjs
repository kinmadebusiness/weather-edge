import { decodeEdgeObservation, evaluateEdge } from './src/weather-edge-engine.mjs';
import { classifyWeatherBook } from './src/weather-book-freshness.mjs';

// Synthetic values. URLs are provenance labels only.
const at = (s) => new Date(Date.UTC(2026, 10, 16, 12, 0, s)).toISOString();
export const sample = {
  city: 'paris',
  source: 'https://aviationweather.gov/api/data/metar?ids=LFPB&format=raw',
  raw: 'METAR LFPB 161200Z AUTO 27008KT 9999 BKN020 14/09 Q1008',
  observedAt: at(0),
  publishedAt: at(2),
  firstReceivedAt: at(5),
};
export function run(snapshotSecond) {
  const observation = decodeEdgeObservation(sample);
  const { view } = evaluateEdge({
    observation,
    readings: [observation],
    detectedAt: at(6),
    signalAt: at(7),
    decisionAt: at(11),
    trials: {},
  });
  const book = {
    source: 'https://clob.polymarket.com/books',
    receivedAt: at(10),
    timestampIso: at(snapshotSecond),
    asset_id: '123',
    market: '0x' + '1'.repeat(64),
    snapshotHash: '2'.repeat(40),
    tick_size: '0.01',
    min_order_size: '1',
    bids: [{ price: 0.2, size: 5 }],
    asks: [{ price: 0.3, size: 5 }],
    httpReceipt: {
      requestedAt: at(8),
      receivedAt: at(10),
      status: 200,
      sha256: '3'.repeat(64),
      cacheStatus: 'DYNAMIC',
    },
  };
  return {
    temperature: view.observedMaxC,
    signal: view.signalAt,
    receivedAt: book.receivedAt,
    snapshot: book.timestampIso,
    outcome: classifyWeatherBook(book, view.signalAt, view.decisionAt),
  };
}
if (import.meta.main) console.table([run(4), run(9)]);
