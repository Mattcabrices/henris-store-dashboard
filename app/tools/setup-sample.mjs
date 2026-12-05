// Prepares data/ for the FAKE demo and the tests on a fresh checkout (idempotent; never overwrites existing files):
//   (weather comes from the shared, committed set in ../shared-data/weather/<name>/; nothing to copy)
//   fake events + a FAKE Toast-shaped sales history (clock pinned to 2026-12-04 so results are repeatable) + weather analysis.
// Real deployments never run this: they use POS_SOURCE=toast and their own data/ (which git ignores).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { LIVE_ENV } from '../lib/mode.js';
const root = path.resolve(import.meta.dirname, '..'), data = process.env.HENRIS_DATA_DIR || path.join(root, 'data');
if ((process.env.POS_SOURCE || 'fake') !== 'fake') { console.error('setup-sample: refusing, POS_SOURCE is not fake'); process.exit(1); }
fs.mkdirSync(data, { recursive: true });
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !LIVE_ENV.includes(k) && !/^(ACCESS_|REQUIRE_ACCESS|DEMO_)/.test(k))); // never pass real credentials on
const env = { ...base, HENRIS_NOW: '2026-12-04T11:20:00-05:00', POS_SOURCE: 'fake', HENRIS_DATA_DIR: data };
const node = (f, args = []) => execFileSync(process.execPath, [path.join(root, f), ...args], { env, encoding: 'utf8' });
if (!fs.existsSync(path.join(data, 'events.csv'))) node('tools/make-fake-data.mjs');
if (!fs.existsSync(path.join(data, 'history.json'))) node('jobs/nightly.mjs');
if (!fs.existsSync(path.join(data, 'weather-effect.json'))) node('jobs/weather-effect.mjs');
console.log('sample data ready in', data);
