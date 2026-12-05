// Live Toast reader against a local HTTP stub with RECORDED-SHAPE responses (all values FAKE). No network, no real keys.
// Covers: client-credentials login, token cache + expiry + 401 re-login, ordersBulk paging, 429 Retry-After, 5xx backoff,
// headers (Bearer + Toast-Restaurant-External-ID), business dates, PII allowlist on scheduled orders, nightly end to end.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ToastReader, PAGE_SIZE } from '../sources/pos/toast.js';
import { summarize } from '../sources/pos/interface.js';
import { projectBookings } from '../lib/allowlist.js';
import { cleanEnv } from './helpers.mjs';

let pass = 0, fail = 0; const ok = (c, n, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  — ${d}` : ''}`); };
const GUID = '00000000-0000-4000-8000-00000000fake', ID = 'FAKE-CLIENT-ID', SECRET = 'FAKE-CLIENT-SECRET-not-real';

// ---- the stub ----
const S = { logins: 0, valid: new Set(), problems: [], log: [], once429: true, once503: true, closeout: 4, expiresIn: 3600, deny403: false, always500: false };
const order = (day, i, extra = {}) => ({ guid: `fake-${day}-${i}`, displayNumber: String(100 + i), openedDate: `${day}T${String(12 + (i % 8)).padStart(2, '0')}:15:00.000+0000`, createdDate: `${day}T12:00:00.000+0000`,
  businessDate: Number(day.replaceAll('-', '')), voided: false, deleted: false, approvalStatus: 'APPROVED',
  customer: { firstName: 'Testy', lastName: 'McFake', phone: '404-555-0100', email: 'testy@example.com' }, deliveryInfo: { address1: '1 Fake St', notes: 'gate 1234' },
  checks: [{ guid: `c-${day}-${i}`, amount: 10 + (i % 5), taxAmount: 0.89, totalAmount: 10.89 + (i % 5), voided: false, deleted: false,
    selections: [{ displayName: 'Croissant', quantity: 1, price: 10 + (i % 5), modifiers: [{ displayName: 'Warm', price: 0 }] }] }], ...extra });
const DAYS = { 20261201: 12, 20261202: 0, 20261203: 137 };
const srv = http.createServer(async (q, r) => {
  const u = new URL(q.url, 'http://x'), send = (code, obj, h = {}) => { r.writeHead(code, { 'Content-Type': 'application/json', ...h }); r.end(JSON.stringify(obj)); };
  let body = ''; for await (const c of q) body += c;
  if (q.method === 'POST' && u.pathname === '/authentication/v1/authentication/login') {
    const j = JSON.parse(body || '{}');
    if (j.clientId !== ID || j.clientSecret !== SECRET || j.userAccessType !== 'TOAST_MACHINE_CLIENT') return send(401, { status: 401 });
    const tok = `fake-token-${++S.logins}`; S.valid.add(tok);
    return send(200, { token: { tokenType: 'Bearer', accessToken: tok, expiresIn: S.expiresIn, scope: 'orders:read restaurants:read' }, status: 'SUCCESS' });
  }
  const auth = /^Bearer (.+)$/.exec(q.headers.authorization || '')?.[1];
  if (!auth || !S.valid.has(auth)) return send(401, { status: 401, message: 'Unauthorized' });
  if (q.headers['toast-restaurant-external-id'] !== GUID) { S.problems.push('missing restaurant header'); return send(400, {}); }
  if (u.pathname === `/restaurants/v1/restaurants/${GUID}`) return send(200, { guid: GUID, general: { name: 'Fake Bakery', closeoutHour: S.closeout, timeZone: 'America/New_York' } });
  if (u.pathname === '/orders/v2/ordersBulk') {
    if (S.deny403) return send(403, { status: 403 });
    if (S.always500) return send(500, {});
    const bd = u.searchParams.get('businessDate'), page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
    S.log.push(`${bd}:${page}`);
    if (size !== 100 || !/^\d{8}$/.test(bd)) S.problems.push(`bad query ${u.search}`);
    if (bd === '20261203' && page === 2 && S.once429) { S.once429 = false; return send(429, { status: 429 }, { 'Retry-After': '1' }); }
    if (bd === '20261201' && S.once503) { S.once503 = false; return send(503, {}); }
    const day = `${bd.slice(0, 4)}-${bd.slice(4, 6)}-${bd.slice(6)}`;
    if (bd >= '20261205') { // scheduled orders filed under their promised business date
      return send(200, page > 1 ? [] : [order(day, 1, { approvalStatus: 'FUTURE', promisedDate: `${day}T16:30:00.000+0000`, createdDate: '2026-12-01T15:00:00.000+0000' }),
        order(day, 2, { approvalStatus: 'NEEDS_APPROVAL', promisedDate: `${day}T17:00:00.000+0000`, createdDate: '2026-12-01T15:00:00.000+0000' }),
        order(day, 3)]); // a normal order (no promisedDate) is not "booked"
    }
    const n = DAYS[bd] ?? 0, all = Array.from({ length: n }, (_, i) => order(day, i));
    return send(200, all.slice((page - 1) * size, page * size));
  }
  send(404, {});
}).listen(0, '127.0.0.1');
await new Promise((r) => srv.on('listening', r));
const HOST = `http://127.0.0.1:${srv.address().port}`;
const env = { TOAST_API_HOST: HOST, TOAST_CLIENT_ID: ID, TOAST_CLIENT_SECRET: SECRET, TOAST_RESTAURANT_GUID: GUID };
let clock = Date.parse('2026-12-04T15:00:00Z'); const waits = [], logs = [];
const mk = (e = env) => new ToastReader({ env: e, sleep: async (ms) => { waits.push(ms); }, nowMs: () => clock, log: (...a) => logs.push(a.join(' ')) });

// ---- tests ----
let e0 = null; try { await new ToastReader({ env: {} }).ordersForBusinessDate('2026-12-03'); } catch (e) { e0 = e.name; }
ok(e0 === 'PosNotConfigured', 'Without credentials: PosNotConfigured (page says "POS not connected yet")');
ok(new ToastReader({ env: { ...env, TOAST_API_HOST: 'http://toast.example.com' } }).ready === false, 'Plain-http Toast host refused (https only; loopback allowed for tests)');

const t = mk();
const o3 = await t.ordersForBusinessDate('2026-12-03');
ok(o3.length === 137 && S.log.filter((x) => x.startsWith('20261203')).join(',') === '20261203:1,20261203:2,20261203:2', 'ordersBulk paged by businessDate=YYYYMMDD, pageSize=100, until a short page (429 page retried)', S.log.join(','));
ok(waits.includes(1000) && waits.includes(250) && t.stats.rate_limited === 1, '429 honours Retry-After (1 s); 250 ms pause between pages (5 req/s limit)', JSON.stringify(waits));
ok(S.problems.length === 0, 'Every call carried Bearer token + Toast-Restaurant-External-ID; queries well-formed', S.problems.join('; '));
const sum = summarize(o3), expect = Math.round(o3.reduce((a, o) => a + o.checks[0].amount, 0) * 100) / 100;
ok(sum.net_sales === expect && sum.orders === 137 && Object.keys(sum.hourly).length > 0, 'Net sales = sum of check amounts; hourly buckets from openedDate in store time', `${sum.net_sales}`);
ok(o3.every((o) => Number.isInteger(o._hourLocal)) && o3[0]._hourLocal === 7, 'Local hour tag uses the config time zone (12:15 UTC = 7 AM ET)');
ok(S.logins === 1, 'One login; token cached across calls');
await t.ordersForBusinessDate('2026-12-02');
ok(S.logins === 1, 'Still one login for the next request (token reused)');
clock += 3600e3 - 30e3; // inside the 60 s early-refresh margin
await t.ordersForBusinessDate('2026-12-02');
ok(S.logins === 2, 'Token refreshed before expiry (60 s margin)');
S.valid.clear(); // Toast revokes/expires the token early
const again = await t.ordersForBusinessDate('2026-12-02');
ok(S.logins === 3 && Array.isArray(again), '401 on a call: one fresh login, request retried, succeeds');
const asOf = new Date('2026-12-03T14:00:00Z');
const part = await t.ordersForBusinessDate('2026-12-03', { asOf });
ok(part.length > 0 && part.length < 137 && part.every((o) => Date.parse(o.openedDate) <= asOf.getTime()), '"So far today" keeps only orders opened by asOf', `${part.length}`);
waits.length = 0;
const o1 = await t.ordersForBusinessDate('2026-12-01');
ok(o1.length === 12 && waits.some((w) => w >= 1000), '5xx is retried with backoff, then succeeds');
ok(await t.isClosed('2026-12-06') === true && await t.isClosed('2026-12-02') === false, 'Closed only when the store config says closed (Sunday); zero orders on an open day stays "missing"');

const raw = await t.scheduledOrders('2026-12-05', '2026-12-07');
const days = projectBookings(raw, '2026-12-04', '2026-12-04', '2026-12-11'), txt = JSON.stringify(days);
ok(raw.length === 6 && raw.every((o) => o.promisedDate), 'Scheduled orders read on their promised business dates (normal orders skipped)', `${raw.length}`);
ok(!/Testy|McFake|555-0100|testy@example|Fake St|gate 1234|fake-2026/.test(txt) && days.find((d) => d.date === '2026-12-05').booked === 1 && days.find((d) => d.date === '2026-12-05').pending === 1,
  'Scheduled orders pass the PII allowlist: no name/phone/email/address/notes/raw ids; pending counted separately');

S.deny403 = true; let e403 = null; try { await mk().ordersForBusinessDate('2026-12-03'); } catch (e) { e403 = e.name; } S.deny403 = false;
ok(e403 === 'PosNotConfigured', '403 (missing scope) is reported as not configured, not retried forever');
S.always500 = true; let e500 = null; try { await mk().ordersForBusinessDate('2026-12-03'); } catch (e) { e500 = e.name; } S.always500 = false;
ok(e500 === 'PosUnavailable', 'Persistent 5xx gives up after 5 tries with PosUnavailable (nightly stores the day as missing)');
let eBad = null; try { await mk({ ...env, TOAST_CLIENT_SECRET: 'wrong' }).ordersForBusinessDate('2026-12-03'); } catch (e) { eBad = e.name; }
ok(eBad === 'PosNotConfigured', 'Wrong client secret: login 401 -> PosNotConfigured');
S.closeout = 5; logs.length = 0; await mk().ordersForBusinessDate('2026-12-02'); S.closeout = 4;
ok(logs.some((l) => /closeout hour is 5/.test(l)), 'Closeout-hour mismatch with config is logged');
ok(!logs.concat(String(t.token)).join(' ').includes(SECRET), 'Client secret never appears in logs');

// ---- nightly job end to end through POS_SOURCE=toast (child process, clean env, temp data + temp store config) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-toast-'));
const cfg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'config', 'henris.json'), 'utf8'));
cfg.history = { ...cfg.history, toast_start: '2026-12-01', earliest_day: '2026-12-01' }; cfg.pos_history_start = '2026-12-01';
fs.writeFileSync(path.join(tmp, 'store.json'), JSON.stringify(cfg));
S.once503 = false;
// async on purpose: the stub lives in this process, so a blocking exec would deadlock it
await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, '..', 'jobs', 'nightly.mjs')], { env: cleanEnv({ ...env, POS_SOURCE: 'toast', HENRIS_DATA_DIR: tmp, STORE_CONFIG: path.join(tmp, 'store.json'), HENRIS_NOW: '2026-12-04T11:00:00-05:00' }), timeout: 60000 });
const h = JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf8')).days;
ok(h['2026-12-03']?.quality === 'complete' && h['2026-12-03'].orders === 137 && h['2026-12-03'].origin === 'toast' && h['2026-12-01'].orders === 12 && h['2026-12-02'].quality === 'missing',
  'Nightly (POS_SOURCE=toast): finished days saved from Toast; an open day with zero orders is "missing", not $0', JSON.stringify(Object.fromEntries(Object.entries(h).map(([k, v]) => [k, [v.quality, v.orders]]))));
ok(!fs.readFileSync(path.join(tmp, 'history.json'), 'utf8').match(/Testy|555-0100|fake-token/), 'History store holds daily totals only (no customer data, no token)');
fs.rmSync(tmp, { recursive: true, force: true });
srv.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
