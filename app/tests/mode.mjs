// Production sign-in is mandatory: live mode (any real data source) refuses to start without a complete Cloudflare Access
// setup and has no off switch; demo keeps its passcode gate; sample mode is local only. Also: the ezCater webhook path
// (signature-protected) and the pre-publish check. All servers run on 127.0.0.1 with clean environments and FAKE stubs.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveMode } from '../lib/mode.js';
import { startServer, waitUp, freePort, cleanEnv } from './helpers.mjs';

let pass = 0, fail = 0; const ok = (c, n, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  — ${d}` : ''}`); };
const TEAM = 'https://fake-team.cloudflareaccess.com', AUD = 'a'.repeat(64);
const FAKE_TOAST = { POS_SOURCE: 'toast', TOAST_CLIENT_ID: 'FAKE-ID', TOAST_CLIENT_SECRET: 'FAKE-SECRET', TOAST_RESTAURANT_GUID: '00000000-0000-4000-8000-00000000fake' };
const refused = (fn) => { try { fn(); return null; } catch (e) { return e.name; } };

// ---- unit ----
ok(resolveMode({}).mode === 'sample' && resolveMode({}).access === null, 'No real source: sample mode (local use)');
ok(refused(() => resolveMode({ POS_SOURCE: 'toast' })) === 'StartupRefused', 'POS_SOURCE=toast without Access config: refused');
ok(refused(() => resolveMode({ ...FAKE_TOAST, POS_SOURCE: 'fake', REQUIRE_ACCESS: '0' })) === 'StartupRefused', 'Toast credentials present (even with POS_SOURCE=fake and REQUIRE_ACCESS=0): refused');
ok(refused(() => resolveMode({ CLOVER_API_TOKEN: 'x', ACCESS_TEAM_DOMAIN: TEAM })) === 'StartupRefused', 'Clover key with team domain but no AUD: refused');
ok(refused(() => resolveMode({ EZCATER_WEBHOOK_SECRET: 'x', ACCESS_TEAM_DOMAIN: 'http://fake-team.cloudflareaccess.com', ACCESS_AUD: AUD })) === 'StartupRefused', 'Non-https / non-Access team domain: refused');
ok(refused(() => resolveMode({ ...FAKE_TOAST, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, HENRIS_NOW: '2026-12-04T11:00:00-05:00' })) === 'StartupRefused', 'Pinned test clock with real data: refused');
const live = resolveMode({ ...FAKE_TOAST, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, REQUIRE_ACCESS: '0' });
ok(live.mode === 'live' && live.access?.team === TEAM && live.access?.aud === AUD, 'Complete Access config: live mode with Access enforced (REQUIRE_ACCESS=0 ignored)');
const tmpCsv = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-csv-')); fs.mkdirSync(path.join(tmpCsv, 'clover-csv')); fs.writeFileSync(path.join(tmpCsv, 'clover-csv', 'export.csv'), 'a,b\n');
ok(refused(() => resolveMode({}, { dataDir: tmpCsv })) === 'StartupRefused', 'Clover CSV exports in the data folder count as real data: refused without Access');
ok(refused(() => resolveMode({ DEMO_PUBLIC: '1' }, { dataDir: tmpCsv })) === 'StartupRefused' && refused(() => resolveMode({ DEMO_PUBLIC: '1', ...FAKE_TOAST })) === 'StartupRefused', 'Demo mode refuses any real source');
fs.rmSync(tmpCsv, { recursive: true, force: true });
ok(/HOST = '127\.0\.0\.1'/.test(fs.readFileSync(path.join(import.meta.dirname, '..', 'server.js'), 'utf8')) && !/process\.env\.HOST/.test(fs.readFileSync(path.join(import.meta.dirname, '..', 'server.js'), 'utf8')), 'Server binds 127.0.0.1 only (not configurable)');

// ---- FAKE Toast + ezCater GraphQL stub ----
let gqlCalls = 0;
const stub = http.createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c;
  const send = (code, o) => { r.writeHead(code, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
  if (q.url.startsWith('/authentication/')) return send(200, { token: { accessToken: 'fake-token', expiresIn: 3600 } });
  if (q.url.startsWith('/graphql')) { gqlCalls++; return send(200, { data: { order: { orderNumber: 'FK3-11A', event: { timestamp: new Date(Date.now() + 864e5).toISOString(), headcount: 10, orderType: 'DELIVERY' },
    totals: { customerTotalDue: { subunits: 25000 }, subTotal: { subunits: 22000 }, salesTax: { subunits: 1800 }, tip: { subunits: 1200 } }, catererCart: { orderItems: [{ name: 'Fake Tray', quantity: 1, totalInSubunits: { subunits: 22000 } }] } } } }); }
  if (q.url.startsWith('/restaurants/')) return send(200, { general: { closeoutHour: 4, timeZone: 'America/New_York' } });
  if (q.url.startsWith('/orders/')) return send(200, []);
  send(404, {});
}).listen(0, '127.0.0.1');
await new Promise((r) => stub.on('listening', r));
const STUB = `http://127.0.0.1:${stub.address().port}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-mode-'));
const cfg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'config', 'henris.json'), 'utf8'));
const d2 = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
cfg.history = { ...cfg.history, toast_start: d2, earliest_day: d2 }; cfg.pos_history_start = d2;
fs.writeFileSync(path.join(tmp, 'store.json'), JSON.stringify(cfg));
const liveEnv = (port, extra = {}) => ({ ...FAKE_TOAST, TOAST_API_HOST: STUB, PORT: String(port), HENRIS_DATA_DIR: path.join(tmp, 'data'), STORE_CONFIG: path.join(tmp, 'store.json'), WEATHER_OFFLINE: '1', ...extra });

// ---- live server WITHOUT Access config: exits non-zero, never listens ----
{
  const port = freePort(), s = startServer(liveEnv(port, { REQUIRE_ACCESS: '0' }), { capture: true });
  const code = await Promise.race([s.exited, new Promise((r) => setTimeout(() => r('timeout'), 15000))]);
  ok(code !== 0 && code !== 'timeout' && /Refusing to start/.test(s.out) && /Cloudflare Access/.test(s.out), 'Live mode without Access config: exits non-zero with a clear message', `exit ${code}`);
  ok(!s.out.includes('FAKE-SECRET'), 'Refusal message does not print secrets');
  let reach = true; try { await fetch(`http://127.0.0.1:${port}/api/health`); } catch { reach = false; }
  ok(!reach, 'Nothing listening after a refused start'); if (code === 'timeout') s.kill();
}
// ---- live server WITH Access config: starts; every content path needs sign-in; webhook works with a signature ----
const WH = 'fake-webhook-secret-for-tests';
{
  const port = freePort(), base = `http://127.0.0.1:${port}`;
  const s = startServer(liveEnv(port, { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, EZCATER_WEBHOOK_SECRET: WH, EZCATER_API_TOKEN: 'fake-ez-token', EZCATER_GRAPHQL_URL: `${STUB}/graphql` }), { capture: true });
  const up = await waitUp(base);
  const h = up ? await (await fetch(`${base}/api/health`)).json() : {};
  ok(up && h.mode === 'live' && h.access_enforced === true, 'Live mode with Access config: starts, health says live + Access enforced', JSON.stringify(h));
  let all401 = true; for (const p of ['/', '/api/summary', '/api/bookings', '/api/events', '/app.js', '//api/summary', '/%61pi/summary']) if ((await fetch(base + p)).status !== 401) all401 = false;
  ok(all401, 'Live: every page and API path is 401 without a Cloudflare Access token');
  ok((await fetch(`${base}/api/summary`, { headers: { 'Cf-Access-Jwt-Assertion': 'garbage.token.here' } })).status === 401, 'Live: a bogus Access token is refused');
  ok((await fetch(`${base}/webhooks/ezcater`)).status === 405, 'Webhook: GET refused (POST only)');
  const evt = JSON.stringify({ id: 'evt-live-1', entity_type: 'order', entity_id: '11111111-2222-4333-8444-555555555555', key: 'accepted' });
  ok((await fetch(`${base}/webhooks/ezcater`, { method: 'POST', body: evt, headers: { 'Content-Type': 'application/json' } })).status === 401, 'Webhook: unsigned POST refused');
  const ts = String(Math.floor(Date.now() / 1000)), sig = `${ts}.${crypto.createHmac('sha256', WH).update(`${ts}.${evt}`).digest('hex')}`;
  ok((await fetch(`${base}/webhooks/ezcater`, { method: 'POST', body: evt, headers: { 'Content-Type': 'application/json', 'X-Ezcater-Signature': sig } })).status === 202, 'Webhook: signed POST accepted (202) without an Access token');
  ok((await fetch(`${base}/webhooks/ezcater`, { method: 'POST', body: evt, headers: { 'Content-Type': 'application/json', 'X-Ezcater-Signature': sig } })).status === 200, 'Webhook: same event again is a duplicate (200, not re-processed)');
  const big = 'x'.repeat(70 * 1024), bsig = `${ts}.${crypto.createHmac('sha256', WH).update(`${ts}.${big}`).digest('hex')}`;
  ok((await fetch(`${base}/webhooks/ezcater`, { method: 'POST', body: big, headers: { 'Content-Type': 'application/json', 'X-Ezcater-Signature': bsig } })).status === 413, 'Webhook: body over 64 KB refused (413)');
  await new Promise((r) => setTimeout(r, 800));
  const st = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'ezcater-webhook.json'), 'utf8'));
  const hist = fs.readFileSync(path.join(tmp, 'data', 'history.json'), 'utf8');
  ok(gqlCalls === 1 && Object.values(st.orders)[0]?.number === 'FK3-11A' && Object.values(st.orders)[0]?.total === 250, 'Webhook: order hydrated once from the (stub) ezCater API and stored allowlisted');
  ok(!hist.includes('FK3-11A') && !/ezcater/i.test(hist), 'ezCater dollars never enter the POS history');
  const pf = await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, '..', 'deploy', 'preflight.mjs')], { env: cleanEnv({ PORT: String(port) }) }).then((r) => ({ code: 0, out: r.stdout }), (e) => ({ code: e.code, out: e.stdout }));
  ok(pf.code === 0 && /Safe to publish/.test(pf.out), 'Preflight passes on a live server with Access enforced', pf.out.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
  s.kill();
}
// ---- sample server: preflight must FAIL (fake data without sign-in is never publishable) ----
{
  const port = freePort(), base = `http://127.0.0.1:${port}`;
  const s = startServer({ PORT: String(port), HENRIS_DATA_DIR: path.join(tmp, 'sample'), POS_SOURCE: 'fake', WEATHER_OFFLINE: '1', HENRIS_NOW: '2026-12-04T11:20:00-05:00' });
  await waitUp(base);
  const pf = await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, '..', 'deploy', 'preflight.mjs')], { env: cleanEnv({ PORT: String(port) }) }).then((r) => ({ code: 0, out: r.stdout }), (e) => ({ code: e.code, out: e.stdout }));
  ok(pf.code !== 0 && /mode is sample/.test(pf.out) && /do NOT publish/.test(pf.out), 'Preflight fails on sample mode (fake data, no sign-in)');
  s.kill();
}
// ---- demo still works with its passcode gate ----
{
  const port = freePort(), base = `http://127.0.0.1:${port}`, pc = path.join(tmp, 'pc.txt'); fs.writeFileSync(pc, 'FakeDemoPass123');
  const s = startServer({ PORT: String(port), HENRIS_DATA_DIR: path.join(tmp, 'demo'), POS_SOURCE: 'fake', WEATHER_OFFLINE: '1', HENRIS_NOW: '2026-12-04T11:20:00-05:00', DEMO_PUBLIC: '1', DEMO_PASSCODE_FILE: pc });
  const up = await waitUp(base);
  const gate = await fetch(`${base}/`);
  ok(up && gate.status === 401 && /Demo passcode/.test(await gate.text()), 'Demo: pages show the passcode gate');
  const login = await fetch(`${base}/demo-login`, { method: 'POST', body: 'passcode=FakeDemoPass123', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  ok(login.status === 303 && cookie.startsWith('henris_demo='), 'Demo: right passcode gives a session cookie');
  const sum = await fetch(`${base}/api/summary`, { headers: { Cookie: cookie } });
  ok(sum.status === 200 && (await sum.json()).restaurant.fake === true, 'Demo: signed-in summary served (FAKE data)');
  ok((await fetch(`${base}/webhooks/ezcater`, { method: 'POST', body: '{}' })).status === 403, 'Demo: ezCater webhook disabled');
  s.kill();
  const s2 = startServer({ PORT: String(freePort()), POS_SOURCE: 'fake', DEMO_PUBLIC: '1', DEMO_PASSCODE_FILE: pc, WEATHER_OFFLINE: '1', HENRIS_DATA_DIR: path.join(tmp, 'demo'), ...FAKE_TOAST, POS_SOURCE: 'fake' }, { capture: true });
  const c2 = await Promise.race([s2.exited, new Promise((r) => setTimeout(() => r('timeout'), 15000))]);
  ok(c2 !== 0 && c2 !== 'timeout', 'Demo with real credentials in the environment: refuses to start'); if (c2 === 'timeout') s2.kill();
}
stub.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
