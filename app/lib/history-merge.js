// Merging sales history from more than one source (Toast + Clover) into the daily store. One rule, one place:
//   rank: Toast complete 4 > Toast closed 3 > Clover complete 2 > Clover closed 1 > missing 0.
// The higher rank wins a day. Toast therefore wins every overlap. Equal rank: the newer import replaces the older.
// A losing 'complete' row is kept on the winner as `also` ({origin, net_sales, orders}) so a manager can see the
// two systems disagree. Rows without `origin` are legacy Toast rows.
export const originOf = (row) => row?.origin || 'toast';
const family = (row) => (originOf(row).startsWith('clover') ? 'clover' : 'toast');

export function rank(row) {
  if (!row || row.quality === 'missing' || !row.quality) return 0;
  const t = family(row) === 'toast';
  if (row.quality === 'complete') return t ? 4 : 2;
  if (row.quality === 'closed') return t ? 3 : 1;
  return 0;
}

export function mergeRow(existing, incoming) {
  const a = rank(existing), b = rank(incoming);
  const win = b >= a ? incoming : existing, lose = win === incoming ? existing : incoming;
  const out = { ...win };
  if (lose && lose.quality === 'complete' && originOf(lose) !== originOf(win)) out.also = { origin: originOf(lose), net_sales: lose.net_sales, orders: lose.orders };
  if (win === incoming && existing?.toast_tried) out.toast_tried = true;
  return out;
}

// rows: {day: row}. Returns counts so the caller can report what changed.
export function mergeInto(store, rows) {
  const c = { added: 0, replaced: 0, kept_existing: 0, conflicts: 0 };
  for (const [day, row] of Object.entries(rows)) {
    const cur = store.get(day);
    if (!cur) { store.put(day, row); c.added++; continue; }
    const m = mergeRow(cur, row);
    if (m.also && JSON.stringify(m.also) !== JSON.stringify(cur.also)) c.conflicts++;
    rank(row) >= rank(cur) ? c.replaced++ : c.kept_existing++;
    store.put(day, m);
  }
  return c;
}
