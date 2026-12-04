// ezCater reader — DESIGN SKELETON, NOT RUN. Runs on the machine that holds the signed-in ezCater browser profile.
// Plain code, no AI: loads the caterer's upcoming-orders page with a PERSISTENT Playwright profile, captures the page's
// own JSON responses, keeps only the handoff 4.3 fields, and pushes to the dashboard only when the result changed.
//
// Safety rules (handoff 4.2): never stores or types the ezCater password; stops on the sign-in page or any CAPTCHA/bot
// check and tells Matt; read only (never clicks accept/reject/edit/message); profile folder stays private.
// Schedule: every ~15 min during open hours + once early morning, 1–2 min random jitter, never <10 min, never parallel
// (use a lock file). Before relying on it, confirm ezCater's terms allow automated access.
//
// TODO at build time (one session, with Matt): find the upcoming-orders URL and the JSON request it makes, then fill in
// ORDERS_PAGE, isOrdersResponse() and mapOrder(). Until then this file only documents the shape.
import fs from 'node:fs';
import crypto from 'node:crypto';

const PROFILE = process.env.EZCATER_PROFILE_DIR;           // e.g. C:\Users\<you>\ezcater-profile (private folder)
const ORDERS_PAGE = process.env.EZCATER_ORDERS_URL;         // TODO: caterer upcoming-orders page
const PUSH_URL = process.env.DASHBOARD_INGEST_URL;          // e.g. http://127.0.0.1:3120/ingest/ezcater
const KEY_FILE = process.env.DASHBOARD_INGEST_KEY_FILE;     // file readable only by this user; never printed
const STATE = process.env.EZCATER_STATE_FILE || 'ezcater-last-hash.txt';

const isOrdersResponse = (_url) => false;                   // TODO
const mapOrder = (o) => ({                                   // TODO: map ezCater's JSON to these fields ONLY
  order_number: o.orderNumber, status: o.status, event_at: o.eventTime, headcount: o.headcount, fulfillment: o.fulfillmentType,
  items: (o.items || []).map((i) => ({ name: i.name, quantity: i.quantity, price: i.price, options: i.options })),
  subtotal: o.subtotal, fees: o.fees, tax: o.tax, tip: o.tip, total: o.total });

async function push(body) {
  const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
  const r = await fetch(PUSH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`push ${r.status}`);
}

export async function runOnce() {
  if (!PROFILE || !ORDERS_PAGE || !PUSH_URL || !KEY_FILE) throw new Error('not configured');
  const { chromium } = await import('playwright');
  const ctx = await chromium.launchPersistentContext(PROFILE, { headless: true });
  const captured = [];
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    page.on('response', async (r) => { if (isOrdersResponse(r.url())) { try { captured.push(await r.json()); } catch {} } });
    await page.goto(ORDERS_PAGE, { waitUntil: 'networkidle', timeout: 60000 });
    const url = page.url(), text = (await page.content()).toLowerCase();
    if (/sign[_-]?in|login/.test(url)) { await push({ schema: 'henris.ezcater.v1', status: 'signed_out', read_at: new Date().toISOString() }); return 'signed_out'; }
    if (text.includes('captcha') || text.includes('are you a robot')) { await push({ schema: 'henris.ezcater.v1', status: 'captcha', read_at: new Date().toISOString() }); return 'captcha'; }
    if (!captured.length) { await push({ schema: 'henris.ezcater.v1', status: 'parse_error', read_at: new Date().toISOString() }); return 'parse_error'; }
    const orders = captured.flatMap((j) => j.orders || []).map(mapOrder);
    const hash = crypto.createHash('sha256').update(JSON.stringify(orders)).digest('hex');
    if (fs.existsSync(STATE) && fs.readFileSync(STATE, 'utf8') === hash) return 'unchanged';
    await push({ schema: 'henris.ezcater.v1', status: 'ok', read_at: new Date().toISOString(), orders });
    fs.writeFileSync(STATE, hash); return 'pushed';
  } finally { await ctx.close(); }
}
// Notifying Matt on signed_out/captcha/parse_error: TODO (choose a channel; the page already shows "couldn't read").
