// Weather + seasonal forecast tests. Uses the REAL saved Open-Meteo archive for weather and SYNTHETIC sales with planted
// effects (positive controls), a null case, and a seasonal-confound case. Run: node tests/weather.mjs
import fs from 'node:fs';
import path from 'node:path';
import { addDays, DATA_DIR, openHours, weekday } from '../lib/util.js';
import { analyze, chooseMultiplier, classifyArchiveDay, classifyForecastHours, flagList, WXC } from '../lib/weather-effect.js';
import { forecastFor, seasonalFactor } from '../lib/forecast.js';
import { backtest } from '../jobs/backtest.mjs';
import { JsonHistoryStore } from '../lib/store.js';

let pass = 0, fail = 0; const ok = (c, n, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? `  — ${d}` : ''}`); };
import { loadArchive, readShared } from '../lib/weather-archive.js';
const arch = loadArchive();
ok(Object.keys(arch.days).length >= 700 && arch.from <= '2024-07-01', 'Weather archive saved: 2+ years of open days', `${Object.keys(arch.days).length} days ${arch.from}..${arch.to}`);
ok(Object.values(arch.days).every((d) => d.hours.length >= 8) && Object.keys(arch.days).every((d) => openHours(d)), 'Archive covers only open hours (no Sundays/holiday closures), ≥ 8 hours/day');

// --- shared metro-Atlanta weather set ---
const sh = readShared('metro-atlanta');
ok(sh && sh.from <= '2024-07-01' && Object.values(sh.days).every((d) => d.hours.every((x) => x.h >= 6 && x.h < 21)) && Object.keys(sh.days).some((d) => weekday(d) === 0), 'Shared metro-atlanta set: 06–21 h every day incl. Sundays (stores filter to their own hours)', `${sh?.from}..${sh?.to}, grid ${sh?.grid_lat},${sh?.grid_lon}`);
ok(arch.sources.some((x) => x.startsWith('shared:metro-atlanta')) && Object.values(arch.days).every((d) => d.hours.every((x) => x.h >= 7 && x.h < 17)), 'Store view = shared set filtered to this store\'s open hours');
{ const { execFileSync } = await import('node:child_process'); const os = await import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'henris-wx-')), next = addDays(sh.to, 1);
  fs.writeFileSync(path.join(tmp, 'weather-archive.json'), JSON.stringify({ from: next, to: next, days: { [next]: { hours: [{ h: 9, t: 55, a: 55, p: 0 }] }, [sh.to]: { hours: [{ h: 9, t: -40, a: -40, p: 0 }] } } }));
  const res = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { loadArchive } from ${JSON.stringify(path.join(import.meta.dirname, '..', 'lib', 'weather-archive.js'))}; const a = loadArchive(); console.log(JSON.stringify({ to: a.to, n: a.sources.length, last: a.days[${JSON.stringify(sh.to)}]?.hours[0]?.t, added: Boolean(a.days[${JSON.stringify(next)}]) }));`], { env: { PATH: process.env.PATH, HENRIS_DATA_DIR: tmp }, encoding: 'utf8' }));
  ok(res.n === 2 && res.added && res.last === -40 && (openHours(next) ? res.to === next : true), 'Per-store pull extends the shared set and wins on overlapping days', JSON.stringify(res));
  const none = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import { loadArchive } from ${JSON.stringify(path.join(import.meta.dirname, '..', 'lib', 'weather-archive.js'))}; console.log(JSON.stringify(loadArchive()));`], { env: { PATH: process.env.PATH, HENRIS_DATA_DIR: tmp, HENRIS_SHARED_DIR: path.join(tmp, 'nothing-here') }, encoding: 'utf8' }));
  ok(none && none.sources.length === 1 && none.sources[0].startsWith('per-store'), 'Without a shared set the store uses its own pull only (fallback)');
  fs.rmSync(tmp, { recursive: true, force: true }); }

// --- classification thresholds ---
const H = (fn) => Array.from({ length: 10 }, (_, i) => ({ h: 7 + i, t: 60, p: 0, ...fn(7 + i) }));
ok(classifyArchiveDay(H(() => ({ t: 60 }))).hot === false && classifyArchiveDay(H((h) => ({ t: h === 14 ? 90 : 70 }))).hot === true && classifyArchiveDay(H((h) => ({ t: h === 14 ? 89.9 : 70 }))).hot === false, 'Hot = open-hours high ≥ 90°F (89.9 is not hot)');
ok(classifyArchiveDay(H(() => ({ t: 39 }))).cold === true && classifyArchiveDay(H(() => ({ t: 40 }))).cold === false, 'Cold = open-hours mean < 40°F');
const rainAM = classifyArchiveDay(H((h) => ({ p: h === 8 ? 0.06 : 0 }))), rainPM = classifyArchiveDay(H((h) => ({ p: h === 13 ? 0.06 : 0 })));
ok(rainAM.rain_am && !rainAM.rain_pm && rainPM.rain_pm && !rainPM.rain_am, 'Rain splits into morning (7–11) and afternoon (11–17)');
ok(!classifyArchiveDay(H((h) => ({ p: h === 8 ? 0.04 : 0 }))).rain_am && classifyArchiveDay(H((h) => ({ p: h < 11 ? 0.0125 : 0 }))).rain_am, 'Rain needs ≥ 0.05 in total in the window (0.04 = dry; four 0.0125 hours = wet)');
const fh = (f) => Array.from({ length: 10 }, (_, i) => ({ hour: 7 + i, temp_f: 70, rain_pct: 0, ...f(7 + i) }));
ok(classifyForecastHours(fh((h) => ({ rain_pct: h === 9 ? 60 : 10 }))).rain_am && !classifyForecastHours(fh((h) => ({ rain_pct: h === 9 ? 59 : 10 }))).rain_am && classifyForecastHours(fh((h) => ({ rain_pct: h === 15 ? 80 : 0 }))).rain_pm, 'Forecast rain = NWS probability ≥ 60% in the window');
ok(flagList(classifyForecastHours(fh(() => ({})))).length === 0, 'A mild dry forecast is a normal day');

// --- synthetic sales ---
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
function synth({ effects = {}, seasonal = () => 1, noise = 0.08, seed = 1 }) {
  const r = rng(seed), days = {};
  for (const [d, v] of Object.entries(arch.days)) {
    const f = classifyArchiveDay(v.hours); if (!f) continue;
    let m = [0, 4300, 4500, 4650, 4800, 5450, 6300][weekday(d)] * seasonal(d) * (1 + noise * gauss(r));
    const hits = ['hot', 'cold', 'rain_am', 'rain_pm'].filter((k) => f[k] && effects[k] !== undefined);
    if (hits.length) m *= 1 + effects[hits[0]];
    days[d] = { quality: 'complete', net_sales: Math.round(m * 100) / 100, orders: 400, hourly: {} };
  }
  return days;
}
const find = (r, k) => r.conditions[k];
// 1. planted effects are found; unplanted conditions are not.
const planted = analyze(synth({ effects: { hot: -0.10, rain_am: -0.08 }, seed: 11 }), arch.days);
ok(find(planted, 'hot').applied && Math.abs(find(planted, 'hot').effect_pct + 10) < 4, 'Positive control: planted −10% hot-day effect detected', `${find(planted, 'hot').effect_pct}% ci ${find(planted, 'hot').ci}`);
ok(find(planted, 'rain_am').applied && Math.abs(find(planted, 'rain_am').effect_pct + 8) < 4, 'Positive control: planted −8% morning-rain effect detected', `${find(planted, 'rain_am').effect_pct}%`);
ok(!find(planted, 'cold').applied && !find(planted, 'rain_pm').applied, 'Unplanted conditions (cold, afternoon rain) are not applied', `cold ${find(planted, 'cold').effect_pct}%, pm ${find(planted, 'rain_pm').effect_pct}%`);
// 2. null: no effects anywhere → nothing applied, across several seeds (false-positive rate stays low).
let falsePos = 0; for (let s = 21; s < 31; s++) falsePos += analyze(synth({ seed: s }), arch.days).applied.length;
ok(falsePos <= 4, 'Null data: ≤ 4 false positives across 10 runs × 4 conditions (expected ≈ 2 at 95%)', `${falsePos}/40`);
// 3. seasonal confound: strong month steps + a Dec surge, NO weather effect → still nothing applied (the lesson from the first version).
const step = (d) => ({ '01': 0.8, '02': 1.1, '06': 0.9, '07': 0.85, '08': 0.9, '11': 1.0, '12': 1.3 })[d.slice(5, 7)] ?? 1.0;
let confoundFalse = 0; for (let s = 41; s < 49; s++) confoundFalse += analyze(synth({ seasonal: step, seed: s }), arch.days).applied.length;
ok(confoundFalse <= 3, 'Seasonal-confound control: big month steps, no weather effect → ≤ 3 false positives in 8 runs (expected ≈ 1.6)', `${confoundFalse}/32`);
// 4. too few days → never applied.
const tiny = analyze(Object.fromEntries(Object.entries(synth({ effects: { hot: -0.3 }, seed: 5 })).filter(([d]) => d >= '2026-05-01')), arch.days);
ok(tiny.applied.length === 0 && Object.values(tiny.conditions).every((c) => !c.applied), 'Short history (7 months): nothing applied even with a planted −30% hot effect', Object.values(tiny.conditions).map((c) => c.reason).join(' | '));

// --- wiring: when does the forecast use a multiplier? ---
const eff = { status: 'measured', conditions: { hot: { applied: true, multiplier: 0.9, ci: [0.85, 0.95], days: 40 }, rain_am: { applied: true, multiplier: 0.85, ci: [0.8, 0.9], days: 30 }, cold: { applied: false, multiplier: 0.95 }, rain_pm: { applied: false } } };
ok(chooseMultiplier({ hot: true }, eff).multiplier === 0.9, 'Applied condition + matching forecast → multiplier used');
ok(chooseMultiplier({ cold: true }, eff).status === 'measured_none' && chooseMultiplier({ cold: true }, eff).multiplier === 1, 'Measured-but-not-clear condition (cold) → no adjustment');
const both = chooseMultiplier({ hot: true, rain_am: true }, eff);
ok(both.condition === 'rain_am' && both.multiplier === 0.85, 'Two applied conditions → only the larger effect, never stacked (0.85, not 0.765)');
ok(chooseMultiplier({ hot: true }, null).status === 'not_measured' && chooseMultiplier({ hot: true }, { status: 'not_measured', conditions: {} }).multiplier === 1, 'No measurement yet → "not measured", multiplier 1');
ok(chooseMultiplier(null, eff).status === 'no_weather', 'No weather forecast available → no adjustment');

// --- seasonal + forecast on fake history (6-weekday median is the fallback) ---
const hist = new JsonHistoryStore().all(), T = '2026-12-04';
const fNo = forecastFor(hist, T, { seasonal: false }), fYes = forecastFor(hist, T, {});
ok(fNo.mid === fNo.baseline_mid && fNo.seasonal.factor === 1, 'Fallback: seasonal off → plain median of last 6 same weekdays');
ok(fYes.seasonal.applied && fYes.seasonal.factor > 1 && Math.abs(fYes.mid - fYes.baseline_mid * fYes.seasonal.factor) < 0.02, 'December forecast is lifted by the seasonal factor (last year\'s Dec vs Oct–Nov)', `×${fYes.seasonal.factor}`);
const youngHist = Object.fromEntries(Object.entries(hist).filter(([d]) => d >= '2026-06-01'));
const fy = forecastFor(youngHist, T, {});
ok(!fy.seasonal.applied && fy.seasonal.factor === 1 && fy.mid === fy.baseline_mid, 'Under a year of history: seasonal skipped, plain median used', fy.seasonal.basis);
ok(forecastFor(hist, T, { weatherFlags: { hot: true }, effects: { ...eff, pos_source: 'fake' } }).mid < fYes.mid * 0.91 + 1 && forecastFor(hist, T, { weatherFlags: { hot: true }, effects: { ...eff } }).weather_applied, 'Forecast × hot multiplier when applied (0.9)');
ok(forecastFor(hist, T, { weatherFlags: { hot: true }, effects: null }).mid === fYes.mid, 'No effects file → weather never changes the number');
ok(forecastFor(hist, '2026-12-06', {}).closed === true, 'Closed Sunday → closed, no forecast');
ok(seasonalFactor(hist, T, ['2026-11-27']).factor <= 1.3, 'Seasonal factor is clamped to ≤ 1.30');
// --- backtest: seasonal never makes the Nov–Dec ramp worse; neutral over the year ---
const ramp = backtest(hist, '2026-11-01', '2026-12-03'), year = backtest(hist, '2026-01-01', '2026-12-03');
ok(ramp.mape_seasonal <= ramp.mape_base && Math.abs(ramp.bias_seasonal) < Math.abs(ramp.bias_base), 'Backtest Nov–Dec: seasonal lowers error and under-forecast bias', `MAPE ${(ramp.mape_base * 100).toFixed(1)}→${(ramp.mape_seasonal * 100).toFixed(1)}%, bias ${(ramp.bias_base * 100).toFixed(1)}→${(ramp.bias_seasonal * 100).toFixed(1)}%`);
ok(year.mape_seasonal <= year.mape_base + 0.005, 'Backtest whole year: seasonal is neutral (within 0.5 pt MAPE)', `${(year.mape_base * 100).toFixed(1)} vs ${(year.mape_seasonal * 100).toFixed(1)}%`);
// --- effects measured on fake data must not be used with a real POS ---
const wxMod = await import('../lib/weather.js');
const saved = process.env.POS_SOURCE; process.env.POS_SOURCE = 'toast';
ok(wxMod.effectsForForecast() === null, 'Effects measured on FAKE sales are ignored when POS_SOURCE=toast');
process.env.POS_SOURCE = saved ?? ''; if (saved === undefined) delete process.env.POS_SOURCE;
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
