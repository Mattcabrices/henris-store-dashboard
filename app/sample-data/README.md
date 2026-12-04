# sample-data (not store data)

- `weather-archive.json`: hourly **real public weather** for Buckhead, Atlanta (Open-Meteo archive API, https://open-meteo.com, CC BY 4.0), open hours only, 2024-07-01 to 2026-12-03. Contains no sales or customer information. Used by the tests and the fake demo.
- Everything else the demo shows (sales, orders, ezCater tickets, events) is **FAKE** and is generated at setup time by `npm run setup:sample` into `data/`, which git ignores.
