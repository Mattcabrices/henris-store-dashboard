// Pre-publish check (any OS). Run BEFORE publishing and after any tunnel or environment change:
//   node deploy/preflight.mjs [--host <your-dashboard-hostname>] [--metrics 127.0.0.1:20242]
// Exit code 0 = "Safe to publish". Anything else: stop the tunnel (cloudflared service stop) and fix first.
// Checks:
//   1. The app answers on 127.0.0.1:$PORT and reports its mode. Publishable modes: LIVE with Cloudflare Access enforced
//      (the server refuses to start live without it, lib/mode.js) or DEMO (fake data behind the passcode gate).
//      SAMPLE mode (fake data, no sign-in) is never publishable.
//   2. Every content path (including the //api and %61pi tricks) returns 401 when signed out.
//   3. The ezCater webhook path accepts POST only and refuses an unsigned request.
//   4. With --metrics: every tunnel ingress rule points ONLY at http://localhost:$PORT (or an http_status catch-all) and
//      private-network routing is off.
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const port = process.env.PORT || 3120, metrics = arg('--metrics'), host = arg('--host', process.env.PUBLIC_HOST || 'localhost');
let bad = 0; const say = (ok, m) => { if (!ok) bad++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${m}`); };
const req = async (p, init = {}) => { try { return await fetch(`http://127.0.0.1:${port}${p}`, { ...init, headers: { Host: host, ...(init.headers || {}) } }); } catch { return null; } };
const code = async (p, init) => (await req(p, init))?.status ?? 0;
const hr = await req('/api/health'); let health = null; try { health = hr && hr.ok ? await hr.json() : null; } catch {}
say(Boolean(health?.ok), `app answers on 127.0.0.1:${port}`);
const mode = health?.mode || 'unknown';
say(mode === 'live' || mode === 'demo', `mode is ${mode}${mode === 'sample' ? ' (fake data without sign-in: never publish this)' : ''}`);
say(health?.access_enforced === true, `sign-in enforced (${mode === 'demo' ? 'demo passcode' : 'Cloudflare Access JWT'})`);
for (const p of ['/', '/api/summary', '/api/bookings', '/api/events', '/app.js', '//api/summary', '/%61pi/summary']) say(await code(p) === 401, `signed out ${p} -> 401`);
const wget = await code('/webhooks/ezcater');
say([403, 404, 405].includes(wget), `GET /webhooks/ezcater refused (${wget})`);
const wpost = await code('/webhooks/ezcater', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":"preflight"}' });
say([401, 403, 404].includes(wpost), `unsigned POST /webhooks/ezcater refused (${wpost})`);
if (metrics) {
  try {
    const c = (await (await fetch(`http://${metrics}/config`)).json()).config || {};
    const okSvc = new RegExp(`^http://(localhost|127\\.0\\.0\\.1):${port}/?$`), none = /^http_status:\d+$/;
    for (const r of c.ingress || []) say(okSvc.test(r.service) || none.test(r.service), `route ${r.hostname || '(catch-all)'} -> ${r.service}`);
    say(!(c['warp-routing'] && c['warp-routing'].enabled), 'private network routing is off');
  } catch { say(false, `could not read cloudflared config at http://${metrics}/config`); }
}
console.log(bad ? `\n${bad} problem(s): do NOT publish.` : '\nSafe to publish.'); process.exit(bad ? 1 : 0);
