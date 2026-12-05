// Shared test helpers. Child processes get a CLEAN environment: only what a process needs to run plus what the test sets.
// Never pass process.env through: a developer or bot machine may hold real POS credentials, and tests must never see them.
import { spawn } from 'node:child_process';
import path from 'node:path';
const KEEP = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG'];
export function cleanEnv(extra = {}) {
  const env = {}; for (const k of KEEP) if (process.env[k]) env[k] = process.env[k];
  return { ...env, ...extra };
}
export const SERVER = path.join(import.meta.dirname, '..', 'server.js');
export function startServer(extra, { capture = false } = {}) {
  const child = spawn(process.execPath, [SERVER], { env: cleanEnv(extra), stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'ignore' });
  child.out = ''; if (capture) { child.stdout.on('data', (d) => { child.out += d; }); child.stderr.on('data', (d) => { child.out += d; }); }
  child.exited = new Promise((r) => child.on('exit', (code) => r(code)));
  return child;
}
export async function waitUp(base, tries = 80) {
  for (let i = 0; i < tries; i++) { try { if ((await fetch(`${base}/api/health`)).ok) return true; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  return false;
}
export const freePort = () => 3300 + Math.floor(Math.random() * 600);
