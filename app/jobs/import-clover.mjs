// Import Clover history into the daily store. Toast days always win; Clover only fills days Toast does not have.
//   node jobs/import-clover.mjs                       import every .csv in data/clover-csv/ (or config history.clover.csv_dir)
//   node jobs/import-clover.mjs file1.csv file2.csv   import specific files
//   node jobs/import-clover.mjs --dry-run             parse and print the report, save nothing
//   node jobs/import-clover.mjs --api --from 2023-01-01 --to 2025-06-30   (FIRST CHOICE: Clover REST API, read-only token; stub until confirmed)
// CSV import (the forms above) is the FALLBACK for a store with no Clover API access.
//   options: --date-order dmy   --total-includes-tip
// After importing, set config history.earliest_day to the first Clover day so the monthly bars start there.
import path from 'node:path';
import { JsonHistoryStore } from '../lib/store.js';
import { mergeInto } from '../lib/history-merge.js';
import { CONFIG, DATA_DIR, TOAST_START, addDays } from '../lib/util.js';
import { importCloverCsvFiles, listCsvFiles } from '../sources/history/clover-csv.js';
import { CloverApiHistory } from '../sources/history/clover-api.js';

export function cloverCsvDir() { return path.resolve(DATA_DIR, CONFIG.history?.clover?.csv_dir || 'clover-csv'); }

export async function importClover({ files = null, dryRun = false, save = true, log = console.log, opts = {}, store = new JsonHistoryStore() } = {}) {
  const list = files?.length ? files : listCsvFiles(cloverCsvDir());
  if (!list.length) return { files: 0 };
  const { days, reports } = importCloverCsvFiles(list, opts);
  const counts = mergeInto(store, days);
  if (!dryRun && save) store.save();
  for (const r of reports) log(`clover-csv ${r.file}: ${r.days} complete day(s) ${r.first_day || '-'}..${r.last_day || '-'}, ${r.rows_used}/${r.rows_read} rows used, basis ${r.basis || 'NONE'}${r.warnings.length ? `, WARN ${r.warnings.join('; ')}` : ''}`);
  log(`clover-csv: ${Object.keys(days).length} day row(s): ${counts.added} added, ${counts.replaced} refreshed, ${counts.kept_existing} kept (Toast/better row already there), ${counts.conflicts} Clover-vs-Toast disagreement(s)${dryRun ? ' [dry run: nothing saved]' : ''}`);
  return { files: list.length, counts, reports };
}

if (process.argv[1]?.endsWith('import-clover.mjs')) {
  const a = process.argv.slice(2), flag = (k) => a.includes(k), val = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : null);
  const dryRun = flag('--dry-run');
  try {
    if (flag('--api')) {
      const from = val('--from'), to = val('--to') || addDays(TOAST_START, -1);
      if (!from) throw new Error('--api needs --from YYYY-MM-DD');
      const days = await new CloverApiHistory().daysForRange(from, to);
      const store = new JsonHistoryStore(); const counts = mergeInto(store, days); if (!dryRun) store.save();
      console.log(`clover-api: ${Object.keys(days).length} day(s), ${JSON.stringify(counts)}${dryRun ? ' [dry run]' : ''}  (UNCONFIRMED endpoints: reconcile monthly totals first)`);
    } else {
      const files = a.filter((x) => /\.csv$/i.test(x));
      const r = await importClover({ files, dryRun, opts: { dateOrder: val('--date-order') || undefined, totalIncludesTip: flag('--total-includes-tip') || undefined } });
      if (!r.files) console.log(`no CSV files found in ${cloverCsvDir()}`);
      else for (const x of r.reports) { console.log(`\n${x.file} monthly net sales (reconcile with Clover's Sales Summary):`); for (const [m, v] of Object.entries(x.monthly_net_sales)) console.log(`  ${m}  $${v.toFixed(2)}`); }
    }
  } catch (e) { console.error(e.message); process.exit(1); }
}
