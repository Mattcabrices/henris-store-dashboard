// Sign-in check for the Windows PoC: Cloudflare Access sits in front of the subdomain (email one-time PIN or Google,
// allowed manager emails only) and adds a signed JWT (Cf-Access-Jwt-Assertion) to every request. This verifies it.
// Fail closed: any request without a valid token gets 401, even from the tunnel.
//   ACCESS_TEAM_DOMAIN=https://<team>.cloudflareaccess.com   ACCESS_AUD=<application audience tag>
// When it applies is decided in lib/mode.js: ALWAYS in live mode (real data; the server will not start without both
// settings), optional in sample mode (REQUIRE_ACCESS=1), never in demo mode (passcode gate instead).
import crypto from 'node:crypto';

let keys = { at: 0, list: [] };
async function certs(team) {
  if (Date.now() - keys.at < 3600e3 && keys.list.length) return keys.list;
  const r = await fetch(`${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`certs ${r.status}`);
  keys = { at: Date.now(), list: (await r.json()).keys || [] }; return keys.list;
}
const b64 = (s) => Buffer.from(s, 'base64url');

export async function verifyAccess(token, { team, aud, getKeys = certs, nowSec = () => Math.floor(Date.now() / 1000) }) {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const parts = token.split('.'); if (parts.length !== 3) return null;
  let head, body; try { head = JSON.parse(b64(parts[0])); body = JSON.parse(b64(parts[1])); } catch { return null; }
  if (head.alg !== 'RS256' || typeof head.kid !== 'string') return null;
  const jwk = (await getKeys(team)).find((k) => k.kid === head.kid); if (!jwk) return null;
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64(parts[2]));
  if (!ok) return null;
  const t = nowSec(), auds = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!auds.includes(aud) || body.iss !== team || !(body.exp > t) || (body.nbf && body.nbf > t + 60)) return null;
  return { email: typeof body.email === 'string' ? body.email : null };
}
