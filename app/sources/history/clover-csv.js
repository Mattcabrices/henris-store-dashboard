// Clover sales/orders CSV exports -> daily history rows (net sales, orders, hourly sales).
// FALLBACK: used only for a store with no Clover API access (clover-api.js is the first choice). Toast always wins on overlap.
//
// PRIVACY: only the columns picked below are ever read. Customer names, emails, phones, card details, employee names,
// notes and every other column are dropped at parse time and are never stored, logged or put in the report. Output rows
// contain only the keys in interface.js ROW_KEYS. Errors cite line numbers, never cell values.
//
// EXPECTED EXPORT (Clover Web Dashboard -> Transactions or Reports -> Orders/Payments -> Export -> CSV). Clover has
// changed these headers over the years and they differ by app, so each field accepts several header spellings
// (case, spaces, punctuation ignored). Anything not listed is ignored.
//   order id    Order ID | Order # | Order Number | Order Id | ID                (counts orders; repeated ids = one order)
//   date/time   Order Date | Date | Created Time | Created | Date/Time | Payment Date | Transaction Date | Time
//               (+ a separate Time column is joined to a date-only Date column)
//   net sales   Net Sales | Net Sale | Net Amount                                 (used as-is when present)
//   subtotal    Subtotal | Order Subtotal | Items Total | Gross Sales            (net = subtotal - discount)
//   discount    Discount | Discounts | Order Discount | Total Discount
//   total       Order Total | Total | Total Amount | Grand Total                  (net = total - tax [- tip])
//   amount      Amount | Payment Amount | Amount Paid                             (payment-level export, same as total)
//   tax / tip   Tax | Tax Amount | Total Tax  /  Tip | Tip Amount | Tips | Gratuity
//   refund      Refund | Refunds | Refund Amount | Amount Refunded                (subtracted)
//   status      Status | State | Order Status | Result | Payment Result           (void/deleted/cancel/declined/failed dropped)
//   test mode   Test Mode | Is Test                                                (true rows dropped)
// Net-sales basis, first that applies: Net Sales column > Subtotal - Discount > (Order Total | Amount) - Tax
// [- Tip when total_includes_tip is set]. The basis is recorded on every row and printed in the report. ALWAYS reconcile
// one full month against Clover's own Sales Summary before trusting older history (see README "Clover history").
// If the same order id repeats (line-item or split-payment exports): order-level columns (total, subtotal, net sales) are
// taken once per order; payment-level columns (amount, tax, tip, refund) are summed.
// Dates: ISO, M/D/YYYY h:mm AM/PM, D-Mon-YYYY h:mm AM TZ, "Mon D, YYYY h:mm AM". Without an offset the time is store local
// time (the store config "timezone"); EST/EDT/ET labels are treated as local (labels are unreliable across daylight saving).
// Business day: 4 AM cutoff, same as Toast.
import fs from 'node:fs';
import path from 'node:path';
import { addDays, CONFIG, etParts, openHours, round2 } from '../../lib/util.js';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const key = (h) => String(h ?? '').toLowerCase().replace(/^\uFEFF/, '').replace(/[^a-z0-9]/g, '');
const ALIASES = {
  id: ['orderid', 'order', 'ordernumber', 'orderno', 'ordernum', 'orderid1', 'id', 'receiptnumber', 'receiptid', 'orderidentifier'],
  when: ['orderdate', 'orderdatetime', 'createdtime', 'created', 'createdat', 'datetime', 'dateandtime', 'date', 'paymentdate', 'transactiondate', 'timestamp', 'closedtime', 'clientcreatedtime'],
  time: ['time', 'ordertime', 'transactiontime'],
  net: ['netsales', 'netsale', 'netamount', 'netsalesamount'],
  subtotal: ['subtotal', 'ordersubtotal', 'itemstotal', 'itemssubtotal', 'grosssales', 'grosssale'],
  discount: ['discount', 'discounts', 'orderdiscount', 'totaldiscount', 'discountamount', 'totaldiscounts'],
  total: ['ordertotal', 'total', 'totalamount', 'grandtotal', 'orderamount'],
  amount: ['amount', 'paymentamount', 'amountpaid', 'paidamount'],
  tax: ['tax', 'taxamount', 'totaltax', 'ordertax', 'salestax'],
  tip: ['tip', 'tipamount', 'tips', 'gratuity', 'totaltip'],
  refund: ['refund', 'refunds', 'refundamount', 'amountrefunded', 'totalrefund'],
  status: ['status', 'state', 'orderstatus', 'result', 'paymentresult', 'paymentstatus'],
  test: ['testmode', 'istest', 'test'],
};
const BAD_STATUS = /void|delet|cancel|declin|fail|error|refunded|abandon|open|draft/i;

// RFC 4180 CSV: quotes, doubled quotes, embedded commas/newlines, CRLF, BOM. Delimiter sniffed from the header line.
export function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export function money(v) {
  let s = String(v ?? '').trim(); if (!s || s === '-' || /^n\/?a$/i.test(s)) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s);
  s = s.replace(/[^0-9.,]/g, '');
  if (/,\d{1,2}$/.test(s) && !/\./.test(s)) s = s.replace(',', '.'); // 12,50 -> 12.50
  s = s.replace(/,/g, ''); const n = Number(s);
  return Number.isFinite(n) && s !== '' ? (neg ? -n : n) : null;
}

// -> { date:'YYYY-MM-DD' (calendar date as written/converted to ET), hour:0-23|null, minute } or null
export function parseWhen(raw, dateOrder = 'mdy') {
  const s = String(raw ?? '').trim(); if (!s) return null;
  let y, mo, d, H = null, Mi = 0, off = null, m;
  const timePart = (str) => {
    const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp])?\.?[Mm]?\.?/.exec(str); if (!t) return;
    H = Number(t[1]); Mi = Number(t[2]);
    if (t[4]) { const pm = /p/i.test(t[4]); if (pm && H < 12) H += 12; if (!pm && H === 12) H = 0; }
  };
  const zone = (str) => {
    if (/(?:^|[\s\d])Z$|\bUTC\b|\bGMT\b/.test(str)) off = 0;
    const z = /([+-])(\d{2}):?(\d{2})\s*$/.exec(str); if (z && /\d{1,2}:\d{2}/.test(str)) off = (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3]));
  };
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](.*))?$/.exec(s))) { [y, mo, d] = [m[1], m[2], m[3]].map(Number); if (m[4]) { timePart(m[4]); zone(m[4]); } }
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[,\s]+(.*))?$/.exec(s))) {
    let a = Number(m[1]), b = Number(m[2]); y = Number(m[3]); if (y < 100) y += 2000;
    if (a > 12) [mo, d] = [b, a]; else if (b > 12) [mo, d] = [a, b]; else [mo, d] = dateOrder === 'dmy' ? [b, a] : [a, b];
    if (m[4]) { timePart(m[4]); zone(m[4]); }
  } else if ((m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s,-]+(\d{4})(?:[,\s]+(.*))?$/.exec(s))) { d = Number(m[1]); mo = MONTHS[m[2].slice(0, 3).toLowerCase()]; y = Number(m[3]); if (m[4]) { timePart(m[4]); zone(m[4]); } }
  else if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:[,\s]+(?:at\s+)?(.*))?$/.exec(s))) { mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; d = Number(m[2]); y = Number(m[3]); if (m[4]) { timePart(m[4]); zone(m[4]); } }
  else return null;
  if (!mo || !d || mo > 12 || d > 31) return null;
  const pad = (n) => String(n).padStart(2, '0'), date = `${y}-${pad(mo)}-${pad(d)}`;
  if (off !== null && H !== null) { const t = new Date(Date.UTC(y, mo - 1, d, H, Mi) - off * 60000), p = etParts(t); return { date: p.date, hour: p.hour, minute: p.minute }; }
  return { date, hour: H, minute: Mi };
}

const businessDayOf = (w) => (w.hour !== null && w.hour < CONFIG.business_day_cutoff_hour ? addDays(w.date, -1) : w.date);

function mapColumns(header) {
  const cols = {}, ks = header.map(key);
  for (const [field, names] of Object.entries(ALIASES)) {
    for (const n of names) { const i = ks.indexOf(n); if (i >= 0) { cols[field] = i; break; } }
  }
  return cols;
}

// text -> { days: {day: row}, report }. opts: { dateOrder, totalIncludesTip, source }
export function importCloverCsvText(text, opts = {}) {
  const dateOrder = opts.dateOrder || CONFIG.history?.clover?.date_order || 'mdy';
  const incTip = opts.totalIncludesTip ?? CONFIG.history?.clover?.total_includes_tip ?? false;
  const rows = parseCsv(text);
  const report = { rows_read: Math.max(0, rows.length - 1), rows_used: 0, rows_dropped: { status: 0, test: 0, no_date: 0, no_amount: 0 }, columns_used: [], basis: null, first_day: null, last_day: null, days: 0, warnings: [] };
  if (rows.length < 2) { report.warnings.push('file has no data rows'); return { days: {}, report }; }
  const cols = mapColumns(rows[0]);
  const names = Object.fromEntries(Object.entries(cols).map(([f, i]) => [f, String(rows[0][i]).trim()]));
  report.columns_used = Object.entries(names).map(([f, n]) => `${f}=“${n}”`);
  if (cols.when === undefined) { report.warnings.push('no date/time column found'); return { days: {}, report }; }
  const basis = cols.net !== undefined ? 'net-sales-column' : cols.subtotal !== undefined ? 'subtotal-minus-discount'
    : cols.total !== undefined ? (incTip ? 'order-total-minus-tax-minus-tip' : 'order-total-minus-tax') : cols.amount !== undefined ? (incTip ? 'payment-amount-minus-tax-minus-tip' : 'payment-amount-minus-tax') : null;
  if (!basis) { report.warnings.push('no sales amount column found (need Net Sales, Subtotal, Order Total or Amount)'); return { days: {}, report }; }
  report.basis = basis;
  const orderLevel = cols.net !== undefined || cols.subtotal !== undefined || cols.total !== undefined; // else payment-level (sum)

  // One record per order: order-level numbers taken once, payment-level numbers summed.
  const orders = new Map(); let anon = 0;
  for (let r = 1; r < rows.length; r++) {
    const line = rows[r], cell = (f) => (cols[f] === undefined ? '' : (line[cols[f]] ?? ''));
    if (cols.status !== undefined && BAD_STATUS.test(cell('status'))) { report.rows_dropped.status++; continue; }
    if (cols.test !== undefined && /^(true|yes|y|1)$/i.test(cell('test').trim())) { report.rows_dropped.test++; continue; }
    let when = parseWhen(cell('when'), dateOrder);
    if (when && when.hour === null && cols.time !== undefined) { const t = parseWhen(`2000-01-01 ${cell('time').trim()}`, dateOrder); if (t) when = { ...when, hour: t.hour, minute: t.minute }; }
    if (!when) { report.rows_dropped.no_date++; continue; }
    const id = cols.id !== undefined && String(cell('id')).trim() ? String(cell('id')).trim() : `#row${r}-${anon++}`;
    const tax = money(cell('tax')) ?? 0, tip = money(cell('tip')) ?? 0, refund = Math.abs(money(cell('refund')) ?? 0), disc = Math.abs(money(cell('discount')) ?? 0);
    let o = orders.get(id);
    if (!o) { o = { when, base: null, tax: 0, tip: 0, refund: 0, seen: 0 }; orders.set(id, o); }
    let base = null;
    if (cols.net !== undefined) base = money(cell('net'));
    else if (cols.subtotal !== undefined) { const st = money(cell('subtotal')); base = st === null ? null : st - disc; }
    else if (cols.total !== undefined) base = money(cell('total'));
    else base = money(cell('amount'));
    if (base === null) { report.rows_dropped.no_amount++; if (!o.seen) orders.delete(id); continue; }
    if (orderLevel) { if (o.base === null) { o.base = base; o.tax = cols.tax !== undefined ? tax : 0; o.tip = tip; o.refund = refund; } }
    else { o.base = (o.base ?? 0) + base; o.tax += tax; o.tip += tip; o.refund += refund; }
    o.seen++; report.rows_used++;
  }
  const days = {}; const stamp = new Date().toISOString();
  for (const o of orders.values()) {
    if (o.base === null) continue;
    let net = o.base;
    if (basis === 'order-total-minus-tax' || basis === 'payment-amount-minus-tax') net = o.base - o.tax;
    else if (basis.endsWith('minus-tax-minus-tip')) net = o.base - o.tax - o.tip;
    net -= o.refund;
    const day = businessDayOf(o.when);
    const row = (days[day] ||= { quality: 'complete', net_sales: 0, orders: 0, hourly: {}, origin: 'clover-csv', source: opts.source || 'Clover CSV', basis, saved_at: stamp });
    row.net_sales += net; row.orders += 1;
    if (o.when.hour !== null) row.hourly[o.when.hour] = (row.hourly[o.when.hour] || 0) + net;
  }
  for (const row of Object.values(days)) { row.net_sales = round2(row.net_sales); for (const h of Object.keys(row.hourly)) row.hourly[h] = round2(row.hourly[h]); }
  // Days inside the covered range with no orders: closed if the configured schedule says closed, else missing (we cannot
  // tell "closed" from "not exported" from a CSV, so it shows as a dash, never $0).
  const dk = Object.keys(days).sort();
  if (dk.length) {
    report.first_day = dk[0]; report.last_day = dk[dk.length - 1];
    for (let d = dk[0]; d <= dk[dk.length - 1]; d = addDays(d, 1)) {
      if (days[d]) continue;
      days[d] = openHours(d) ? { quality: 'missing', origin: 'clover-csv', source: opts.source || 'Clover CSV', reason: 'no orders in the export on a normally open day', saved_at: stamp }
        : { quality: 'closed', net_sales: 0, orders: 0, hourly: {}, origin: 'clover-csv', source: opts.source || 'Clover CSV', basis: 'schedule', saved_at: stamp };
    }
  }
  report.days = Object.values(days).filter((r) => r.quality === 'complete').length;
  report.missing_days = Object.values(days).filter((r) => r.quality === 'missing').length;
  const mo = {}; for (const [d, r] of Object.entries(days)) if (r.quality === 'complete') mo[d.slice(0, 7)] = round2((mo[d.slice(0, 7)] || 0) + r.net_sales);
  report.monthly_net_sales = mo; // reconcile these against Clover's own monthly Sales Summary
  return { days, report };
}

// Several files can cover different date ranges (or overlap: the same day in two files is combined by keeping the row
// with more orders, never double counted).
export function importCloverCsvFiles(files, opts = {}) {
  const all = {}, reports = [];
  for (const f of files) {
    const { days, report } = importCloverCsvText(fs.readFileSync(f, 'utf8'), { ...opts, source: `Clover CSV ${path.basename(f)}` });
    reports.push({ file: path.basename(f), ...report });
    for (const [d, r] of Object.entries(days)) {
      const cur = all[d];
      if (!cur || (r.quality === 'complete' && (cur.quality !== 'complete' || r.orders > cur.orders))) all[d] = r;
    }
  }
  return { days: all, reports };
}

export function listCsvFiles(dir) {
  try { return fs.readdirSync(dir).filter((n) => /\.csv$/i.test(n)).sort().map((n) => path.join(dir, n)); } catch { return []; }
}
