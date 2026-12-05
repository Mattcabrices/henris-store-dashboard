// Live Toast reader (read-only). Logic reused from the sister restaurant's working Toast code (login + token cache with
// early refresh, ordersBulk paging by businessDate, Retry-After on 429, restaurant closeout hour, scheduled orders on their
// promised business date); none of its data, GUIDs or credentials are copied.
//
// Toast standard API (https://doc.toasttab.com):
//   auth:   POST {host}/authentication/v1/authentication/login  {clientId, clientSecret, userAccessType:'TOAST_MACHINE_CLIENT'}
//           -> { token: { accessToken, expiresIn (seconds) } }. Cached until 60 s before expiry; never logged.
//   orders: GET {host}/orders/v2/ordersBulk?businessDate=YYYYMMDD&pageSize=100&page=N   (page until fewer than 100 come back)
//           headers Authorization: Bearer <token>, Toast-Restaurant-External-ID: <restaurant GUID>
//   info:   GET {host}/restaurants/v1/restaurants/{guid}  -> general.closeoutHour / general.timeZone (checked against config)
// Limits: ordersBulk allows 5 requests/second per location; we pause 250 ms between pages, honour Retry-After on 429
// (exponential backoff when absent), retry 5xx/network errors with backoff, and re-login once on 401.
// Business date = Toast's businessDate, which follows the restaurant's closeout hour; config business_day_cutoff_hour (4)
// must match it (a mismatch is logged once). Raw orders never leave the server: lib/allowlist.js rebuilds them.
//
// Credentials come ONLY from environment variables (loaded from a file only the service account can read):
//   TOAST_CLIENT_ID, TOAST_CLIENT_SECRET, TOAST_RESTAURANT_GUID, optional TOAST_API_HOST (default https://ws-api.toasttab.com)
// CONFIRM WITH A REAL KEY: the scopes on Henri's client (orders:read, restaurants:read), and that scheduled orders show
// approvalStatus FUTURE/APPROVED/NEEDS_APPROVAL on their promised business date in Henri's Toast setup.
import { addDays, CONFIG, etParts, openHours } from '../../lib/util.js';
import { PosNotConfigured, PosUnavailable } from './interface.js';

export const PAGE_SIZE = 100;
const MAX_PAGES = 100, PAUSE_MS = 250, MAX_TRIES = 5, BOOKED = ['FUTURE', 'APPROVED', 'NEEDS_APPROVAL'];
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const yyyymmdd = (d) => d.replaceAll('-', '');

export class ToastReader {
  name = 'Toast';
  constructor({ env = process.env, fetchFn = fetch, sleep = realSleep, nowMs = () => Date.now(), log = (...a) => console.log(new Date().toISOString(), ...a) } = {}) {
    this.host = (env.TOAST_API_HOST || 'https://ws-api.toasttab.com').replace(/\/$/, '');
    this.restaurant = env.TOAST_RESTAURANT_GUID; this.clientId = env.TOAST_CLIENT_ID; this.secret = env.TOAST_CLIENT_SECRET;
    this.ready = Boolean(this.restaurant && this.clientId && this.secret);
    if (this.ready && !/^https:\/\//.test(this.host) && !/^http:\/\/127\.0\.0\.1(:\d+)?$/.test(this.host)) this.ready = false; // https only (loopback stub for tests)
    Object.assign(this, { fetchFn, sleep, nowMs, log });
    this.token = null; this.tokenUntil = 0; this.logins = 0; this.checked = false;
    this.stats = { requests: 0, rate_limited: 0, retries: 0 };
  }
  #need() { if (!this.ready) throw new PosNotConfigured('Toast is not set up yet (TOAST_CLIENT_ID, TOAST_CLIENT_SECRET, TOAST_RESTAURANT_GUID; https TOAST_API_HOST).'); }

  async #login() {
    let r;
    try {
      r = await this.fetchFn(`${this.host}/authentication/v1/authentication/login`, { method: 'POST', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ clientId: this.clientId, clientSecret: this.secret, userAccessType: 'TOAST_MACHINE_CLIENT' }) });
    } catch (e) { throw new PosUnavailable(`Toast login unreachable (${e.name})`); }
    if (r.status === 401 || r.status === 403) throw new PosNotConfigured(`Toast rejected the credentials (HTTP ${r.status})`);
    if (!r.ok) throw new PosUnavailable(`Toast login failed (HTTP ${r.status})`);
    const j = await r.json().catch(() => null), tok = j?.token?.accessToken;
    if (!tok) throw new PosUnavailable('Toast login returned no access token');
    const secs = Number(j.token.expiresIn) > 0 ? Number(j.token.expiresIn) : 3600;
    this.token = tok; this.tokenUntil = this.nowMs() + secs * 1000; this.logins++;
  }
  async #bearer() { if (!this.token || this.tokenUntil - this.nowMs() < 60e3) await this.#login(); return this.token; }

  // GET with retries. Returns parsed JSON. 401 -> one fresh login; 403 -> missing scope (not configured); 429/5xx -> backoff.
  async get(pathAndQuery) {
    this.#need();
    let relogged = false;
    for (let attempt = 1; ; attempt++) {
      const token = await this.#bearer();
      let r;
      try {
        this.stats.requests++;
        r = await this.fetchFn(`${this.host}${pathAndQuery}`, { signal: AbortSignal.timeout(30000),
          headers: { Authorization: `Bearer ${token}`, 'Toast-Restaurant-External-ID': this.restaurant, Accept: 'application/json' } });
      } catch (e) {
        if (attempt >= MAX_TRIES) throw new PosUnavailable(`Toast unreachable (${e.name})`);
        this.stats.retries++; await this.sleep(Math.min(1000 * 2 ** (attempt - 1), 15000)); continue;
      }
      if (r.ok) return r.json();
      if (r.status === 401 && !relogged) { relogged = true; this.token = null; continue; }
      if (r.status === 401 || r.status === 403) throw new PosNotConfigured(`Toast refused ${pathAndQuery.split('?')[0]} (HTTP ${r.status}: check the client's scopes and restaurant GUID)`);
      if ((r.status === 429 || r.status >= 500) && attempt < MAX_TRIES) {
        if (r.status === 429) this.stats.rate_limited++; else this.stats.retries++;
        const ra = Number(r.headers.get('retry-after'));
        await this.sleep(Number.isFinite(ra) && ra >= 0 && r.headers.get('retry-after') !== null ? Math.min(Math.max(ra * 1000, PAUSE_MS), 30000) : Math.min(1000 * 2 ** (attempt - 1), 15000));
        continue;
      }
      throw new PosUnavailable(`Toast ${pathAndQuery.split('?')[0]} failed (HTTP ${r.status})`);
    }
  }

  // Once per process: compare Toast's closeout hour and time zone with the store config (logged, never fatal).
  async #checkSetup() {
    if (this.checked) return; this.checked = true;
    try {
      const info = await this.get(`/restaurants/v1/restaurants/${encodeURIComponent(this.restaurant)}`);
      const ch = info?.general?.closeoutHour, tz = info?.general?.timeZone;
      if (Number.isInteger(ch) && ch !== CONFIG.business_day_cutoff_hour) this.log(`WARNING: Toast closeout hour is ${ch} but config business_day_cutoff_hour is ${CONFIG.business_day_cutoff_hour}. Fix the config.`);
      if (tz && tz !== CONFIG.timezone) this.log(`WARNING: Toast time zone is ${tz} but config timezone is ${CONFIG.timezone}. Fix the config.`);
    } catch (e) { if (e instanceof PosNotConfigured) throw e; /* restaurant info is optional */ }
  }

  // Every order of one Toast business date (all pages). Throws PosUnavailable if the day could not be read completely.
  async allOrders(day) {
    this.#need(); await this.#checkSetup();
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const arr = await this.get(`/orders/v2/ordersBulk?businessDate=${yyyymmdd(day)}&pageSize=${PAGE_SIZE}&page=${page}`);
      if (!Array.isArray(arr)) throw new PosUnavailable('unexpected ordersBulk payload');
      out.push(...arr);
      if (arr.length < PAGE_SIZE) return out;
      await this.sleep(PAUSE_MS);
    }
    throw new PosUnavailable(`more than ${MAX_PAGES * PAGE_SIZE} orders on ${day}: stopped (incomplete)`);
  }

  // Interface: orders of a business date (only those opened by asOf, for "so far today"), each tagged with its local hour.
  async ordersForBusinessDate(day, { asOf } = {}) {
    const cut = asOf ? asOf.getTime() : Infinity;
    return (await this.allOrders(day))
      .filter((o) => o && typeof o === 'object' && !(Date.parse(o.openedDate || o.createdDate) > cut))
      .map((o) => { const t = new Date(o.openedDate || o.createdDate); return { ...o, _hourLocal: Number.isFinite(t.getTime()) ? etParts(t).hour : null }; });
  }

  // Interface: scheduled orders for [from..to]. Toast files a scheduled order under its PROMISED business date, so each
  // date in the range is read and orders with a promisedDate and a booked approval status are kept (allowlist cuts later).
  async scheduledOrders(from, to) {
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) for (const o of await this.allOrders(d)) if (o?.promisedDate && BOOKED.includes(o.approvalStatus)) out.push(o);
    return out;
  }

  // Interface: a day with zero orders counts as CLOSED only if the store's own hours (config hours/special_hours) say
  // closed. Otherwise the nightly job stores it as "missing" (shown "—"), never as $0.
  async isClosed(day) { return !openHours(day); }
}
