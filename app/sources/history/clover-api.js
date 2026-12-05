// Clover REST API v3 history source (checked against docs.clover.com 2026-12: orders filters, 90-day time-filter limit,
// limit<=1000 + offset paging, 429 handling). The FIRST CHOICE for older history (most stores are expected to have Clover API
// access; CSV exports in clover-csv.js are the fallback for a store without it). Toast always wins on overlap.
// NOT YET RUN against a live merchant: field meanings marked CONFIRM below must be reconciled on the first --dry-run. Written to the documented API but NEVER RUN against a live account.
// Every endpoint, filter and field below is marked CONFIRM AGAINST LIVE ACCOUNT: the first run on a real merchant must
// be a --dry-run whose monthly totals are reconciled with Clover's Sales Summary before anything is saved.
//
// Needs (environment, from a file only the service user can read; never in code, config or logs):
//   CLOVER_MERCHANT_ID  the merchant id (mId)
//   CLOVER_API_TOKEN    a READ-ONLY token (Orders: read, Payments: read). Never a token with write scopes.
//   api_base in config: https://api.clover.com (US production). Sandbox is https://apisandbox.dev.clover.com.
//
// Endpoint (CONFIRM): GET {base}/v3/merchants/{mId}/orders?filter=createdTime>={ms}&filter=createdTime<{ms}&expand=payments&limit=1000&offset=N
//   Header: Authorization: Bearer <token>.   Response: { elements: [ ...orders ] }.
//   Time-filtered order queries return at most 90 days per request (longer ranges are silently cut to the most recent 90
//   days), so the history is walked in 85-day windows (margin for daylight-saving hours). limit max is 1000; page with offset.
//   Rate limits: 16 requests/s per token. On 429 wait Retry-After (or 1 s, doubling each time), as Clover's docs require.
//   Order fields used (CONFIRM): id, createdTime (epoch ms), state ('locked' = paid/closed), testMode, total (cents).
//   Payment fields used (CONFIRM, via expand=payments): payments.elements[].amount (cents, tax included, tip excluded),
//   .taxAmount (cents), .result ('SUCCESS'), plus refunds are NOT expanded here (add expand=refunds, max 3 expands) -
//   until confirmed, refunds are not subtracted and the report says so.
//   Net sales for an order = sum over SUCCESS payments of (amount - taxAmount), in dollars.
// Customer fields (customers, cardTransaction, employee) are never requested and never read.
import { addDays, CONFIG, etDate, etParts, round2 } from '../../lib/util.js';
import { HistoryNotConfigured } from './interface.js';

const WINDOW_DAYS = 85, PAGE = 1000, MAX_TRIES = 6, PAUSE_MS = 100, CUTOFF = () => CONFIG.business_day_cutoff_hour;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CloverApiHistory {
  name = 'Clover API (read-only; reconcile first run)';
  constructor({ merchantId = process.env.CLOVER_MERCHANT_ID, token = process.env.CLOVER_API_TOKEN, base = CONFIG.history?.clover?.api_base || 'https://api.clover.com', fetchFn = fetch, sleep = realSleep } = {}) {
    this.merchantId = merchantId; this.token = token; this.base = base.replace(/\/$/, ''); this.fetchFn = fetchFn; this.sleep = sleep; this.stats = { requests: 0, rate_limited: 0, retries: 0 };
    if (!/^[A-Za-z0-9]{8,20}$/.test(merchantId || '') || !token) this.ready = false; else this.ready = true;
  }
  #need() { if (!this.ready) throw new HistoryNotConfigured('Clover API is not set up (CLOVER_MERCHANT_ID and a read-only CLOVER_API_TOKEN).'); }

  // Windows of <= 85 days (always under Clover's 90-day cap) covering [from,to] (business dates). Exposed for tests.
  static windows(from, to) {
    const out = []; for (let s = from; s <= to; s = addDays(s, WINDOW_DAYS)) { const e = addDays(s, WINDOW_DAYS - 1); out.push([s, e > to ? to : e]); }
    return out;
  }
  url(startMs, endMs, offset = 0) {
    const q = [`filter=${encodeURIComponent(`createdTime>=${startMs}`)}`, `filter=${encodeURIComponent(`createdTime<${endMs}`)}`, 'expand=payments', `limit=${PAGE}`, `offset=${offset}`].join('&');
    return `${this.base}/v3/merchants/${this.merchantId}/orders?${q}`;
  }
  async #page(url) {
    for (let attempt = 1; ; attempt++) {
      let r;
      try { this.stats.requests++; r = await this.fetchFn(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(60000) }); }
      catch (e) { if (attempt >= MAX_TRIES) throw new Error(`Clover unreachable (${e.name})`); this.stats.retries++; await this.sleep(1000 * 2 ** (attempt - 1)); continue; }
      if (r.status === 401 || r.status === 403) throw new HistoryNotConfigured(`Clover rejected the token (${r.status})`);
      if ((r.status === 429 || r.status >= 500) && attempt < MAX_TRIES) {
        if (r.status === 429) this.stats.rate_limited++; else this.stats.retries++;
        const ra = r.headers.get('retry-after');
        await this.sleep(ra !== null && Number.isFinite(Number(ra)) ? Math.max(1000, Number(ra) * 1000) : 1000 * 2 ** (attempt - 1));
        continue;
      }
      if (!r.ok) throw new Error(`Clover orders ${r.status}`);
      const j = await r.json();
      if (!j || !Array.isArray(j.elements)) throw new Error('unexpected Clover orders payload');
      return j.elements;
    }
  }
  async orders(from, to) {
    this.#need(); const all = [];
    for (const [s, e] of CloverApiHistory.windows(from, to)) {
      const start = etDate(s, CUTOFF()).getTime(), end = etDate(addDays(e, 1), CUTOFF()).getTime();
      for (let off = 0; ; off += PAGE) { const els = await this.#page(this.url(start, end, off)); all.push(...els); if (els.length < PAGE) break; await this.sleep(PAUSE_MS); }
    }
    return all;
  }
  // Pure: raw Clover orders -> daily rows (testable without a network).
  static toDays(orders, { stamp = new Date().toISOString() } = {}) {
    const days = {};
    for (const o of orders) {
      if (!o || o.testMode || (o.state && o.state !== 'locked') || !Number.isFinite(o.createdTime)) continue;
      const pays = (o.payments?.elements || []).filter((p) => p && /^(SUCCESS|APPROVED)$/i.test(p.result || 'SUCCESS'));
      if (!pays.length) continue;
      const net = pays.reduce((a, p) => a + ((Number(p.amount) || 0) - (Number(p.taxAmount) || 0)), 0) / 100;
      const t = new Date(o.createdTime), p = etParts(t), day = etParts(new Date(t.getTime() - CUTOFF() * 3600e3)).date;
      const row = (days[day] ||= { quality: 'complete', net_sales: 0, orders: 0, hourly: {}, origin: 'clover-api', source: 'Clover API', basis: 'payments-amount-minus-tax (unconfirmed, refunds not subtracted)', saved_at: stamp });
      row.net_sales += net; row.orders += 1; row.hourly[p.hour] = (row.hourly[p.hour] || 0) + net;
    }
    for (const r of Object.values(days)) { r.net_sales = round2(r.net_sales); for (const h of Object.keys(r.hourly)) r.hourly[h] = round2(r.hourly[h]); }
    return days;
  }
  async daysForRange(from, to) { return CloverApiHistory.toDays(await this.orders(from, to)); }
}
