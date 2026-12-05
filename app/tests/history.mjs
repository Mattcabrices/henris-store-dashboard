// Clover history import + Toast/Clover merge tests. All data is FAKE (tests/fixtures/*-FAKE.csv or generated here).
// Run: node tests/history.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { importCloverCsvText, importCloverCsvFiles, parseCsv, parseWhen, money } from '../sources/history/clover-csv.js';
import { CloverApiHistory } from '../sources/history/clover-api.js';
import { ROW_KEYS } from '../sources/history/interface.js';
import { mergeInto, mergeRow, rank } from '../lib/history-merge.js';
import { seasonalFactor } from '../lib/forecast.js';
import { analyze } from '../lib/weather-effect.js';
import { addDays, CONFIG, DATA_DIR, openHours, weekday } from '../lib/util.js';
import { validate, schema } from '../tools/check-config.mjs';
import { loadArchive } from '../lib/weather-archive.js';

let pass = 0, fail = 0; const ok = (c, n, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  — ${d}` : ''}`); };
const here = import.meta.dirname, fx = (n) => path.join(here, 'fixtures', n);
const mem = (init = {}) => { const days = { ...init }; return { days, get: (d) => days[d] || null, put: (d, r) => { days[d] = r; } }; };

// ---- CSV parsing ----
const p = parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n"line1\nline2",3\r\n');
ok(p.length === 3 && p[1][0] === 'x, y' && p[1][1] === 'say "hi"' && p[2][0] === 'line1\nline2', 'CSV: BOM, CRLF, quoted commas/quotes/newlines');
ok(parseCsv('a;b\n1;2')[1][1] === '2' && parseCsv('a\tb\n1\t2')[1][1] === '2', 'CSV: semicolon and tab delimiters sniffed');
ok(money('$1,080.00') === 1080 && money('(12.30)') === -12.3 && money('-5') === -5 && money('12,50') === 12.5 && money('') === null && money('-') === null, 'Money parsing: $, thousands, (negative), decimal comma, blanks');

// ---- dates ----
const w = (s, o) => parseWhen(s, o);
ok(JSON.stringify(w('3/4/2025 7:12 AM')) === JSON.stringify({ date: '2025-03-04', hour: 7, minute: 12 }), 'Date: M/D/YYYY h:mm AM');
ok(w('3/4/2025 12:05 AM').hour === 0 && w('3/4/2025 12:05 PM').hour === 12 && w('3/4/2025 1:05 PM').hour === 13, 'Date: 12 AM/PM edge cases');
ok(w('04-Mar-2025 07:12 AM EST').date === '2025-03-04' && w('04-Mar-2025 07:12 AM EST').hour === 7 && w('Mar 4, 2025 7:12 PM').hour === 19 && w('March 4, 2025 at 7:12 PM EDT').hour === 19, 'Date: D-Mon-YYYY, Mon D YYYY, EST/EDT labels read as local');
ok(w('2025-03-04T12:00:00Z').hour === 7 && w('2025-07-04T12:00:00Z').hour === 8 && w('2025-03-04T02:00:00-08:00').hour === 5, 'Date: ISO with Z/offset converted to Eastern (EST and EDT)');
ok(w('2025-03-04 07:12:33').date === '2025-03-04' && w('13/03/2025 7:00').date === '2025-03-13' && w('4/3/2025', 'dmy').date === '2025-03-04' && w('3/4/2025').hour === null, 'Date: ISO naive, D/M when day > 12, dmy option, date-only');
ok(w('garbage') === null && w('') === null && w('13/13/2025') === null, 'Date: garbage rejected');

// ---- fixture import: PII dropped ----
const text = fs.readFileSync(fx('clover-orders-FAKE.csv'), 'utf8');
const { days, report } = importCloverCsvText(text);
ok(report.basis === 'order-total-minus-tax' && report.rows_dropped.status === 1 && report.rows_dropped.test === 1 && report.rows_used === 6, 'Voided and test-mode rows dropped; basis order total − tax', JSON.stringify(report.rows_dropped));
const d4 = days['2025-03-04'], d5 = days['2025-03-05'];
ok(d4.net_sales === 68.4 && d4.orders === 4 && d4.quality === 'complete' && d4.origin === 'clover-csv', 'Net sales (order total − tax) and order count per day, 2025-03-04', JSON.stringify([d4.net_sales, d4.orders]));
ok(d4.hourly[7] === 28.4 && d4.hourly[11] === 30 && d4.hourly[2] === 10 && Object.keys(d4.hourly).length === 3, 'Hourly sales by order hour', JSON.stringify(d4.hourly));
ok(d5.net_sales === 1000 && d5.orders === 1 && d5.hourly[8] === 1000 && days['2025-03-04'].hourly[2] === 10, '2:15 AM sale on 3/5 belongs to the previous business day (4 AM cutoff); $1,080.00 parsed', JSON.stringify(d5.hourly));
const sun = importCloverCsvText('Order ID,Date,Order Total,Tax\n1,3/8/2025 9:00 AM,10,0\n2,3/10/2025 9:00 AM,10,0\n').days;
ok(sun['2025-03-09'].quality === 'closed' && sun['2025-03-09'].net_sales === 0, 'A Sunday (closed per schedule) inside the covered range = closed $0');
ok(days['2025-03-06'].quality === 'missing' && days['2025-03-06'].net_sales === undefined, 'Open day with no orders in range = missing (never $0)');
ok(days['2025-03-07'].net_sales === 20 && days['2025-03-07'].quality === 'complete', 'Later day imported');
const blob = JSON.stringify({ days, report });
const PII = ['Jane', 'jane.customer', 'example.invalid', '555-0', '4045550101', '4242', 'Employee One', 'Employee Two', 'Fake St', 'Allergy', 'Night Owl', 'Void Person', 'Dana'];
ok(PII.every((s) => !blob.includes(s)), 'No PII (names, emails, phones, card digits, employees, notes) in rows or report', PII.filter((s) => blob.includes(s)).join(','));
ok(Object.values(days).every((r) => Object.keys(r).every((k) => ROW_KEYS.includes(k))), 'Rows contain only allowed keys');
ok(!report.columns_used.join().match(/Customer|Card|Employee|Note/), 'Report lists only the columns actually used', report.columns_used.join(' | '));

// ---- variants ----
const pay = importCloverCsvText('Payment ID,Order ID,Payment Date,Amount,Tax Amount,Tip Amount,Result,Cardholder Name\nP1,O1,2025-04-01T13:00:00Z,10.80,0.80,2.00,SUCCESS,Zed Zed\nP2,O1,2025-04-01T13:00:00Z,21.60,1.60,0,SUCCESS,Zed Zed\nP3,O2,2025-04-01T14:00:00Z,5.40,0.40,0,DECLINED,Zed Zed\nP4,O3,2025-04-01T15:30:00Z,16.20,1.20,1.00,SUCCESS,Amy Amy\n');
const pd = pay.days['2025-04-01'];
ok(pay.report.basis === 'payment-amount-minus-tax' && pd.net_sales === 45 && pd.orders === 2 && pd.hourly[9] === 30 && pd.hourly[11] === 15 && !JSON.stringify(pay).includes('Zed'), 'Payments export: split payments summed into one order, declined dropped, ISO UTC → ET hours, name dropped', JSON.stringify([pd.net_sales, pd.orders, pd.hourly]));
const net = importCloverCsvText('Date,Time,Order #,Net Sales,Gross,Customer\n04/02/2025,8:15 AM,1,10.50,12,x@y.invalid\n04/02/2025,9:15 AM,2,20.25,25,z@y.invalid\n').days['2025-04-02'];
ok(net.net_sales === 30.75 && net.hourly[8] === 10.5 && net.hourly[9] === 20.25, 'Net Sales column used as-is; separate Date + Time columns joined');
const sub = importCloverCsvText('order id,created time,subtotal,discount,total,tax\n1,4/2/2025 8:00 AM,10.00,(2.00),9.99,0.50\n').days['2025-04-02'];
ok(sub.net_sales === 8 && sub.basis === 'subtotal-minus-discount', 'Subtotal − discount basis (discount sign tolerant)');
const tip = importCloverCsvText('Order ID,Date,Order Total,Tax,Tip\n1,4/2/2025 8:00 AM,13.00,1.00,2.00\n', { totalIncludesTip: true }).days['2025-04-02'];
ok(tip.net_sales === 10, 'total_includes_tip option subtracts tip');
const dmy = importCloverCsvText('Order ID,Date,Order Total,Tax\n1,4/3/2025 8:00,10,0\n', { dateOrder: 'dmy' }).days;
ok(Object.keys(dmy)[0] === '2025-03-04', 'dmy option');
const ref = importCloverCsvText('Order ID,Date,Order Total,Tax,Refund\n1,4/2/2025 8:00 AM,11.00,1.00,4.00\n').days['2025-04-02'];
ok(ref.net_sales === 6, 'Refund column subtracted');
const bad1 = importCloverCsvText('foo,bar\n1,2\n'), bad2 = importCloverCsvText('Order Date,Customer\n3/4/2025,x\n');
ok(Object.keys(bad1.days).length === 0 && bad1.report.warnings.length && Object.keys(bad2.days).length === 0 && /amount/.test(bad2.report.warnings[0]), 'Unrecognised files import nothing and say why');
ok(importCloverCsvText('').report.warnings.length === 1, 'Empty file handled');

// ---- merge: Toast wins ----
const T = (n) => ({ quality: 'complete', net_sales: n, orders: 5, hourly: {}, origin: 'toast', source: 'Toast' });
const C = (n) => ({ quality: 'complete', net_sales: n, orders: 7, hourly: {}, origin: 'clover-csv', source: 'Clover CSV' });
ok(rank(T(1)) > rank({ ...T(1), quality: 'closed' }) && rank({ ...T(1), quality: 'closed' }) > rank(C(1)) && rank(C(1)) > rank({ quality: 'missing' }), 'Rank: Toast complete > Toast closed > Clover complete > missing');
const s = mem({ a: T(100), b: { quality: 'missing', origin: 'toast' }, c: { quality: 'closed', net_sales: 0, orders: 0, hourly: {}, origin: 'toast' }, z: { ...T(1) } });
const cnt = mergeInto(s, { a: C(90), b: C(80), c: C(70), d: C(60) });
ok(s.days.a.net_sales === 100 && s.days.a.also.origin === 'clover-csv' && s.days.a.also.net_sales === 90, 'Overlap: Toast wins and the Clover figure is kept as `also`');
ok(s.days.b.net_sales === 80 && s.days.b.origin === 'clover-csv', 'Toast missing + Clover complete → Clover fills the day');
ok(s.days.c.quality === 'closed' && s.days.d.net_sales === 60, 'Toast closed beats Clover complete; new day added', JSON.stringify(cnt));
ok(cnt.added === 1 && cnt.replaced === 1 && cnt.kept_existing === 2 && cnt.conflicts === 2, 'Merge counts', JSON.stringify(cnt));
const again = mergeInto(s, { a: C(90), b: C(81) }); ok(s.days.b.net_sales === 81 && s.days.a.net_sales === 100 && again.conflicts === 0, 'Re-import is idempotent (newer Clover replaces older Clover; Toast still wins)');
ok(mergeRow({ ...C(5), toast_tried: true }, C(6)).toast_tried === true, 'toast_tried survives a Clover re-import');

// ---- the longest run reaches seasonal + weather analysis ----
const sales = (d) => 800 + 90 * weekday(d) + (d.slice(5, 7) === '12' ? 220 : 0) + (d.slice(5, 7) === '11' ? 60 : 0);
const csvRows = ['Order ID,Order Date,Order Total,Tax,Customer Email'];
for (let d = '2024-07-01', n = 1; d <= '2025-06-30'; d = addDays(d, 1)) if (openHours(d)) { const v = sales(d); csvRows.push(`${n++},${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)} 9:00 AM,${(v * 1.08).toFixed(2)},${(v * 0.08).toFixed(2)},a@b.invalid`); }
const big = importCloverCsvText(csvRows.join('\n'));
const ds = mem(); for (let d = '2025-07-01'; d <= '2025-12-03'; d = addDays(d, 1)) if (openHours(d)) ds.put(d, T(sales(d)));
const toastOnly = { ...ds.days }; mergeInto(ds, big.days);
const baseDates = ['2025-11-05', '2025-11-12', '2025-11-19', '2025-11-26', '2025-12-03'].filter((d) => ds.days[d]);
const f0 = seasonalFactor(toastOnly, '2025-12-10', baseDates), f1 = seasonalFactor(ds.days, '2025-12-10', baseDates);
ok(f0.applied === false && /Not enough/.test(f0.basis) && f1.applied === true && f1.factor > 1, 'Seasonal factor: none from Toast alone, applied once Clover supplies last year', `${f0.basis} → ${f1.factor}`);
const arch = loadArchive().days;
const a0 = analyze(toastOnly, arch), a1 = analyze(ds.days, arch);
ok(a1.days_analyzed > a0.days_analyzed + 200, 'Weather analysis sees the longer run', `${a0.days_analyzed} → ${a1.days_analyzed} days`);
ok(Object.keys(ds.days).filter((d) => d < '2025-07-01').length > 300 && ds.days['2025-07-01'].origin === 'toast', 'Merged store: Clover before Toast start, Toast from Toast start');

// ---- API stub (no network: injected fetch with FAKE responses) ----
{ const w = CloverApiHistory.windows('2025-01-01', '2025-06-30'); const span = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5 + 1;
  ok(w[0][0] === '2025-01-01' && w.at(-1)[1] === '2025-06-30' && w.every(([a, b]) => span(a, b) <= 85) && w.every((x, i) => i === 0 || x[0] === new Date(Date.parse(w[i - 1][1]) + 864e5).toISOString().slice(0, 10)),
    'API: history walked in contiguous ≤ 85-day windows (under Clover\'s 90-day time-filter cap)', JSON.stringify(w)); }
const noKey = new CloverApiHistory({ merchantId: '', token: '' });
let threw = null; try { await noKey.orders('2025-01-01', '2025-01-02'); } catch (e) { threw = e.name; }
ok(noKey.ready === false && threw === 'HistoryNotConfigured', 'API: refuses without merchant id + token');
const calls = [];
const fakeFetch = async (url, init) => { calls.push({ url, init }); const off = Number(/offset=(\d+)/.exec(url)[1]);
  const mk = (i) => ({ id: `O${i}`, createdTime: Date.parse('2025-02-03T14:30:00Z') + i, state: 'locked', testMode: false, total: 1080, customers: { elements: [{ firstName: 'Zed' }] }, payments: { elements: [{ result: 'SUCCESS', amount: 1080, taxAmount: 80 }] } });
  const els = off === 0 ? [...Array.from({ length: 1000 }, (_, i) => mk(i))] : [mk(5000), { ...mk(5001), state: 'open' }, { ...mk(5002), testMode: true }, { ...mk(5003), payments: { elements: [{ result: 'DECLINED', amount: 500, taxAmount: 0 }] } }];
  return { ok: true, status: 200, json: async () => ({ elements: els }) }; };
const api = new CloverApiHistory({ merchantId: 'ABCDEFGH12345', token: 'FAKE-TOKEN', fetchFn: fakeFetch, sleep: async () => {} });
const ad = await api.daysForRange('2025-02-01', '2025-02-28');
const rowd = ad['2025-02-03'];
ok(calls.length === 2 && calls[0].init.headers.Authorization === 'Bearer FAKE-TOKEN' && /\/v3\/merchants\/ABCDEFGH12345\/orders\?/.test(calls[0].url) && /expand=payments/.test(calls[0].url) && /offset=1000/.test(calls[1].url), 'API: paged request shape (bearer header, merchant path, expand, offset)');
ok(rowd.orders === 1001 && rowd.net_sales === 10010 && rowd.hourly[9] === 10010 && rowd.origin === 'clover-api' && !JSON.stringify(ad).includes('Zed'), 'API: net = payments − tax, open/test/declined dropped, customers never copied', JSON.stringify([rowd.orders, rowd.net_sales]));
ok(calls[0].url.includes(`filter=${encodeURIComponent('createdTime>=')}`) && calls[0].url.includes(`filter=${encodeURIComponent('createdTime<')}`) && /limit=1000/.test(calls[0].url), 'API: createdTime filters URL-encoded, limit=1000');
{ // 429 with Retry-After, then a 503, then success: retried with the documented waits; a 401 is "not configured", not retried
  const waits = []; let n = 0;
  const flaky = async () => { n++; if (n === 1) return { ok: false, status: 429, headers: new Headers({ 'retry-after': '2' }) };
    if (n === 2) return { ok: false, status: 503, headers: new Headers() }; return { ok: true, status: 200, json: async () => ({ elements: [] }) }; };
  const a2 = new CloverApiHistory({ merchantId: 'ABCDEFGH12345', token: 'FAKE-TOKEN', fetchFn: flaky, sleep: async (ms) => { waits.push(ms); } });
  await a2.orders('2025-02-01', '2025-02-02');
  ok(n === 3 && waits[0] === 2000 && waits[1] >= 1000 && a2.stats.rate_limited === 1, 'API: 429 waits Retry-After (≥1 s), 5xx backs off, then succeeds', JSON.stringify(waits));
  let calls401 = 0, e401 = null; const deny = async () => { calls401++; return { ok: false, status: 401, headers: new Headers() }; };
  try { await new CloverApiHistory({ merchantId: 'ABCDEFGH12345', token: 'FAKE-TOKEN', fetchFn: deny, sleep: async () => {} }).orders('2025-02-01', '2025-02-02'); } catch (e) { e401 = e.name; }
  ok(e401 === 'HistoryNotConfigured' && calls401 === 1, 'API: rejected token stops at once (no retry loop)');
  let calls429 = 0, eMax = null; const always = async () => { calls429++; return { ok: false, status: 429, headers: new Headers() }; };
  try { await new CloverApiHistory({ merchantId: 'ABCDEFGH12345', token: 'FAKE-TOKEN', fetchFn: always, sleep: async () => {} }).orders('2025-02-01', '2025-02-02'); } catch (e) { eMax = e.message; }
  ok(calls429 === 6 && /429/.test(eMax || ''), 'API: gives up after 6 tries on persistent 429 (import fails, nothing saved)');
}

// ---- config schema ----
const cfgOk = validate(JSON.parse(fs.readFileSync(path.join(here, '..', 'config', 'henris.json'), 'utf8')), schema());
ok(cfgOk.length === 0, 'config/henris.json validates against config/store.schema.json', cfgOk.join('; '));
ok(validate({ name: 'x', hours: {}, lat: 99 }, schema()).length >= 5, 'Schema rejects a bad config (missing fields, lat out of range)');

// ---- nightly end to end: a CSV in data/clover-csv fills days Toast does not have ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-hist-'));
fs.mkdirSync(path.join(tmp, 'clover-csv'));
fs.writeFileSync(path.join(tmp, 'clover-csv', 'export-FAKE.csv'), csvRows.join('\n'));
const env = { PATH: process.env.PATH, HENRIS_DATA_DIR: tmp, POS_SOURCE: 'fake', HENRIS_NOW: '2025-12-04T11:00:00-05:00' };
const run = () => execFileSync(process.execPath, [path.join(here, '..', 'jobs', 'nightly.mjs')], { env, encoding: 'utf8' });
const out1 = run(); const h1 = JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf8')).days;
ok(/clover-csv/.test(out1) && h1['2024-12-10'].origin === 'clover-csv' && h1['2025-09-10'].origin === 'toast', 'nightly: Clover CSV merged; Toast (fake) rows own Toast-era days', out1.split('\n')[0]);
const out2 = run(); const h2 = JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf8')).days;
ok(JSON.stringify(h2['2024-12-10'].net_sales) === JSON.stringify(h1['2024-12-10'].net_sales) && Object.keys(h2).length === Object.keys(h1).length, 'nightly: rerun is stable');
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
