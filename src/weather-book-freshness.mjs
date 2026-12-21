import { createHash } from 'node:crypto';

export const weatherFreshnessPolicy = 'forecast-http-v2';
const rest = 'https://clob.polymarket.com/books';
const maxReceiptAgeMs = 15_000;
const maxRequestMs = 5_000;
const cacheHit = /^(HIT|STALE|UPDATING|REVALIDATED)$/i;
const originRead = /^(DYNAMIC|BYPASS|MISS|EXPIRED)$/i;

export function bookHttpHeaders(response) {
  const age = response.headers.get('age');
  return {
    date: response.headers.get('date')?.slice(0, 64) ?? null,
    ageSeconds: age !== null && /^\d{1,10}$/.test(age) ? Number(age) : null,
    cacheStatus: response.headers.get('cf-cache-status')?.slice(0, 24) ?? null,
    cacheControl: response.headers.get('cache-control')?.slice(0, 128) ?? null,
  };
}

// Receipt age measures what was observed by this process. The exchange timestamp
// dates the returned state. A recent HTTP response cannot renew that state by itself.
function httpState(book, signalAt, decisionAt) {
  const http = book?.httpReceipt;
  if (
    book?.source !== rest ||
    http?.status !== 200 ||
    !/^[a-f0-9]{64}$/.test(http.sha256 ?? '') ||
    http.receivedAt !== book.receivedAt
  )
    return 'missing_http_provenance';
  const sent = Date.parse(http.requestedAt),
    received = Date.parse(http.receivedAt);
  const snapshot = Date.parse(book.timestampIso),
    signal = Date.parse(signalAt),
    decision = Date.parse(decisionAt);
  if (
    ![sent, received, snapshot, signal, decision].every(Number.isFinite) ||
    sent > received ||
    received > decision ||
    snapshot > received ||
    signal > decision
  )
    return 'invalid_book_chronology';
  if (sent < signal) return 'request_before_signal';
  if (received - sent > maxRequestMs || decision - received > maxReceiptAgeMs)
    return 'expired_http_receipt';
  if (http.ageSeconds > 0 || cacheHit.test(http.cacheStatus ?? '')) return 'http_cache_indicated';
  return 'observed';
}

function priceLevelsValid(book) {
  const tick = Number(book.tick_size);
  if (!(tick > 0 && tick < 1 && Number(book.min_order_size) > 0)) return false;
  const valid = (levels) =>
    Array.isArray(levels) &&
    levels.length <= 100 &&
    new Set(levels.map((l) => Number(l.price))).size === levels.length &&
    levels.every(
      (l) =>
        Number(l.price) > 0 &&
        Number(l.price) < 1 &&
        Number.isFinite(Number(l.size)) &&
        Number(l.size) > 0 &&
        Math.abs(Number(l.price) / tick - Math.round(Number(l.price) / tick)) < 1e-6,
    );
  return (
    valid(book.bids) &&
    valid(book.asks) &&
    (!book.bids.length ||
      !book.asks.length ||
      Math.max(...book.bids.map((l) => Number(l.price))) <
        Math.min(...book.asks.map((l) => Number(l.price))))
  );
}

function stateDigest(book) {
  const levels = (data) =>
    data.map(({ price, size }) => [Number(price), Number(size)]).sort((a, b) => a[0] - b[0]);
  return createHash('sha256')
    .update(
      JSON.stringify([
        book.asset_id,
        book.market,
        book.timestampIso,
        book.snapshotHash,
        Number(book.tick_size),
        Number(book.min_order_size),
        levels(book.bids),
        levels(book.asks),
      ]),
    )
    .digest('hex');
}

export function referenceWeatherBook(book) {
  return {
    source: book.source,
    asset_id: book.asset_id,
    market: book.market,
    receivedAt: book.receivedAt,
    timestampIso: book.timestampIso,
    httpReceipt: book.httpReceipt,
    snapshotHash: book.snapshotHash,
    stateHash: stateDigest(book),
  };
}

function freshOriginResponse(http) {
  const date = Date.parse(http.date),
    sent = Date.parse(http.requestedAt),
    received = Date.parse(http.receivedAt);
  return (
    date >= sent - 1500 &&
    date <= received + 1000 &&
    (originRead.test(http.cacheStatus ?? '') ||
      /(?:^|,)\s*no-store\s*(?:,|$)/i.test(http.cacheControl ?? ''))
  );
}

export function canConfirmWeatherBook(book, signalAt) {
  return (
    freshOriginResponse(book.httpReceipt) &&
    classifyWeatherBook(book, signalAt, book.receivedAt) === 'provider_snapshot_unconfirmed'
  );
}

export function classifyWeatherBook(book, signalAt, decisionAt) {
  const timing = httpState(book, signalAt, decisionAt);
  if (timing !== 'observed') return timing;
  if (
    !/^\d{1,78}$/.test(book.asset_id ?? '') ||
    !/^0x(?:[0-9a-f]{62}|[0-9a-f]{64})$/.test(book.market ?? '') ||
    !/^(?:0x)?[a-f0-9]{40,64}$/i.test(book.snapshotHash ?? '') ||
    !priceLevelsValid(book)
  )
    return 'invalid_orderbook';
  if (!book.asks.length) return 'no_asks';
  const first = book.confirmation;
  const snapshot = Date.parse(book.timestampIso),
    signal = Date.parse(signalAt),
    decision = Date.parse(decisionAt);
  const recentState = snapshot >= signal && decision - snapshot <= maxReceiptAgeMs;
  if (
    !recentState &&
    !(
      first &&
      first.stateHash === stateDigest(book) &&
      first.market === book.market &&
      first.asset_id === book.asset_id &&
      first.timestampIso === book.timestampIso &&
      first.snapshotHash === book.snapshotHash &&
      httpState(first, signalAt, decisionAt) === 'observed' &&
      first.httpReceipt.requestId === 1 &&
      book.httpReceipt.requestId === 2 &&
      Date.parse(book.httpReceipt.requestedAt) >= Date.parse(first.receivedAt) + 1000 &&
      Date.parse(book.httpReceipt.date) > Date.parse(first.httpReceipt.date) &&
      freshOriginResponse(first.httpReceipt) &&
      freshOriginResponse(book.httpReceipt)
    )
  )
    return 'provider_snapshot_unconfirmed';
  return 'admitted';
}
