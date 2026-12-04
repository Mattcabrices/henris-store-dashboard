// Open-Meteo archive (free, no key) -> data/weather-archive.json (open hours only). Shared by the job and the server.
import { addDays, CONFIG, HISTORY_START, openHours, readJSON, writeJSON } from './util.js';

export async function refreshArchive({ from = HISTORY_START < '2024-07-01' ? HISTORY_START : '2024-07-01', to, fetchFn = fetch } = {}) {
  const prev = readJSON('weather-archive.json');
  const start = prev && prev.to && prev.from === from && prev.to >= from ? addDays(prev.to, 1) : from;
  if (start > to) return { ...prev, unchanged: true };
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${CONFIG.lat}&longitude=${CONFIG.lon}&start_date=${start}&end_date=${to}&hourly=temperature_2m,apparent_temperature,precipitation&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=America%2FNew_York`;
  const r = await fetchFn(url, { headers: { 'User-Agent': 'henris-managers-dashboard/0.1' }, signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw new Error(`Open-Meteo archive ${r.status}`);
  const j = await r.json(), days = { ...(start > from && prev ? prev.days : {}) };
  j.hourly.time.forEach((t, i) => {
    const d = t.slice(0, 10), h = Number(t.slice(11, 13)), oh = openHours(d);
    if (!oh || h < oh[0] || h >= oh[1]) return;
    const temp = j.hourly.temperature_2m[i], pr = j.hourly.precipitation[i]; if (temp === null || pr === null) return;
    const a = j.hourly.apparent_temperature[i];
    (days[d] ||= { hours: [] }).hours.push({ h, t: Math.round(temp * 10) / 10, a: a === null ? null : Math.round(a * 10) / 10, p: Math.round(pr * 1000) / 1000 });
  });
  const out = { source: 'Open-Meteo archive API (reanalysis); https://open-meteo.com/en/docs/historical-weather-api', retrieved_at: new Date().toISOString(),
    grid_lat: j.latitude, grid_lon: j.longitude, requested: { lat: CONFIG.lat, lon: CONFIG.lon }, elevation_m: j.elevation, timezone: j.timezone, from, to,
    units: 'temp °F, precip inches per hour; hours kept = open hours only', days };
  writeJSON('weather-archive.json', out); return out;
}
