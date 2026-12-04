// Daily history store: one row per business day {quality, net_sales, orders, hourly}. quality is
//   'complete' (POS read OK), 'closed' (POS confirms zero sales: counts as $0), or 'missing' (unknown: shown as "—").
// Interface: get(day), put(day,row), all() -> {day: row}. This JSON-file version is the prototype; a Cloudflare D1/KV or
// SQLite version only has to implement the same three methods.
import { readJSON, writeJSON } from './util.js';

export class JsonHistoryStore {
  constructor(file = 'history.json') { this.file = file; this.data = readJSON(file, { days: {} }); }
  get(day) { return this.data.days[day] || null; }
  put(day, row) { this.data.days[day] = row; }
  all() { return this.data.days; }
  save() { this.data.updated_at = new Date().toISOString(); writeJSON(this.file, this.data); }
  reload() { this.data = readJSON(this.file, { days: {} }); }
}
