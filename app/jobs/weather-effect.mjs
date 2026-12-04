// Weather-vs-sales analysis (method: lib/weather-effect.js). Writes data/weather-effect.json (read by the forecast) and
// data/weather-report.md (for people). Run automatically each morning by the server; run by hand anytime:
//   node jobs/weather-effect.mjs
import fs from 'node:fs';
import path from 'node:path';
import { JsonHistoryStore } from '../lib/store.js';
import { DATA_DIR, readJSON, writeJSON, CONFIG } from '../lib/util.js';
import { analyze, reportMarkdown, WXC } from '../lib/weather-effect.js';
import { loadArchive } from '../lib/weather-archive.js';

export function runAnalysis({ log = console.log } = {}) {
  const arch = loadArchive();
  if (!arch) { log('weather-effect: no weather archive yet (run jobs/weather-archive.mjs)'); return null; }
  const days = new JsonHistoryStore().all();
  const real = Object.values(days).filter((r) => r.quality === 'complete');
  const fake = real.filter((r) => String(r.source).startsWith('FAKE')).length > real.length / 2;
  const r = analyze(days, arch.days);
  const status = r.days_analyzed >= 120 && r.normal_days >= 60 ? 'measured' : 'not_measured';
  const meta = { measured_at: new Date().toISOString(), status, pos_source: fake ? 'fake' : 'toast', weather_from: arch.from, weather_to: arch.to, weather_days: Object.keys(arch.days).length, weather_sources: arch.sources };
  const out = { ...meta, thresholds: WXC, method: 'see lib/weather-effect.js and data/weather-report.md', ...r,
    summary: status !== 'measured' ? 'weather effect not yet measured (need about 4+ months of daily sales)'
      : r.applied.length ? `measured: ${r.applied.join(', ')}` : 'measured: no clear weather effect, so weather does not move the forecast' };
  writeJSON('weather-effect.json', out);
  fs.writeFileSync(path.join(DATA_DIR, 'weather-report.md'), reportMarkdown(r, meta));
  log(`weather-effect: ${out.summary} (${r.days_analyzed} days analyzed, ${meta.pos_source} sales)`);
  return out;
}
if (process.argv[1]?.endsWith('weather-effect.mjs')) { const o = runAnalysis(); if (o) console.log(fs.readFileSync(path.join(DATA_DIR, 'weather-report.md'), 'utf8')); }
