// Weather vs sales for Henri's: classify days, build a seasonally fair baseline, bootstrap a multiplier per condition,
// and decide which multipliers the forecast may use. Pure functions (no I/O except the report writer in the job).
//
// CLASSES (open hours only, thresholds in config/henris.json "weather"; a day can carry several flags):
//   hot      open-hours HIGH >= 90°F
//   cold     open-hours MEAN  < 40°F
//   rain_am  rain total in the MORNING window (7:00-11:00) >= 0.05 in      (commute / breakfast traffic)
//   rain_pm  rain total in the AFTERNOON window (11:00-17:00) >= 0.05 in   (lunch / afternoon)
//   normal   none of the above
// BASELINE for a day: median sales of the same weekday within ±6 weeks (up to 12 days), excluding the day itself,
//   closed/missing days, holiday-hours days, and any day that has a weather flag. Needs >= 4 days AND at least 2 on each
//   side of the day (a one-sided window at the edge of the history lets a seasonal slope masquerade as weather).
// RATIO = sales / baseline.
// MONTH-MATCHED: a condition day's ratio is divided by the mean ratio of NORMAL days in the same calendar month (>= 5 such
//   days), so a month-long step (e.g. December busier than November) cannot look like "cold helps" or "heat hurts".
//   MULTIPLIER(condition) = mean of those matched ratios. (Lesson learned: without the two guards above, the fake test data,
//   which has NO weather effect built in, produced a bogus -9% "hot day" effect.)
// BOOTSTRAP: resample condition days and, within each month, the normal days (seeded, 4000x), 95% percentile interval.
// APPLIED only if: >= 15 condition days AND the interval excludes 1.0 AND |multiplier-1| >= 3%.
import { addDays, CONFIG, median, round2 } from './util.js';

export const WXC = CONFIG.weather;
export const CONDITIONS = ['hot', 'cold', 'rain_am', 'rain_pm'];
export const LABEL = { hot: 'Hot day', cold: 'Cold day', rain_am: 'Morning rain', rain_pm: 'Afternoon rain' };
const inWin = (h, [a, b]) => h >= a && h < b;

// hours: [{h, t, p}]  (archive: temp °F, precip inches in that hour)
export function classifyArchiveDay(hours, w = WXC) {
  if (!hours || hours.length < 6) return null;
  const high = Math.max(...hours.map((x) => x.t)), mean = hours.reduce((a, x) => a + x.t, 0) / hours.length;
  const am = hours.filter((x) => inWin(x.h, w.morning_hours)).reduce((a, x) => a + x.p, 0);
  const pm = hours.filter((x) => inWin(x.h, w.afternoon_hours)).reduce((a, x) => a + x.p, 0);
  return { hot: high >= w.hot_high_f, cold: mean < w.cold_mean_f, rain_am: am >= w.rain_wet_in, rain_pm: pm >= w.rain_wet_in,
    high_f: Math.round(high), mean_f: Math.round(mean * 10) / 10, am_in: Math.round(am * 100) / 100, pm_in: Math.round(pm * 100) / 100 };
}
// hours: [{hour, temp_f, rain_pct}] from the NWS forecast (probability, not amount: use the PoP threshold).
export function classifyForecastHours(hours, w = WXC) {
  if (!hours || hours.length < 3) return null;
  const high = Math.max(...hours.map((x) => x.temp_f)), mean = hours.reduce((a, x) => a + x.temp_f, 0) / hours.length;
  const pop = (win) => Math.max(0, ...hours.filter((x) => inWin(x.hour, win) && Number.isFinite(x.rain_pct)).map((x) => x.rain_pct));
  const am = pop(w.morning_hours), pm = pop(w.afternoon_hours);
  return { hot: high >= w.hot_high_f, cold: mean < w.cold_mean_f, rain_am: am >= w.forecast_rain_pop_pct, rain_pm: pm >= w.forecast_rain_pop_pct,
    high_f: Math.round(high), mean_f: Math.round(mean * 10) / 10, am_pop: am, pm_pop: pm, covered_hours: hours.length };
}
export const flagList = (c) => (c ? CONDITIONS.filter((k) => c[k]) : []);
export const isNormal = (c) => Boolean(c) && flagList(c).length === 0;

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
// Seasonally fair baseline from the day's own neighbours (see header).
export function fairBaseline(days, date, flagsByDate, w = WXC) {
  const vals = []; let before = 0, after = 0;
  for (let k = -w.baseline_weeks; k <= w.baseline_weeks; k++) {
    if (!k) continue; const d = addDays(date, 7 * k), r = days[d];
    if (!r || r.quality !== 'complete' || !(r.net_sales > 0)) continue;
    if (!isNormal(flagsByDate[d])) continue; // flagged (or no weather data) days stay out of the baseline
    vals.push(r.net_sales); if (k < 0) before++; else after++;
  }
  return vals.length >= w.min_baseline_days && before >= w.min_each_side && after >= w.min_each_side ? median(vals) : null;
}

export function analyze(days, archiveDays, { w = WXC, specialDates = new Set(Object.keys(CONFIG.special_hours)), seed = 12345 } = {}) {
  const flagsByDate = {}; for (const [d, v] of Object.entries(archiveDays)) flagsByDate[d] = classifyArchiveDay(v.hours, w);
  const rows = [];
  for (const [d, r] of Object.entries(days)) {
    if (r.quality !== 'complete' || !(r.net_sales > 0) || specialDates.has(d) || !flagsByDate[d]) continue;
    const base = fairBaseline(days, d, flagsByDate, w); if (base === null) continue;
    rows.push({ d, month: d.slice(0, 7), ratio: r.net_sales / base, flags: flagsByDate[d] });
  }
  const normalByMonth = {};
  for (const x of rows.filter((x) => isNormal(x.flags))) (normalByMonth[x.month] ||= []).push(x.ratio);
  const usableMonths = new Set(Object.keys(normalByMonth).filter((m) => normalByMonth[m].length >= 5));
  const normalDays = rows.filter((x) => isNormal(x.flags) && usableMonths.has(x.month)).length;
  const monthMean = (by) => Object.fromEntries(Object.entries(by).map(([m, v]) => [m, mean(v)]));
  const base0 = monthMean(Object.fromEntries([...usableMonths].map((m) => [m, normalByMonth[m]])));
  const res = {};
  for (const [ci, k] of CONDITIONS.entries()) {
    const c = rows.filter((x) => x.flags[k] && usableMonths.has(x.month));
    const e = { days: c.length, multiplier: null, ci: null, effect_pct: null, applied: false, reason: '' };
    if (normalDays < 30) e.reason = `only ${normalDays} normal days with a baseline (need 30)`;
    else if (c.length < w.min_days) e.reason = `only ${c.length} usable ${k} days (need ${w.min_days})`;
    else {
      const point = mean(c.map((x) => x.ratio / base0[x.month]));
      const r = rng(seed + ci * 101), out = [], months = [...usableMonths];
      for (let i = 0; i < w.bootstrap_n; i++) {
        const bm = {}; for (const m of months) { const v = normalByMonth[m]; let t = 0; for (let j = 0; j < v.length; j++) t += v[Math.floor(r() * v.length)]; bm[m] = t / v.length; }
        let t = 0; for (let j = 0; j < c.length; j++) { const x = c[Math.floor(r() * c.length)]; t += x.ratio / bm[x.month]; }
        out.push(t / c.length);
      }
      out.sort((a, b) => a - b); const lo = out[Math.floor(((1 - w.confidence) / 2) * out.length)], hi = out[Math.min(out.length - 1, Math.floor((1 - (1 - w.confidence) / 2) * out.length))];
      Object.assign(e, { multiplier: round4(point), ci: [round4(lo), round4(hi)], effect_pct: round1((point - 1) * 100) });
      const excludes = lo > 1 || hi < 1, big = Math.abs(point - 1) * 100 >= w.min_effect_pct;
      e.applied = excludes && big;
      e.reason = e.applied ? 'interval excludes 1.0' : !excludes ? `${w.confidence * 100}% interval includes 1.0 (no clear effect)` : `effect under ${w.min_effect_pct}% (too small to use)`;
    }
    res[k] = e;
  }
  const archiveFlags = Object.fromEntries(['normal', ...CONDITIONS].map((k) => [k, Object.values(flagsByDate).filter((f) => f && (k === 'normal' ? isNormal(f) : f[k])).length]));
  return { archive_days: Object.values(flagsByDate).filter(Boolean).length, archive_flag_counts: archiveFlags, days_analyzed: rows.length, normal_days: normalDays, months_used: usableMonths.size, conditions: res, applied: CONDITIONS.filter((k) => res[k].applied) };
}
const round4 = (n) => Math.round(n * 10000) / 10000, round1 = (n) => Math.round(n * 10) / 10;

// Which single multiplier does the forecast use today? Never stack: take the applied condition with the biggest effect.
export function chooseMultiplier(flags, effects) {
  if (!effects || effects.status !== 'measured') return { status: 'not_measured', condition: null, multiplier: 1 };
  if (!flags) return { status: 'no_weather', condition: null, multiplier: 1 };
  const live = flagList(flags).filter((k) => effects.conditions?.[k]?.applied);
  if (!live.length) return { status: 'measured_none', condition: null, multiplier: 1, flags: flagList(flags) };
  const best = live.reduce((a, b) => (Math.abs(effects.conditions[b].multiplier - 1) > Math.abs(effects.conditions[a].multiplier - 1) ? b : a));
  const e = effects.conditions[best];
  return { status: 'applied', condition: best, multiplier: e.multiplier, ci: e.ci, days: e.days, flags: flagList(flags) };
}

export function reportMarkdown(r, meta) {
  const L = [`# Henri's weather vs sales report`, '', `Measured ${meta.measured_at} · sales source: **${meta.pos_source === 'fake' ? 'FAKE TEST DATA (not Henri\'s real sales)' : meta.pos_source}** · weather: Open-Meteo archive ${meta.weather_from}..${meta.weather_to} (${meta.weather_days} open days)`, '',
    `Weather archive: ${r.archive_days} open days classified → normal ${r.archive_flag_counts.normal}, hot ${r.archive_flag_counts.hot}, cold ${r.archive_flag_counts.cold}, morning rain ${r.archive_flag_counts.rain_am}, afternoon rain ${r.archive_flag_counts.rain_pm} (flags overlap).`, `Days with sales AND a usable baseline: **${r.days_analyzed}** (normal-weather days in months with ≥ 5: ${r.normal_days}). Status: **${meta.status}**.`, '',
    '| Condition | Definition | Days | Multiplier | 95% interval | Effect | Used in forecast? |', '|---|---|---:|---:|---|---:|---|'];
  const def = { hot: `high ≥ ${WXC.hot_high_f}°F`, cold: `mean < ${WXC.cold_mean_f}°F`, rain_am: `≥ ${WXC.rain_wet_in} in, 7–11 AM`, rain_pm: `≥ ${WXC.rain_wet_in} in, 11 AM–5 PM` };
  for (const k of CONDITIONS) { const e = r.conditions[k]; L.push(`| ${LABEL[k]} | ${def[k]} | ${e.days} | ${e.multiplier ?? '—'} | ${e.ci ? `${e.ci[0]} – ${e.ci[1]}` : '—'} | ${e.effect_pct === null ? '—' : `${e.effect_pct > 0 ? '+' : ''}${e.effect_pct}%`} | ${e.applied ? '**YES**' : 'no'} (${e.reason}) |`); }
  L.push('', '## Method', '- Each day\'s sales ÷ the median of the same weekday within ±6 weeks (no weather-flagged days; ≥ 2 neighbours on each side) = ratio.',
    '- Multiplier = a condition day\'s ratio ÷ the mean ratio of normal days in the same calendar month, averaged; 4000-resample bootstrap, 95% interval.',
    `- Applied only with ≥ ${WXC.min_days} days, an interval that excludes 1.0, and an effect of at least ${WXC.min_effect_pct}%. One multiplier per day (the largest applied one); effects never stack.`,
    '- Holiday-hours days, closed days and missing days are excluded. Five-ish comparisons are made, so 95% (not 90%) is used.', '- Caveat: the forecast side uses NWS rain *probability* (≥ 60%) while this measures rain *amount*, so real-world effects are a little weaker than measured.');
  return L.join('\n') + '\n';
}
