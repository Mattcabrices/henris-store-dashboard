// *** FAKE DATA GENERATOR — NOT REAL HENRI'S SALES. ***
// Produces deterministic, Toast-shaped orders for a bakery/deli open 7 AM – 5 PM, Mon–Sat (Henri's Buckhead's published
// hours). Includes deliberate test cases: closed holidays, one missing day (a simulated POS outage on 2026-10-14),
// voided orders, and customer PII (names, phones, emails, addresses, notes, card digits) that the allowlist must strip.
import crypto from 'node:crypto';
import { addDays, businessDay, etDate, etParts, openHours, weekday } from '../../lib/util.js';
import { PosUnavailable } from './interface.js';

export const FAKE_CLOSED = new Set(['2025-07-04', '2025-11-27', '2025-12-25', '2025-12-26', '2026-01-01', '2026-05-25', '2026-07-04',
  '2026-09-07', '2026-11-26', '2026-12-25', '2026-12-26', '2027-01-01']);
export const FAKE_MISSING = new Set(['2026-10-14']);
const START = '2025-07-01';

function rng(seed) { // mulberry32 seeded from a string
  let a = crypto.createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

const MENU = [ // [name, price, weight, modifiers]
  ['Drip Coffee', 2.95, 14, [['Oat milk', 0.75]]], ['Latte', 4.95, 8, [['Extra shot', 0.95], ['Vanilla', 0.6]]],
  ['Butter Croissant', 3.75, 10, []], ['Cheese Danish', 3.95, 6, []], ['Chocolate Chip Cookie', 2.5, 9, []],
  ['Turkey & Swiss', 11.95, 9, [['Add bacon', 1.5], ['On croissant', 1.0]]], ['Club Sandwich', 12.95, 7, [['No tomato', 0]]],
  ['Muffuletta Half', 10.95, 5, []], ['Chicken Salad Croissant', 10.5, 6, []], ['Soup of the Day', 6.5, 4, []],
  ['Petit Fours (6)', 14.0, 3, []], ['Cheese Straws', 8.95, 3, []], ['Classic Cake 8"', 42.0, 1.2, [['Inscription', 0]]],
  ['Chips', 1.95, 6, []], ['Bottled Drink', 2.5, 7, []],
];
const W = MENU.reduce((a, m) => a + m[2], 0);
const pick = (r) => { let x = r() * W; for (const m of MENU) { x -= m[2]; if (x <= 0) return m; } return MENU[0]; };
const WEEKDAY_BASE = [0, 4300, 4500, 4650, 4800, 5450, 6300];
const SEASON = [0.86, 0.96, 0.95, 1.0, 1.08, 0.95, 0.9, 0.92, 0.97, 1.0, 1.05, 1.18];
const SHAPE = [0, 0, 0, 0, 0, 0, 0, 0.08, 0.1, 0.08, 0.08, 0.15, 0.18, 0.13, 0.08, 0.07, 0.05, 0];
const SAT_SHAPE = [0, 0, 0, 0, 0, 0, 0, 0.08, 0.13, 0.13, 0.11, 0.14, 0.15, 0.1, 0.07, 0.05, 0.04, 0];
const FIRST = ['Avery', 'Jordan', 'Morgan', 'Casey', 'Riley', 'Taylor', 'Quinn', 'Harper'];
const LAST = ['Testerson', 'Example', 'Sample', 'Placeholder', 'Fakename'];
const TAX = 0.089;

function fakeCustomer(r) { // PII-shaped test values. All fake; 555 numbers and example.com addresses.
  const f = FIRST[Math.floor(r() * FIRST.length)], l = LAST[Math.floor(r() * LAST.length)];
  return { firstName: f, lastName: l, phone: `(404) 555-${String(1000 + Math.floor(r() * 8999))}`, email: `${f.toLowerCase()}.${l.toLowerCase()}@example.com` };
}

function makeOrder(r, day, opened, n, extra = {}) {
  const lines = []; const k = 1 + Math.floor(r() * r() * 4);
  for (let i = 0; i < k; i++) {
    const m = pick(r), qty = r() < 0.12 ? 2 : 1;
    const mods = m[3].filter(() => r() < 0.25).map(([name, price]) => ({ guid: crypto.randomUUID(), displayName: name, price, quantity: 1 }));
    const price = (m[1] + mods.reduce((a, x) => a + x.price, 0)) * qty;
    lines.push({ guid: crypto.randomUUID(), displayName: m[0], quantity: qty, price: Math.round(price * 100) / 100, modifiers: mods,
      ...(r() < 0.05 ? { specialRequest: 'Call me at 404-555-0147 when ready' } : {}) });
  }
  const amount = Math.round(lines.reduce((a, l) => a + l.price, 0) * 100) / 100, tax = Math.round(amount * TAX * 100) / 100;
  const cust = fakeCustomer(r);
  return {
    guid: `fake-${day}-${n}`, entityType: 'Order', displayNumber: String(100 + n), businessDate: Number(day.replaceAll('-', '')),
    openedDate: opened.toISOString(), createdDate: opened.toISOString(), approvalStatus: 'APPROVED', source: r() < 0.2 ? 'Online' : 'In Store',
    voided: false, deleted: false, createdInTestMode: false,
    diningOption: { name: r() < 0.6 ? 'To Go' : 'Dine In' },
    customer: cust, // PII (Toast puts guests on checks; duplicated here to test stripping at the order level too)
    checks: [{ guid: crypto.randomUUID(), amount, taxAmount: tax, totalAmount: Math.round((amount + tax) * 100) / 100, tipAmount: 0,
      customer: cust, selections: lines, payments: [{ type: 'CREDIT', cardType: 'VISA', last4Digits: '4242', amount: amount + tax }] }],
    ...extra,
  };
}

function dayOrders(day) {
  const hours = openHours(day);
  if (!hours || FAKE_CLOSED.has(day) || day < START) return [];
  const r = rng(`sales:${day}`), wd = weekday(day), m = Number(day.slice(5, 7)) - 1;
  const years = (Date.parse(day) - Date.parse(START)) / (365 * 864e5);
  let target = WEEKDAY_BASE[wd] * SEASON[m] * (1 + 0.04 * years) * (1 + 0.1 * gauss(r));
  if (day.endsWith('-12-24') || day.endsWith('-12-23')) target *= 1.6;
  const shape = (wd === 6 ? SAT_SHAPE : SHAPE).map((v, h) => (h >= hours[0] && h < hours[1] ? v : 0));
  const total = shape.reduce((a, b) => a + b, 0), out = []; let n = 0;
  for (let h = hours[0]; h < hours[1]; h++) {
    let goal = target * shape[h] / total, got = 0;
    while (got < goal) {
      const o = makeOrder(r, day, etDate(day, h, Math.floor(r() * 60)), n++);
      if (r() < 0.01) o.voided = true; else got += o.checks[0].amount;
      out.push(o);
    }
  }
  return out;
}

// Future orders (cake pickups, catering trays) for one scheduled day. One is placed today (must not show as booked),
// one needs approval, one is voided. All carry PII that must be stripped.
function scheduledFor(day, today) {
  if (!openHours(day) || FAKE_CLOSED.has(day)) return [];
  const r = rng(`sched:${day}`), n = 1 + Math.floor(r() * 4), out = [];
  for (let i = 0; i < n; i++) {
    const created = new Date(etDate(addDays(day, -1 - Math.floor(r() * 6)), 9 + Math.floor(r() * 7)).getTime());
    const promised = etDate(day, 8 + Math.floor(r() * 7), [0, 15, 30, 45][Math.floor(r() * 4)]);
    const o = makeOrder(r, day, created, 900 + i, {
      approvalStatus: i === 2 ? 'NEEDS_APPROVAL' : 'FUTURE', promisedDate: promised.toISOString(), source: 'Online',
      deliveryInfo: { address1: '123 Test Lane NE', city: 'Atlanta', state: 'GA', zipCode: '30305', notes: 'Gate code 4455, leave with Sam' },
      notes: 'Allergy: nuts. Card ending 4242. Email avery.testerson@example.com',
    });
    o.guid = `fake-sched-${day}-${i}`; o.displayNumber = String(5000 + Number(day.slice(8)) * 10 + i);
    o.checks[0].selections.push({ guid: crypto.randomUUID(), displayName: 'Sandwich Tray (serves 10)', quantity: 1, price: 89, modifiers: [{ displayName: 'Assorted breads', price: 0, quantity: 1 }] });
    o.checks[0].amount = Math.round((o.checks[0].amount + 89) * 100) / 100; o.checks[0].taxAmount = Math.round(o.checks[0].amount * TAX * 100) / 100;
    o.checks[0].totalAmount = Math.round((o.checks[0].amount + o.checks[0].taxAmount) * 100) / 100;
    out.push(o);
  }
  if (day === today) { // placed today: a same-day online order that must NOT count as booked ahead
    const o = makeOrder(r, day, etDate(day, 7, 5), 990, { approvalStatus: 'FUTURE', promisedDate: etDate(day, 12, 30).toISOString(), source: 'Online' });
    o.guid = `fake-sched-${day}-sameday`; o.displayNumber = '5999'; out.push(o);
  }
  if (r() < 0.5) { const o = makeOrder(r, day, etDate(addDays(day, -2), 10), 995, { approvalStatus: 'FUTURE', promisedDate: etDate(day, 11).toISOString(), voided: true }); o.guid = `fake-sched-${day}-void`; out.push(o); }
  return out;
}

export class FakeToastReader {
  name = 'FAKE generator (Toast-shaped)';
  constructor(nowFn) { this.nowFn = nowFn; }
  async ordersForBusinessDate(day, { asOf } = {}) {
    if (FAKE_MISSING.has(day)) throw new PosUnavailable(`simulated POS outage for ${day}`);
    const cut = asOf ? asOf.getTime() : Infinity;
    return dayOrders(day).filter((o) => Date.parse(o.openedDate) <= cut).map((o) => ({ ...o, _hourLocal: etParts(new Date(o.openedDate)).hour }));
  }
  async scheduledOrders(from, to) {
    const today = businessDay(this.nowFn()), out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(...scheduledFor(d, today));
    return out;
  }
  async isClosed(day) { return !FAKE_MISSING.has(day) && (FAKE_CLOSED.has(day) || !openHours(day)); }
}
