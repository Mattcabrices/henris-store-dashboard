// Backtest the forecast on saved history: for each open day in a range, forecast it using only earlier days and compare
// with what happened. Compares the plain 6-weekday median ("baseline") with baseline × seasonal factor.
// Usage: node jobs/backtest.mjs [from] [to]   (default: last 90 days of history)
import { JsonHistoryStore } from '../lib/store.js';
import { addDays, median } from '../lib/util.js';
import { forecastFor } from '../lib/forecast.js';

export function backtest(days, from, to) {
  const rows = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const a = days[d]; if (!a || a.quality !== 'complete' || !(a.net_sales > 0)) continue;
    const visible = Object.fromEntries(Object.entries(days).filter(([k]) => k < d)); // nothing from the day itself or later
    const b = forecastFor(visible, d, { seasonal: false }), s = forecastFor(visible, d, { seasonal: true });
    if (!b || b.closed || !s) continue;
    rows.push({ d, actual: a.net_sales, base: b.mid, seas: s.mid, factor: s.seasonal.factor });
  }
  const err = (k) => rows.map((r) => (r[k] - r.actual) / r.actual);
  const mape = (e) => e.reduce((a, x) => a + Math.abs(x), 0) / e.length, bias = (e) => e.reduce((a, x) => a + x, 0) / e.length;
  const eb = err('base'), es = err('seas');
  return { days: rows.length, mape_base: mape(eb), mape_seasonal: mape(es), bias_base: bias(eb), bias_seasonal: bias(es), rows };
}
if (process.argv[1]?.endsWith('backtest.mjs')) {
  const days = new JsonHistoryStore().all(), last = Object.keys(days).sort().at(-1);
  const to = process.argv[3] || last, from = process.argv[2] || addDays(to, -90);
  const r = backtest(days, from, to), f = (x) => `${(x * 100).toFixed(1)}%`;
  console.log(`Backtest ${from}..${to}: ${r.days} days\n  baseline  MAPE ${f(r.mape_base)}  bias ${f(r.bias_base)}\n  seasonal  MAPE ${f(r.mape_seasonal)}  bias ${f(r.bias_seasonal)}`);
}
