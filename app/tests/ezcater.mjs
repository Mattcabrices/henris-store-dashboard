// ezCater: Playwright reader logic and webhook logic, offline with FAKE fixtures. No browser, no network, no ezCater account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

let pass = 0, fail = 0; const ok = (c, n, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  — ${d}` : ''}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-ez-'));
process.env.HENRIS_DATA_DIR = path.join(tmp, 'data'); // before importing modules that read DATA_DIR
const R = await import('../tools/ezcater-reader.mjs');
const W = await import('../lib/ezcater-webhook.js');
const { ezTicket } = await import('../lib/allowlist.js');
const { ezView } = await import('../lib/ezcater-feed.js');
const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'ezcater-page-FAKE.json'), 'utf8'));
const PII = /Pat Fakerson|555-01|pat@example|Imaginary Way|Gate code|Fake Test Caterer/;

// ---- reader: parsing ----
const found = R.findOrders([{ unrelated: true }, fixture]);
ok(found.length === 2, 'Finds order objects anywhere in the page\'s JSON', `${found.length}`);
const mapped = found.map(R.mapOrder);
ok(mapped[0].order_number === 'FK1-2AB' && mapped[0].total === 522.38 && mapped[0].subtotal === 420 && mapped[0].fees === 25 && mapped[0].tip === 40 && mapped[0].headcount === 30 && mapped[0].fulfillment === 'delivery'
  && mapped[0].items[0].price === 14 && mapped[0].items[0].options[0] === 'Chips', 'Maps money (subunits → dollars), fees, headcount, fulfillment, items', JSON.stringify(mapped[0]).slice(0, 160));
ok(mapped[1].status === 'cancelled' && mapped[1].fulfillment === 'pickup', 'Status and pickup mapped (cancelled shown, never counted)');
ok(!PII.test(JSON.stringify(mapped)), 'Reader output carries no customer, address, phone, email, notes or caterer name');
const tickets = mapped.map(ezTicket);
ok(tickets.every(Boolean) && !PII.test(JSON.stringify(tickets)), 'Server allowlist accepts the reader output and stays PII-free');
ok(R.classifyPage({ url: 'https://www.ezcater.com/caterer_portal/sign_in', html: '<form><input type="password"></form>' }) === 'signed_out', 'Sign-in page detected (signed_out)');
ok(R.classifyPage({ url: 'https://x.ezcater.com/orders', html: '<div class="g-recaptcha"></div>' }) === 'captcha', 'CAPTCHA detected (never solved)');
ok(R.classifyPage({ url: 'https://x.ezcater.com/orders', html: '<h1>Upcoming orders</h1>' }) === 'ok', 'Normal orders page is ok');
const ds = [0, 0.5, 0.9999].map((x) => R.nextDelayMs(() => x));
ok(ds[0] === 15 * 60e3 && ds[2] < 17 * 60e3 && ds.every((d) => d >= 10 * 60e3), 'Schedule: ~15 min + 0–2 min jitter, never under 10 min', JSON.stringify(ds));
const lock = path.join(tmp, 'l.lock');
ok(R.takeLock(lock) === true && R.takeLock(lock) === false && (R.dropLock(lock), R.takeLock(lock)) === true, 'Lock file prevents two runs at once');
R.dropLock(lock);
ok(R.shouldRun(new Date('2026-12-04T15:00:00Z')) && !R.shouldRun(new Date('2026-12-06T15:00:00Z')) && R.shouldRun(new Date('2026-12-06T10:30:00Z')), 'Runs in open hours and at 5 AM, not on a closed afternoon');

// ---- reader: one full run with a FAKE browser ----
const fakeBrowser = ({ url = 'https://caterer.ezcater.com/orders', html = '<h1>Orders</h1>', bodies = [fixture] } = {}) => async () => {
  const handlers = []; const page = {
    on: (ev, fn) => { if (ev === 'response') handlers.push(fn); },
    goto: async () => { for (const b of bodies) for (const h of handlers) await h({ url: () => 'https://caterer.ezcater.com/graphql', headers: () => ({ 'content-type': 'application/json' }), json: async () => b }); },
    url: () => url, content: async () => html,
    fill: () => { throw new Error('reader must never type'); }, type: () => { throw new Error('reader must never type'); }, click: () => { throw new Error('reader must never click'); } };
  return { pages: () => [page], newPage: async () => page, close: async () => {} };
};
const pushes = [], notes = [];
const base = { profile: path.join(tmp, 'profile'), ordersUrl: 'https://caterer.ezcater.com/orders', jsonPattern: 'graphql', pushUrl: 'http://127.0.0.1:1/ingest/ezcater', keyFile: path.join(tmp, 'k'), stateDir: path.join(tmp, 'state'),
  push: async (b) => { pushes.push(b); }, notify: async (t) => { notes.push(t); } };
ok(await R.runOnce({ ...base, launch: fakeBrowser() }) === 'pushed' && pushes.length === 1 && pushes[0].status === 'ok' && pushes[0].orders.length === 2 && !PII.test(JSON.stringify(pushes[0])), 'Run 1: orders read from the page\'s own JSON and pushed (PII-free)');
ok(await R.runOnce({ ...base, launch: fakeBrowser() }) === 'unchanged' && pushes.length === 1, 'Run 2, same orders: nothing pushed (hash unchanged)');
const changed = JSON.parse(JSON.stringify(fixture)); changed.data.caterer.upcomingOrders.edges[1].node.status = 'Accepted';
ok(await R.runOnce({ ...base, launch: fakeBrowser({ bodies: [changed] }) }) === 'pushed' && pushes.length === 2, 'Run 3, an order changed: pushed again');
ok(await R.runOnce({ ...base, launch: fakeBrowser({ url: 'https://www.ezcater.com/sign_in', html: '<input type=password>' }) }) === 'signed_out' && pushes.at(-1).status === 'signed_out' && notes.length === 1, 'Signed out: pushes signed_out (page shows "couldn\'t read") and notifies once');
ok(await R.runOnce({ ...base, launch: fakeBrowser({ url: 'https://www.ezcater.com/sign_in', html: '<input type=password>' }) }) === 'signed_out' && notes.length === 1, 'Still signed out: no repeated notification');
ok(await R.runOnce({ ...base, launch: fakeBrowser({ html: '<iframe src="https://www.google.com/recaptcha/api2"></iframe> recaptcha' }) }) === 'captcha' && pushes.at(-1).status === 'captcha' && notes.length === 2, 'CAPTCHA: stops, pushes captcha, notifies (never solves)');
ok(await R.runOnce({ ...base, launch: fakeBrowser({ bodies: [{ hello: 'world' }] }) }) === 'parse_error' && pushes.at(-1).status === 'parse_error', 'Page JSON changed shape: parse_error pushed');
ok(await R.runOnce({ ...base, launch: fakeBrowser() }) === 'pushed' && notes.at(-1).includes('reading again'), 'Recovers: pushes again and says it is reading normally');
fs.writeFileSync(path.join(base.stateDir, 'reader.lock'), 'x');
ok(await R.runOnce({ ...base, launch: fakeBrowser() }) === 'locked', 'Second reader while one is running: skipped (lock)');
fs.rmSync(path.join(base.stateDir, 'reader.lock'));
let notCfg = null; try { await R.runOnce({ profile: '', ordersUrl: '', pushUrl: '', keyFile: '' }); } catch (e) { notCfg = e.message; }
ok(/not configured/.test(notCfg || ''), 'Refuses to run unconfigured');
ok(!/\.fill\(|\.type\(|\.click\(|password\s*[:=]/i.test(fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'ezcater-reader.mjs'), 'utf8').replace(/\/\/.*$/gm, '')), 'Reader source has no form-filling, typing, clicking or password handling');

// ---- webhook: signature ----
const SECRET = 'fake-webhook-secret-for-tests-only';
const sign = (body, ts = String(Math.floor(Date.now() / 1000)), secret = SECRET) => `${ts}.${crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
const body = JSON.stringify({ id: 'evt-1', entity_type: 'Order', entity_id: '11111111-2222-4333-8444-555555555555', key: 'accepted', occurred_at: '2026-12-04T15:00:00Z' });
ok(W.verifySignature(body, sign(body), SECRET).ok === true, 'Valid ezCater signature accepted');
ok(W.verifySignature(body, sign(body, undefined, 'other'), SECRET).ok === false, 'Signature with the wrong secret refused');
ok(W.verifySignature(body.replace('accepted', 'cancelled'), sign(body), SECRET).ok === false, 'Tampered body refused');
ok(W.verifySignature(body, '', SECRET).ok === false && W.verifySignature(body, 'abc', SECRET).ok === false && W.verifySignature(body, sign(body), '').ok === false, 'Missing/malformed signature or missing secret refused');
ok(W.verifySignature(body, sign(body, String(Math.floor(Date.now() / 1000) - 3600)), SECRET).reason === 'stale signature timestamp', 'Old timestamp refused (replay guard)');
ok(/timingSafeEqual/.test(fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'ezcater-webhook.js'), 'utf8')), 'Signature compared in constant time');

// ---- webhook: queue, hydrate, allowlist, cancel, de-dup ----
const gqlOrder = { orderNumber: 'FK2-77Q', event: { timestamp: new Date(Date.now() + 2 * 864e5).toISOString(), headcount: 18, orderType: 'PICKUP' },
  totals: { customerTotalDue: { subunits: 30000 }, salesTax: { subunits: 2000 }, subTotal: { subunits: 28000 }, tip: { subunits: 0 } },
  catererCart: { feesAndDiscounts: [], orderItems: [{ name: 'Fake Pastry Box', quantity: 4, totalInSubunits: { subunits: 28000 }, customizations: [{ name: 'Assorted' }], noteToCaterer: 'Pat Fakerson 404-555-0142' }] },
  caterer: { name: 'Fake Test Caterer', address: { street: '100 Imaginary Way' } } };
let hydrated = 0; const fetchOrderFn = async (id) => { hydrated++; if (id !== '11111111-2222-4333-8444-555555555555') throw new Error('wrong id'); return gqlOrder; };
ok(W.enqueue(JSON.parse(body)).duplicate === false && W.enqueue(JSON.parse(body)).duplicate === true, 'Duplicate event id acknowledged once');
await W.processQueue({ fetchOrderFn });
let v = ezView();
ok(hydrated === 1 && v.connected && v.via === 'webhook' && v.orders.length === 1 && v.orders[0].number === 'FK2-77Q' && v.orders[0].total === 300 && v.orders[0].fulfillment === 'pickup', 'Accepted event: order fetched once, allowlisted, shown', JSON.stringify(v.orders[0]).slice(0, 140));
ok(!PII.test(JSON.stringify(v)), 'Webhook-stored order has no customer, caterer, address or notes');
W.enqueue({ id: 'evt-2', entity_type: 'order', entity_id: '11111111-2222-4333-8444-555555555555', key: 'cancelled' });
await W.processQueue({ fetchOrderFn });
v = ezView();
ok(v.orders[0].status === 'cancelled' && hydrated === 1, 'Cancelled event marks the order cancelled (no extra API call)');
W.enqueue({ id: 'evt-3', entity_type: 'order', entity_id: '99999999-2222-4333-8444-555555555555', key: 'accepted' });
for (let i = 0; i < 6; i++) await W.processQueue({ fetchOrderFn });
v = ezView();
ok(v.status === 'webhook_error' && v.orders.length === 1, 'A failing order retries 5 times, then the page shows "couldn\'t read" and keeps what it had');
const q = W.orderQuery('11111111-2222-4333-8444-555555555555');
ok(!/\bcustomer\s*\{|address|noteToCaterer|specialInstructions|\bcaterer\s*\{/.test(q), 'GraphQL query asks only for allowlisted fields');
let badId = null; try { await W.fetchOrder('1"){evil}', { token: 'x', fetchFn: async () => ({}) }); } catch (e) { badId = e.message; }
ok(/invalid/.test(badId || ''), 'Order id validated before it goes into the query');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
