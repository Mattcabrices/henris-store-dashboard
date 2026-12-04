// Weather from NWS api.weather.gov (free, no key; needs a descriptive User-Agent; generic, no personal email).
// Saved to data/weather.json so the page never waits on NWS. Shown every day; it does NOT change the forecast until
// Henri's own history shows a measured effect (jobs/weather-effect.mjs writes data/weather-effect.json).
import { CONFIG, etParts, openHours, readJSON, writeJSON, addDays } from './util.js';
import { classifyForecastHours, flagList, LABEL } from './weather-effect.js';

const UA = 'henris-managers-dashboard/0.1 (prototype; contact via site owner)';

export async function refreshWeather(fetchFn = fetch) {
  const h = { 'User-Agent': UA, Accept: 'application/geo+json' };
  const p = await fetchFn(`https://api.weather.gov/points/${CONFIG.lat.toFixed(4)},${CONFIG.lon.toFixed(4)}`, { headers: h, signal: AbortSignal.timeout(15000) });
  if (!p.ok) throw new Error(`NWS points ${p.status}`);
  const url = (await p.json())?.properties?.forecastHourly;
  if (typeof url !== 'string' || !url.startsWith('https://api.weather.gov/')) throw new Error('NWS: no hourly URL');
  const f = await fetchFn(url, { headers: h, signal: AbortSignal.timeout(15000) });
  if (!f.ok) throw new Error(`NWS hourly ${f.status}`);
  const j = await f.json();
  const periods = (j?.properties?.periods || []).slice(0, 168).map((x) => ({ start: x.startTime,
    temp_f: x.temperatureUnit === 'C' ? Math.round(x.temperature * 9 / 5 + 32) : Math.round(x.temperature),
    rain_pct: Number.isFinite(x?.probabilityOfPrecipitation?.value) ? x.probabilityOfPrecipitation.value : null }))
    .filter((x) => Number.isFinite(x.temp_f) && !Number.isNaN(Date.parse(x.start)));
  // Keep earlier-issued hours the new snapshot no longer lists (so this morning's whole day stays on the page all day).
  const prev = readJSON('weather.json'), first = periods.length ? Date.parse(periods[0].start) : Infinity, keepFrom = Date.now() - 36 * 3600e3;
  const kept = (prev?.periods || []).filter((x) => Date.parse(x.start) < first && Date.parse(x.start) >= keepFrom);
  const snap = { retrieved_at: new Date().toISOString(), issued_at: j?.properties?.updateTime || null, periods: [...kept, ...periods] };
  writeJSON('weather.json', snap);
  return snap;
}

function summarizeDay(snap, day) {
  const hrs = openHours(day); if (!hrs) return null;
  const hours = snap.periods.map((p) => ({ ...etParts(new Date(p.start)), temp_f: p.temp_f, rain_pct: p.rain_pct }))
    .filter((p) => p.date === day && p.hour >= hrs[0] && p.hour < hrs[1]).map(({ hour, temp_f, rain_pct }) => ({ hour, temp_f, rain_pct }));
  if (hours.length < 3) return null;
  const rain = hours.filter((h) => h.rain_pct !== null), peak = rain.length ? rain.reduce((a, b) => (b.rain_pct > a.rain_pct ? b : a)) : null;
  return { date: day, open: hrs, hours_covered: hours.length, high_f: Math.max(...hours.map((h) => h.temp_f)), low_f: Math.min(...hours.map((h) => h.temp_f)),
    max_rain_pct: peak ? peak.rain_pct : null, rain_peak_hour: peak && peak.rain_pct > 0 ? peak.hour : null, hours };
}

export function weatherView(today) {
  const snap = readJSON('weather.json');
  const effects = readJSON('weather-effect.json');
  const fake = (process.env.POS_SOURCE || 'fake') === 'fake';
  // Effects measured on test data are never used with a real POS (and vice versa).
  const usable = effects && effects.pos_source === (fake ? 'fake' : 'toast') ? effects : null;
  const t = snap ? summarizeDay(snap, today) : null;
  let next = null;
  if (snap && !t) for (let i = 1; i <= 7 && !next; i++) next = summarizeDay(snap, addDays(today, i));
  const flags = t ? classifyForecastHours(t.hours.map((h) => ({ hour: h.hour, temp_f: h.temp_f, rain_pct: h.rain_pct }))) : null;
  return { available: Boolean(snap), retrieved_at: snap?.retrieved_at || null, today: t, next_open: next,
    flags: flags ? { ...flags, list: flagList(flags), labels: flagList(flags).map((k) => LABEL[k]) } : null,
    effects: usable, effects_status: usable ? usable.status : 'not_measured', effects_test_data: fake && Boolean(usable),
    effects_summary: usable ? usable.summary : 'weather effect not yet measured' };
}
export function effectsForForecast() {
  const e = readJSON('weather-effect.json'), fake = (process.env.POS_SOURCE || 'fake') === 'fake';
  return e && e.pos_source === (fake ? 'fake' : 'toast') ? e : null;
}
