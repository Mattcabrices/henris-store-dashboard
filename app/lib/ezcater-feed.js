// ezCater feed store. Two ways in:
//   1. PREFERRED once the store has ezCater API access: signed webhooks (lib/ezcater-webhook.js, POST /webhooks/ezcater).
//   2. FALLBACK: a small script (tools/ezcater-reader.mjs) on the machine with the signed-in ezCater browser profile
//      POSTs parsed orders to /ingest/ezcater.
// ezView() merges both (webhook wins for the same order number). ezCater dollars are never added to POS totals. This server never logs in to ezCater. Interface: ingest(body) / view().
// The push is authenticated with a bearer key; only its SHA-256 is stored (data/ezcater-ingest.sha256 or env).
import crypto from 'node:crypto';
import { readJSON, writeJSON } from './util.js';
import { ezTicket } from './allowlist.js';
import { webhookView } from './ezcater-webhook.js';

const STATUSES = ['ok', 'signed_out', 'captcha', 'parse_error', 'unreachable'];
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export function keyMatches(header, storedHash) {
  const m = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(String(header || ''));
  if (!m || !/^[a-f0-9]{64}$/.test(String(storedHash || ''))) return false;
  return crypto.timingSafeEqual(Buffer.from(sha256(m[1]), 'hex'), Buffer.from(storedHash, 'hex'));
}

export function ingest(body) {
  if (!body || typeof body !== 'object' || body.schema !== 'henris.ezcater.v1' || !STATUSES.includes(body.status)) return { ok: false, error: 'schema' };
  const cur = readJSON('ezcater.json', { orders: [], last_good_at: null });
  const at = new Date().toISOString();
  if (body.status !== 'ok') { // keep the last good orders; record the failure for the page
    writeJSON('ezcater.json', { ...cur, status: body.status, failed_at: at });
    return { ok: true, stored: false, status: body.status };
  }
  if (!Array.isArray(body.orders) || body.orders.length > 200) return { ok: false, error: 'orders' };
  const orders = body.orders.map(ezTicket).filter(Boolean);
  const hash = sha256(JSON.stringify(orders));
  writeJSON('ezcater.json', { status: 'ok', last_good_at: at, failed_at: null, hash, orders });
  return { ok: true, stored: hash !== cur.hash, count: orders.length };
}

export function ezView() {
  const cur = readJSON('ezcater.json'), wh = webhookView();
  if (!cur && !wh) return { connected: false, orders: [] };
  const byNumber = new Map();
  for (const o of cur?.orders || []) byNumber.set(o.number, o);
  for (const o of wh?.orders || []) byNumber.set(o.number, o); // webhook copy wins
  const orders = [...byNumber.values()];
  if (!cur) return { connected: true, via: 'webhook', status: wh.failed ? 'webhook_error' : 'ok', last_good_at: wh.updated_at, failed_at: wh.failed ? wh.updated_at : null, orders };
  const status = wh && !wh.failed ? 'ok' : cur.status;
  return { connected: true, via: wh ? 'webhook+reader' : 'reader', status, last_good_at: wh && !wh.failed ? wh.updated_at : cur.last_good_at, failed_at: cur.failed_at, orders };
}
