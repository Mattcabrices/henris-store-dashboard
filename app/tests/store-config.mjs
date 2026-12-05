// Nothing store-specific is hard-coded: a second (FAKE) store config renders with its own name everywhere and no trace
// of Buckhead in the served HTML or any API output. The default config (henris.json = Buckhead) is the positive control.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, waitUp, freePort } from './helpers.mjs';

let pass = 0, fail = 0; const ok = (c, n, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  — ${d}` : ''}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-store-'));
const cfg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'config', 'henris.json'), 'utf8'));
const test = { ...cfg, _comment: 'FAKE second store for tests.', name: 'Test Store Bakery', short_name: 'Test Store', location: 'Testville',
  address: '1 Example Rd, Testville, GA 30000', site: 'https://example.com/test-store', lat: 34.0001, lon: -84.0001, weather_archive: { shared: null },
  hours: { ...cfg.hours, 0: [8, 14] }, special_hours: {} };
fs.writeFileSync(path.join(tmp, 'test-store.json'), JSON.stringify(test));

async function grab(storeConfig, label) {
  const port = freePort(), base = `http://127.0.0.1:${port}`;
  const env = { PORT: String(port), HENRIS_DATA_DIR: path.join(tmp, `data-${label}`), POS_SOURCE: 'fake', WEATHER_OFFLINE: '1', HENRIS_NOW: '2026-12-06T11:20:00-05:00' };
  if (storeConfig) env.STORE_CONFIG = storeConfig;
  const s = startServer(env); const up = await waitUp(base);
  const out = { up, html: up ? await (await fetch(`${base}/`)).text() : '' };
  for (const p of ['/api/summary', '/api/bookings', '/api/events', '/api/health']) out[p] = up ? await (await fetch(base + p)).text() : '';
  s.kill(); return out;
}
const t = await grab(path.join(tmp, 'test-store.json'), 'test');
const all = [t.html, t['/api/summary'], t['/api/bookings'], t['/api/events'], t['/api/health']].join('\n');
ok(t.up, 'Server starts with STORE_CONFIG pointing at a second store');
ok(/<title>Command Center · Test Store Testville<\/title>/.test(t.html) && t.html.includes('TESTVILLE · COMMAND CENTER') && t.html.includes('<footer><span>Test Store Bakery · Testville</span>'), 'Title, header and footer come from the store config');
ok(!/buckhead/i.test(all), 'No "Buckhead" anywhere in the served HTML or API output');
ok(!/\{\{[A-Z_]+\}\}/.test(t.html), 'Every template placeholder filled');
const sum = JSON.parse(t['/api/summary']);
ok(sum.restaurant.location === 'Testville' && sum.restaurant.name === 'Test Store Bakery' && sum.restaurant.timezone === 'America/New_York', 'Summary carries the store name, location and time zone for the page');
ok(sum.open_hours && sum.open_hours[0] === 8 && sum.open_hours[1] === 14, 'Hours come from the store config (Test Store is open Sunday 8–2)', JSON.stringify(sum.open_hours));
const b = await grab(null, 'default');
ok(b.up && /<title>Command Center · Henri's Buckhead<\/title>/.test(b.html.replace(/&#39;/g, "'")) && b.html.includes('BUCKHEAD · COMMAND CENTER') && JSON.parse(b['/api/summary']).open_hours === null, 'Positive control: default config renders Buckhead (closed Sunday)');
ok(!fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'index.html'), 'utf8').match(/buckhead|Bakery &amp; Deli/i) && !fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'app.js'), 'utf8').match(/buckhead|America\/New_York/i), 'Page files contain no store name or time zone');
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
