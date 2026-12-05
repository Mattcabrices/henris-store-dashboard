// Validates config/*.json against config/store.schema.json (small built-in checker: type, required, enum, pattern, range).
//   node tools/check-config.mjs [config/<store>.json]   (default: the file STORE_CONFIG selects, else config/henris.json)
import fs from 'node:fs';
import path from 'node:path';
import { configPath } from '../lib/util.js';
const root = path.resolve(import.meta.dirname, '..');
export function validate(value, schema, at = '$') {
  const errs = [], t = schema.type;
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const tOk = (x) => x === kind || (x === 'integer' && Number.isInteger(value));
  if (t && !(Array.isArray(t) ? t.some(tOk) : tOk(t))) return [`${at}: expected ${t}, got ${kind}`];
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (schema.pattern && typeof value === 'string' && !new RegExp(schema.pattern).test(value)) errs.push(`${at}: does not match ${schema.pattern}`);
  if (typeof value === 'number') { if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: below ${schema.minimum}`); if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at}: above ${schema.maximum}`); }
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in value)) errs.push(`${at}.${k}: required`);
    for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) errs.push(...validate(value[k], s, `${at}.${k}`));
  }
  return errs;
}
export const schema = () => JSON.parse(fs.readFileSync(path.join(root, 'config', 'store.schema.json'), 'utf8'));
if (process.argv[1]?.endsWith('check-config.mjs')) {
  const f = process.argv[2] || configPath();
  const e = validate(JSON.parse(fs.readFileSync(f, 'utf8')), schema());
  console.log(e.length ? e.join('\n') : `${path.basename(f)}: OK`); process.exit(e.length ? 1 : 0);
}
