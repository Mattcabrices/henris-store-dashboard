// Henri's managers' morning dashboard. Plain Node (no dependencies, Windows/macOS/Linux). Listens on 127.0.0.1 only;
// in production it sits behind Cloudflare Access and is reached only through the Cloudflare tunnel. No AI anywhere.
// LIVE mode (any real data source) refuses to start without a complete Cloudflare Access setup: see lib/mode.js.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { addDays, businessDay, CONFIG, CONFIG_FILE, DATA_DIR, etParts, now, openHours, readJSON, ROOT } from './lib/util.js';
import { JsonHistoryStore } from './lib/store.js';
import { buildMorning } from './lib/morning.js';
import { refreshWeather, weatherView, effectsForForecast } from './lib/weather.js';
import { refreshArchive } from './lib/weather-archive.js';
import { runAnalysis } from './jobs/weather-effect.mjs';
import { projectBookings } from './lib/allowlist.js';
import { ezView, ingest, keyMatches } from './lib/ezcater-feed.js';
import { eventsView } from './lib/events.js';
import { posReader } from './sources/pos/index.js';
import { summarize } from './sources/pos/interface.js';
import { saveFinishedDays } from './jobs/nightly.mjs';
import { verifyAccess } from './lib/access.js';
import { demoConfig, demoSignedIn, handleDemoLogin, LOGIN_HTML } from './lib/demo-gate.js';
import { resolveMode } from './lib/mode.js';
import { enqueue, MAX_BODY as EZ_WEBHOOK_MAX, processQueue, verifySignature } from './lib/ezcater-webhook.js';

// Fail closed before anything else runs: a refused start exits non-zero with a plain message (no stack, no secrets).
let MODE, DEMO;
try {
  MODE = resolveMode(process.env, { dataDir: DATA_DIR, csvDir: CONFIG.history?.clover?.csv_dir });
  DEMO = demoConfig(); // null unless DEMO_PUBLIC=1; throws (refuses to start) if any real source is configured
} catch (e) { console.error(`${new Date().toISOString()} ${e.message}`); process.exit(2); }

const PORT = Number(process.env.PORT || 3120), HOST = '127.0.0.1';
const PUB = path.join(ROOT, 'public');
const FILES = { '/assets/henris-logo-white.png': ['assets/henris-logo-white.png', 'image/png'], '/assets/fonts/outfit-latin.woff2': ['assets/fonts/outfit-latin.woff2', 'font/woff2'],
  '/assets/fonts/voltaire-latin.woff2': ['assets/fonts/voltaire-latin.woff2', 'font/woff2'], '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
const HEAD = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// index.html is a template: store name/location come from the store config at serve time (no store is hard-coded).
const STORE_VARS = { STORE_NAME: CONFIG.name, STORE_SHORT: CONFIG.short_name || CONFIG.name, STORE_LOCATION: CONFIG.location, STORE_LOCATION_UPPER: String(CONFIG.location || '').toUpperCase() };
const INDEX_HTML = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in STORE_VARS ? esc(STORE_VARS[k]) : m));
const send = (res, code, obj) => { res.writeHead(code, { ...HEAD, 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const pos = posReader(), history = new JsonHistoryStore();
const log = (...a) => console.log(new Date().toISOString(), ...a);

// --- live today (cached ~90 s; the last good copy is kept with its real time when the POS fails) ---
let live = { at: 0, view: null, error: null };
async function liveToday() {
  if (Date.now() - live.at < 90e3 && live.view) return live;
  const t = now(), today = businessDay(t);
  try {
    const s = summarize(await pos.ordersForBusinessDate(today, { asOf: t }));
    live = { at: Date.now(), view: { business_date: today, retrieved_at: t.toISOString(), net_sales: s.net_sales, orders: s.orders }, error: null };
  } catch (e) { live = { ...live, at: Date.now(), error: e.name === 'PosNotConfigured' ? 'POS not connected yet' : 'Could not reach the POS' }; }
  return live;
}
// --- bookings (cached 15 min) ---
let book = { at: 0, days: null, error: null };
async function bookings() {
  if (Date.now() - book.at < 15 * 60e3 && book.days) return book;
  const today = businessDay(now()), to = addDays(today, 7);
  try { book = { at: Date.now(), days: projectBookings(await pos.scheduledOrders(today, to), today, today, to), error: null, retrieved_at: new Date().toISOString() }; }
  catch (e) { book = { ...book, at: Date.now(), error: 'Could not read booked orders' }; }
  return book;
}

async function summary() {
  const today = businessDay(now()), [l] = [await liveToday()];
  history.reload();
  const wx = weatherView(today);
  const m = buildMorning(history.all(), today, { weatherFlags: wx.flags, effects: effectsForForecast() });
  const hrs = openHours(today), t = etParts(now());
  return { restaurant: { name: CONFIG.name, short_name: CONFIG.short_name || CONFIG.name, location: CONFIG.location, timezone: CONFIG.timezone, pos: pos.name, fake: pos.name.startsWith('FAKE') },
    business_date: today, now_iso: now().toISOString(), now_hour: t.hour, open_hours: hrs, generated_at: new Date().toISOString(),
    live: l.view && l.view.business_date === today ? l.view : null, live_error: l.error,
    ...m, weather: (({ effects, ...rest }) => rest)(wx) };
}

async function readBody(req, max) {
  let n = 0; const parts = [];
  for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error('too big'), { code: 413 }); parts.push(c); }
  return Buffer.concat(parts).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); const p = url.pathname;
    // ezCater push: its own bearer key (it comes from the local reader script, not a browser).
    if (DEMO) { // public FAKE-data demo: passcode gate instead of Cloudflare Access
      const open = FILES[p] && (p === '/style.css' || p.startsWith('/assets/'));
      if (req.method === 'POST' && p === '/demo-login') return handleDemoLogin(req, res, DEMO, HEAD);
      if (p === '/ingest/ezcater' || p === '/webhooks/ezcater') { req.resume(); return send(res, 403, { error: 'disabled in demo' }); }
      if (!open && p !== '/api/health' && !demoSignedIn(req)) {
        req.resume();
        if (p.startsWith('/api/')) return send(res, 401, { error: 'passcode required' });
        res.writeHead(401, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8' }); return res.end(LOGIN_HTML());
      }
    }
    // ezCater webhook (preferred ezCater path): public on purpose (ezCater cannot sign in to Access), so it is protected by
    // its HMAC signature instead. POST only, 64 KB cap, nothing is returned but an acknowledgement.
    if (p === '/webhooks/ezcater') {
      if (req.method !== 'POST') { req.resume(); return send(res, 405, { error: 'POST only' }); }
      if (!process.env.EZCATER_WEBHOOK_SECRET) { req.resume(); return send(res, 404, { error: 'not found' }); }
      let raw; try { raw = await readBody(req, EZ_WEBHOOK_MAX); } catch (e) { return send(res, e.code === 413 ? 413 : 400, { error: 'body' }); }
      const v = verifySignature(raw, req.headers['x-ezcater-signature'], process.env.EZCATER_WEBHOOK_SECRET);
      if (!v.ok) { log('ezcater webhook rejected:', v.reason); return send(res, 401, { error: 'signature' }); }
      let ev; try { ev = JSON.parse(raw); } catch { return send(res, 400, { error: 'json' }); }
      const q = enqueue(ev); setImmediate(() => processQueue({ log }).catch((e) => log('ezcater queue:', e.message)));
      return send(res, q.duplicate ? 200 : 202, { ok: true, duplicate: q.duplicate });
    }
    if (req.method === 'POST' && p === '/ingest/ezcater') {
      const stored = process.env.EZCATER_INGEST_SHA256 || readJSON('ezcater-ingest.json')?.sha256;
      if (!keyMatches(req.headers.authorization, stored)) { req.resume(); return send(res, 401, { error: 'key' }); }
      if (!/^application\/json/.test(req.headers['content-type'] || '')) { req.resume(); return send(res, 415, { error: 'json only' }); }
      let body; try { body = JSON.parse(await readBody(req, 64 * 1024)); } catch (e) { return send(res, e.code === 413 ? 413 : 400, { error: 'body' }); }
      const r = ingest(body); return send(res, r.ok ? 200 : 422, r);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' });
    if (p === '/api/health') return send(res, 200, { ok: true, mode: MODE.mode, access_enforced: Boolean(MODE.access) || Boolean(DEMO) });
    if (MODE.access) { // fail closed: no valid Cloudflare Access token, no content. Always on in live mode.
      let who = null;
      try { who = await verifyAccess(req.headers['cf-access-jwt-assertion'], MODE.access); } catch { who = null; }
      if (!who) return send(res, 401, { error: 'sign in required' });
    }
    if (p === '/') { res.writeHead(200, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8' }); return res.end(INDEX_HTML); }
    if (FILES[p]) { const [f, type] = FILES[p]; res.writeHead(200, { ...HEAD, 'Content-Type': type }); return res.end(fs.readFileSync(path.join(PUB, f))); }
    if (p === '/api/summary') return send(res, 200, await summary());
    if (p === '/api/bookings') { const b = await bookings(); return send(res, 200, { days: b.days, error: b.error, retrieved_at: b.retrieved_at || null, ezcater: ezView(), today: businessDay(now()) }); }
    if (p === '/api/events') return send(res, 200, await eventsView(businessDay(now())));
    return send(res, 404, { error: 'not found' });
  } catch (e) { log('error', e.message); if (!res.headersSent) send(res, 500, { error: 'server' }); }
});

// --- in-process schedule (no cron/systemd needed, so it runs the same on Windows) ---
let lastSavedFor = null, lastArchiveFor = null;
async function morningJobs() {
  const t = now(), today = businessDay(t), { hour, minute } = etParts(t);
  if (lastSavedFor !== today && (hour > 4 || (hour === 4 && minute >= 30) || lastSavedFor === null)) {
    try { await saveFinishedDays({ log }); lastSavedFor = today; } catch (e) { log('history job failed:', e.message); }
  }
  if (process.env.WEATHER_OFFLINE !== '1' && lastArchiveFor !== today) {
    try { await refreshArchive({ to: addDays(today, -1) }); runAnalysis({ log }); lastArchiveFor = today; } catch (e) { log('weather archive/analysis failed:', e.message); }
  }
  const w = readJSON('weather.json');
  if (process.env.WEATHER_OFFLINE !== '1' && (!w || Date.now() - Date.parse(w.retrieved_at) > 3 * 3600e3)) {
    try { await refreshWeather(); log('weather saved'); } catch (e) { log('weather refresh failed:', e.message); }
  }
}
fs.mkdirSync(DATA_DIR, { recursive: true });
await morningJobs();
if (process.env.EZCATER_WEBHOOK_SECRET) setInterval(() => processQueue({ log }).catch(() => {}), 60e3).unref(); // retry failed events
setInterval(morningJobs, 10 * 60e3).unref();
if (DEMO) log('*** DEMO MODE: public demo on FAKE data, Cloudflare Access check replaced by a shared passcode, ezCater push disabled ***');
if (MODE.mode === 'live') log(`LIVE mode (${MODE.reasons.join(', ')}): Cloudflare Access sign-in enforced on every page and API.`);
if (MODE.mode === 'sample') log(`sample mode (fake data, no real source configured)${MODE.access ? ', Access sign-in on' : ': local use only, do not publish'}`);
server.listen(PORT, HOST, () => log(`${CONFIG.short_name || CONFIG.name} ${CONFIG.location} dashboard on http://${HOST}:${PORT} (POS: ${pos.name}, config: ${path.basename(CONFIG_FILE)})`));
