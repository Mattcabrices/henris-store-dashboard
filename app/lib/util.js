// Small date/number helpers. All business dates are plain 'YYYY-MM-DD' strings in the STORE's time zone (config "timezone").
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
// Store selection: STORE_CONFIG = a name in config/ (e.g. "henris" or "midtown") or a path to a JSON file.
// Default: config/henris.json (the Buckhead example). Every store-specific value (name, location, address, coordinates,
// hours, time zone, weather set) comes from this one file; nothing store-specific is hard-coded anywhere else.
export function configPath(v = process.env.STORE_CONFIG) {
  if (!v) return path.join(ROOT, 'config', 'henris.json');
  if (/[\\/]/.test(v) || v.endsWith('.json')) return path.resolve(v);
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/i.test(v)) throw new Error(`STORE_CONFIG "${v}" is not a config name or a .json path`);
  return path.join(ROOT, 'config', `${v}.json`);
}
export const CONFIG_FILE = configPath();
export const CONFIG = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
export const TZ = CONFIG.timezone;
// History window: Toast is asked from TOAST_START; the monthly bars and analyses start at HISTORY_START (earlier = Clover imports).
export const TOAST_START = CONFIG.history?.toast_start || CONFIG.pos_history_start;
export const HISTORY_START = CONFIG.history?.earliest_day || CONFIG.pos_history_start;
export const DATA_DIR = process.env.HENRIS_DATA_DIR || path.join(ROOT, 'data');

// "Now" can be pinned for demos/tests (HENRIS_NOW=2026-12-04T11:20:00-05:00). Never set in production.
export const now = () => (process.env.HENRIS_NOW ? new Date(process.env.HENRIS_NOW) : new Date());

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function etParts(d) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute) };
}
// Business day: the ET date of (time - cutoff hours). A 2 AM sale belongs to the previous day.
export function businessDay(d, cutoff = CONFIG.business_day_cutoff_hour) {
  return etParts(new Date(d.getTime() - cutoff * 3600e3)).date;
}
export const addDays = (s, n) => { const x = new Date(`${s}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const weekday = (s) => new Date(`${s}T12:00:00Z`).getUTCDay();
export const daysInMonth = (s) => new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)), 0)).getUTCDate();
export const monthStart = (s) => `${s.slice(0, 7)}-01`;
export function median(a) { const v = [...a].sort((x, y) => x - y), n = v.length; if (!n) return null; return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; }
export const round2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);

// Local wall-clock time in the store's time zone -> Date (handles daylight saving by probing the UTC offset).
// (Named etDate/etParts for history: the first stores are all US Eastern. The zone comes from config.timezone.)
export function etDate(dateStr, hour, minute = 0) {
  const guess = new Date(`${dateStr}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  const offs = [5, 4, 6, 7, 8, 9, 10, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6, -7, -8, -9, -10, -11, -12, 11, 12];
  for (const off of offs) { const d = new Date(guess.getTime() + off * 3600e3); const p = etParts(d); if (p.date === dateStr && p.hour === hour && p.minute === minute) return d; }
  return new Date(guess.getTime() + 5 * 3600e3);
}

// Open hours for a business date: [open, close] or null when closed (special hours win).
export function openHours(dateStr) {
  if (Object.hasOwn(CONFIG.special_hours, dateStr)) return CONFIG.special_hours[dateStr];
  return CONFIG.hours[String(weekday(dateStr))];
}

export function readJSON(file, fallback = null) { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); } catch { return fallback; } }
export function writeJSON(file, obj) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const f = path.join(DATA_DIR, file), tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, f); // atomic replace: readers never see half a file
}
