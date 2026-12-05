// Sign-in (Cloudflare Access JWT) checks with a throwaway local key + local certs server. No real accounts.
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { verifyAccess } from '../lib/access.js';
import { cleanEnv } from './helpers.mjs';

let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); };
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test1', alg: 'RS256' };
const certSrv = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ keys: [jwk] })); }).listen(3199, '127.0.0.1');
const team = 'http://127.0.0.1:3199', aud = 'test-aud';
const sign = (body, key = privateKey, kid = 'test1') => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url'), b = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${h}.${b}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${b}`), key).toString('base64url')}`;
};
const t = Math.floor(Date.now() / 1000), good = { aud: [aud], iss: team, exp: t + 600, email: 'manager@example.com' };
ok((await verifyAccess(sign(good), { team, aud }))?.email === 'manager@example.com', 'Positive control: valid token accepted');
ok(!(await verifyAccess(sign({ ...good, aud: ['other'] }), { team, aud })), 'Wrong audience refused');
ok(!(await verifyAccess(sign({ ...good, exp: t - 5 }), { team, aud })), 'Expired token refused');
ok(!(await verifyAccess(sign({ ...good, iss: 'https://evil.example' }), { team, aud })), 'Wrong issuer refused');
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
ok(!(await verifyAccess(sign(good, other), { team, aud })), 'Token signed by another key refused');
const tok = sign(good).split('.'); tok[1] = Buffer.from(JSON.stringify({ ...good, email: 'boss@example.com' })).toString('base64url');
ok(!(await verifyAccess(tok.join('.'), { team, aud })), 'Tampered payload refused');
ok(!(await verifyAccess('garbage', { team, aud })), 'Garbage refused');

// Whole server with REQUIRE_ACCESS=1 on a spare port.
const srv = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server.js')], { env: cleanEnv({ PORT: '3198', REQUIRE_ACCESS: '1', ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud, WEATHER_OFFLINE: '1' }), stdio: 'ignore' });
for (let i = 0; i < 40; i++) { try { if ((await fetch('http://127.0.0.1:3198/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
const code = async (p, h = {}) => (await fetch(`http://127.0.0.1:3198${p}`, { headers: h })).status;
let all401 = true; for (const p of ['/', '/api/summary', '/api/bookings', '/api/events', '/app.js', '//api/summary', '/%61pi/summary']) { const c = await code(p); if (c !== 401) { all401 = false; console.log('  ', p, c); } }
ok(all401, 'Signed out: every page and API path returns 401 (incl. //api and %61pi tricks)');
ok(await code('/api/summary', { 'Cf-Access-Jwt-Assertion': sign({ ...good, aud: ['x'] }) }) === 401, 'Server refuses a token for another app');
ok(await code('/api/summary', { 'Cf-Access-Jwt-Assertion': sign(good) }) === 200, 'Positive control: server serves a valid signed-in request');
srv.kill(); certSrv.close();
const srv2 = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'server.js')], { env: cleanEnv({ PORT: '3197', REQUIRE_ACCESS: '1', ACCESS_TEAM_DOMAIN: 'http://127.0.0.1:3196', ACCESS_AUD: aud, WEATHER_OFFLINE: '1' }), stdio: 'ignore' });
for (let i = 0; i < 40; i++) { try { if ((await fetch('http://127.0.0.1:3197/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
ok((await fetch('http://127.0.0.1:3197/api/summary', { headers: { 'Cf-Access-Jwt-Assertion': sign(good) } })).status === 401, 'Fail closed: if the key server is unreachable, content is refused');
srv2.kill();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
