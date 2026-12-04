// Early-morning job (about 4:30 AM ET): save finished business days into the history store. The page reads the store and
// never waits on the POS. Safe to rerun; re-tries days marked missing. Usage: node jobs/nightly.mjs [--rebuild]
import { posReader } from '../sources/pos/index.js';
import { summarize, PosUnavailable } from '../sources/pos/interface.js';
import { JsonHistoryStore } from '../lib/store.js';
import { addDays, businessDay, now, TOAST_START } from '../lib/util.js';
import { mergeInto, originOf } from '../lib/history-merge.js';
import { importClover } from './import-clover.mjs';

export async function saveFinishedDays({ rebuild = false, log = console.log } = {}) {
  const pos = posReader(), store = new JsonHistoryStore();
  // Older (Clover-era) history: any CSVs dropped in data/clover-csv/ are merged first; Toast then overwrites overlapping days.
  await importClover({ store, save: false, log }); // merged into the store in memory; saved below
  const yesterday = addDays(businessDay(now()), -1);
  let done = 0;
  for (let d = TOAST_START; d <= yesterday; d = addDays(d, 1)) {
    const have = store.get(d);
    const haveToast = have && have.quality !== 'missing' && originOf(have) === 'toast';
    if (!rebuild && (haveToast || (have?.toast_tried && have.quality !== 'missing'))) continue;
    let row, definitive = true;
    try {
      const orders = await pos.ordersForBusinessDate(d);
      const s = summarize(orders);
      if (s.orders === 0) row = (await pos.isClosed(d)) ? { quality: 'closed', net_sales: 0, orders: 0, hourly: {} } : { quality: 'missing', reason: 'no orders and not confirmed closed' };
      else row = { quality: 'complete', ...s };
    } catch (e) {
      if (!(e instanceof PosUnavailable)) throw e;
      row = { quality: 'missing', reason: 'POS unavailable' }; definitive = false;
    }
    row.saved_at = new Date().toISOString(); row.source = pos.name; row.origin = 'toast';
    // Toast wins every overlap (lib/history-merge.js). Where Toast has nothing for a day a Clover row exists for, keep Clover
    // and remember Toast was asked so we do not ask again every night.
    const merged = have ? mergeInto({ get: () => have, put: (_, r) => { row = r; } }, { [d]: row }) : null;
    if (merged && definitive && row.origin !== 'toast') row.toast_tried = true;
    store.put(d, row); done++;
  }
  store.save();
  log(`history: saved ${done} day(s) through ${yesterday} from ${pos.name}`);
  return store;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('nightly.mjs')) {
  saveFinishedDays({ rebuild: process.argv.includes('--rebuild') }).catch((e) => { console.error(e.message); process.exit(1); });
}
