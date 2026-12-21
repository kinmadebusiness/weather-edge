# Weather Edge

**I wanted to snipe a weather market on Polymarket. Then I had to prove that the price on my screen was actually available after the weather changed.**

A weather station reports a new high. An order book arrives three seconds after your signal. Did the market take three seconds to react, or did you just receive an old price?

![Weather Edge's original terminal showing six cities and three archived Paris strategies](paris.jpg)

*The original Weather Lab inside [Polylolz](https://github.com/kinmadebusiness/polylolz). The terminal shows an archived simulation. This MIT release contains the offline engines, fixtures and tests.*

[Paris results](#what-happened-in-paris) · [Replay the clock test](#run-the-replay) · [Inspect the code](#explore-the-code) · [Français](#en-français)

## What happened in Paris

The original lab followed Taipei, Tokyo, New York, Paris, London and Hong Kong. Each contract had its own station, local day, temperature unit and rounding rule. A city could stay visible even when its data was unusable.

For Paris, the archived comparison recorded **626 evaluations across three strategies. All 626 ended in abstention.**

| Strategy | Evaluations | Abstentions | Last explanation shown |
| --- | ---: | ---: | --- |
| React to a station report | 216 | 216 | No newly determined temperature bracket |
| Estimate the final high from forecasts | 97 | 97 | Insufficient out-of-sample calibration |
| Combine reports and forecasts | 313 | 313 | Insufficient out-of-sample calibration |

The strategies can evaluate the same event. These counts do not represent 626 independent market opportunities. The final screen also reports **zero fresh books out of ten checked**. That is one snapshot, not an explanation for every earlier refusal.

![Archived Paris decision showing the temperature distribution and why eleven price brackets failed the checks](quotes.jpg)

On November 24 the journal showed 7°C as the observed maximum. The corresponding row had no order book. Even a model assigning its entire distribution to that bracket couldn’t tell us what price we could have paid.

## Run the replay

Use **Node.js 24.15+**. The synthetic replay requires no account, downloads or dependencies after cloning.

```sh
git clone https://github.com/kinmadebusiness/weather-edge.git
cd weather-edge
node demo.mjs
node --test
```

## Two books, one receipt time

A fictional Paris station report is observed at 12:00:00 UTC, received at second 5 and turned into a signal at second 7. Both HTTP responses arrive at second 10. Only the time of the market snapshot changes.

| Snapshot | Result | Interpretation |
| --- | --- | --- |
| Second 4 | `provider_snapshot_unconfirmed` | The state predates the signal. A fresh response alone proves too little. |
| Second 9 | `admitted` | The state passes this clock and structure check. |
| Second 12 | `invalid_book_chronology` | The reported state is newer than its receipt. Covered in tests. |

An admitted snapshot is not a forecast, fill or recommendation. The demo processes a synthetic METAR report and separately checks the books. It never submits an order.

## Why the station matters

Imagine a contract for the daily high at Paris–Le Bourget. A station reading of 14°C at noon is compatible with a final high of 14°C, 15°C or more. A later valid 15°C reading rules out an exact 14°C high, subject to corrections. A report from another airport answers a different question.

The [detector tests](test/weather-detector.test.mjs) exercise conflicting corrections, fractional temperatures, Fahrenheit conversion, day boundaries and reports that became available too late. The [clock tests](test/clock.test.mjs) check what a recent HTTP response can establish.

For a controlled variation, run the following from the repository root.

```sh
node --input-type=module -e "import {run} from './demo.mjs'; console.table([4,9,12].map(s => run(s)))"
```

Only the book timestamp moves. The observed temperature and receipt time stay fixed.

## The experiment behind the screen

The [protocol](src/weather-edge-engine.mjs) keeps the peak-decline heuristic as a reference and compares observation, forecast and combined strategies with separate simulated portfolios. Each starts with €800 in paper capital, capped at €40 per position and €160 in simultaneous exposure. The protocol records its own version and source digest so a changed rule can be identified.

The interesting contribution would be a timestamped counterexample. Can two apparently independent observations repeat the same stale book? Propose a synthetic fixture, include the expected classification and run `node --test`. Leave personal data and real account details out.

This was a research project. I’m based in France, where [the regulator ordered Polymarket blocked](https://anj.fr/node/4040). This release provides no way to connect to a trading account.

## Explore the code

- [Observation parser](src/weather-detector.mjs) filters by station, local day and availability.
- [Timing rules](src/weather-book-freshness.mjs) check request time, response provenance, cache indications and snapshot age. Two independent observations may corroborate an unchanged older state under stricter conditions.
- [Research engine](src/weather-edge-engine.mjs) compares observation and forecast hypotheses using separate simulated portfolios. The protocol digest covers the modules in this public extract.
- [Nowcast](src/weather-edge-nowcast.mjs) uses historical station analogues when coverage is sufficient. No historical archive is bundled.

The simulation engine is shared with [Polylolz](https://github.com/kinmadebusiness/polylolz). This distribution omits collectors, real market snapshots, private infrastructure and credentials. URLs identify supported sources. The demo runs entirely offline.

## En français

Je voulais voir s’il était possible de « sniper » un marché météo sur Polymarket. Le pari technique tenait à quelques secondes. Une station publie une nouvelle température. Le prix reçu juste après était-il encore disponible une fois la nouvelle connue ?

À Paris, les trois stratégies ont cumulé 626 évaluations et autant d’abstentions. Plusieurs stratégies pouvaient examiner le même événement. Le terminal conserve les raisons des refus. La démo publique permet de changer l’heure d’une seule cotation pour voir la décision basculer. Les portefeuilles sont fictifs et aucun gain n’est établi.

[Voir les six villes dans Weather Lab](weather-lab.jpg) · [Licence MIT](LICENSE)
