# Henri's store dashboard (Command Center)

> **Prompt for a new store's manager bot** (replace `[LOCATION]` with the store name):
>
> ```
> Please see https://github.com/Mattcabrices/henris-store-dashboard. Read the whole README.md and follow it to clone, configure and extend (not rebuild) the manager dashboard for Henri's [LOCATION].
> ```

> **Clover status (read before relying on Clover history):** Galla's Command Center never read from Clover. The Clover API client (`app/sources/history/clover-api.js`) was newly written for this repository; it is not reused from Galla's code. It has **not yet run against a real Clover account**. Before you trust it, run it in dry-run mode first (`node jobs/import-clover.mjs --api --from YYYY-MM-DD --dry-run`, from `app/`) and check its totals against Clover's own reports. Clover is only for sales history from before Toast; Toast wins wherever the two overlap. A store without Clover API access can use the CSV import fallback (`app/sources/history/clover-csv.js`, §7A) instead. By contrast, the Toast reader (`app/sources/pos/toast.js`) and the ezCater webhook (`app/lib/ezcater-webhook.js`) use the same logic that already runs at Galla's (logic only; no Galla's data, keys or IDs).

Managers' morning dashboard for Henri's Bakery & Deli stores: yesterday, today's forecast (same-weekday median, seasonal and measured-weather adjustment), booked orders, month pace. Plain Node 20+, **no npm dependencies, no AI at runtime, no chat**. Runs on Windows, macOS and Linux.

**This repository contains only code, fake/sample data and public weather data.** No real sales, customer data, API keys or credentials. Real data lives in `app/data/` on the host (git-ignored) and secrets are environment variables.

## Reuse, don't rebuild (agents: read this first)

This repository is a **working, tested application**. To give a store its dashboard:

1. **Clone** this repo and work in `app/`. Do not start a new project or copy pieces into a new structure.
2. **Configure** it for the store: copy `app/config/henris.json` (the Buckhead example) to `app/config/<store>.json`, fill it from the store's page (§3), select it with `STORE_CONFIG=<store>`, and run `npm run check:config`. The page title, header and footer come from that file automatically. The keys (Toast required; Clover, ezCater optional) go in the service environment, never in files.
3. **Extend** the existing implementation only where a gap is documented ("What is live-ready" in `app/README.md`, §14). **Do not rewrite or replace working modules** (server, forecast math, PII allowlist, Toast/Clover readers, ezCater webhook/reader, sign-in rules, preflight). Change code only to fill a documented gap or to fix a bug, and add or update a test in `app/tests/` with every change; `npm test` must stay green.
4. Store-specific values belong in the config file only, never in code or HTML.

## Quick start (fake data)
```
cd app
npm run setup:sample   # generates FAKE sales/events into app/data/ (git-ignored)
npm start              # http://127.0.0.1:3120  (FAKE data, clearly bannered)
npm test               # 220 checks: math, PII, Toast/Clover/ezCater (stubs), sign-in rules, weather, store config
```
Repo layout: `app/` = the application (see `app/README.md`); `shared-data/weather/metro-atlanta/` = **shared real public weather for the five metro-Atlanta Henri's stores (Buckhead, Upper Westside, Brookhaven, Sandy Springs, Peachtree Corners), NOT for Clayton** (see its README and §4.4a), the only real data in the repo; `app/tests/fixtures/` = fake CSVs. Licence: not chosen yet.

---

## Working template for bots (build guide)

**Audience:** any bot that builds or maintains a managers' morning dashboard ("Command Center") for a Henri's Bakery & Deli store.
**Owner:** Matt Cabrices (IT). **Business owner of the data:** Dino / Henri's. **Worked example:** Buckhead (the first store).
**Source code:** https://github.com/Mattcabrices/henris-store-dashboard (public repo; contains fake/sample data only, never real sales, keys or customer data).
**The implementation:** `app/` next to this file (Node 20+, no npm dependencies, runs on Windows/macOS/Linux). **Clone it, configure it for the store, extend it only for documented gaps; do not rebuild it** (see "Reuse, don't rebuild"). Last updated 2026-12-04.

Self-contained on purpose: you should not need any other document. Where a number below is Buckhead's, it is marked *(Buckhead)*.

---

## 0. Ground rules (read first, they override convenience)

0. **Reuse, don't rebuild.** Clone this repo, configure it for the store and extend it only where a gap is documented. Never rewrite or replace a working module; every code change fills a documented gap or fixes a bug, with a test.
1. **No AI at runtime. No chat on the page.** Every number comes from plain code reading the POS, saved files, a weather service and the ezCater feed. AI (you) builds and maintains the dashboard; it never runs inside it, so refreshes cost zero tokens.
2. **Secrets never go in chat, logs, files you show, or Git.** That covers Toast client secret, Clover API token, Cloudflare tunnel token, ezCater password/cookies, ingest keys. Give Matt a command that prompts for the secret without echoing it, or reads it from a file only the service account can read. Prove a secret works with a test call, never by printing it.
3. **Never type a password** to sign in anywhere or to use `sudo`/admin. Matt does that. If a session expires or a CAPTCHA appears, stop and tell Matt.
4. **Ask before anything hard to undo:** DNS or Cloudflare routes, deleting data, restarting a service people are using, reboots.
5. **Every service listens on `127.0.0.1` only.** The only way in from outside is the Cloudflare tunnel, and it may point only at the dashboard's own port, which refuses everything without a valid sign-in.
6. **Fail closed.** If sign-in or the key server is unreachable, the site returns 401, never content.
7. **Missing is not zero.** Unknown shows "—" and says what is missing. A *confirmed* closed day is $0.
8. **Estimates are labelled estimates.** Never invent a cause (a game, a holiday rush) that was not measured.
9. **Test with made-up data first.** Fake data must be clearly labelled on the page (banner) and in code (`FAKE`).
10. **Keep a working log** (`HANDOFF.md`, local only, not committed). Your session can end without warning. Update it after every task.
11. **Branding assets** (logo etc.) are for the proof of concept until the owner OKs wider use; record sources in `ASSETS.txt`.

---

## 1. Goal

A manager opens one page first thing in the morning and in about 10 seconds knows: how today is going and likely to go, how yesterday went, where the month stands, and what is booked (including ezCater catering).

---

## 2. Page layout, top to bottom (same hierarchy for every store)

Header: Henri's logo (white, on teal), "<STORE> · COMMAND CENTER", Sign out. A yellow banner while data is fake.

1. **Today panel**
   - **Sales today**, big and bold: the POS's actual net sales so far; under it "So far · N orders · X% of forecast".
   - **Forecast ≈ $X**, smaller; "Likely $low – $high"; one line "Estimate · Median of the last 6 Fridays…"; one line showing the adjustments ("Baseline $5,655 × 1.059 seasonal: last year around this date ran +8%…" and, only if measured, "× 0.91 hot day").
   - **Weather for open hours:** temperature range, rain chance and when it peaks, which weather class today looks like (e.g. "morning rain"), and one line on whether weather changed the forecast ("Weather effect not yet measured: forecast not adjusted" until proven, §4.4).
   - **Booked ahead for today:** order count and dollars, next ready time, and "ezCater today: N orders".
   - **"When to expect it":** hourly bar chart of today's forecast across the store's open hours using the usual hourly shape; label the busiest bars with dollars; fade hours already past.
2. **Three cards:** **Yesterday** (net sales, orders, average; vs a usual <weekday> and vs the same day last week); **Month to date** (total + pace vs the same weekdays 4 weeks earlier); **Month-end projection** (+ last month's total).
3. **Monthly sales:** one bar per month since the POS history starts; current month lighter, labelled "so far"; months with a missing day marked partial (†).
4. **Live so far today:** net sales, orders, average; "Updated <time> ET"; stale warning when older than ~10 min.
5. **Booked orders:** POS booked count / value / pending, then today and the next 7 days. Each order is a tap-to-open ticket (order #, ready time, item count, total; opened: items, modifiers, subtotal, tax, total). **ezCater orders sit in the same list under their day in time order with a small orange "ezCater" tag.**
6. **Upcoming events** (from a Google Sheet CSV). No chat.

Phone first: no sideways scroll at 390 px, 44 px touch targets, `textContent` only (never `innerHTML` with data), strict CSP (`script-src 'self'`, no inline scripts or styles in markup).

---

## 3. Per-store configuration (everything store-specific lives in `config/<store>.json`)

| Field | Buckhead example | Notes |
| --- | --- | --- |
| `name`, `short_name`, `location` | Henri's Bakery & Deli, Henri's, Buckhead | Page title (`short_name location`), header and footer: the server fills them into `index.html` at serve time, so a new store needs no HTML change. The file is chosen with `STORE_CONFIG=<store>` (default `henris`). |
| `address` | 56 East Andrews Dr NW, Atlanta, GA 30305 | From the store page on henrisbakery.com. |
| `lat`, `lon` | 33.842666, -84.381105 | The site's own schema.org `geo`. Used for NWS and Open-Meteo. |
| `timezone` | America/New_York | All business dates are plain `YYYY-MM-DD` in this zone. |
| `business_day_cutoff_hour` | 4 | A 2 AM sale belongs to the previous business day. |
| `hours` | Mon–Sat 7:00–17:00, Sun closed | `0 = Sunday`, `null` = closed, `[open, close]` 24 h. Read from the store page `openingHoursSpecification`. |
| `special_hours` | Dec 24 7–15, Dec 25 closed, Dec 26 closed, Dec 31 7–15, Jan 1 closed | `specialOpeningHoursSpecification`; update each year. |
| `pos_history_start` | first date the POS has data | Legacy name, still the default for the two fields below. |
| `history.toast_start` | first day the store was on Toast | The nightly job asks Toast from here. Days before it come from Clover (§7A). |
| `history.earliest_day` | first day shown and analysed | Monthly bars and weather/seasonal analysis start here. Set it to the first Clover day after importing Clover history. |
| `history.clover.*` | CSV folder, date order, tip handling, API base | See §7A. Never holds a key. |
| `weather.*` | see §4.4 | Thresholds; start with the defaults, re-tune only with data. |
| `weather_archive.shared` | `"metro-atlanta"` | Past-weather set shared by metro stores (§4.4a). **`null` for Clayton** and any store outside metro Atlanta: it then pulls its own archive with its own lat/lon. |
| **Toast restaurant GUID** | `TOAST_RESTAURANT_GUID` (env var, not in the file) | The store's Toast "restaurant external ID". Not a secret by itself, but keep it in the service environment with the client credentials. |
| Port, metrics port | 3120, 20242 | One pair per store, see §9. |
| Subdomain | e.g. `henris.<domain>` / `buckhead.<domain>` | One Cloudflare Access app per store, or one app listing all managers. |

**The store provides none of these. The bot looks them up and fills the config** (`config/store.schema.json` describes the file; `node tools/check-config.mjs config/<store>.json` validates it).

**Where to find a store's facts:** `https://www.henrisbakery.com/<store-slug>` carries schema.org JSON-LD (`address`, `geo`, `openingHoursSpecification`, `specialOpeningHoursSpecification`). Fetch it with a real browser (plain `curl` hits a Cloudflare challenge). `https://catering.henrisbakery.com/online/viewAllLocations` lists every store's address and phone. Holiday hours: read the store page's `specialOpeningHoursSpecification` and any holiday banner/announcement text on the page, and add US holiday closures (Thanksgiving, Dec 25, Jan 1) only when the page says so; re-run each November. Coordinates: the page's `geo`; if missing, geocode the address once and record the source in `_comment`. Re-check hours before go-live; Eater/Postmates/Atlanta Eats listings can be stale.

---

## 4. Every formula (all plain code; reference: `lib/*.js`)

### 4.1 Business day and daily history store
- Business day = Eastern-time date of (timestamp − cutoff hours).
- One row per business day: `net_sales`, `orders`, `hourly{hour: sales}`, `quality`, `source`, `origin` (`toast`, `clover-csv`, `clover-api`), `saved_at`. Rows can come from more than one system; see §7A for which wins.
- **Quality flag:** `complete` (POS read OK, orders > 0); `closed` (POS confirms zero sales and the store was scheduled closed or marked closed: **counts as $0, not as missing**, so a month with a holiday is not "partial"); `missing` (unknown, POS error, or zero orders on a day the store should have been open: shown "—", never $0, and the month becomes partial).
- **Net sales** = sum of `check.amount` (after discounts, before tax and tip) over non-voided, non-deleted checks on non-voided, non-deleted, non-test orders. Reconcile one closed day against Toast's own Sales Summary before trusting it.
- A job saves finished days early each morning (~4:30 AM ET) and retries days marked missing. The page reads the store and never waits on the POS. Today's live numbers are fetched on demand and cached ~90 s; on failure keep the last good copy with its real time.

### 4.2 Same-weekday set and baseline forecast
- **Same-weekday set** for date D: the last 6 days with the same weekday, strictly before D, that are `complete` with sales > 0 (closed and missing days are *skipped*, not used as $0; look back at most 14 weeks).
- **Baseline** = median of the set. **Range** = lowest to highest of the set. Needs ≥ 3 days, else "No forecast yet".
- A closed day (per hours/special hours) shows "Closed today" with no forecast.
- This 6-weekday median is **always the fallback** for everything below.

### 4.3 Seasonal adjustment (so December is not under-forecast)
A median of recent weeks lags a seasonal ramp. Use last year's shape between the baseline weeks and the target date:
- `T` = median of last year's same-weekday sales around the target date: target − 364 days, ±3 weeks (7 days).
- `B` = median of last year's sales on the same weekdays as today's baseline days: each baseline date − 364 days, ±1 week.
- `raw = T / B`. If `|raw − 1| < 4%`, ignore it (noise, factor = 1). Otherwise `factor = 1 + 0.75 × (raw − 1)` (use 75% of the move), clamped to [0.80, 1.30]. Need ≥ 3 days in each of T and B, else factor = 1 and the page says why.
- `mid = baseline × factor × weather multiplier`; low and high scale by the same product. The month-end projection applies the same factor to each remaining day's median.
- Needs about 13 months of history. Until then the plain median is used and the page says "Not enough history from last year".
- **Backtest it:** `node jobs/backtest.mjs [from] [to]` forecasts each past day using only earlier days. On the fake test history this was neutral over a year (MAPE 11.6% vs 11.6%) and better in the Nov–Dec ramp (10.3% vs 11.1%, bias −2% vs −6%). Re-run on real Toast data and keep the adjustment only if it is neutral-or-better; the 4% dead band and 75% shrink were tuned on fake data and should be re-tuned (a little) on real data.

### 4.4 Weather: show it always; apply it only when Henri's own sales prove it
**Display (every day):** NWS `api.weather.gov` hourly forecast (`/points/{lat},{lon}` → `forecastHourly`), generic User-Agent with **no personal email** (e.g. `henris-managers-dashboard/0.1 (prototype; contact via site owner)`), cached to a file every ~3 h so the page never waits on NWS. Keep earlier-issued hours so the whole open day stays visible all day.

**Weather classes** (open hours only; a day can carry several flags; thresholds in `config.weather`, chosen so each class has enough days in two years of Buckhead weather, 760 open days: normal 493, hot 92, cold 47, morning rain 58, afternoon rain 129):

| Class | History definition (Open-Meteo hourly) | Forecast-time definition (NWS) |
| --- | --- | --- |
| `hot` | open-hours **high ≥ 90°F** | forecast high ≥ 90°F |
| `cold` | open-hours **mean < 40°F** | forecast mean < 40°F |
| `rain_am` | rain total **7:00–11:00 ≥ 0.05 in** (morning commute and breakfast traffic) | max rain probability 7–11 ≥ 60% |
| `rain_pm` | rain total **11:00–close ≥ 0.05 in** (lunch and afternoon) | max rain probability 11–close ≥ 60% |
| `normal` | none of the above | none of the above |

Morning and afternoon rain are separate on purpose: a bakery-deli lives on morning traffic. NWS gives a *probability*, history gives an *amount*, so the forecast-side threshold is a judgment call and real effects will be somewhat weaker than measured.

**History:** past hourly weather comes from the Open-Meteo archive (`archive-api.open-meteo.com/v1/archive`, free, no key, `temperature_2m, apparent_temperature, precipitation`, °F, inches, `timezone=America/New_York`). Metro-Atlanta stores read the shared committed set (§4.4a). `node jobs/weather-archive.mjs` adds a per-store pull with the store's own coordinates into `data/weather-archive.json`, for days the shared set lacks, or for everything if the store has no shared set (Clayton). The server extends it daily. The archive snaps to a ~9 km grid cell: the Buckhead request 33.8427,−84.3811 returned cell 33.8489,−84.3960, elevation 301 m. The 2024-07-01 → 2026-12-03 pull had full coverage with no gaps.

**Analysis** (`jobs/weather-effect.mjs`, method in `lib/weather-effect.js`; writes `data/weather-effect.json` and a readable `data/weather-report.md`; runs each morning after the history job):
1. For each `complete` day (excluding special-hours days and days with no weather) build a **seasonally fair baseline**: median sales of the same weekday within ±6 weeks (≤ 12 days), excluding the day itself, closed/missing days, holiday-hours days and **any weather-flagged day**; need ≥ 4 such days with **≥ 2 on each side** (a one-sided window at the edge of history lets a seasonal slope pose as weather). `ratio = sales / baseline`.
2. **Month-match:** divide each condition day's ratio by the mean ratio of **normal** days in the **same calendar month** (months need ≥ 5 normal days). This cancels month-long steps such as "December is busier than November".
3. `multiplier(condition)` = mean of those matched ratios. **Bootstrap**: 4000 seeded resamples of the condition days and, within each month, of the normal days; 95% percentile interval.
4. **Applied** only if **≥ 15 usable days** AND the interval **excludes 1.0** AND **|multiplier − 1| ≥ 3%**. With about 4 comparisons at 95% expect ~1 false positive in 5 runs on pure noise; the 3% floor and 15-day minimum limit the harm. Status stays `not_measured` (page says "weather effect not yet measured") until ≥ 120 analyzed days and ≥ 60 normal days (about 4–5 months of real sales).
5. **Use in the forecast:** at most **one** multiplier per day: among the classes that are both forecast today **and** applied, take the one with the biggest effect. Never stack. If none: no adjustment ("measured, no clear effect for today").
6. **Safety:** an effects file measured on fake sales is ignored when `POS_SOURCE=toast` (and vice versa). Re-measure as history grows; show the report to Matt before the first real multiplier goes live.
7. **Results file shape:** `{status, pos_source, days_analyzed, normal_days, archive_flag_counts, conditions:{hot|cold|rain_am|rain_pm:{days, multiplier, ci:[lo,hi], effect_pct, applied, reason}}, applied:[…], summary}`.

**What the tests proved** (`tests/weather.mjs`, real archive weather + synthetic sales): a planted −10% hot-day and −8% morning-rain effect are found; unplanted classes are not applied; with no effect at all there were 3 false positives in 40 class-tests (expected ≈ 2); with big month steps and no effect, 1 in 32; seven months of history applies nothing. Hot days cluster in heat waves, so few hot days have clean baseline neighbours: expect the report to show fewer *usable* hot days than hot days. That is honest, not a bug.

### 4.4a Shared metro-Atlanta weather data (one archive for five stores)

Past weather for the weather-vs-sales analysis is the same for the metro-Atlanta stores, so the repo carries **one shared, real, public dataset** instead of five copies: `shared-data/weather/metro-atlanta/open-meteo-hourly.json`, plus a README in the same folder.
- **Source:** the Open-Meteo Historical Weather API (ERA5/ERA5-Land reanalysis; CC BY 4.0). Requested at 33.842666, -84.381105; grid cell returned 33.848858, -84.39603, elevation 301 m. It covers **2024-07-01 → 2026-12-03**, keeping **06:00–20:59 every day**. Each store keeps only its own open hours at load time (`loadArchive()` in `lib/weather-archive.js`), so different hours are fine. Brookhaven closes at 6 PM; the others close at 5.
- **Covers these Henri's stores** (from henrisbakery.com, 2026-12-04): **Buckhead** (56 East Andrews Dr NW), **Upper Westside** (2310 Coronet Way NW), **Brookhaven** (2163 Johnson Ferry Rd NE), **Sandy Springs** (6289 Roswell Rd NE), **Peachtree Corners** (5005 Peachtree Pkwy; the furthest at about 23 km from the grid cell, so switch it to its own pull if its weather effects look odd). It is a metro dataset, **not Buckhead-only**.
- **NOT for Clayton** (102 South Main St., Clayton, North Georgia mountains: different climate). Clayton sets `"weather_archive": { "shared": null }` and pulls its own archive with its own coordinates. So does any future store outside metro Atlanta.
- **How it is used:** config `"weather_archive": { "shared": "metro-atlanta" }`. The store's own `data/weather-archive.json` is layered on top. The daily job pulls with the store's own lat/lon for the days after the shared set ends and wins on overlap. If the shared file is missing, or for `null`, the per-store pull is the whole archive (the fallback).
- **Refresh/extend (maintainer, then commit):** `node jobs/weather-archive.mjs --shared metro-atlanta [--from YYYY-MM-DD]`. Extend it backwards when a store imports older Clover history.

### 4.5 Hourly shape ("when to expect it")
For each open hour, the **median share** of the day's sales over the same-weekday set (days with total > 0), renormalised to sum to 1. Each bar = share × today's forecast mid. Label bars at or above 75% of the peak; fade hours before now (Eastern); needs ≥ 3 usable days and ≥ 4 bars.

### 4.6 Month pace and projection
- **Pace:** this month's completed days (1st → yesterday) vs **the same weekdays exactly 4 weeks (28 days) earlier**. Comparing calendar dates mixes weekdays and misleads. Closed days count $0 on both sides. If any day in either window is missing, say so instead of a percent.
- **Month to date** on the page = completed days + today's live net sales.
- **Projection** = actual completed days + for each remaining *open* day (today included) its same-weekday median × seasonal factor. Closed days add $0. If any completed day this month is missing, show "—" and say how many days are missing.
- **Monthly bars:** closed days = $0; missing days make the month partial (†) with a note.

### 4.7 Yesterday card
Net sales, orders, average; "% vs a usual <weekday>" (median of the last 6 of that weekday, ≥ 3) and "% vs last <weekday>"; closed → "$0 · Closed"; missing → "—". 

---

## 5. Booked orders and the strict PII allowlist

- **Source:** scheduled/future orders from the POS for today plus the next 7 business days (§7 for the Toast shape).
- **Today shows only orders placed before today** (created business day < today). Otherwise walk-ins and same-day online orders flood the list.
- Exclude voided, deleted and test-mode orders. Only statuses `FUTURE`, `APPROVED`, `NEEDS_APPROVAL` are listed; `NEEDS_APPROVAL` counts as **pending**, not booked.
- Booked value sums confirmed (not pending) order totals incl. tax; if any total is unknown show "—".
- **Allowlist, enforced in code by rebuilding each order from approved fields** (never by deleting bad fields from a copy): order number (digits only), scheduled time, status, item names, quantities, modifiers (name, price), line prices, subtotal, tax, total, an opaque id (a hash, not the POS GUID).
- **Never show or keep:** customer name, phone, email, address, delivery instructions, notes, special requests, payment/card data, raw POS IDs. Scrub phone and email patterns out of the free text that remains (item and modifier names, events text).
- **Test it with PII in the fake data** (name, phone, email, address, notes, card digits, a "call me at 404-…" special request) and assert none of it appears in any API response, plus a **positive control** proving the raw test data really contains every pattern.
- **Owner decision needed:** whether customer names are ever shown (default: never).

---

## 6. ezCater: signed webhook (preferred, needs ezCater API access) or signed-in browser reader (fallback)

### 6.0 Decision: how ezCater orders reach the dashboard (agreed with Matt, 2026-12-04)

**Now: a plain-code script reading a signed-in ezCater browser session. Later: ezCater's API webhook.**

- **Start with the signed-in browser.** A small script (Playwright with a persistent browser profile), not the AI, opens the caterer's upcoming-orders page in a profile a human signed into once. It captures the order JSON the page loads in the background (sturdier than reading the HTML), keeps only the allowlisted fields (order #, ready/event time, status, headcount, pickup/delivery, items/options, subtotal, fees, tax, tip, total), and drops everything else in code.
- **Light schedule:** about every 15 minutes during open hours plus once early morning, with a minute or two of random jitter, never faster than every 10 minutes and never in parallel. It hashes the parsed result and pushes to the dashboard only when something changed.
- **Read-only and safe:** it never clicks accept, reject, edit or message; it never stores or types the ezCater password; it never solves CAPTCHAs or works around bot checks. If the session has expired or a check appears, it stops, the page keeps the last good orders with "ezCater: couldn't read · last updated <time>", and Matt is notified. A human signs back in.
- **Where the profile lives:** on the same machine that runs the store's dashboard (for Henri's Buckhead's proof of concept, the owner's Windows machine (the PoC host)). Keep the profile folder private; it holds session cookies.
- **No AI per refresh.** A bot is used only at build time to find the right page and request, and again only if the parser breaks.
- **Long term: webhook.** The store owner asks ezCater for API access (the sister restaurant already has it). Then ezCater posts each order change, signed with a secret, to one path on the site: POST only, up to 64 KB, signature checked, only the allowlisted fields stored. That path is the only one that skips sign-in. This removes the browser and session problems entirely; request it in parallel with the browser approach.
- **Middle option:** if ezCater order emails reach a store inbox, a script can parse those instead, still with no AI.

Henri's has an ezCater account. There is no API access yet, so a small script on a machine that holds a signed-in browser session reads the upcoming-orders page. **No AI reads the page.**

1. **Plain code, not AI:** Playwright with a **persistent browser profile** (the same signed-in session) loads the caterer's upcoming-orders page. Prefer the page's own JSON responses (capture the XHR/fetch response) over HTML scraping; it breaks less often.
2. **Schedule lightly:** about every 15 min during open hours plus once early morning (~40–50 loads/day), 1–2 min random jitter, never faster than every 10 min, never in parallel (lock file).
3. **Push only changes:** hash the parsed list; POST to the dashboard only when the hash changes, `Authorization: Bearer <key>`; the server stores only the key's SHA-256, accepts `application/json` only, ≤ 64 KB, schema `henris.ezcater.v1`, ≤ 200 orders. The site never logs in to ezCater.
4. **Fields kept (everything else dropped in code):** order number, status (submitted, accepted, cancelled, rejected), event/ready time, headcount, delivery or pickup, item names/quantities/options, subtotal, fees, tax, tip, total. **Never keep:** customer name, company, phone, email, address, delivery instructions, notes.
5. **Failure behaviour:** on sign-in page, CAPTCHA or parse failure the script pushes `status: signed_out | captcha | parse_error`, stops, and tells Matt. The server **keeps the last good orders** and the page shows "ezCater: couldn't read · last updated <time>".
6. **Display:** ezCater orders appear in Booked orders under their day, in time order, orange tag. Today panel shows "ezCater today: N orders". **ezCater dollars are never added to the POS booked totals** (some ezCater orders are also keyed into the POS; say so in a footnote). Cancelled/rejected show their status and are never counted.
7. **Safety rules:** never store or type the ezCater password; if the session expires a human signs in again in that profile; never solve CAPTCHAs or evade bot checks; **read only** (never click accept, reject, edit or message: accepting stays with people); keep the profile folder private and out of off-machine backups; check ezCater's terms on automated access with Matt before relying on it.
8. **Better long-term:** ask ezCater for API access (token + signed webhook: one POST-only, ≤ 64 KB path that verifies the signature and stores only the allowlisted fields). A middle option: parse ezCater's order emails with a script, still no AI.

**Both paths are implemented.**
- **Preferred, once the store has ezCater API access: the signed webhook** (`lib/ezcater-webhook.js`, logic reused from the sister restaurant's working webhook service, none of its data or secrets). `POST /webhooks/ezcater` only, 64 KB cap, `X-Ezcater-Signature: <timestamp>.<hex HMAC-SHA256 of "timestamp.body">` checked in constant time with `EZCATER_WEBHOOK_SECRET`, stale timestamps refused, events de-duplicated by id, answered 202 at once; an `accepted` event fetches the order from ezCater's GraphQL API with a read-only `EZCATER_API_TOKEN` asking only for allowlisted fields, `cancelled` marks it cancelled, failures retry 5 times then the page shows "couldn't read". This is the only path that skips Cloudflare Access (an Access **bypass** policy for that one path; the signature protects it). **Confirm with a live account:** header format, event keys, GraphQL field names.
- **Fallback, without API access: the Playwright reader** (`tools/ezcater-reader.mjs`, working code, tested offline with a fake browser): persistent private profile, the page's own JSON (`EZCATER_JSON_URL_PATTERN`), ~15 min + 0–2 min jitter (open hours and 5 AM), lock file, push only on change, never types or stores the password (no form-filling code at all), never solves a CAPTCHA, read only, notifies (`EZCATER_NOTIFY_URL`) and pushes `signed_out/captcha/parse_error` on failure. Playwright is optional, for this tool only (`npm install --no-save playwright`). **Still needed:** one session with Matt to set `EZCATER_ORDERS_URL` and the JSON pattern, and a check of ezCater's terms.

---

## 7. POS (Toast) interface

Every POS source implements three methods and returns raw Toast-shaped orders; the allowlist (§5) is the only thing that touches them.
```
ordersForBusinessDate(date, {asOf}) -> Order[]   throws PosUnavailable if unknown
scheduledOrders(fromDate, toDate)   -> Order[]   future orders by promised date
isClosed(date)                      -> boolean   POS confirms zero activity because closed
```
`POS_SOURCE=fake` (sample/demo) or `toast`. **`sources/pos/toast.js` is the live, read-only Toast reader** (logic reused from the sister restaurant's working Toast code, none of its data or IDs): `POST /authentication/v1/authentication/login` with `TOAST_MACHINE_CLIENT` client credentials, token cached until 60 s before `expiresIn` and refreshed once on a 401; `GET /orders/v2/ordersBulk?businessDate=YYYYMMDD&pageSize=100&page=N` until a short page, header `Toast-Restaurant-External-ID`, 250 ms between pages (5 requests/s limit), `Retry-After` on 429 and exponential backoff on 5xx/network errors (5 tries), 403 reported as a missing scope; the restaurant's `closeoutHour`/`timeZone` are compared with the config once and a mismatch is logged. Scheduled orders are read on their promised business date (`approvalStatus` FUTURE/APPROVED/NEEDS_APPROVAL). A zero-order day is `closed` only if the config hours say closed, otherwise `missing`. Credentials come only from `TOAST_CLIENT_ID`, `TOAST_CLIENT_SECRET`, `TOAST_RESTAURANT_GUID` (and optional https `TOAST_API_HOST`). Tested against recorded-shape stubs (paging, token expiry, 401, 429, 5xx, PII, nightly end to end). **Confirm with the store's real key:** the client's scopes and how scheduled orders appear, then reconcile one closed day with Toast's Sales Summary.

Different measures (net vs gross, POS A vs POS B, Toast vs ezCater) are never added together.

---

## 7A. Clover history (older sales from before Toast)

Some stores have years of sales in Clover that Toast never saw. Those days make the seasonal adjustment and the weather measurement much better (a full year back is what the seasonal factor needs), so the dashboard can import them. **Toast API access is required for every store; Clover only adds older history on top of it.** Most stores are expected to have Clover API access, and that is the first choice. Only two ways in, both read-only, in this order:

**Clover API client status:** Galla's Command Center never read from Clover, so `clover-api.js` was newly written for this repository (not reused from Galla's code) and has **not yet run against a real Clover account**. Run it with `--dry-run` first and check its totals against Clover's own reports before importing for real. Clover is for history from before Toast only; Toast wins wherever the two overlap; a store without Clover API access uses the CSV fallback (2). The Toast reader and ezCater webhook, by contrast, use the same logic that already runs at Galla's (logic only, no Galla's data).

1. **First choice: Clover API access (expected for most stores; implemented in `sources/history/clover-api.js`, tested with stubs).** Merchant ID + a **read-only** token (Orders and Payments read). Calls `GET https://api.clover.com/v3/merchants/{mId}/orders?filter=createdTime>=..&filter=createdTime<..&expand=payments&limit=1000&offset=N` in 85-day windows (Clover's time filters return at most 90 days per request), `limit=1000` + `offset` paging, waits `Retry-After` (at least 1 s, then doubling) on 429 as Clover requires (16 requests/s per token), retries 5xx, stops at once on 401/403. **Built to Clover's documentation and tested with stubs, but it has never run against a real merchant**, so field meanings stay marked CONFIRM. First run must be `node jobs/import-clover.mjs --api --from YYYY-MM-DD --dry-run`, reconciled to Clover's own monthly report. A closed Clover account may not issue tokens at all, in which case use the CSV fallback (2).
2. **Fallback: Clover CSV exports (only for a store with no Clover API access; no key).** A manager or Matt exports orders or payments from the Clover web dashboard (Transactions or Reports, Export, CSV, a date range at a time) and drops the files in `data/clover-csv/`. `node jobs/import-clover.mjs [--dry-run]` imports them; the nightly job also re-reads that folder, so dropping a file is enough.

**What the importer reads** (`sources/history/clover-csv.js`; header spelling, case and punctuation are tolerated; the file header documents every accepted alias): order id, date/time, and one amount basis, chosen in this order: a *Net Sales* column; else *Subtotal − Discount*; else *Order Total* (or payment *Amount*) *− Tax* (and *− Tip* if config `history.clover.total_includes_tip` is true); a *Refund* column is subtracted. Rows whose status is void, deleted, cancelled, declined, failed, refunded, open or draft, or marked test mode, are dropped. A repeated order id (line-item or split-payment exports) counts as one order. Dates: ISO, `M/D/YYYY h:mm AM`, `D-Mon-YYYY`, `Mon D, YYYY`; no offset means store local time; `dmy` is a config option; the 4 AM business-day cutoff applies.

**Privacy.** Customer names, emails, phones, card digits, employee names and notes are never read: columns are picked by name, everything else is discarded at parse time, and the stored row has only `net_sales, orders, hourly, quality, origin, source, basis`. Tested with fake CSVs full of PII (`tests/history.mjs`). Keep the original exports outside the repo (they are in `.gitignore` anyway).

**Day quality.** A Clover day with orders is `complete`. A day inside the exported range with no orders is `closed` if the schedule says the store is closed, else `missing` (a CSV cannot tell "closed" from "not exported"), shown "—", never $0.

**Toast wins.** Rank: Toast complete > Toast closed > Clover complete > Clover closed > missing. The higher rank owns the day; where a losing Clover figure disagreed with Toast it is kept on the row as `also` for reconciliation. Toast is only asked for days on or after `history.toast_start`; where Toast has nothing for a day Clover has, Clover stays and the row is marked `toast_tried` so Toast is not re-asked every night. Re-importing is idempotent.

**Reconcile before trusting.** The importer prints monthly net sales per file. Compare at least one full month with Clover's own Sales Summary; if the numbers differ by tax or tip, change `total_includes_tip` or ask for an export with a *Net Sales* column. After importing, set `history.earliest_day` to the first Clover day; the weather archive then extends back to match (`node jobs/weather-archive.mjs --from <day>` or the daily job).

---

## 8. Branding (Henri's)

Taken from the live site `https://www.henrisbakery.com/` (computed styles, 2026-12-04). For the proof of concept only; owner's OK needed for wider use; sources in `ASSETS.txt`.

| Token | Hex | Use |
| --- | --- | --- |
| Teal | `#02594E` | headings, header bar, strong chart bars, buttons |
| Nav teal | `#06594E` | site nav bar |
| Dark teal | `#022E28` | big numbers, dark accents, header bottom border |
| Mint | `#ADD3CE` | light bars, tints, "past" fade |
| Sage | `#6BAFA6` | secondary tint |
| Mist | `#E5F1F0` | pale fills, hover |
| Ink | `#0D0C0C` | body text |
| Link blue | `#0A4F8A` | links, focus ring |
| Grey | `#666666` | muted text (dashboard uses `#4F5F5C` for contrast) |
| Page tint / line | `#F2F7F6` / `#D5E6E3` | derived from mist |
| ezCater orange | `#E8620C` | **not Henri's brand**: the ezCater tag only (functional) |

**Fonts:** Outfit (body, numbers) and Voltaire (headings, uppercase, letter-spacing ~1 px) — the two fonts the site loads; both SIL Open Font License from Google Fonts. Self-host the latin woff2 files (`/assets/fonts/`) so CSP stays `'self'`.
**Logo:** white-on-transparent "HENRI'S BAKERY & DELI · SINCE 1929" (1394×806): `https://popmenucloud.com/kegziasw/ec6e2a87-8666-40f1-87b0-5113bded1486.png` (the "white logo" in the store page's schema.org data). Use on the teal header, ~46 px high (36 px on phones). It shows "TM": trademark of Henri's. No photos are used.

---

## 9. Architecture, ports and files

```
Manager's phone/laptop --HTTPS--> Cloudflare edge (Always Use HTTPS + Cloudflare Access: allowed manager emails)
   --Cloudflare Tunnel (NEW tunnel, one route: <subdomain> -> http://localhost:<APP_PORT>)--> 
   the PoC host (Windows): app on 127.0.0.1:<APP_PORT>  ==> verifies the Access JWT itself, fail closed
        reads: data/history.json (daily store), weather.json (NWS), shared-data/weather/<set>/ + weather-archive.json, weather-effect.json, ezcater.json, events (Sheet CSV)
        outbound only: Toast API, api.weather.gov, archive-api.open-meteo.com, Google Sheet CSV
   ezCater (with API access) --POST /webhooks/ezcater (HMAC signature; Access bypass for this path only)--> app
   ezCater reader fallback (machine with signed-in browser profile) --POST /ingest/ezcater (bearer key)--> app
```
- **Ports** (loopback only; one pair per store; do not collide with other Command Centers on the same machine, e.g. another Command Center): Buckhead app **3120**, cloudflared metrics **20242**; next stores 3121/20243, 3122/20244, …
- **App routes:** `GET /` (index.html filled from the store config, + allowlisted assets), `/api/summary`, `/api/bookings`, `/api/events`, `/api/health` (mode and sign-in status only), `POST /webhooks/ezcater` (HMAC signature), `POST /ingest/ezcater` (own bearer key). Everything else 404; non-GET/POST 405.
- **Headers:** `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, CSP `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`.
- **Interfaces to keep clean** (so a Cloudflare move is easy): `PosReader` (§7), `HistoryStore` get/put/all (JSON file now, D1/SQLite later), the pure functions in `lib/morning.js`, `lib/forecast.js`, `lib/weather-effect.js`, `lib/allowlist.js`, `lib/ezcater-feed.js` ingest/view.
- **No OS-specific scheduler:** the server runs the morning jobs in-process (history 4:30 AM ET, weather every 3 h, archive + analysis once a day), so it behaves the same on Windows, macOS and Linux. Run it as a service with NSSM/WinSW (Windows), `launchd` (macOS) or systemd (Linux), restart on failure.
- **Env vars:** `STORE_CONFIG, PORT, HENRIS_DATA_DIR, POS_SOURCE, TOAST_CLIENT_ID, TOAST_CLIENT_SECRET, TOAST_RESTAURANT_GUID, TOAST_API_HOST (optional), CLOVER_MERCHANT_ID, CLOVER_API_TOKEN, EZCATER_WEBHOOK_SECRET, EZCATER_API_TOKEN, EZCATER_INGEST_SHA256, EVENTS_CSV_URL, ACCESS_TEAM_DOMAIN, ACCESS_AUD, WEATHER_OFFLINE`; `REQUIRE_ACCESS` only for fake sample data; `HENRIS_NOW` (demo/test clock only; refused with real data).

---

## 10. Hosting

**Phase 1 — proof of concept on the owner's Windows machine (the PoC host), published on a subdomain of the owner's Cloudflare zone, for Dino to evaluate.**
1. Node.js LTS; app in `C:\HenrisDashboard\app`; data in `C:\ProgramData\HenrisDashboard\data` (`HENRIS_DATA_DIR`; ACL Administrators + service account). Service via NSSM/WinSW (auto-start, restart on failure). Power plan: never sleep; Windows Update active hours at night.
2. **Tunnel: a NEW tunnel (Matt is creating it), never another site's or any shared tunnel.** One tunnel per site: its own token, own connector, own routes, own metrics port. A shared token once let two machines serve one hostname. Matt installs the connector (`cloudflared service install <token>`, token pasted by Matt, never shown to a bot) with exactly one public hostname → `http://localhost:<APP_PORT>`. Creating the hostname adds a DNS record: Matt approves it.
3. **Sign-in: Cloudflare Access** in front of the subdomain (self-hosted app; allow list = managers' emails + Matt + Dino; email one-time PIN or Google; 12 h session; free for small teams). Create it **before** the hostname goes live. Copy its AUD tag into `ACCESS_AUD`, team domain into `ACCESS_TEAM_DOMAIN`. **This is mandatory and cannot be switched off:** with any real data source (Toast/Clover/ezCater/events settings or Clover CSVs) the server refuses to start (exit 2, plain message) until both are set and well-formed (`lib/mode.js`); `REQUIRE_ACCESS` only matters for fake sample data. If the store uses the ezCater webhook, add an Access **bypass** policy for `POST /webhooks/ezcater` only. The app verifies the `Cf-Access-Jwt-Assertion` RS256 signature, audience, issuer and expiry on every request except `/api/health` and the ezCater push.
4. **Preflight before publishing and after any tunnel change:** `node deploy/preflight.mjs --metrics 127.0.0.1:20242` must say "Safe to publish": the app reports live mode with Access enforced (or demo; sample mode always fails), the ezCater webhook refuses GET and unsigned POSTs, every content path (including `//api/x` and `/%61pi/x`) returns 401 signed-out, and every tunnel ingress rule points only at `http://localhost:<APP_PORT>` (plus an `http_status` catch-all), private-network routing off. Anything else: `cloudflared service stop` and fix.
5. Monitoring: an external check that the hostname shows the Access login (not content) when signed out; a daily note if data is stale. Stop switch: stop the tunnel service or the app service.
6. Backups (off the machine, encrypted): the data folder, config, the service environment (encrypted). Test a restore once.

**Phase 2 — move to Cloudflare (more likely) or Dino's Mac mini.**
- *Cloudflare:* static assets → Workers static assets; `server.js` routes → one Worker `fetch` handler (pure `lib/` functions move as-is; swap `node:crypto` hashing for WebCrypto); `HistoryStore` → D1 table `days(day PK, quality, net_sales, orders, hourly_json, saved_at)`; ezcater/weather/effects files → KV or D1; in-process timers → Cron Triggers (4:30 AM ET is 09:30 UTC in winter, 08:30 UTC in summer: run hourly and let the code decide); Toast secrets via `wrangler secret put` (Matt types them); mind Worker CPU/subrequest limits: backfill history once offline, then read only yesterday + today. Cloudflare Access and `lib/access.js` stay. The tunnel and its DNS record go away. **The ezCater browser script cannot run in a Worker**: keep it on a local machine pushing to the Worker, or replace it with ezCater's API + signed webhook.
- *Mac mini:* the same Node app under `launchd`; tunnel via `cloudflared service install` on macOS; same preflight.

---

## 11. Build order and acceptance checks

Build in this order and report to Matt after each step: (1) config + fake data + math, (2) page, (3) PII allowlist + tests, (4) weather archive + analysis + forecast wiring, (5) branding, (6) ezCater feed, (7) sign-in + preflight, (8) real Toast reader, (9) publish.

**Acceptance checks** (the app's `npm test` runs 220: acceptance/PII/ezCater feed 31, weather/seasonal 33, Access JWT 11, Clover CSV+API 49, Toast reader 23, ezCater webhook+reader 35, run modes/webhook/preflight 30, store config 8):
- [ ] Yesterday's net sales match the POS's own report for that day (real data: reconcile one closed day).
- [ ] A closed holiday shows $0 and closed, and the month is not marked partial because of it.
- [ ] A missing day shows "—" (never $0), flags the month partial, and blocks the precise projection and pace.
- [ ] Month pace compares the same weekdays 4 weeks earlier.
- [ ] Forecast = baseline × seasonal × weather; baseline is the 6-weekday median; seasonal off or under ~13 months of history → plain median.
- [ ] A weather multiplier is applied only where it was measured on the store's **real** sales with ≥ 15 days, a 95% interval excluding 1.0 and ≥ 3% effect; otherwise the page says "weather effect not yet measured" or "no clear effect". Test results written to `data/weather-report.md`. Positive control (planted effect found) AND null/confound controls (no effect found).
- [ ] Today's booked orders exclude orders placed today.
- [ ] Test data containing a customer name, phone, email, address, note and card digits: none reach any page or API response; positive control proves the data had them.
- [ ] An ezCater order shows up within ~15 minutes, tagged, under the right day, and is not added to the POS totals.
- [ ] With the ezCater session signed out, the page shows "couldn't read · last updated <time>", the script stops, Matt is told.
- [ ] Signed out, every page and API path is 401 (including `//api/x`, `/%61pi/x`); wrong audience, expired, wrong issuer, tampered and foreign-key tokens are refused; unreachable key server fails closed; a valid token works (positive control).
- [ ] Tunnel preflight passes (only route is the app's port).
- [ ] With any real data source and no complete Access config the server refuses to start (non-zero exit); with it, every content path needs a valid token; demo keeps its passcode gate.
- [ ] A second store config renders its own name in the title, header and footer, with no other store's name anywhere in the HTML or API output.
- [ ] No AI tokens used by any refresh (the dashboard makes no AI calls by construction; check provider usage over a day if any key exists).
- [ ] 390 px and 1280 px screenshots: no sideways scroll, no console errors. Save to `screenshots-review/`.

---

## 12. Pitfalls (from Henri's Buckhead and the sister restaurant's launch)

1. **Month to date on the same calendar dates** mixes weekdays and gives a wrong pace. Compare same weekdays 28 days earlier.
2. **Holiday closure treated as "missing"** marks a whole month partial. Closed = $0; missing = "—".
3. **Showing all of today's orders as "booked"** floods the list with walk-ins. Only orders placed before today.
4. **Weather sounds important but must be measured.** In Henri's fake-data trial, the first analysis "found" a −9% hot-day effect and cold-day effects that were really **seasonality** (history started in July, hot days clustered in summer, the fake data had month-sized steps and no weather effect at all). Fixes that stopped it: a baseline with ≥ 2 neighbours on each side, flagged days kept out of the baseline, and month-matched comparison to normal days. **Always keep a "no weather effect, strong seasonality" control in the tests.** (The sister restaurant's single measured heat effect came from a simpler method; if you can, re-run it with the month-matched method before trusting it for another store.)
5. **Heat comes in waves:** many hot days have no clean baseline neighbours, so usable hot days ≪ hot days. Report both numbers.
6. **A seasonal adjustment learned on noisy data can add noise.** Dead band, shrink and clamp exist for that; backtest before and after.
7. **A one-sided baseline at the edge of the history** (first or last weeks) biases ratios. Require both sides.
8. **Test setups lie.** A locked account or bad allow-list makes every refusal look like a pass. Always include a positive control that must succeed.
9. **Health checks send the real `Host` header.** A proxy that refuses unknown hosts breaks checks that use `localhost`.
10. **The tunnel pointed at an ungated port** once exposed a site for minutes. Route only to the app's gated port; run the preflight; keep other ports unrouted.
11. **A shared tunnel token** let two machines serve one hostname. One tunnel per site.
12. **DHCP address changes** break saved addresses; the Windows PoC uses localhost only, but reserve addresses for anything on a LAN.
13. **Cloudflare challenge pages** block plain `curl` on henrisbakery.com; use a real browser (Playwright) to read store pages; use `domcontentloaded`, not `networkidle` (the site never goes idle).
14. **Store listings disagree** on hours (Eater, Postmates, Atlanta Eats). Trust the store's own schema.org data and confirm with the store.
15. **The first deploy health check can fail once** while the service restarts: retry, then judge.
16. **Editing a running app's data files from another process** can overwrite fresh values. Write files atomically (temp + rename) and keep one writer per file.
17. **Raw Markdown or HTML from data** looks robotic and is unsafe: render with `textContent` only.
18. **Fake data must never look real:** banner on the page, `FAKE` in source names, effects measured on fake data ignored when the POS is real.

---

## 13. What each new store must provide (checklist)

**Each store provides only these:**

1. **Required: a Toast read-only API key** (client ID and secret for a read-only orders/config scope), **plus the restaurant GUID if Toast requires it** (it does for the orders endpoints: `Toast-Restaurant-External-ID`). Matt enters them into the service environment; they never go in a file in the repo or in chat.
2. **Expected for most stores: Clover API access** for older sales history, a Clover **read-only** API token (Orders and Payments read) + merchant ID (§7A). This is the first choice. **Fallback, only for a store with no Clover API access:** Clover CSV exports of orders/payments (§7A). Toast wins on every day both systems have.

**The bot finds everything else itself** and fills `config/<store>.json`: address, coordinates, timezone, weekly hours, holiday hours, and the weather set (`metro-atlanta` for metro stores, `null` = own pull for Clayton/out-of-metro, §4.4a), all from the store's page on henrisbakery.com (§3), then validates it with `tools/check-config.mjs` and shows the filled config to Matt before go-live. Managers are never asked for facts the website already states.

**Set up by Matt/Dino (not by the store):**

| # | Item | Notes |
| --- | --- | --- |
| a | **Owner's written OK (Dino)** | Managers may see sales and booking totals; whether customer names are ever shown (default never); OK to use the logo/colors beyond the proof of concept. |
| b | **Manager emails** (Cloudflare Access allow list) | Each person signs in with a one-time PIN or Google. |
| c | **Subdomain** and a **NEW Cloudflare tunnel** + Access app | One tunnel and one port pair per store; never reuse another site's tunnel. |
| d | **Host machine** | PoC: the PoC host (Windows, never sleeps, auto-start service). Later: Cloudflare, or Dino's Mac mini. |
| e | **ezCater (optional)** | Whether the store has an ezCater account; which machine holds the signed-in browser profile; confirmation that ezCater's terms allow automated reading; a way to tell Matt when it stops. Ask ezCater for API access in parallel. |
| f | **Events (optional)** | A Google Sheet (`date,time,title,notes`) shared as a "publish to web as CSV" link. |
| g | **History sanity check** | About 13 months of daily sales help the seasonal adjustment and 4–5 months any weather measurement. Toast can backfill by business date; Clover fills what Toast lacks. |

---

## 14. Worked example: Henri's Buckhead (state as of 2026-12-04)

- Store: 56 East Andrews Dr NW, Atlanta 30305; (404) 237-0202; Mon–Sat 7–5, closed Sun; holiday hours as in §3. Sources: `https://www.henrisbakery.com/buckhead`, `https://catering.henrisbakery.com/online/viewAllLocations`, `https://atlanta.eater.com/venue/104447/henri-s`.
- POS: Toast (per Matt). Online ordering on the site is Popmenu; catering ordering is the MONKEY Catering Platform; neither is the POS.
- Built: full dashboard on **fake** Toast-shaped data (clearly bannered), live Toast reader, Clover API + CSV history, ezCater webhook + Playwright reader, mandatory Access in live mode, per-store config with no hard-coded store; 220 passing checks; screenshots in `screenshots-review/`; shared metro-Atlanta weather archive saved (886 days, 2024-07-01 → 2026-12-03, §4.4a).
- **Needs real inputs to confirm (code is done):** the Toast key (scopes, scheduled orders, reconcile one closed day), a Clover read-only token (first `--dry-run` reconciliation; refunds not yet subtracted), ezCater API access for the webhook (header/event/field names) or one session with Matt for the reader (orders URL + JSON pattern, ezCater's terms), the Access app (team domain + AUD) + new tunnel + subdomain, the events sheet, Dino's OK. Real weather-vs-sales measurement needs real sales. What each store must provide is §13.

*Nothing in this document contains secrets, customer data, or another restaurant's sales numbers.*
