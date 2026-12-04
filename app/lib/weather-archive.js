// Past hourly weather (Open-Meteo archive, free, no key). Two layers:
//   1. SHARED regional dataset in the repo: shared-data/weather/<name>/open-meteo-hourly.json (config weather_archive.shared,
//      e.g. "metro-atlanta"). Hours 6:00-20:59 every day, for ONE grid cell that stands in for several nearby stores.
//   2. PER-STORE pull: data/weather-archive.json, fetched with the store's own lat/lon. Used for days the shared set does
//      not cover (its tail up to yesterday) or for everything when the store has no shared set (e.g. Clayton).
// loadArchive() merges both (per-store wins on a day both have) and keeps only THIS store's open hours, so every store
// with different hours can share one file.
import fs from 'node:fs';
import path from 'node:path';
import { addDays, CONFIG, HISTORY_START, openHours, readJSON, ROOT, writeJSON } from './util.js';

const DEFAULT_FROM = HISTORY_START < '2024-07-01' ? HISTORY_START : '2024-07-01';
export const SHARED_HOURS = [6, 21]; // [first hour, end) kept in shared sets: wide enough for any store's opening hours
const UA = { 'User-Agent': 'henris-managers-dashboard/0.1' };
const omURL = (lat, lon, start, to) => `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${start}&end_date=${to}&hourly=temperature_2m,apparent_temperature,precipitation&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=America%2FNew_York`;
const r1 = (v) => (v === null ? null : Math.round(v * 10) / 10);

export function sharedDir(name = CONFIG.weather_archive?.shared) {
  if (!name) return null;
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('weather_archive.shared must be a folder name like "metro-atlanta"');
  return path.join(process.env.HENRIS_SHARED_DIR || path.resolve(ROOT, '..', 'shared-data'), 'weather', name);
}
export function readShared(name) {
  const dir = sharedDir(name); if (!dir) return null;
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'open-meteo-hourly.json'), 'utf8')); } catch { return null; }
}

// Shared + per-store, filtered to this store's open hours. -> { from, to, days: {d: {hours:[{h,t,a,p}]}}, sources: [...] }
export function loadArchive() {
  const shared = readShared(), local = readJSON('weather-archive.json');
  const raw = { ...(shared?.days || {}), ...(local?.days || {}) };
  const days = {};
  for (const [d, v] of Object.entries(raw)) {
    const oh = openHours(d); if (!oh) continue;
    const hours = v.hours.filter((x) => x.h >= oh[0] && x.h < oh[1]);
    if (hours.length) days[d] = { hours };
  }
  const keys = Object.keys(days).sort(); if (!keys.length) return null;
  return { from: keys[0], to: keys[keys.length - 1], days,
    sources: [shared && `shared:${CONFIG.weather_archive.shared} ${shared.from}..${shared.to} (grid ${shared.grid_lat},${shared.grid_lon})`, local && `per-store ${local.from}..${local.to}`].filter(Boolean) };
}

async function pull(lat, lon, start, to, keep, fetchFn) {
  const r = await fetchFn(omURL(lat, lon, start, to), { headers: UA, signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw new Error(`Open-Meteo archive ${r.status}`);
  const j = await r.json(), days = {};
  j.hourly.time.forEach((t, i) => {
    const d = t.slice(0, 10), h = Number(t.slice(11, 13)); if (!keep(d, h)) return;
    const temp = j.hourly.temperature_2m[i], pr = j.hourly.precipitation[i]; if (temp === null || pr === null) return;
    (days[d] ||= { hours: [] }).hours.push({ h, t: r1(temp), a: r1(j.hourly.apparent_temperature[i]), p: Math.round(pr * 1000) / 1000 });
  });
  return { j, days };
}

// Per-store pull into data/weather-archive.json. With a shared set it only fetches the days after the shared set ends.
export async function refreshArchive({ from, to, fetchFn = fetch } = {}) {
  const shared = readShared();
  from ||= shared ? addDays(shared.to, 1) : DEFAULT_FROM;
  if (from > to) return { unchanged: true, shared: true };
  const prev = readJSON('weather-archive.json');
  const start = prev && prev.to && prev.from === from && prev.to >= from ? addDays(prev.to, 1) : from;
  if (start > to) return { ...prev, unchanged: true };
  const keep = (d, h) => { const oh = openHours(d); return oh && h >= oh[0] && h < oh[1]; };
  const { j, days: got } = await pull(CONFIG.lat, CONFIG.lon, start, to, keep, fetchFn);
  const days = { ...(start > from && prev ? prev.days : {}), ...got };
  const out = { source: 'Open-Meteo archive API (reanalysis); https://open-meteo.com/en/docs/historical-weather-api', retrieved_at: new Date().toISOString(),
    grid_lat: j.latitude, grid_lon: j.longitude, requested: { lat: CONFIG.lat, lon: CONFIG.lon }, elevation_m: j.elevation, timezone: j.timezone, from, to,
    units: 'temp °F, precip inches per hour; hours kept = this store\'s open hours only', days };
  writeJSON('weather-archive.json', out); return out;
}

// Rebuild or extend a SHARED regional set (run by a maintainer, then commit the file). Keeps the set's own coordinates.
export async function refreshShared(name, { to, from, fetchFn = fetch } = {}) {
  const dir = sharedDir(name), file = path.join(dir, 'open-meteo-hourly.json'), prev = readShared(name);
  if (!prev) throw new Error(`no shared set at ${file}: create it by copying an existing one's header (requested lat/lon)`);
  const start = from || addDays(prev.to, 1); if (start > to) return { ...prev, unchanged: true };
  const { j, days } = await pull(prev.requested.lat, prev.requested.lon, start, to, (d, h) => h >= SHARED_HOURS[0] && h < SHARED_HOURS[1], fetchFn);
  const out = { ...prev, retrieved_at: new Date().toISOString(), grid_lat: j.latitude, grid_lon: j.longitude, elevation_m: j.elevation,
    from: from && from < prev.from ? from : prev.from, to, days: { ...prev.days, ...days } };
  out.days = Object.fromEntries(Object.entries(out.days).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(file, JSON.stringify(out)); return out;
}
