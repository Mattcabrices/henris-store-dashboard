// ezCater READER (Playwright) — the FALLBACK path for a store without ezCater API access. With API access, use the signed
// webhook instead (lib/ezcater-webhook.js, POST /webhooks/ezcater). Plain code, no AI.
//
// What it does, every ~15 minutes (random 0–2 min jitter, never under 10 min, never two at once: lock file):
//   1. opens the caterer's upcoming-orders page in a PERSISTENT, private browser profile that a person signed in to once
//      (headed, by hand). This script NEVER types or stores the ezCater password and has no code path that fills a form.
//   2. listens to the page's OWN background JSON responses (the data the page itself loads); it never clicks anything,
//      so it is read-only (no accept/reject/edit/message).
//   3. if the page is a sign-in page or any CAPTCHA/bot check: it stops, pushes status signed_out/captcha (the dashboard
//      shows "ezCater: couldn't read · last updated …") and notifies Matt. It never tries to solve a CAPTCHA.
//   4. maps the orders to the allowlisted fields only and pushes to the dashboard ONLY when the result changed (hash).
// Before relying on it, confirm ezCater's terms allow this. Playwright is an OPTIONAL dependency for this tool only
// (the dashboard itself has no dependencies):  npm install --no-save playwright && npx playwright install chromium
//
// Settings (environment):
//   EZCATER_PROFILE_DIR        private browser-profile folder (only this user can read it)
//   EZCATER_ORDERS_URL         the caterer's upcoming-orders page (https://...ezcater.com/...)
//   EZCATER_JSON_URL_PATTERN   regex for the page's order-data request (found once with Matt, e.g. "graphql|/orders")
//   DASHBOARD_INGEST_URL       e.g. http://127.0.0.1:3120/ingest/ezcater
//   DASHBOARD_INGEST_KEY_FILE  file holding the push key (never printed)
//   EZCATER_STATE_DIR          where the last hash, lock and last status live (default: next to the profile)
//   EZCATER_NOTIFY_URL         optional: a webhook that receives {text} when reading fails (e.g. a chat incoming webhook)
// Usage: node tools/ezcater-reader.mjs --once      (one read)      node tools/ezcater-reader.mjs      (keeps running)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { etParts, openHours } from '../lib/util.js';

export const SCHEMA = 'henris.ezcater.v1';
const MIN_GAP_MS = 10 * 60e3, BASE_MS = 15 * 60e3, JITTER_MS = 2 * 60e3, LOCK_STALE_MS = 30 * 60e3;

// ---------- pure parts (tested offline) ----------
export function classifyPage({ url = '', html = '' } = {}) {
  const u = String(url).toLowerCase(), t = String(html).toLowerCase();
  if (/captcha|recaptcha|hcaptcha|cf-challenge|are you a robot|verify you are human|unusual traffic/.test(t)) return 'captcha';
  if (/\/(sign[_-]?in|login|users\/sign_in|session)(\b|\/|\?|$)/.test(u) || /<input[^>]+type=["']?password/.test(t)) return 'signed_out';
  return 'ok';
}

const pick = (o, ...keys) => { for (const k of keys) { const v = k.split('.').reduce((a, p) => (a == null ? a : a[p]), o); if (v !== undefined && v !== null && v !== '') return v; } return undefined; };
export function money(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'object') { if (typeof v.subunits === 'number') return v.subunits / 100; if (typeof v.amount === 'number') return v.amount; if (typeof v.cents === 'number') return v.cents / 100; return null; }
  const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null;
}
const looksLikeOrder = (o) => o && typeof o === 'object' && !Array.isArray(o) && pick(o, 'orderNumber', 'order_number', 'number') !== undefined
  && pick(o, 'event.timestamp', 'eventTime', 'event_at', 'deliveryTime', 'event.time', 'catererHandoffFoodTime', 'event.catererHandoffFoodTime') !== undefined;

// Find order objects anywhere in the captured JSON bodies (the page's own API shape is not documented, so search it).
export function findOrders(bodies) {
  const out = [], seen = new Set();
  const walk = (v, depth) => {
    if (depth > 8 || v == null || typeof v !== 'object') return;
    if (looksLikeOrder(v)) { const n = String(pick(v, 'orderNumber', 'order_number', 'number')); if (!seen.has(n)) { seen.add(n); out.push(v); } return; }
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
  };
  for (const b of bodies) walk(b, 0);
  return out;
}

const STATUS = (s) => { const x = String(s || '').toLowerCase(); return /cancel/.test(x) ? 'cancelled' : /reject|declin/.test(x) ? 'rejected' : /accept|confirm|scheduled/.test(x) ? 'accepted' : 'submitted'; };
// One ezCater order -> the push shape (the server's allowlist, lib/allowlist.js ezTicket, is applied again on arrival).
// Customer, company, address, phone, email, notes and instructions are NOT copied.
export function mapOrder(o) {
  const items = pick(o, 'catererCart.orderItems', 'orderItems', 'items', 'lineItems') || [];
  const type = String(pick(o, 'event.orderType', 'orderType', 'fulfillmentType', 'fulfillment') || '').toLowerCase();
  const feeList = pick(o, 'catererCart.feesAndDiscounts') || [];
  const fees = Array.isArray(feeList) && feeList.length ? feeList.reduce((a, f) => a + (money(f?.cost) || 0), 0) : money(pick(o, 'fees', 'deliveryFee', 'totals.deliveryFee'));
  return {
    order_number: String(pick(o, 'orderNumber', 'order_number', 'number')),
    status: STATUS(pick(o, 'status', 'orderStatus', 'state')),
    event_at: pick(o, 'event.timestamp', 'eventTime', 'event_at', 'deliveryTime', 'event.time', 'event.catererHandoffFoodTime', 'catererHandoffFoodTime'),
    headcount: Number(pick(o, 'event.headcount', 'headcount', 'headCount')) || null,
    fulfillment: /pick|takeout/.test(type) ? 'pickup' : /deliver/.test(type) ? 'delivery' : null,
    items: (Array.isArray(items) ? items : []).slice(0, 60).map((i) => {
      const q = Number(pick(i, 'quantity', 'qty')) || null, tot = money(pick(i, 'totalInSubunits', 'total', 'totalPrice'));
      return { name: pick(i, 'name', 'itemName', 'menuItem.name'), quantity: q, price: money(pick(i, 'price', 'unitPrice')) ?? (tot !== null && q ? Math.round((tot / q) * 100) / 100 : null),
        options: (pick(i, 'customizations', 'options', 'modifiers') || []).map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean) };
    }),
    subtotal: money(pick(o, 'totals.subTotal', 'subtotal', 'subTotal')), fees: fees ?? null, tax: money(pick(o, 'totals.salesTax', 'tax', 'salesTax')),
    tip: money(pick(o, 'totals.tip', 'tip')), total: money(pick(o, 'totals.customerTotalDue', 'total', 'orderTotal')),
  };
}

export const hashOrders = (orders) => crypto.createHash('sha256').update(JSON.stringify(orders)).digest('hex');
export function nextDelayMs(rand = Math.random) { return Math.max(MIN_GAP_MS, BASE_MS + Math.floor(rand() * JITTER_MS)); }

// Read during open hours (from 2 h before opening, so morning orders are there) and once early (5 AM hour) every day,
// including closed days, so tomorrow's orders are known. Hours come from the store config.
export function shouldRun(d = new Date()) {
  const p = etParts(d), h = openHours(p.date);
  if (p.hour === 5) return true;
  return Boolean(h) && p.hour >= h[0] - 2 && p.hour < h[1];
}

// Lock file so two runs never overlap (a lock older than 30 min is treated as stale: crashed run).
export function takeLock(file, nowMs = Date.now()) {
  try { const st = fs.statSync(file); if (nowMs - st.mtimeMs < LOCK_STALE_MS) return false; fs.rmSync(file, { force: true }); } catch {}
  try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); return true; } catch { return false; }
}
export const dropLock = (file) => { try { fs.rmSync(file, { force: true }); } catch {} };

// ---------- one read (browser, push and notify are injectable for tests) ----------
export async function runOnce(o = {}) {
  const cfg = {
    profile: o.profile ?? process.env.EZCATER_PROFILE_DIR, ordersUrl: o.ordersUrl ?? process.env.EZCATER_ORDERS_URL,
    jsonPattern: new RegExp(o.jsonPattern ?? process.env.EZCATER_JSON_URL_PATTERN ?? 'a^'), pushUrl: o.pushUrl ?? process.env.DASHBOARD_INGEST_URL,
    keyFile: o.keyFile ?? process.env.DASHBOARD_INGEST_KEY_FILE, notifyUrl: o.notifyUrl ?? process.env.EZCATER_NOTIFY_URL,
  };
  const stateDir = o.stateDir ?? process.env.EZCATER_STATE_DIR ?? (cfg.profile ? path.join(path.dirname(path.resolve(cfg.profile)), 'ezcater-reader-state') : null);
  if (!cfg.profile || !cfg.ordersUrl || !cfg.pushUrl || !cfg.keyFile || !stateDir) throw new Error('not configured (see the settings at the top of tools/ezcater-reader.mjs)');
  if (!/^https:\/\//.test(cfg.ordersUrl)) throw new Error('EZCATER_ORDERS_URL must be https');
  fs.mkdirSync(stateDir, { recursive: true });
  const F = { hash: path.join(stateDir, 'last-hash.txt'), lock: path.join(stateDir, 'reader.lock'), status: path.join(stateDir, 'last-status.txt') };
  const fetchFn = o.fetchFn ?? fetch;
  const push = o.push ?? (async (body) => {
    const key = fs.readFileSync(cfg.keyFile, 'utf8').trim();
    const r = await fetchFn(cfg.pushUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`push ${r.status}`);
  });
  const notify = o.notify ?? (async (text) => {
    console.error(new Date().toISOString(), 'NOTIFY:', text);
    if (cfg.notifyUrl) { try { await fetchFn(cfg.notifyUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000) }); } catch {} }
  });
  const launch = o.launch ?? (async () => {
    let pw; try { pw = await import('playwright'); } catch { throw new Error('Playwright is not installed on this machine (optional, reader only): npm install --no-save playwright && npx playwright install chromium'); }
    return pw.chromium.launchPersistentContext(cfg.profile, { headless: true });
  });
  if (!takeLock(F.lock)) return 'locked';
  const lastStatus = (() => { try { return fs.readFileSync(F.status, 'utf8').trim(); } catch { return 'ok'; } })();
  const fail = async (status, why) => {
    await push({ schema: SCHEMA, status, read_at: new Date().toISOString() }).catch(() => {});
    if (lastStatus !== status) await notify(`ezCater reader: ${why}. The dashboard shows "couldn't read" and keeps the last good orders.`);
    fs.writeFileSync(F.status, status); return status;
  };
  let ctx;
  try {
    ctx = await launch();
    const page = ctx.pages?.()[0] || await ctx.newPage();
    const bodies = [];
    page.on('response', async (r) => { try { if (cfg.jsonPattern.test(r.url()) && /json/.test(r.headers()['content-type'] || '')) bodies.push(await r.json()); } catch {} });
    try { await page.goto(cfg.ordersUrl, { waitUntil: 'networkidle', timeout: 60000 }); }
    catch { return await fail('unreachable', 'the orders page did not load'); }
    const kind = classifyPage({ url: page.url(), html: await page.content() });
    if (kind === 'captcha') return await fail('captcha', 'ezCater showed a CAPTCHA / bot check (not solved: a person must open the profile and continue)');
    if (kind === 'signed_out') return await fail('signed_out', 'ezCater is signed out (a person must sign in once in the reader profile; the script never types the password)');
    const found = findOrders(bodies);
    if (!bodies.length || (!found.length && !bodies.some((b) => JSON.stringify(b).match(/"orders?"\s*:\s*\[\s*\]/)))) return await fail('parse_error', 'no order data recognised on the page (ezCater may have changed it)');
    const orders = found.map(mapOrder);
    const hash = hashOrders(orders);
    if (lastStatus === 'ok' && fs.existsSync(F.hash) && fs.readFileSync(F.hash, 'utf8') === hash) return 'unchanged';
    await push({ schema: SCHEMA, status: 'ok', read_at: new Date().toISOString(), orders });
    fs.writeFileSync(F.hash, hash); fs.writeFileSync(F.status, 'ok');
    if (lastStatus !== 'ok') await notify('ezCater reader: reading again normally.');
    return 'pushed';
  } catch (e) {
    return await fail('unreachable', `reader error (${String(e.message).slice(0, 120)})`);
  } finally { try { await ctx?.close(); } catch {} dropLock(F.lock); }
}

// ---------- loop ----------
async function main() {
  if (process.argv.includes('--once')) { console.log(await runOnce()); return; }
  for (;;) {
    if (shouldRun()) { try { console.log(new Date().toISOString(), await runOnce()); } catch (e) { console.error(new Date().toISOString(), e.message); } }
    await new Promise((r) => setTimeout(r, nextDelayMs()));
  }
}
if (process.argv[1]?.endsWith('ezcater-reader.mjs')) main().catch((e) => { console.error(e.message); process.exit(1); });
