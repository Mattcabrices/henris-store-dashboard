# Shared weather: metro Atlanta (all metro Henri's stores, not Buckhead-only)

Real **public** past weather, one file shared by every metro-Atlanta Henri's store's weather-vs-sales analysis. It contains no sales or customer data.

| | |
| --- | --- |
| File | `open-meteo-hourly.json` |
| Source | Open-Meteo Historical Weather API, `archive-api.open-meteo.com/v1/archive` (ERA5 / ERA5-Land reanalysis). Data licence CC BY 4.0, attribution: Open-Meteo.com. |
| Requested point | 33.842666, -84.381105 (Henri's Buckhead, used as the metro reference point) |
| Grid cell returned | **33.848858, -84.39603**, elevation 301 m |
| Date range | **2024-07-01 → 2026-12-03** (886 days), retrieved 2026-12-04 |
| Hours kept | **06:00–20:59 local (America/New_York), every day including Sundays and holidays.** Each store keeps only its own open hours when it loads the file (`lib/weather-archive.js` `loadArchive()`), so stores with different hours (Brookhaven closes at 6 PM) share it safely. |
| Fields per hour | `h` hour, `t` temperature °F, `a` apparent temperature °F, `p` precipitation (inches in that hour) |

## Stores it applies to
Locations from the schema.org data on https://www.henrisbakery.com/ (read 2026-12-04). Distance = to the grid cell above.

| Store | Address | Distance | Uses this set |
| --- | --- | --- | --- |
| Buckhead (Andrews Dr) | 56 East Andrews Dr NW, Atlanta 30305 | 1.5 km | yes |
| Upper Westside (Coronet Way) | 2310 Coronet Way NW, Atlanta 30318 | 5.9 km | yes |
| Brookhaven (Johnson Ferry Rd NE) | 2163 Johnson Ferry Rd NE, Brookhaven 30319 | 8.1 km | yes |
| Sandy Springs (Roswell Rd) | 6289 Roswell Rd NE, Sandy Springs 30328 | 8.8 km | yes |
| Peachtree Corners (Peachtree Pkwy) | 5005 Peachtree Parkway, Suite 820, Peachtree Corners 30092 | 22.8 km | yes (furthest; a summer thunderstorm can hit one and miss the other, so if its own measured weather effects look odd, switch it to a per-store pull) |
| **Clayton (and South Main Market)** | 102 South Main St., Clayton 30525 | 147 km | **NO** |

**Not for Clayton.** Clayton is in the North Georgia mountains (around 590 m elevation versus about 300 m in Atlanta: colder, wetter, with snow and ice days metro Atlanta does not get). Its config must set `"weather_archive": { "shared": null }` and pull its own archive with its own coordinates (34.88112, -83.400283): `node jobs/weather-archive.mjs --from <first history day>`. The same goes for any future store outside the metro area.

## How a store uses it
In `app/config/<store>.json`:
```json
"weather_archive": { "shared": "metro-atlanta" }
```
`loadArchive()` reads this file, then layers the store's own `data/weather-archive.json` on top. The server's daily job fills that file with the store's own coordinates for the days after this set ends (up to yesterday), and it wins on any day both have. With `"shared": null`, or if this file is missing, the store uses only its own pull (the fallback).

## How to refresh or extend it (maintainer)
```
cd app
node jobs/weather-archive.mjs --shared metro-atlanta                  # extend to yesterday
node jobs/weather-archive.mjs --shared metro-atlanta --from 2023-01-01  # also extend back (e.g. for older Clover history)
git add ../shared-data/weather/metro-atlanta && git commit -m "weather: extend metro-atlanta"
```
It keeps the requested point above and re-records the grid cell Open-Meteo returns. Re-running is safe; the newest download wins on overlapping days. ERA5 is final about 5 days after the fact, so refreshing the last week again later can change it slightly.
