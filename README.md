# Weather Edge

A reproducible timing experiment. When a forecast changes, is the price you see actually newer than the signal?

**Node.js 24.15+ · MIT · Offline**

```sh
node demo.mjs
node --test
```

Run from the repository root. No install, keys, remote services or model calls required. All examples use synthetic data.

## Two books, one receipt time

A fictional Paris station report is observed at 12:00:00 UTC, received at second 5 and turned into a signal at second 7. Both HTTP responses arrive at second 10. Only the time of the market snapshot changes.

| Snapshot | Result | Interpretation |
| --- | --- | --- |
| Second 4 | `provider_snapshot_unconfirmed` | The state predates the signal. A fresh response alone proves too little. |
| Second 9 | `admitted` | The state passes this clock and structure check. |
| Second 12 | `invalid_book_chronology` | The reported state is newer than its receipt. Covered in tests. |

An admitted snapshot is not a forecast, fill or recommendation. The demo processes a synthetic METAR report and separately checks the books. It never submits an order.

## Explore the code

- [Observation parser](src/weather-detector.mjs) filters by station, local day and availability.
- [Timing rules](src/weather-book-freshness.mjs) check request time, response provenance, cache indications and snapshot age. Two independent observations may corroborate an unchanged older state under stricter conditions.
- [Research engine](src/weather-edge-engine.mjs) compares observation and forecast hypotheses using separate simulated portfolios. The protocol digest covers the modules in this public extract.
- [Nowcast](src/weather-edge-nowcast.mjs) uses historical station analogues when coverage is sufficient. No historical archive is bundled.

The simulation engine is shared with [Polylolz](https://github.com/kinmadebusiness/polylolz). This distribution omits collectors, real market snapshots, private infrastructure and credentials. URLs identify supported sources. The demo runs entirely offline.

## En français

Un prix reçu après une nouvelle prévision peut refléter un état antérieur à sa publication. Le test garde l’heure de réception constante et change uniquement l’horodatage de la cotation. La décision change. C’est pourquoi il faut conserver séparément l’heure de mesure, l’heure à laquelle on a reçu l’information et celle de la cotation. Cette expérience vérifie la chronologie, sans établir de rentabilité.
