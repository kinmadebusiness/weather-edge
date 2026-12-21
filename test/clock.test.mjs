import test from 'node:test';
import assert from 'node:assert/strict';
import { run, sample } from '../demo.mjs';
import { decodeEdgeObservation } from '../src/weather-edge-engine.mjs';
test('recent HTTP cannot renew a pre-signal book on its own', () => {
  assert.equal(run(4).outcome, 'provider_snapshot_unconfirmed');
  assert.equal(run(9).outcome, 'admitted');
  assert.equal(run(12).outcome, 'invalid_book_chronology');
});
test('reject observation unavailable at receipt', () => {
  assert.throws(() =>
    decodeEdgeObservation({ ...sample, firstReceivedAt: '2026-11-16T11:59:00Z' }),
  );
});
