// *** FAKE ezCater orders *** Pushes sample orders the same way tools/ezcater-reader.mjs will, including PII that the
// server must drop. Usage: node tools/fake-ezcater-push.mjs [ok|signed_out]   (server must be running)
import fs from 'node:fs';
import path from 'node:path';
import { addDays, businessDay, DATA_DIR, etDate, now } from '../lib/util.js';

const mode = process.argv[2] || 'ok', t = businessDay(now()), port = process.env.PORT || 3120;
const pii = { customer_name: 'Jordan Testerson', company: 'Example Corp LLC', phone: '(404) 555-0123', email: 'jordan@example.com',
  address: '1 Peachtree Test St NE, Atlanta, GA 30309', delivery_instructions: 'Gate code 9911; call 404-555-0188', notes: 'Bill to card ending 1111' };
const orders = [
  { order_number: 'EZ-7K2M9Q', status: 'accepted', event_at: etDate(t, 11, 30).toISOString(), headcount: 25, fulfillment: 'delivery',
    items: [{ name: 'Boxed Lunch: Turkey & Swiss', quantity: 15, price: 13.5, options: ['Chips', 'Cookie'] }, { name: 'Boxed Lunch: Veggie', quantity: 10, price: 12.5, options: ['Fruit cup'] }],
    subtotal: 327.5, fees: 25, tax: 29.15, tip: 30, total: 411.65, ...pii },
  { order_number: 'EZ-8P4R1T', status: 'submitted', event_at: etDate(addDays(t, 2), 8, 0).toISOString(), headcount: 40, fulfillment: 'pickup',
    items: [{ name: 'Pastry Platter (large)', quantity: 2, price: 79, options: ['Call jordan@example.com'] }, { name: 'Coffee Box (96 oz)', quantity: 4, price: 32, options: [] }],
    subtotal: 286, fees: 0, tax: 25.45, tip: 0, total: 311.45, ...pii },
  { order_number: 'EZ-2C6V0B', status: 'cancelled', event_at: etDate(addDays(t, 3), 12, 0).toISOString(), headcount: 12, fulfillment: 'delivery',
    items: [{ name: 'Sandwich Tray', quantity: 1, price: 95, options: [] }], subtotal: 95, fees: 15, tax: 9.79, tip: 10, total: 129.79, ...pii },
];
const body = mode === 'ok' ? { schema: 'henris.ezcater.v1', status: 'ok', read_at: new Date().toISOString(), orders } : { schema: 'henris.ezcater.v1', status: mode, read_at: new Date().toISOString() };
const key = fs.readFileSync(path.join(DATA_DIR, 'ezcater-ingest.key'), 'utf8').trim();
const r = await fetch(`http://127.0.0.1:${port}/ingest/ezcater`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
console.log(r.status, await r.text());
