// DEMO MODE (off by default). For a public proof-of-concept link on FAKE data only.
// Enabled with DEMO_PUBLIC=1 AND DEMO_PASSCODE_FILE=<file>. Refuses to start unless POS_SOURCE is fake (or unset) and no
// Toast credentials / events sheet URL are present in the environment. Replaces the Cloudflare Access check with a shared
// passcode: POST /demo-login -> random session cookie (only its SHA-256 kept in memory, 8 h). Wrong passcodes are
// rate-limited per client IP. The ezCater push endpoint is disabled in demo mode.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { CONFIG } from './util.js';
import { LIVE_ENV } from './mode.js';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const sessions = new Map(); const fails = new Map();
const COOKIE = 'henris_demo';

export function demoConfig(env = process.env) {
  if (env.DEMO_PUBLIC !== '1') return null;
  const problems = [];
  if ((env.POS_SOURCE || 'fake') !== 'fake') problems.push('POS_SOURCE is not fake');
  for (const k of LIVE_ENV) if (env[k]) problems.push(`${k} is set`);
  if (env.REQUIRE_ACCESS === '1') problems.push('REQUIRE_ACCESS=1 conflicts with demo mode');
  let pass = '';
  try { pass = fs.readFileSync(env.DEMO_PASSCODE_FILE || '', 'utf8').trim(); } catch { problems.push('DEMO_PASSCODE_FILE missing'); }
  if (pass && pass.length < 10) problems.push('passcode too short');
  if (problems.length) throw new Error(`Demo mode refused: ${problems.join('; ')}`);
  return { passHash: sha(pass) };
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ip = (req) => String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?');
function cookie(req) { const m = /(?:^|;\s*)henris_demo=([A-Za-z0-9_-]{43})/.exec(req.headers.cookie || ''); return m ? m[1] : null; }

export function demoSignedIn(req) {
  const c = cookie(req); if (!c) return false;
  const k = sha(c).toString('hex'), until = sessions.get(k);
  if (!until || until < Date.now()) { sessions.delete(k); return false; }
  return true;
}

export const LOGIN_HTML = (msg = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(CONFIG.short_name || CONFIG.name)} ${esc(CONFIG.location)} Command Center · demo</title><link rel="stylesheet" href="/style.css"></head><body>
<header class="site-header"><span class="brand"><img class="brand-logo" src="/assets/henris-logo-white.png" alt="${esc(CONFIG.name)} logo" width="140" height="81"><span class="brand-sub">${esc(String(CONFIG.location || '').toUpperCase())} · COMMAND CENTER · DEMO</span></span></header>
<p class="fake-banner">Proof of concept · all numbers are MADE-UP test data</p>
<main class="dashboard"><section class="panel login-panel"><div class="section-heading"><h2>Demo passcode</h2></div>
<form method="post" action="/demo-login" class="login-form"><label for="pc">Enter the passcode you were given</label>
<input id="pc" name="passcode" type="password" autocomplete="current-password" required maxlength="100"><button type="submit">Open dashboard</button></form>
${msg ? `<p class="notice warn" role="alert">${msg}</p>` : ''}</section></main></body></html>`;

export async function handleDemoLogin(req, res, cfg, HEAD) {
  const who = ip(req), f = fails.get(who) || { n: 0, at: Date.now() };
  if (Date.now() - f.at > 15 * 60e3) { f.n = 0; f.at = Date.now(); }
  const page = (code, msg, extra = {}) => { res.writeHead(code, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', ...extra }); res.end(LOGIN_HTML(msg)); };
  if (f.n >= 10) { req.resume(); return page(429, 'Too many tries. Wait 15 minutes.'); }
  let body = ''; for await (const c of req) { body += c; if (body.length > 2000) return page(413, 'Too long.'); }
  const given = new URLSearchParams(body).get('passcode') || '';
  if (!crypto.timingSafeEqual(sha(given.trim()), cfg.passHash)) { f.n++; fails.set(who, f); return page(401, 'That passcode is not right.'); }
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(sha(token).toString('hex'), Date.now() + 8 * 3600e3);
  res.writeHead(303, { ...HEAD, Location: '/', 'Set-Cookie': `${COOKIE}=${token}; Path=/; Max-Age=28800; HttpOnly; Secure; SameSite=Lax` });
  res.end();
}
