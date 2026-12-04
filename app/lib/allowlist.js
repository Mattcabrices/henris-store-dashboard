// Strict field allowlists. Orders are REBUILT from approved fields; nothing else is copied. Free text that survives
// (item and modifier names) is still scrubbed of phone/email patterns. Never: customer name, phone, email, address,
// notes, delivery instructions, payment details or raw IDs.
import crypto from 'node:crypto';
import { businessDay } from './util.js';

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const PHONE = /(?<!\d)(?:\+?1[\s.\-]*)?\(?\d{3}\)?[\s.\-]*\d{3}[\s.\-]*\d{4}(?!\d)/g;
export const scrub = (v, n = 80) => String(v ?? '').replace(EMAIL, '[removed]').replace(PHONE, '[removed]').slice(0, n);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const iso = (v) => { const d = new Date(v); return v && Number.isFinite(d.getTime()) ? d.toISOString() : null; };
const opaque = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 16); // not reversible to the POS id
const sumOf = (rows, k) => { const v = rows.map((r) => num(r[k])); return v.length && v.every((x) => x !== null) ? Math.round(v.reduce((a, b) => a + b, 0) * 100) / 100 : null; };

// One Toast order -> ticket. Fields: number, time, status, items (name, qty, price, modifiers), subtotal, tax, total.
export function toastTicket(o) {
  const checks = (o.checks || []).filter((c) => c && !c.voided && !c.deleted);
  const items = [];
  for (const c of checks) for (const s of (c.selections || []).slice(0, 100)) {
    if (!s || s.voided || s.deleted) continue;
    items.push({ name: scrub(s.displayName) || 'Item', quantity: num(s.quantity), price: num(s.price),
      modifiers: (s.modifiers || []).slice(0, 20).filter((m) => m && !m.voided).map((m) => ({ name: scrub(m.displayName) || 'Modifier', price: num(m.price) })) });
  }
  const qty = items.map((i) => i.quantity);
  const number = /^\d{1,9}$/.test(String(o.displayNumber || '')) ? String(o.displayNumber) : null;
  return { id: opaque(o.guid), source: 'pos', number, scheduled_at: iso(o.promisedDate), status: ['FUTURE', 'APPROVED', 'NEEDS_APPROVAL'].includes(o.approvalStatus) ? o.approvalStatus : 'OTHER',
    item_count: qty.every((q) => q !== null) ? qty.reduce((a, b) => a + b, 0) : null, items,
    subtotal: sumOf(checks, 'amount'), tax: sumOf(checks, 'taxAmount'), total: sumOf(checks, 'totalAmount') };
}

// Booked orders for [from..to] (business days). Today's list keeps only orders placed BEFORE today.
export function projectBookings(raw, today, from, to) {
  const days = {};
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10)) days[d] = { date: d, orders: [], booked: 0, value: 0, pending: 0, issues: 0 };
  for (const o of raw) {
    if (!o || typeof o !== 'object' || o.voided || o.deleted || o.createdInTestMode || !o.promisedDate) continue;
    if (!['FUTURE', 'APPROVED', 'NEEDS_APPROVAL'].includes(o.approvalStatus)) continue;
    const day = businessDay(new Date(o.promisedDate)); const row = days[day]; if (!row) continue;
    const placed = businessDay(new Date(o.createdDate || o.openedDate));
    if (day === today && !(placed < today)) continue; // walk-ins / same-day orders are not "booked ahead"
    let t; try { t = toastTicket(o); } catch { row.issues++; continue; }
    row.orders.push(t);
    if (t.status === 'NEEDS_APPROVAL') row.pending++; else { row.booked++; if (t.total === null) row.issues++; else row.value += t.total; }
  }
  for (const r of Object.values(days)) { r.orders.sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at))); r.value = r.issues ? null : Math.round(r.value * 100) / 100; }
  return Object.values(days);
}

// ezCater fields kept (handoff 4.3). Everything else in the pushed record is dropped here.
const EZ_STATUS = ['submitted', 'accepted', 'cancelled', 'rejected'];
export function ezTicket(o) {
  if (!o || typeof o !== 'object') return null;
  const number = /^[A-Z0-9-]{3,20}$/i.test(String(o.order_number || '')) ? String(o.order_number) : null;
  const at = iso(o.event_at || o.ready_at);
  if (!number || !at) return null;
  return { id: opaque(`ez:${number}`), source: 'ezcater', number, status: EZ_STATUS.includes(o.status) ? o.status : 'submitted', scheduled_at: at,
    headcount: Number.isInteger(o.headcount) && o.headcount > 0 && o.headcount < 5000 ? o.headcount : null,
    fulfillment: ['delivery', 'pickup'].includes(o.fulfillment) ? o.fulfillment : null,
    items: (Array.isArray(o.items) ? o.items : []).slice(0, 60).filter((i) => i && typeof i === 'object').map((i) => ({ name: scrub(i.name) || 'Item', quantity: num(i.quantity),
      price: num(i.price), modifiers: (Array.isArray(i.options) ? i.options : []).slice(0, 20).map((m) => ({ name: scrub(typeof m === 'string' ? m : m?.name) || 'Option', price: null })) })),
    subtotal: num(o.subtotal), fees: num(o.fees), tax: num(o.tax), tip: num(o.tip), total: num(o.total) };
}
