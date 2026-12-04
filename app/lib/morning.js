// The morning math (section 3 of the handoff). Plain code over the history store. No AI, no network.
import { addDays, CONFIG, daysInMonth, HISTORY_START, median, monthStart, openHours, round2, weekday } from './util.js';
import { forecastFor, sameWeekdays, seasonalFactor } from './forecast.js';

const SAME_WEEKDAYS = 6;
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ctx: {weatherFlags, effects, seasonal} — see lib/forecast.js
export function buildMorning(days, today, ctx = {}) {
  const yesterdayDate = addDays(today, -1);
  // Yesterday (the most recent business day; if it was closed say so).
  let yesterday = null; const yr = days[yesterdayDate];
  if (yr) {
    const usual = sameWeekdays(days, yesterdayDate, yesterdayDate).map(([, r]) => r.net_sales);
    const lw = days[addDays(yesterdayDate, -7)];
    yesterday = { business_date: yesterdayDate, quality: yr.quality, net_sales: yr.quality === 'missing' ? null : yr.net_sales,
      orders: yr.quality === 'missing' ? null : yr.orders,
      usual_net_sales: usual.length >= 3 ? round2(median(usual)) : null, usual_days: usual.length,
      last_week_date: addDays(yesterdayDate, -7), last_week_net_sales: lw && lw.quality !== 'missing' ? lw.net_sales : null,
      last_week_quality: lw ? lw.quality : 'missing' };
  }

  // Today's forecast: baseline (median of the last 6 same weekdays) × seasonal factor × measured weather multiplier.
  const hoursToday = openHours(today);
  const recent = sameWeekdays(days, today, today);
  const forecast = forecastFor(days, today, { seasonal: ctx.seasonal !== false, weatherFlags: ctx.weatherFlags || null, effects: ctx.effects || null });

  // Hourly shape: median share per open hour over those same days, renormalised.
  let hourly_shape = null;
  if (hoursToday && recent.length >= 3) {
    const shares = recent.map(([, r]) => { const t = Object.values(r.hourly || {}).reduce((a, b) => a + b, 0); return t > 0 ? r.hourly : null; }).filter(Boolean)
      .map((h) => { const t = Object.values(h).reduce((a, b) => a + b, 0); return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v / t])); });
    if (shares.length >= 3) {
      const raw = []; for (let h = hoursToday[0]; h < hoursToday[1]; h++) raw.push([h, median(shares.map((s) => s[h] || 0))]);
      const sum = raw.reduce((a, [, v]) => a + v, 0) || 1;
      hourly_shape = raw.map(([hour, v]) => ({ hour, share: Math.round((v / sum) * 10000) / 10000 }));
    }
  }

  // Month: completed days (1st .. yesterday) vs the SAME WEEKDAYS exactly 4 weeks (28 days) earlier.
  const first = monthStart(today), done = [];
  for (let d = first; d < today; d = addDays(d, 1)) done.push(d);
  const val = (d) => { const r = days[d]; return r && r.quality !== 'missing' ? r.net_sales : null; }; // closed = 0
  const prior = done.map((d) => addDays(d, -28));
  const completedMissing = done.filter((d) => val(d) === null), priorMissing = prior.filter((d) => val(d) === null);
  const sum = (a) => round2(a.reduce((s, d) => s + (val(d) || 0), 0));
  const lastEnd = addDays(first, -1), lastFirst = monthStart(lastEnd), lastDays = [];
  for (let d = lastFirst; d <= lastEnd; d = addDays(d, 1)) lastDays.push(d);
  const pace = { month: first.slice(0, 7), completed_days: done.length, completed_net_sales: sum(done), completed_missing: completedMissing,
    completed_closed: done.filter((d) => days[d]?.quality === 'closed'),
    prior_4wk_net_sales: done.length ? sum(prior) : null, prior_4wk_missing: priorMissing, prior_4wk_first: prior[0] || null, prior_4wk_last: prior.at(-1) || null,
    pace_pct: null, last_month: lastFirst.slice(0, 7), last_month_net_sales: sum(lastDays), last_month_complete: lastDays.every((d) => val(d) !== null),
    projected_net_sales: null, projection_note: null };
  if (done.length && !completedMissing.length && !priorMissing.length && pace.prior_4wk_net_sales > 0)
    pace.pace_pct = Math.round((pace.completed_net_sales / pace.prior_4wk_net_sales - 1) * 1000) / 10;
  // Projection: actual so far + each remaining day's same-weekday median (today included). Closed days add $0.
  if (completedMissing.length) pace.projection_note = `${completedMissing.length} day(s) this month are missing, so no precise projection`;
  else {
    let est = 0, ok = true;
    for (let d = today; d.slice(0, 7) === today.slice(0, 7); d = addDays(d, 1)) {
      if (!openHours(d)) continue;
      const near = sameWeekdays(days, d, today, 6, 14); const v = near.map(([, r]) => r.net_sales);
      if (v.length < 3) { ok = false; break; }
      est += median(v) * (ctx.seasonal === false ? 1 : seasonalFactor(days, d, near.map(([x]) => x)).factor);
    }
    if (ok) pace.projected_net_sales = round2(pace.completed_net_sales + est);
  }

  // Monthly bars since POS history starts. Closed days count as $0; missing days flag the month.
  const months = [];
  for (let m = monthStart(HISTORY_START); m <= first; m = addDays(m, daysInMonth(m))) {
    const ds = []; for (let i = 0; i < daysInMonth(m); i++) { const d = addDays(m, i); if (d < today) ds.push(d); }
    if (!ds.length) continue;
    months.push({ month: m.slice(0, 7), net_sales: sum(ds), days: ds.length, missing_days: ds.filter((d) => val(d) === null).length,
      closed_days: ds.filter((d) => days[d]?.quality === 'closed' && CONFIG.hours[String(weekday(d))]).length,
      complete: ds.length === daysInMonth(m) && ds.every((d) => val(d) !== null), current: m === first });
  }
  return { business_date: today, yesterday, forecast, hourly_shape, month_pace: pace, months };
}
