// ezCater feed store. A small script (tools/ezcater-reader.mjs) on the machine with the signed-in ezCater browser
// profile POSTs parsed orders here. This server never logs in to ezCater. Interface: ingest(body) / view().
// The push is authenticated with a bearer key; only its SHA-256 is stored (data/ezcater-ingest.sha256 or env).
import crypto from 'node:crypto';
import { readJSON, writeJSON } from './util.js';
import { ezTicket } from './allowlist.js';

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
  const cur = readJSON('ezcater.json');
  if (!cur) return { connected: false, orders: [] };
  return { connected: true, status: cur.status, last_good_at: cur.last_good_at, failed_at: cur.failed_at, orders: cur.orders || [] };
}
