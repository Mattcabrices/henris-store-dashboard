// Today's forecast = baseline × seasonal factor × weather multiplier. Every step is optional and labelled; the plain
// median of the last 6 same weekdays is always the fallback. Plain code, no AI.
//
// BASELINE  median of the last 6 same weekdays (complete, > $0; closed/missing skipped); range = min..max of those days.
// SEASONAL  "how much did this same stretch of the calendar move last year?"
//             T = median of last year's same-weekday sales around the target date (target−364 days, ±3 weeks → 7 days)
//             B = median of last year's sales on the same weekdays as today's baseline days (−364 days, each ±1 week)
//             raw = T / B. Ignore it if within ±4% (noise); otherwise use 75% of the move (shrink: one year of one
//             restaurant is a noisy guide); clamp to [0.80, 1.30]. Needs >= 3 days in T and B, else factor = 1.
//           Backtest on the fake test history: neutral over a whole year (MAPE 11.6% vs 11.6%) but better in the Nov–Dec
//           ramp (10.3% vs 11.1%, bias −2% vs −6%). Re-run `node jobs/backtest.mjs` on real data once it lands.
//           Example: baseline days are mid-Oct..late Nov, target is Dec 11 → last year's December ran ~12% above those
//           weeks → today's forecast is lifted ~12%. Low/high scale by the same factor.
// WEATHER   one multiplier from lib/weather-effect.js chooseMultiplier(), only if measured on Henri's real sales.
import { addDays, median, openHours, round2, weekday } from './util.js';
import { chooseMultiplier } from './weather-effect.js';

export const SAME_WEEKDAYS = 6;
const SEASON = { year_days: 364, target_weeks: 3, base_weeks: 1, min_days: 3, dead_band: 0.04, shrink: 0.75, clamp: [0.8, 1.3] };
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const good = (r) => r && r.quality === 'complete' && r.net_sales > 0;

export function sameWeekdays(days, target, before, n = SAME_WEEKDAYS, lookback = 14) {
  const out = [];
  for (let k = 1; k <= lookback && out.length < n; k++) {
    const d = addDays(target, -7 * k); if (d >= before) continue;
    if (good(days[d])) out.push([d, days[d]]);
  }
  return out;
}

export function seasonalFactor(days, target, baselineDates) {
  const ly = (d) => addDays(d, -SEASON.year_days);
  const T = [], B = [];
  for (let k = -SEASON.target_weeks; k <= SEASON.target_weeks; k++) { const d = ly(addDays(target, 7 * k)); if (good(days[d])) T.push(days[d].net_sales); }
  for (const d of baselineDates) for (let k = -SEASON.base_weeks; k <= SEASON.base_weeks; k++) { const x = addDays(ly(d), 7 * k); if (good(days[x])) B.push(days[x].net_sales); }
  if (T.length < SEASON.min_days || B.length < SEASON.min_days) return { applied: false, factor: 1, basis: `Not enough history from last year (${T.length}/${B.length} days)` };
  const raw = median(T) / median(B), pct = Math.round((raw - 1) * 100);
  if (Math.abs(raw - 1) < SEASON.dead_band) return { applied: false, factor: 1, raw: Math.round(raw * 1000) / 1000, basis: `Last year's pattern is within ±${SEASON.dead_band * 100}% (no seasonal change)` };
  const f = Math.min(SEASON.clamp[1], Math.max(SEASON.clamp[0], 1 + (raw - 1) * SEASON.shrink));
  return { applied: true, factor: Math.round(f * 1000) / 1000, raw: Math.round(raw * 1000) / 1000,
    basis: `Last year around this date ran ${pct >= 0 ? '+' : '−'}${Math.abs(pct)}% vs the weeks the baseline uses (we use 75% of that)` };
}

// opts: {seasonal: true, weatherFlags: {...}|null, effects: {...}|null}
export function forecastFor(days, date, opts = {}) {
  const { seasonal = true, weatherFlags = null, effects = null } = opts;
  if (!openHours(date)) return { closed: true };
  const recent = sameWeekdays(days, date, date);
  if (recent.length < 3) return null;
  const v = recent.map(([, r]) => r.net_sales).sort((a, b) => a - b);
  const base = { mid: median(v), low: v[0], high: v[v.length - 1] };
  const sf = seasonal ? seasonalFactor(days, date, recent.map(([d]) => d)) : { applied: false, factor: 1, basis: 'Seasonal adjustment off' };
  const wx = chooseMultiplier(weatherFlags, effects);
  const k = sf.factor * wx.multiplier;
  return { closed: false, mid: round2(base.mid * k), low: round2(base.low * k), high: round2(base.high * k), days: v.length,
    baseline_mid: round2(base.mid), baseline_low: round2(v[0]), baseline_high: round2(v[v.length - 1]),
    seasonal: sf, weather: wx, weather_applied: wx.status === 'applied',
    basis: `Median of the last ${v.length} ${WD[weekday(date)]}s (range = lowest to highest)` };
}
