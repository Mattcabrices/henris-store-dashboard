// Events source: a CSV with columns date,time,title,notes. Prototype reads data/events.csv (FAKE). For go-live set
// EVENTS_CSV_URL to the Google Sheet's "publish to web as CSV" link (or swap in a Sheets-API reader with the same output).
// Cell text is plain text (rendered with textContent), trimmed and scrubbed.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, addDays } from './util.js';
import { scrub } from './allowlist.js';

function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
let cache = { at: 0, rows: null };
async function load() {
  if (process.env.EVENTS_CSV_URL) {
    if (Date.now() - cache.at < 15 * 60e3 && cache.rows) return cache.rows;
    const r = await fetch(process.env.EVENTS_CSV_URL, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`events ${r.status}`);
    cache = { at: Date.now(), rows: parseCSV(await r.text()) }; return cache.rows;
  }
  return parseCSV(fs.readFileSync(path.join(DATA_DIR, 'events.csv'), 'utf8'));
}
export async function eventsView(today, days = 45) {
  try {
    const [head, ...rows] = await load();
    const idx = Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), i]));
    const end = addDays(today, days);
    const list = rows.map((r) => ({ date: (r[idx.date] || '').trim(), time: scrub(r[idx.time], 20).trim(), title: scrub(r[idx.title], 80).trim(), notes: scrub(r[idx.notes], 140).trim() }))
      .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.title && e.date >= today && e.date <= end).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 60);
    return { ok: true, source: process.env.EVENTS_CSV_URL ? 'sheet' : 'FAKE sample file', events: list };
  } catch (e) { return { ok: false, events: [], error: 'Could not read the events sheet' }; }
}
