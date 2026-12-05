// Run mode and the production sign-in rule. Three modes:
//   demo    DEMO_PUBLIC=1: FAKE data only, shared passcode gate (lib/demo-gate.js). Refuses any real source.
//   sample  fake/sample data on 127.0.0.1 for local development and tests (POS_SOURCE=fake, no real source configured).
//           Cloudflare Access is optional here (REQUIRE_ACCESS=1 turns it on).
//   live    anything that can carry REAL data: POS_SOURCE other than fake, any Toast/Clover/ezCater/events credential or
//           URL in the environment, or Clover CSV exports in the data folder.
// In LIVE mode Cloudflare Access JWT verification is MANDATORY and cannot be switched off: the server refuses to start
// unless ACCESS_TEAM_DOMAIN (https://<team>.cloudflareaccess.com) and ACCESS_AUD (the Access application's audience tag)
// are both set and well-formed. REQUIRE_ACCESS=0 (or unset) is ignored in live mode. The server always binds 127.0.0.1.
import fs from 'node:fs';
import path from 'node:path';

export const LIVE_ENV = ['TOAST_CLIENT_ID', 'TOAST_CLIENT_SECRET', 'TOAST_RESTAURANT_GUID', 'TOAST_API_HOST', 'CLOVER_API_TOKEN', 'CLOVER_MERCHANT_ID',
  'EVENTS_CSV_URL', 'EZCATER_INGEST_SHA256', 'EZCATER_WEBHOOK_SECRET', 'EZCATER_API_TOKEN'];
export const TEAM_RE = /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/;
export const AUD_RE = /^[A-Za-z0-9]{16,128}$/;

function hasCloverCsv(dataDir, csvDir = 'clover-csv') {
  try { return fs.readdirSync(path.resolve(dataDir, csvDir)).some((f) => /\.csv$/i.test(f)); } catch { return false; }
}

// Why this process counts as live (empty list = not live).
export function liveReasons(env = process.env, { dataDir, csvDir } = {}) {
  const why = [];
  if ((env.POS_SOURCE || 'fake') !== 'fake') why.push(`POS_SOURCE=${env.POS_SOURCE}`);
  for (const k of LIVE_ENV) if (env[k]) why.push(`${k} is set`);
  if (dataDir && hasCloverCsv(dataDir, csvDir)) why.push('Clover CSV exports found in the data folder');
  return why;
}

export class StartupRefused extends Error { constructor(m) { super(m); this.name = 'StartupRefused'; } }

// Returns { mode, access: null | { team, aud }, reasons }. Throws StartupRefused (the server exits non-zero) when live mode
// lacks a complete Access configuration, or when a demo/test-only switch is set in live mode.
export function resolveMode(env = process.env, opts = {}) {
  const reasons = liveReasons(env, opts);
  if (env.DEMO_PUBLIC === '1') {
    if (reasons.length) throw new StartupRefused(`Refusing to start: demo mode is for FAKE data only, but ${reasons.join(', ')}.`);
    return { mode: 'demo', access: null, reasons: [] };
  }
  if (!reasons.length) {
    const on = env.REQUIRE_ACCESS === '1';
    return { mode: 'sample', access: on ? { team: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD } : null, reasons };
  }
  const problems = [];
  if (!env.ACCESS_TEAM_DOMAIN) problems.push('ACCESS_TEAM_DOMAIN is missing');
  else if (!TEAM_RE.test(env.ACCESS_TEAM_DOMAIN)) problems.push('ACCESS_TEAM_DOMAIN must look like https://<team>.cloudflareaccess.com');
  if (!env.ACCESS_AUD) problems.push('ACCESS_AUD is missing');
  else if (!AUD_RE.test(env.ACCESS_AUD)) problems.push('ACCESS_AUD does not look like a Cloudflare Access audience tag');
  if (env.HENRIS_NOW) problems.push('HENRIS_NOW (pinned test clock) must not be set with real data');
  if (problems.length) {
    throw new StartupRefused(`Refusing to start: live data (${reasons.join(', ')}) requires Cloudflare Access sign-in, and ${problems.join('; ')}. ` +
      'Set ACCESS_TEAM_DOMAIN and ACCESS_AUD from the Cloudflare Access application (README §10). There is no switch to turn this off.');
  }
  return { mode: 'live', access: { team: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD }, reasons };
}
