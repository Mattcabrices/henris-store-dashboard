// Past hourly weather from the Open-Meteo archive (free, no key).
//   node jobs/weather-archive.mjs                     per-store pull: fills data/weather-archive.json for days the shared set
//                                                     (config weather_archive.shared) does not cover, or everything if none
//   node jobs/weather-archive.mjs --from 2023-01-01   per-store pull from a given day (stores without a shared set)
//   node jobs/weather-archive.mjs --shared metro-atlanta [--from 2023-01-01]
//                                                     maintainer: extend the committed shared set to yesterday (or back
//                                                     to --from), then commit shared-data/weather/metro-atlanta/
import { addDays, businessDay, now, openHours } from '../lib/util.js';
import { loadArchive, refreshArchive, refreshShared } from '../lib/weather-archive.js';
const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const to = addDays(businessDay(now()), -1);
const r = arg('--shared') ? await refreshShared(arg('--shared'), { to, from: arg('--from') }) : await refreshArchive({ from: arg('--from'), to });
const a = loadArchive();
let open = 0, full = 0; const gaps = [];
if (a) for (let d = a.from; d <= to; d = addDays(d, 1)) { const oh = openHours(d); if (!oh) continue; open++; const n = a.days[d]?.hours.length || 0; if (n === oh[1] - oh[0]) full++; else gaps.push(`${d}:${n}/${oh[1] - oh[0]}`); }
console.log(JSON.stringify({ mode: arg('--shared') ? `shared:${arg('--shared')}` : 'per-store', unchanged: r.unchanged || false, store_view: a && { from: a.from, to: a.to, sources: a.sources, open_days: open, full_coverage_days: full, gaps: gaps.slice(0, 10) } }, null, 1));
