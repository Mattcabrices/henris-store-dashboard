// ezCater WEBHOOK receiver (preferred path once the store has ezCater API access; the Playwright reader in
// tools/ezcater-reader.mjs is the fallback). Logic reused from the sister restaurant's ezCater webhook service
// (signature check, event queue with de-duplication, accepted/cancelled handling, GraphQL order hydration); none of its
// data, URLs, IDs or secrets are copied.
//
// Flow: ezCater POSTs a small signed event {id, entity_type:'order', entity_id:<order uuid>, key:'accepted'|'cancelled', occurred_at}
// to POST /webhooks/ezcater. We verify X-Ezcater-Signature = "<timestamp>.<hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`)>"
// with a constant-time compare, answer 202 at once, then fetch the order from ezCater's GraphQL API (read-only token) and
// keep ONLY the allowlisted fields (lib/allowlist.js ezTicket). ezCater dollars are shown tagged and are NEVER added to POS totals.
//   EZCATER_WEBHOOK_SECRET  the subscriber secret (environment only; never logged)
//   EZCATER_API_TOKEN       read-only Public API token used to hydrate an order (environment only)
//   EZCATER_GRAPHQL_URL     optional override for tests (default https://api.ezcater.com/graphql)
// CONFIRM AGAINST A LIVE ACCOUNT: header format, timestamp unit, event keys and the GraphQL field names below follow
// ezCater's Public API guide as used by the sister restaurant; they have not been exercised against Henri's account.
import crypto from 'node:crypto';
import { readJSON, writeJSON } from './util.js';
import { ezTicket } from './allowlist.js';

export const MAX_BODY = 64 * 1024;
const STATE = 'ezcater-webhook.json', MAX_EVENTS = 500, MAX_ATTEMPTS = 5;
const UUID = /^[0-9a-fA-F-]{30,40}$/;

// Constant-time HMAC check. Returns { ok, reason } and never echoes the secret or the computed value.
export function verifySignature(rawBody, header, secret, { nowMs = Date.now(), toleranceSec = 15 * 60 } = {}) {
  if (!secret) return { ok: false, reason: 'webhook secret not configured' };
  const h = String(header || '');
  const dot = h.indexOf('.');
  if (dot < 1 || dot === h.length - 1 || h.length > 300) return { ok: false, reason: 'missing or malformed signature' };
  const ts = h.slice(0, dot), given = h.slice(dot + 1);
  if (!/^[a-f0-9]{64}$/i.test(given)) return { ok: false, reason: 'missing or malformed signature' };
  const want = crypto.createHmac('sha256', secret).update(`${ts}.${Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)}`).digest();
  const ok = crypto.timingSafeEqual(want, Buffer.from(given.toLowerCase(), 'hex'));
  if (!ok) return { ok: false, reason: 'signature mismatch' };
  // Replay guard when the timestamp is numeric (seconds or milliseconds). Non-numeric stamps are accepted (CONFIRM format).
  if (/^\d{9,13}$/.test(ts)) {
    const ms = ts.length >= 13 ? Number(ts) : Number(ts) * 1000;
    if (Math.abs(nowMs - ms) > toleranceSec * 1000) return { ok: false, reason: 'stale signature timestamp' };
  }
  return { ok: true };
}

const money = (m) => (m && typeof m.subunits === 'number' ? Math.round(m.subunits) / 100 : null);
const lower = (v) => String(Array.isArray(v) ? v[0] || '' : v || '').toLowerCase();

// GraphQL: request ONLY what the allowlist keeps (no customer, caterer address, notes or special instructions).
export const orderQuery = (id) => `query orderByID { order(id: ${JSON.stringify(id)}) {
  orderNumber
  event { headcount timestamp catererHandoffFoodTime orderType }
  totals { customerTotalDue { subunits } salesTax { subunits } subTotal { subunits } tip { subunits } }
  catererCart { feesAndDiscounts(type: DELIVERY_FEE) { cost { subunits } } orderItems { name quantity totalInSubunits { subunits } customizations { name } } }
} }`;

export async function fetchOrder(orderId, { token = process.env.EZCATER_API_TOKEN, url = process.env.EZCATER_GRAPHQL_URL || 'https://api.ezcater.com/graphql', fetchFn = fetch } = {}) {
  if (!UUID.test(orderId || '')) throw new Error('invalid ezCater order id');
  if (!token) throw new Error('EZCATER_API_TOKEN is not set');
  const r = await fetchFn(url, { method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json', authorization: token, 'apollographql-client-name': 'Henris Command Center', 'apollographql-client-version': '1.0.0' },
    body: JSON.stringify({ query: orderQuery(orderId) }) }); // id validated as a UUID above, then JSON-quoted
  if (!r.ok) throw new Error(`ezCater HTTP ${r.status}`); // body not logged: it may contain order details
  const body = await r.json();
  if (body?.errors?.length) throw new Error('ezCater GraphQL error');
  if (!body?.data?.order) throw new Error('ezCater returned no order');
  return body.data.order;
}

// ezCater GraphQL order -> the reader/push shape that lib/allowlist.js ezTicket() understands (then ezTicket allowlists it).
export function toPushShape(order, status = 'accepted') {
  const ev = order?.event || {}, cart = order?.catererCart || {};
  const fees = (cart.feesAndDiscounts || []).map((f) => money(f?.cost)).filter((x) => x !== null);
  const type = lower(ev.orderType);
  return {
    order_number: order?.orderNumber, status, event_at: ev.timestamp || ev.catererHandoffFoodTime, headcount: ev.headcount,
    fulfillment: type.includes('pickup') || type.includes('takeout') ? 'pickup' : type.includes('deliver') ? 'delivery' : null,
    items: (cart.orderItems || []).map((i) => { const tot = money(i?.totalInSubunits), q = Number(i?.quantity) || null;
      return { name: i?.name, quantity: q, price: tot !== null && q ? Math.round((tot / q) * 100) / 100 : null, options: (i?.customizations || []).map((c) => c?.name).filter(Boolean) }; }),
    subtotal: money(order?.totals?.subTotal), fees: fees.length ? Math.round(fees.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    tax: money(order?.totals?.salesTax), tip: money(order?.totals?.tip), total: money(order?.totals?.customerTotalDue) };
}

const load = () => readJSON(STATE, { events: [], orders: {} });

// Queue one verified event. Duplicates (same event id) are acknowledged and ignored.
export function enqueue(event) {
  const st = load();
  const id = String(event?.id || crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex').slice(0, 32)).slice(0, 80);
  if (st.events.some((e) => e.id === id)) return { duplicate: true, id };
  st.events.push({ id, entity_type: lower(event?.entity_type), entity_id: String(event?.entity_id || '').slice(0, 40), key: lower(event?.key),
    occurred_at: typeof event?.occurred_at === 'string' ? event.occurred_at.slice(0, 40) : null, done: false, attempts: 0 });
  st.events = st.events.slice(-MAX_EVENTS);
  writeJSON(STATE, st);
  return { duplicate: false, id };
}

let busy = false;
// Process pending events: accepted -> hydrate + store the allowlisted ticket; cancelled -> mark cancelled. Retries a failed
// event up to 5 times (next call), then gives up and records the failure (the page shows "couldn't read").
export async function processQueue({ fetchOrderFn = fetchOrder, log = () => {} } = {}) {
  if (busy) return; busy = true;
  try {
    const st = load();
    for (const e of st.events.filter((x) => !x.done && x.attempts < MAX_ATTEMPTS)) {
      try {
        if (e.entity_type !== 'order' || !UUID.test(e.entity_id)) { e.done = true; continue; }
        const key = crypto.createHash('sha256').update(`ezorder:${e.entity_id}`).digest('hex').slice(0, 24);
        if (e.key === 'cancelled') {
          if (st.orders[key]) st.orders[key] = { ...st.orders[key], status: 'cancelled' };
        } else if (e.key === 'accepted' || e.key === 'submitted' || e.key === 'updated') {
          const t = ezTicket(toPushShape(await fetchOrderFn(e.entity_id), e.key === 'submitted' ? 'submitted' : 'accepted'));
          if (!t) throw new Error('order did not pass the allowlist (no number or time)');
          st.orders[key] = t;
        }
        e.done = true; e.error = null;
      } catch (err) { e.attempts++; e.error = String(err.message).slice(0, 120); log('ezcater webhook event failed:', e.error); }
    }
    st.failed = st.events.some((x) => !x.done && x.attempts >= MAX_ATTEMPTS);
    st.updated_at = new Date().toISOString();
    // keep orders up to 2 days in the past
    const cut = Date.now() - 2 * 864e5;
    for (const [k, o] of Object.entries(st.orders)) if (Date.parse(o.scheduled_at) < cut) delete st.orders[k];
    writeJSON(STATE, st);
  } finally { busy = false; }
}

export function webhookView() {
  const st = readJSON(STATE);
  if (!st) return null;
  return { orders: Object.values(st.orders || {}), updated_at: st.updated_at || null, failed: Boolean(st.failed) };
}
