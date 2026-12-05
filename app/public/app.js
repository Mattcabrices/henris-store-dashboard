// Store morning view (store name/location/time zone come from the server's store config). Every value goes in with textContent (never innerHTML). Numbers come from the server's
// allowlisted JSON. No AI.
(() => {
  let TZ; // the store's time zone, from /api/summary (config "timezone"), set on first load
  const $ = (id) => document.getElementById(id);
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = text; if (cls) n.className = cls; return n; };
  const fin = (n) => typeof n === 'number' && Number.isFinite(n);
  const usd = (n, d = 0) => (fin(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
  const short = (n) => (!fin(n) ? '—' : n >= 1000 ? `$${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : `$${Math.round(n)}`);
  const pct = (a, b) => (fin(a) && fin(b) && b > 0 ? Math.round((a / b - 1) * 100) : null);
  const signed = (p) => (p === null ? '' : `${p > 0 ? '+' : p < 0 ? '−' : '±'}${Math.abs(p)}%`);
  const hShort = (h) => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
  const hLong = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  const day = (s, o) => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
  const mon = (ym, long) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: long ? 'long' : 'short', ...(long ? { year: 'numeric' } : {}) });
  const time = (iso) => { const d = new Date(iso); return isNaN(d) ? 'time unknown' : d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }); };
  const stamp = (iso) => { const d = new Date(iso); return isNaN(d) ? 'unknown' : d.toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); };
  const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
  let S = null; const openTickets = new Set();

  function bars(box, rows, { label, value, title, strong, valueLabel, minor }) {
    const max = Math.max(0, ...rows.map(value).filter(fin));
    box.replaceChildren();
    rows.forEach((r, i) => {
      const v = value(r), col = node('div', undefined, 'bar-col'), track = node('div', undefined, 'bar-track');
      col.title = title(r); col.tabIndex = 0; col.setAttribute('aria-label', title(r));
      const bar = node('div', undefined, `bar${strong(r) ? ' strong' : ''}${r.faded ? ' faded' : ''}`);
      bar.style.height = `${max > 0 && fin(v) ? Math.max(2, (v / max) * 100) : 0}%`;
      const vl = valueLabel(r); if (vl) track.append(node('span', vl, `bar-value${minor && minor(r, i, rows) ? ' minor' : ''}`));
      track.append(bar); col.append(track, node('span', label(r), 'bar-label')); box.append(col);
    });
  }

  function today(s) {
    const f = s.forecast, live = s.live, closed = f && f.closed;
    document.querySelector('.page-heading h1').textContent = s.now_hour < 12 ? 'Good morning' : s.now_hour < 17 ? 'Good afternoon' : 'Good evening';
    $('todayLabel').textContent = day(s.business_date, { weekday: 'long', month: 'long', day: 'numeric' }) + (s.open_hours ? ` · open ${hLong(s.open_hours[0])} – ${hLong(s.open_hours[1])}` : ' · closed today');
    $('todaySource').textContent = `${s.restaurant.pos} net sales · forecast is an estimate`;
    $('todaySales').textContent = live ? usd(live.net_sales) : closed ? '$0' : '—';
    const reached = live && f && fin(f.mid) && live.net_sales > 0 ? ` · ${Math.round((live.net_sales / f.mid) * 100)}% of forecast` : '';
    $('todaySalesSub').textContent = live ? `So far · ${live.orders.toLocaleString('en-US')} orders${reached}` : closed ? 'Closed today' : (s.live_error || 'Waiting for the POS');
    if (closed) { $('fcMid').textContent = 'Closed today: no forecast'; $('fcRange').textContent = ''; $('fcBasis').textContent = ''; $('fcAdjust').textContent = ''; }
    else if (f && fin(f.mid)) {
      $('fcMid').textContent = `Forecast ≈ ${usd(f.mid)}`;
      $('fcRange').textContent = fin(f.low) && fin(f.high) ? `Likely ${usd(f.low)} – ${usd(f.high)}` : 'Range unknown';
      $('fcBasis').textContent = `Estimate · ${f.basis}`;
      const adj = [`Baseline ${usd(f.baseline_mid)}`];
      if (f.seasonal && f.seasonal.applied) adj.push(`× ${f.seasonal.factor} seasonal: ${f.seasonal.basis.charAt(0).toLowerCase()}${f.seasonal.basis.slice(1)}`); else if (f.seasonal) adj.push(`· no seasonal change: ${f.seasonal.basis.charAt(0).toLowerCase()}${f.seasonal.basis.slice(1)}`);
      if (f.weather && f.weather.status === 'applied') adj.push(`× ${f.weather.multiplier} ${(s.weather.flags?.labels || []).join(' + ').toLowerCase() || 'weather'} (measured on ${f.weather.days} days)`);
      $('fcAdjust').textContent = adj.join(' ');
    } else { $('fcMid').textContent = 'No forecast yet'; $('fcRange').textContent = 'Needs at least 3 recent same weekdays'; $('fcBasis').textContent = ''; $('fcAdjust').textContent = ''; }

    const w = s.weather || {}, wt = w.today, wn = w.next_open;
    const show = (x) => `${x.low_f === x.high_f ? `${x.high_f}°F` : `${x.low_f}–${x.high_f}°F`}`;
    const rain = (x) => (x.max_rain_pct === null ? 'Rain chance unknown' : x.max_rain_pct < 20 ? 'Little chance of rain' : `Rain chance up to ${x.max_rain_pct}%${x.rain_peak_hour !== null ? `, highest around ${hLong(x.rain_peak_hour)}` : ''}`);
    if (wt) { $('wxTitle').textContent = `Weather, ${hLong(wt.open[0])} – ${hLong(wt.open[1])}`; $('wxLine').textContent = show(wt); $('wxRain').textContent = rain(wt); }
    else if (wn) { $('wxTitle').textContent = `Weather · next open day, ${day(wn.date, { weekday: 'short', month: 'short', day: 'numeric' })}`; $('wxLine').textContent = show(wn); $('wxRain').textContent = `${rain(wn)} · today's open hours aren't in the saved forecast`; }
    else { $('wxLine').textContent = '—'; $('wxRain').textContent = w.available ? 'No forecast for open hours' : 'Weather not saved yet (NWS, refreshed every 3 hours)'; }
    const looks = w.flags ? (w.flags.labels.length ? `Looks like: ${w.flags.labels.join(' + ').toLowerCase()}. ` : 'Normal weather day. ') : '';
    const tdata = w.effects_test_data ? ' (on made-up test sales)' : '';
    $('wxEffect').textContent = looks + (f && f.weather && f.weather.status === 'applied' ? `Forecast adjusted for ${(w.flags?.labels || []).join(' + ').toLowerCase()}${tdata}.`
      : w.effects_status === 'measured' ? `Weather effect measured${tdata}: no clear effect for today, forecast not adjusted.` : 'Weather effect not yet measured: forecast not adjusted.');
    $('wxEffect').title = w.effects_summary || '';

    const shape = s.hourly_shape || [];
    $('hoursWrap').hidden = !(f && fin(f.mid) && shape.length >= 4);
    if (!$('hoursWrap').hidden) {
      $('hoursDay').textContent = day(s.business_date, { weekday: 'long' });
      const peak = shape.reduce((a, b) => (b.share > a.share ? b : a)), rainBy = new Map(((wt && wt.hours) || []).map((h) => [h.hour, h.rain_pct]));
      const rows = shape.map((h) => ({ ...h, dollars: h.share * f.mid, faded: h.hour < s.now_hour, rain: rainBy.get(h.hour) }));
      bars($('hoursBars'), rows, { label: (r) => hShort(r.hour), value: (r) => r.dollars, strong: (r) => r.share >= peak.share * 0.75,
        valueLabel: (r) => (r.share >= peak.share * 0.75 ? short(r.dollars) : ''),
        title: (r) => `${hLong(r.hour)}: about ${usd(r.dollars)} (${Math.round(r.share * 100)}% of the day)${fin(r.rain) ? ` · rain ${r.rain}%` : ''}${r.faded ? ' · past' : ''}` });
      const busy = rows.filter((r) => r.share >= peak.share * 0.75).map((r) => r.hour);
      $('hoursBars').setAttribute('aria-label', `Busiest ${hLong(Math.min(...busy))} to ${hLong(Math.max(...busy) + 1)}, peaking around ${hLong(peak.hour)}. Past hours are faded.`);
    }
  }

  function cards(s) {
    const y = s.yesterday;
    if (!y) { $('yNet').textContent = '—'; $('ySub').textContent = 'Not saved yet (saved each morning at 4:30)'; }
    else {
      const wd = day(y.business_date, { weekday: 'long' });
      $('yTitle').textContent = `Yesterday · ${day(y.business_date, { weekday: 'short', month: 'short', day: 'numeric' })}`;
      if (y.quality === 'missing') { $('yNet').textContent = '—'; $('ySub').textContent = 'Not confirmed by the POS yet'; $('yCompare').textContent = ''; }
      else if (y.quality === 'closed') { $('yNet').textContent = '$0'; $('ySub').textContent = 'Closed'; $('yCompare').textContent = ''; }
      else {
        $('yNet').textContent = usd(y.net_sales);
        $('ySub').textContent = y.orders > 0 ? `${y.orders.toLocaleString('en-US')} orders · ${usd(y.net_sales / y.orders, 2)} average` : '';
        const parts = [];
        if (fin(y.usual_net_sales)) parts.push(`${signed(pct(y.net_sales, y.usual_net_sales))} vs a usual ${wd} (${usd(y.usual_net_sales)})`);
        parts.push(y.last_week_quality === 'closed' ? `closed last ${wd}` : fin(y.last_week_net_sales) ? `${signed(pct(y.net_sales, y.last_week_net_sales))} vs last ${wd} (${usd(y.last_week_net_sales)})` : `last ${wd} not confirmed`);
        $('yCompare').textContent = parts.join(' · ');
      }
    }
    const p = s.month_pace;
    const liveAdd = s.live ? s.live.net_sales : 0;
    $('mtd').textContent = p.completed_missing.length ? '—' : usd(p.completed_net_sales + liveAdd);
    $('mtdSub').textContent = p.completed_missing.length ? `${p.completed_missing.length} day(s) not confirmed: ${p.completed_missing.join(', ')}` :
      `${p.completed_days} finished day${p.completed_days === 1 ? '' : 's'} (${usd(p.completed_net_sales)})${s.live ? ` + today so far` : ''}${p.completed_closed.length ? ` · ${p.completed_closed.length} closed day(s) at $0` : ''}`;
    $('mtdPace').textContent = fin(p.pace_pct) ? `Through yesterday: ${signed(Math.round(p.pace_pct))} vs the same weekdays 4 weeks earlier (${day(p.prior_4wk_first, { month: 'short', day: 'numeric' })} – ${day(p.prior_4wk_last, { month: 'short', day: 'numeric' })}: ${usd(p.prior_4wk_net_sales)})`
      : p.completed_days === 0 ? 'First day of the month: pace starts tomorrow' : p.prior_4wk_missing.length ? 'Pace unavailable: a comparison day 4 weeks earlier is missing' : '';
    $('projTitle').textContent = `${mon(p.month, true).split(' ')[0]} projection`;
    $('proj').textContent = fin(p.projected_net_sales) ? `≈ ${usd(p.projected_net_sales)}` : '—';
    const last = `${mon(p.last_month, true).split(' ')[0]}: ${usd(p.last_month_net_sales)}${p.last_month_complete ? '' : ' (a day not confirmed)'}`;
    $('projSub').textContent = fin(p.projected_net_sales) ? `Estimate: actual so far + a usual day for each open day left · ${last}` : `${p.projection_note || 'Not enough confirmed days'} · ${last}`;

    const months = s.months || []; // every month since POS history starts
    $('monthsWrap').hidden = months.length < 2;
    if (!$('monthsWrap').hidden) {
      $('monthsSource').textContent = `${s.restaurant.pos} net sales · since ${mon(months[0].month, true)}`;
      bars($('monthBars'), months.map((m) => ({ ...m, faded: m.current })), { label: (r) => `${mon(r.month)}${r.month.endsWith('-01') ? ` '${r.month.slice(2, 4)}` : ''}${r.current ? '*' : r.missing_days ? '†' : ''}`, value: (r) => r.net_sales, strong: (r) => !r.current, valueLabel: (r) => short(r.net_sales),
        minor: (r, i, all) => !(r.current || i === all.length - 2 || r.net_sales === Math.max(...all.map((x) => x.net_sales))),
        title: (r) => `${mon(r.month, true)}: ${usd(r.net_sales)}${r.current ? ` · so far (${r.days} days)` : ''}${r.closed_days ? ` · closed ${r.closed_days} holiday${r.closed_days === 1 ? '' : 's'} ($0)` : ''}${r.missing_days ? ` · ${r.missing_days} day(s) missing, total is partial` : ''}` });
      const missing = months.filter((m) => m.missing_days);
      $('monthsNote').textContent = `* Lighter bar = ${mon(months.at(-1).month, true).split(' ')[0]} so far. Holiday closures count as $0, not missing.${missing.length ? ` † Partial, a day is missing (shown as —, not $0): ${missing.map((m) => `${mon(m.month, true)} (${m.missing_days} day${m.missing_days === 1 ? '' : 's'})`).join(', ')}.` : ''}`;
    }
    const l = s.live;
    $('liveNet').textContent = l ? usd(l.net_sales) : '—'; $('liveOrders').textContent = l ? l.orders.toLocaleString('en-US') : '—';
    $('liveAvg').textContent = l && l.orders > 0 ? usd(l.net_sales / l.orders, 2) : '—';
    const age = l ? (Date.now() - Date.parse(s.generated_at)) / 60000 : null;
    const stale = !l || s.live_error || age > 10;
    $('liveStamp').textContent = l ? `${stale ? 'May be out of date · ' : ''}Updated ${stamp(l.retrieved_at)}` : (s.live_error || 'No live numbers yet');
    $('liveStamp').classList.toggle('warn', Boolean(stale && s.open_hours));
  }

  function ticket(o) {
    const d = node('details', undefined, `ticket${o.source === 'ezcater' ? ' ez' : ''}${['cancelled', 'rejected'].includes(o.status) ? ' void' : ''}`);
    d.open = openTickets.has(o.id); d.addEventListener('toggle', () => (d.open ? openTickets.add(o.id) : openTickets.delete(o.id)));
    const sm = node('summary'), left = node('div', undefined, 'tk-left'), right = node('div', undefined, 'tk-right');
    const num = node('span', `#${o.number || '—'} `, 'tk-num');
    if (o.source === 'ezcater') num.append(node('span', 'ezCater', 'tag'));
    const meta = [`Ready ${time(o.scheduled_at)}`]; if (o.headcount) meta.push(`${o.headcount} people`); if (o.fulfillment) meta.push(o.fulfillment);
    left.append(num, node('span', meta.join(' · '), 'sub'));
    const items = o.item_count ?? (o.items || []).reduce((a, i) => a + (fin(i.quantity) ? i.quantity : 0), 0);
    right.append(node('strong', usd(o.total, 2)), node('span', `${items || '—'} item${items === 1 ? '' : 's'}`, 'sub'));
    sm.append(left, right);
    const label = { NEEDS_APPROVAL: 'Needs approval', submitted: 'Awaiting acceptance', cancelled: 'Cancelled', rejected: 'Rejected' }[o.status];
    if (label) sm.append(node('span', label, 'status'));
    const body = node('div', undefined, 'tk-body'), tbl = node('table'), tb = node('tbody');
    const hr = node('tr'); for (const h of ['Qty', 'Item', 'Price']) { const th = node('th', h); th.scope = 'col'; hr.append(th); }
    const th = node('thead'); th.append(hr);
    for (const i of o.items || []) {
      const tr = node('tr'), name = node('td'); name.append(node('span', i.name));
      for (const m of i.modifiers || []) name.append(node('div', `+ ${m.name}${fin(m.price) && m.price ? ` (${usd(m.price, 2)})` : ''}`, 'mod'));
      tr.append(node('td', fin(i.quantity) ? String(i.quantity) : '—'), name, node('td', usd(i.price, 2))); tb.append(tr);
    }
    tbl.append(th, tb); body.append(tbl);
    const dl = node('dl', undefined, 'totals'), rows = [['Subtotal', o.subtotal]];
    if (o.source === 'ezcater') rows.push(['Fees', o.fees]); rows.push(['Tax', o.tax]); if (o.source === 'ezcater') rows.push(['Tip', o.tip]); rows.push(['Total', o.total]);
    for (const [k, v] of rows) dl.append(node('dt', k), node('dd', usd(v, 2)));
    body.append(dl); d.append(sm, body); return d;
  }

  function renderBookings(b) {
    const list = $('orderList'); list.replaceChildren();
    if (!b.days) { $('bkNotice').textContent = b.error || 'Booked orders not available'; $('bkNotice').classList.add('warn'); return; }
    const pos = b.days, ez = b.ezcater || { orders: [] };
    const count = pos.reduce((a, d) => a + d.booked, 0), pending = pos.reduce((a, d) => a + d.pending, 0), vals = pos.map((d) => d.value);
    $('bkCount').textContent = String(count); $('bkPending').textContent = String(pending);
    $('bkValue').textContent = vals.every(fin) ? usd(vals.reduce((a, v) => a + v, 0)) : '—';
    $('bkNotice').textContent = `${b.error ? `${b.error}. ` : ''}Updated ${stamp(b.retrieved_at)}`;
    // ezCater status line
    const ezLive = ez.orders.filter((o) => !['cancelled', 'rejected'].includes(o.status));
    if (!ez.connected) { $('ezNotice').hidden = false; $('ezNotice').textContent = 'ezCater: not connected yet'; }
    else if (ez.status !== 'ok') { $('ezNotice').hidden = false; $('ezNotice').textContent = `ezCater: couldn't read · last updated ${ez.last_good_at ? stamp(ez.last_good_at) : 'never'}`; }
    else $('ezNotice').hidden = true;
    const todayEz = ezLive.filter((o) => etDay(o.scheduled_at) === b.today).length;
    $('todayEz').textContent = !ez.connected ? 'ezCater: not connected yet' : `ezCater today: ${todayEz} order${todayEz === 1 ? '' : 's'}${ez.status !== 'ok' ? ' (couldn’t read, may be out of date)' : ''}`;
    const t = pos.find((d) => d.date === b.today);
    if (t) {
      $('todayBooked').textContent = `${t.booked} order${t.booked === 1 ? '' : 's'}${t.booked && fin(t.value) ? ` · ${usd(t.value)}` : ''}`;
      const next = t.orders.filter((o) => o.status !== 'NEEDS_APPROVAL').map((o) => new Date(o.scheduled_at)).filter((d) => d > new Date(S?.now_iso || Date.now())).sort((a, c) => a - c)[0];
      $('todayBookedSub').textContent = next ? `Next ready at ${time(next.toISOString())}` : t.booked ? 'All of today’s booked orders are past their time' : 'Nothing booked ahead for today';
    }
    for (const d of pos) {
      const mine = ez.orders.filter((o) => etDay(o.scheduled_at) === d.date);
      const all = [...d.orders, ...mine].sort((a, c) => String(a.scheduled_at).localeCompare(String(c.scheduled_at)));
      if (!all.length) continue;
      const h = node('h3', `${d.date === b.today ? 'Today · ' : ''}${day(d.date, { weekday: 'short', month: 'short', day: 'numeric' })}`, 'day-heading');
      h.append(node('span', ` ${d.booked} booked${fin(d.value) && d.booked ? ` · ${usd(d.value)}` : ''}${d.pending ? ` · ${d.pending} pending` : ''}${mine.length ? ` · ${mine.length} ezCater` : ''}`, 'sub'));
      list.append(h); for (const o of all) list.append(ticket(o));
    }
    if (!list.children.length) list.append(node('p', 'No booked orders for these dates.', 'sub'));
  }

  function renderEvents(e) {
    const ul = $('eventsList'); ul.replaceChildren();
    $('eventsSource').textContent = e.source === 'sheet' ? 'Events sheet' : `Events · ${e.source || 'sheet'}`;
    if (!e.ok) { $('eventsNotice').textContent = e.error; $('eventsNotice').classList.add('warn'); return; }
    $('eventsNotice').textContent = e.events.length ? '' : 'No events in the next few weeks.'; $('eventsNotice').hidden = Boolean(e.events.length);
    for (const ev of e.events) {
      const li = node('li'), when = node('div', day(ev.date, { weekday: 'short', month: 'short', day: 'numeric' }), 'ev-date');
      const what = node('div'); what.append(node('strong', ev.title)); if (ev.time || ev.notes) what.append(node('div', [ev.time, ev.notes].filter(Boolean).join(' · '), 'sub'));
      li.append(when, what); ul.append(li);
    }
  }

  async function get(u) { const r = await fetch(u, { headers: { Accept: 'application/json' } }); if (r.status === 401) { location.reload(); throw new Error('signed out'); } if (!r.ok) throw new Error(u); return r.json(); }
  async function refresh() {
    try { S = await get('/api/summary'); if (S.restaurant?.timezone) TZ = S.restaurant.timezone; $('fakeBanner').hidden = !S.restaurant.fake; today(S); cards(S); } catch (e) { $('liveStamp').textContent = 'Could not load the latest numbers'; $('liveStamp').classList.add('warn'); }
    try { renderBookings(await get('/api/bookings')); } catch { $('bkNotice').textContent = 'Could not load booked orders'; }
    try { renderEvents(await get('/api/events')); } catch { $('eventsNotice').textContent = 'Could not load events'; }
  }
  refresh(); setInterval(refresh, 2 * 60e3);
})();
