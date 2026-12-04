// A HISTORY source supplies past daily sales when the POS (Toast) cannot: a store that moved from Clover to Toast has
// Clover-era days Toast never saw. A history source returns plain daily rows (never raw orders, never customer data):
//   { 'YYYY-MM-DD': { quality: 'complete'|'closed'|'missing', net_sales, orders, hourly: {hour: net}, origin, source } }
// and lib/history-merge.js decides which row wins when two sources know the same day (Toast always wins).
export class HistoryNotConfigured extends Error { constructor(m) { super(m); this.name = 'HistoryNotConfigured'; } }
export const ROW_KEYS = ['quality', 'net_sales', 'orders', 'hourly', 'origin', 'source', 'basis', 'saved_at', 'reason', 'also', 'toast_tried'];
