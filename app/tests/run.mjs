// Acceptance checks (handoff section 6) that can be tested with FAKE data. Run: node tests/run.mjs
// HTTP checks start their own throwaway server (see below).
import fs from 'node:fs';
import path from 'node:path';
import { buildMorning } from '../lib/morning.js';
import { projectBookings, toastTicket, ezTicket, scrub } from '../lib/allowlist.js';
import { addDays, DATA_DIR, weekday, median } from '../lib/util.js';
import { FakeToastReader } from '../sources/pos/fake-toast.js';
import { summarize } from '../sources/pos/interface.js';

let pass = 0, fail = 0; const out = [];
const ok = (cond, name, detail = '') => { (cond ? pass++ : fail++); out.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
const TODAY = '2026-12-04';
const pos = new FakeToastReader(() => new Date('2026-12-04T16:20:00Z'));
const days = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'history.json'), 'utf8')).days;
const m = buildMorning(days, TODAY);

// 1. Yesterday matches the POS's own total for that day (independent re-read and re-sum of the raw orders).
const yRaw = await pos.ordersForBusinessDate('2026-12-03');
const yIndep = Math.round(yRaw.filter((o) => !o.voided).reduce((a, o) => a + o.checks.reduce((s, c) => s + c.amount, 0), 0) * 100) / 100;
ok(m.yesterday.net_sales === yIndep && m.yesterday.orders === yRaw.filter((o) => !o.voided).length, 'Yesterday net sales + orders match the POS re-read', `${m.yesterday.net_sales} vs ${yIndep}`);

// 2. Closed holiday = $0 and closed, month not partial because of it.
const nov = m.months.find((x) => x.month === '2026-11');
ok(days['2026-11-26'].quality === 'closed' && days['2026-11-26'].net_sales === 0, 'Thanksgiving 2026-11-26 stored as closed $0');
ok(nov.complete === true && nov.closed_days === 1 && nov.missing_days === 0, 'November 2026 is complete (holiday not counted as missing)', JSON.stringify(nov));
ok(m.month_pace.last_month_complete === true, 'Last month total is marked complete despite the holiday');

// 3. Missing day shows as missing, never $0.
const oct = m.months.find((x) => x.month === '2026-10');
ok(days['2026-10-14'].quality === 'missing' && oct.complete === false && oct.missing_days === 1, 'Missing day 2026-10-14 flags October as partial (not $0)');
const withHole = { ...days, '2026-12-02': { quality: 'missing' } };
const mh = buildMorning(withHole, TODAY);
ok(mh.month_pace.completed_missing.includes('2026-12-02') && mh.month_pace.projected_net_sales === null && mh.month_pace.pace_pct === null,
  'A missing day this month blocks the precise projection and pace', mh.month_pace.projection_note);

// 4. Month pace compares the same weekdays exactly 4 weeks earlier.
const p = m.month_pace;
const prior = ['2026-12-01', '2026-12-02', '2026-12-03'].map((d) => addDays(d, -28));
ok(p.prior_4wk_first === prior[0] && p.prior_4wk_last === prior[2] && prior.every((d, i) => weekday(d) === weekday(['2026-12-01', '2026-12-02', '2026-12-03'][i])), 'Pace window = same weekdays 28 days earlier', `${p.prior_4wk_first}..${p.prior_4wk_last}`);
const priorSum = Math.round(prior.reduce((a, d) => a + days[d].net_sales, 0) * 100) / 100;
ok(p.prior_4wk_net_sales === priorSum, 'Pace prior total sums those exact days', `${priorSum}`);

// 5. Forecast = median of the last 6 same weekdays (closed ones skipped); hourly shape sums to ~1.
const fr = []; for (let k = 1; fr.length < 6; k++) { const d = addDays(TODAY, -7 * k); if (days[d]?.quality === 'complete') fr.push(days[d].net_sales); }
ok(Math.abs(m.forecast.baseline_mid - median(fr)) < 0.01 && m.forecast.baseline_low === Math.min(...fr) && m.forecast.baseline_high === Math.max(...fr) && Math.abs(m.forecast.mid - m.forecast.baseline_mid * m.forecast.seasonal.factor * m.forecast.weather.multiplier) < 0.02, 'Forecast baseline = median of last 6 Fridays (range = min..max); mid = baseline × seasonal × weather');
const tue = buildMorning(days, '2026-12-03'); // Thursday: Thanksgiving (closed) must be skipped, not used as $0
ok(!tue.forecast || tue.forecast.low > 0, 'Closed Thanksgiving is not pulled into the Thursday forecast as $0');
ok(Math.abs(m.hourly_shape.reduce((a, h) => a + h.share, 0) - 1) < 0.002 && m.hourly_shape.every((h) => h.hour >= 7 && h.hour < 17), 'Hourly shape covers 7a–5p and sums to 1');
ok(buildMorning(days, '2026-12-06').forecast.closed === true, 'Sunday (closed per Henri\'s hours) shows Closed, no forecast');
ok(m.forecast.weather_applied === false && m.forecast.weather.multiplier === 1, 'No weather multiplier without a measured, clear effect');

// 6. Booked: today excludes orders placed today; voided excluded; NEEDS_APPROVAL is pending, not booked.
const raw = await pos.scheduledOrders(TODAY, addDays(TODAY, 7));
const b = projectBookings(raw, TODAY, TODAY, addDays(TODAY, 7));
const t = b.find((d) => d.date === TODAY);
ok(raw.some((o) => o.displayNumber === '5999') && !t.orders.some((o) => o.number === '5999'), "Today's booked list excludes an order placed today (#5999)");
ok(!b.some((d) => d.orders.some((o) => raw.find((r) => r.voided && toastTicket(r).id === o.id))), 'Voided scheduled orders never appear');
ok(b.every((d) => d.booked === d.orders.filter((o) => o.status !== 'NEEDS_APPROVAL').length && d.pending === d.orders.filter((o) => o.status === 'NEEDS_APPROVAL').length), 'Pending approvals counted separately from booked');

// 7. PII: none of these strings reach any output.
const PII = [/Testerson|Example|Sample|Placeholder|Fakename/, /555-\d{4}/, /@example\.com/, /last4|4242(?![0-9a-f]{2})/i, /Gate code|Allergy|Test Lane|leave with Sam/i,
  /Jordan|Example Corp|Peachtree Test|Bill to card|card ending/i, /"guid"|fake-sched|fake-20/, /customer|deliveryInfo|payments|notes|phone|email|address/i];
const ez = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures-ezcater.json'), 'utf8')).map(ezTicket);
const blob = JSON.stringify({ b, ez });
const leaks = PII.filter((re) => re.test(blob));
ok(raw.some((o) => o.customer?.email) && leaks.length === 0, 'Allowlist strips names, phones, emails, addresses, notes, card data, raw IDs', leaks.join(' '));
ok(PII.slice(0, 6).every((re) => re.test(JSON.stringify(raw) + JSON.stringify(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures-ezcater.json'), 'utf8'))))), 'Positive control: the raw test data really does contain every PII pattern');
ok(b.some((d) => d.pending > 0) && b.some((d) => d.booked > 0), 'Positive control: test data has both booked and pending orders');
ok(scrub('Call 404-555-0147 or a.b@example.com') === 'Call [removed] or [removed]', 'Free-text phone/email scrubber');

// 8. ezCater mapping: cancelled kept with status (shown, never counted), fields allowlisted.
ok(ez.length === 3 && ez.every((o) => o.source === 'ezcater') && ez.find((o) => o.status === 'cancelled'), 'ezCater tickets keep only 4.3 fields and status');

// HTTP checks against the running server (optional).
// Self-contained: starts its OWN throwaway server (own port, own copy of the data, fake POS, offline weather) so the
// result never depends on, or disturbs, a server you already have running.
import os from 'node:os';
import { spawn } from 'node:child_process';
const port = 3300 + Math.floor(Math.random() * 600), base = `http://127.0.0.1:${port}`;
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-http-')); fs.cpSync(DATA_DIR, tmpData, { recursive: true });
const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server.js')], { env: { PATH: process.env.PATH, PORT: String(port), HENRIS_DATA_DIR: tmpData, POS_SOURCE: 'fake', WEATHER_OFFLINE: '1', HENRIS_NOW: '2026-12-04T11:20:00-05:00' }, stdio: 'ignore' });
let up = false; for (let i = 0; i < 40 && !up; i++) { try { up = (await fetch(`${base}/api/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 250)); } }
const keyDir = tmpData;
if (up) {
  const key = fs.readFileSync(path.join(keyDir, 'ezcater-ingest.key'), 'utf8').trim();
  const post = (body, auth = `Bearer ${key}`, type = 'application/json') => fetch(`${base}/ingest/ezcater`, { method: 'POST', headers: { 'Content-Type': type, Authorization: auth }, body });
  const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures-ezcater.json'), 'utf8'));
  ok((await post(JSON.stringify({ schema: 'henris.ezcater.v1', status: 'ok', orders: fx }), 'Bearer wrongwrongwrongwrongwrongwrongwrong12')).status === 401, 'ezCater push with a wrong key is refused (401)');
  ok((await post('x'.repeat(70000))).status === 413, 'ezCater push over 64 KB is refused (413)');
  ok((await post(JSON.stringify({ schema: 'other', status: 'ok' }))).status === 422, 'ezCater push with the wrong schema is refused (422)');
  ok((await post(JSON.stringify({ schema: 'henris.ezcater.v1', status: 'ok', orders: fx }))).status === 200, 'Positive control: a valid ezCater push is accepted');
  const bk = await (await fetch(`${base}/api/bookings`)).json();
  const posToday = bk.days.find((d) => d.date === bk.today);
  const posValueBefore = posToday.value, ezToday = bk.ezcater.orders.filter((o) => new Date(o.scheduled_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === bk.today);
  ok(ezToday.length >= 1 && posToday.orders.every((o) => o.source === 'pos') && posValueBefore === Math.round(posToday.orders.filter((o) => o.status !== 'NEEDS_APPROVAL').reduce((a, o) => a + o.total, 0) * 100) / 100,
    'ezCater order lands under today and is NOT added to POS booked value');
  const all = JSON.stringify([bk, await (await fetch(`${base}/api/summary`)).json(), await (await fetch(`${base}/api/events`)).json()]);
  const httpLeaks = PII.slice(0, 7).filter((re) => re.test(all));
  ok(httpLeaks.length === 0, 'No PII in any API response (summary, bookings, events)', httpLeaks.join(' '));
  ok((await post(JSON.stringify({ schema: 'henris.ezcater.v1', status: 'signed_out' }))).status === 200, 'Signed-out status push accepted');
  const bk2 = await (await fetch(`${base}/api/bookings`)).json();
  ok(bk2.ezcater.status === 'signed_out' && bk2.ezcater.orders.length === bk.ezcater.orders.length && bk2.ezcater.last_good_at === bk.ezcater.last_good_at, 'Signed out: last good ezCater orders kept with their time; status = signed_out');
  await post(JSON.stringify({ schema: 'henris.ezcater.v1', status: 'ok', orders: fx })); // restore
  const res = await fetch(`${base}/`);
  ok(/script-src 'self'/.test(res.headers.get('content-security-policy') || '') && res.headers.get('cache-control').includes('no-store'), 'Strict CSP + no-store on the page');
  ok((await fetch(`${base}/api/summary`, { method: 'DELETE' })).status === 405 && (await fetch(`${base}/../data/history.json`)).status === 404, 'Only GET pages; no file access outside the allowlist');
} else { fail++; out.push('FAIL  test server did not start'); }
child.kill(); fs.rmSync(tmpData, { recursive: true, force: true });

console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
