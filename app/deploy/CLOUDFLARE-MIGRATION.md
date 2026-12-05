# Moving from Matt_Server to Cloudflare (Workers + static assets + D1/KV) – what changes

| Piece now | On Cloudflare |
| --- | --- |
| `public/` served by `server.js` | Workers static assets (same files, same CSP headers via `_headers` or the Worker). |
| `server.js` routes | One Worker `fetch` handler with the same routes; `lib/morning.js` and `lib/allowlist.js` are pure functions and move as-is (swap `node:crypto` hashing for WebCrypto `crypto.subtle.digest`). |
| `JsonHistoryStore` (file) | D1 table `days(day PRIMARY KEY, quality, net_sales, orders, hourly_json, saved_at)` behind the same get/put/all. |
| `data/ezcater.json`, `ezcater-webhook.json`, `weather.json`, `weather-effect.json` | KV keys (or D1 rows). `POST /webhooks/ezcater` (HMAC signature) and `POST /ingest/ezcater` (bearer-hash) stay as they are. |
| In-process timers | Cron Triggers: nightly history 09:30 UTC (= 4:30 AM EST; 08:30 UTC in EDT – or run hourly and let the code decide), weather every 3 h. |
| `ToastReader` (`sources/pos/toast.js`, live, injectable `fetch`) | Runs in the Worker with `fetch` unchanged; secrets via `wrangler secret put` (Matt types them). Mind Workers CPU/subrequest limits: do the backfill once offline and only read yesterday + today live. |
| Cloudflare Access + `lib/access.js` + `lib/mode.js` | Unchanged (Access already in front); the Worker keeps verifying the JWT and keeps the live-mode rule: no Access config, no data. The ezCater webhook path needs an Access **bypass** policy for `POST /webhooks/ezcater` only (it is protected by its signature). |
| ezCater | **Preferred:** ezCater API + signed webhook (`lib/ezcater-webhook.js`), works in a Worker as is. **Fallback:** `tools/ezcater-reader.mjs` **cannot** run in Workers (needs a persistent signed-in browser); it keeps running on a local machine pushing to the Worker. |
| Tunnel | Not needed once the site is a Worker; delete the `henris-poc` tunnel and its DNS record. |

Mac mini alternative: the Node app runs unchanged under `launchd`; tunnel via `cloudflared service install` on macOS.
