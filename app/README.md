# Henri's Buckhead · managers' morning dashboard (prototype)

Plain Node 20+ (no npm dependencies), runs the same on Windows, macOS and Linux. **No AI at runtime, no chat.**
By default every number comes from a clearly-labelled **FAKE** Toast-shaped data generator.

```
npm run setup:fake     # sample events + a TEST ezCater push key in data/
npm start              # http://127.0.0.1:3120  (saves history + weather on start, then every 10 min checks the 4:30 job)
npm run ez:fake        # push sample ezCater orders (with PII that must be stripped)
npm run ez:signedout   # simulate the ezCater session expiring
npm test               # acceptance checks (math, PII, ezCater, sign-in) – server must be running for the HTTP part
npm run weather:archive  # per-store Open-Meteo pull (days the shared set lacks; whole archive if config weather_archive.shared is null, e.g. Clayton)
node jobs/weather-archive.mjs --shared metro-atlanta   # maintainer: extend the shared metro-Atlanta set, then commit it
npm run weather:measure  # classify days, bootstrap multipliers -> data/weather-effect.json + data/weather-report.md
npm run backtest         # baseline vs seasonal forecast on saved history
```
Demo clock: `HENRIS_NOW=2026-12-04T11:20:00-05:00 npm start` pins "now" (never set in production).

## Layout
| Path | What |
| --- | --- |
| `server.js` | HTTP server on 127.0.0.1 (`PORT`, default 3120). Routes: `/`, `/api/summary`, `/api/bookings`, `/api/events`, `/api/health`, `POST /ingest/ezcater`. Strict CSP, no-store. In-process schedule (no cron/systemd). |
| `config/henris.json` | Henri's Buckhead facts: address, coordinates, hours, holiday hours (from henrisbakery.com/buckhead). |
| `lib/morning.js` | Section 3 math: yesterday, same-weekday forecast/range, hourly shape, pace vs same weekdays 4 weeks earlier, projection, monthly totals. |
| `lib/allowlist.js` | Fixed-field tickets for Toast and ezCater orders + phone/email scrubber. |
| `lib/store.js` | Daily history store interface (JSON file now; D1/KV/SQLite later). |
| `lib/weather.js` | NWS api.weather.gov hourly forecast (generic User-Agent) cached to `data/weather.json`; today's weather class; which measured effects the forecast may use. |
| `lib/weather-effect.js` | Weather classes (hot/cold/morning rain/afternoon rain), seasonally fair baseline, month-matched bootstrap multipliers, report. |
| `lib/forecast.js` | Forecast = 6-weekday median × seasonal factor × measured weather multiplier. |
| `lib/weather-archive.js` | Open-Meteo archive reader. |
| `lib/ezcater-feed.js` | Receives pushes from the ezCater reader (bearer key, SHA-256 stored, 64 KB, schema check); keeps last good data on failure. |
| `lib/events.js` | Events from a CSV (Google Sheet "publish as CSV" via `EVENTS_CSV_URL`), plain text only. |
| `lib/access.js` | Cloudflare Access JWT check; `REQUIRE_ACCESS=1` = fail closed. |
| `sources/pos/` | `interface.js` (reader contract + Toast net-sales summary), `fake-toast.js` (FAKE generator), `toast.js` (real Toast reader stub). `POS_SOURCE=fake|toast`. |
| `jobs/nightly.mjs` | Saves finished business days (complete / closed / missing). |
| `jobs/weather-archive.mjs`, `jobs/weather-effect.mjs`, `jobs/backtest.mjs` | Archive pull, weather-vs-sales analysis, forecast backtest. |
| `tools/ezcater-reader.mjs` | Design skeleton of the Playwright persistent-profile reader (not run; needs the real page/JSON once). |
| `deploy/` | Windows PoC plan, Cloudflare migration notes, preflight check, example tunnel config. |

## Environment
`PORT`, `HENRIS_DATA_DIR`, `POS_SOURCE`, `TOAST_API_HOST`, `TOAST_RESTAURANT_GUID`, `TOAST_CLIENT_ID`, `TOAST_CLIENT_SECRET`,
`EVENTS_CSV_URL`, `EZCATER_INGEST_SHA256`, `REQUIRE_ACCESS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `WEATHER_OFFLINE`.
Secrets only via service environment / files only the service account can read. Never in Git, logs or chat.

## Clover history (older sales: Clover API first, CSV fallback)
Toast API access is required for every store; Clover adds the older days Toast never saw. **First choice (expected for most stores):** Clover API access, a read-only token (Orders and Payments read) + merchant ID in the service environment, imported with `node jobs/import-clover.mjs --api --from YYYY-MM-DD --dry-run` (90-day request windows; `sources/history/clover-api.js` is an unconfirmed stub, so reconcile monthly totals first). **Fallback, only for a store with no Clover API access:** drop Clover orders/payments CSV exports in `data/clover-csv/` and run `npm run import:clover -- --dry-run` (then without `--dry-run`); the nightly job re-reads that folder too. Toast always wins on days both systems have. Details, accepted columns, privacy and reconciliation steps: `HenrisStoreDashboardTemplate.MD` §7A and the header of `sources/history/clover-csv.js`. Config: `config/store.schema.json`, check with `npm run check:config`.
