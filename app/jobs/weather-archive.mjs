// Pull (or extend) Henri's real past hourly weather from the Open-Meteo archive. Usage: node jobs/weather-archive.mjs [--from 2024-07-01]
import { addDays, businessDay, now, openHours } from '../lib/util.js';
import { refreshArchive } from '../lib/weather-archive.js';
const from = process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : '2024-07-01';
const to = addDays(businessDay(now()), -1);
const a = await refreshArchive({ from, to });
let open = 0, full = 0; const gaps = [];
for (let d = from; d <= to; d = addDays(d, 1)) { const oh = openHours(d); if (!oh) continue; open++; const n = a.days[d]?.hours.length || 0; if (n === oh[1] - oh[0]) full++; else gaps.push(`${d}:${n}/${oh[1] - oh[0]}`); }
console.log(JSON.stringify({ from, to, grid: [a.grid_lat, a.grid_lon], requested: a.requested, elevation_m: a.elevation_m, open_days: open, full_coverage_days: full, gaps: gaps.slice(0, 10), unchanged: a.unchanged || false }, null, 1));
