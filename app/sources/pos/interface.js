// The POS reader interface. Every POS source (fake, Toast, later anything else) implements these three methods and
// returns RAW Toast-shaped orders (see https://doc.toasttab.com/openapi/orders/ : Order, Check, Selection).
// Nothing raw leaves the server: lib/allowlist.js cuts every order down to fixed fields first.
//
//   name: string
//   async ordersForBusinessDate(date 'YYYY-MM-DD', { asOf: Date }) -> Order[]   (throws PosUnavailable if unknown)
//   async scheduledOrders(fromDate, toDate)                        -> Order[]   (future/scheduled orders by promisedDate)
//   async isClosed(date)                                           -> boolean   (POS confirms the restaurant was closed)
export class PosUnavailable extends Error { constructor(msg) { super(msg); this.name = 'PosUnavailable'; } }
export class PosNotConfigured extends Error { constructor(msg) { super(msg); this.name = 'PosNotConfigured'; } }

// Toast net sales for a set of orders: sum of check.amount (after discounts, before tax and tip) on non-voided,
// non-deleted orders and checks. Matches Toast's "net sales" closely enough to reconcile against its Sales Summary.
export function summarize(orders) {
  let net = 0, count = 0; const hourly = {};
  for (const o of orders) {
    if (!o || o.voided || o.deleted || o.createdInTestMode) continue;
    const checks = (o.checks || []).filter((c) => !c.voided && !c.deleted);
    if (!checks.length) continue;
    const amt = checks.reduce((a, c) => a + (Number(c.amount) || 0), 0);
    net += amt; count += 1;
    const h = o._hourLocal ?? null; // filled by the reader from openedDate in ET
    if (h !== null) hourly[h] = (hourly[h] || 0) + amt;
  }
  for (const k of Object.keys(hourly)) hourly[k] = Math.round(hourly[k] * 100) / 100;
  return { net_sales: Math.round(net * 100) / 100, orders: count, hourly };
}
