# Henri's store dashboard · managers' morning view (app)

Plain Node 20+ (no npm dependencies), runs the same on Windows, macOS and Linux. **No AI at runtime, no chat.**
One app for every store: everything store-specific lives in **one config file** (`config/<store>.json`, chosen with
`STORE_CONFIG`; default `config/henris.json` = the Buckhead example). **Reuse this app; do not rebuild it** (see the repo README).

```
npm test                 # every check (math, PII, Toast/Clover/ezCater with stubs, sign-in rules, store config)
npm run setup:sample     # FAKE sample history/events in data/ (tests do this themselves)
npm start                # http://127.0.0.1:3120 in SAMPLE mode (fake data, local only, never publish)
npm run check:config     # validate the store config
npm run preflight        # must say "Safe to publish" before any tunnel points here
npm run weather:archive  # per-store Open-Meteo pull (days the shared set lacks; whole archive if weather_archive.shared is null, e.g. Clayton)
npm run weather:measure  # classify days, bootstrap multipliers -> data/weather-effect.json + data/weather-report.md
npm run backtest         # baseline vs seasonal forecast on saved history
npm run import:clover -- --api --from YYYY-MM-DD --dry-run   # Clover API history (first choice), reconcile, then without --dry-run
npm run ez:fake          # push FAKE ezCater orders to a running sample server (with PII the server must drop)
```
Demo clock: `HENRIS_NOW=2026-12-04T11:20:00-05:00` pins "now" (sample/demo only; refused with real data).

## Modes (lib/mode.js)
| Mode | When | Sign-in |
| --- | --- | --- |
| **live** | any real source: `POS_SOURCE=toast`, any `TOAST_*`, `CLOVER_*`, `EZCATER_*`, `EVENTS_CSV_URL`, or Clover CSVs in `data/clover-csv/` | **Cloudflare Access JWT, mandatory.** The server refuses to start (exit 2, plain message) unless `ACCESS_TEAM_DOMAIN=https://<team>.cloudflareaccess.com` and `ACCESS_AUD=<audience tag>` are set. No variable turns it off. |
| **demo** | `DEMO_PUBLIC=1` + `DEMO_PASSCODE_FILE` | Shared passcode (FAKE data only; refuses any real source). |
| **sample** | nothing real configured | None (local only); `REQUIRE_ACCESS=1` turns Access on for testing. Preflight refuses to pass it. |
Always `127.0.0.1` only. Public exceptions, each with its own check: `POST /webhooks/ezcater` (HMAC signature) and `POST /ingest/ezcater` (bearer key).

## Layout
| Path | What |
| --- | --- |
| `server.js` | HTTP server on 127.0.0.1 (`PORT`, default 3120). Routes: `/` (index.html filled from the store config), `/api/summary`, `/api/bookings`, `/api/events`, `/api/health` (mode + sign-in status only), `POST /webhooks/ezcater`, `POST /ingest/ezcater`. Strict CSP, no-store. In-process schedule (no cron/systemd). |
| `config/henris.json` | Buckhead example: name, short name, location, address, coordinates, time zone, hours, holiday hours, weather set, history window. Copy it per store. |
| `lib/util.js` | Loads the store config (`STORE_CONFIG`), business day (cutoff hour), date helpers in the store's time zone. |
| `lib/mode.js` | live / demo / sample and the mandatory-Access rule. |
| `lib/access.js` | Cloudflare Access JWT verification (RS256, team certs, audience, issuer, expiry), fail closed. |
| `lib/morning.js`, `lib/forecast.js` | Yesterday, same-weekday forecast × seasonal × measured weather, hourly shape, pace, projection, monthly totals. |
| `lib/allowlist.js` | Fixed-field tickets for Toast and ezCater orders + phone/email scrubber. |
| `lib/store.js`, `lib/history-merge.js` | Daily history store (JSON file now; D1/KV/SQLite later) and the Toast-wins merge with Clover. |
| `lib/weather*.js` | NWS forecast, Open-Meteo archive (shared metro-Atlanta set or per store), weather-vs-sales measurement. |
| `lib/ezcater-webhook.js` | **Preferred ezCater path:** signed webhook (HMAC-SHA256, constant-time compare, 64 KB cap, de-dup, retries), order fetched from ezCater's GraphQL API with a read-only token, allowlisted. |
| `lib/ezcater-feed.js` | ezCater store: reader pushes (bearer key) + webhook orders merged; keeps last good data on failure. ezCater dollars never enter POS totals. |
| `lib/events.js` | Events from a published Google Sheet CSV (`EVENTS_CSV_URL`), plain text only. |
| `sources/pos/toast.js` | **Live Toast reader** (read-only): client-credentials login, token cache/refresh, ordersBulk paging by businessDate, 429/5xx backoff, 401 re-login, closeout-hour check. |
| `sources/pos/fake-toast.js` | FAKE Toast-shaped generator for sample/demo/tests. `POS_SOURCE=fake|toast`. |
| `sources/history/clover-api.js` | Clover REST v3 history (first choice): createdTime filters in 85-day windows, limit/offset paging, 429 Retry-After/backoff. |
| `sources/history/clover-csv.js` | Clover CSV import (fallback for a store with no Clover API access). |
| `jobs/nightly.mjs` | Saves finished business days (complete / closed / missing). `jobs/import-clover.mjs`: Clover API/CSV import with `--dry-run`. |
| `tools/ezcater-reader.mjs` | **Fallback ezCater path:** Playwright reader (persistent private profile, page's own JSON, ~15 min + jitter, lock, push on change, never types a password or solves a CAPTCHA, notifies on failure). Playwright is optional, for this tool only. |
| `deploy/preflight.mjs` | Pre-publish check: mode, sign-in enforced, all content 401 signed out, webhook refuses unsigned, tunnel routes. |
| `tests/` | `run` (acceptance), `weather`, `access`, `history` (Clover), `toast`, `ezcater`, `mode` (sign-in rules + webhook + preflight), `store-config` (no hard-coded store). |

## Environment
Store: `STORE_CONFIG`, `PORT`, `HENRIS_DATA_DIR`. POS: `POS_SOURCE`, `TOAST_CLIENT_ID`, `TOAST_CLIENT_SECRET`, `TOAST_RESTAURANT_GUID`, `TOAST_API_HOST` (optional).
Clover: `CLOVER_MERCHANT_ID`, `CLOVER_API_TOKEN`. ezCater: `EZCATER_WEBHOOK_SECRET`, `EZCATER_API_TOKEN` (webhook) or `EZCATER_INGEST_SHA256` (reader push).
Sign-in: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (mandatory in live mode). Other: `EVENTS_CSV_URL`, `WEATHER_OFFLINE`.
Secrets only via the service environment / files only the service account can read. Never in Git, logs or chat.

## What is live-ready vs. still needs a real key or session
| Piece | State |
| --- | --- |
| Toast reader | Implemented and tested against recorded-shape stubs (paging, token expiry, 401, 429, 5xx, PII). **Needs the store's real key** to confirm scopes and how scheduled orders appear; reconcile one closed day with Toast's Sales Summary. |
| Clover API | **New code, not from Galla's** (Galla's Command Center never read from Clover). Implemented to Clover's docs and tested with stubs; **has not yet run against a real Clover account**. **Needs a real read-only token** for the first `--dry-run` reconciliation (refunds are not subtracted yet; confirm net-sales basis). |
| Clover CSV | Working (fallback). |
| ezCater webhook | Implemented and tested (signature, de-dup, hydration, allowlist). **Needs ezCater API access** (subscriber secret + token) to confirm header format, event keys and GraphQL fields. |
| ezCater reader | Working code tested with a fake browser. **Needs one session with Matt** to set the orders page URL and JSON pattern, and a check of ezCater's terms. |
| Cloudflare Access | Mandatory in live mode, tested. **Needs** the Access application (team domain + AUD) and the managers' emails. |
