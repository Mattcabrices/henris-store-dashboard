// *** FAKE DATA *** Sets up the prototype's sample files: events.csv and a TEST ezCater push key.
// Sales history itself comes from the fake POS reader via jobs/nightly.mjs (run automatically by the server).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { addDays, businessDay, DATA_DIR, now, writeJSON } from '../lib/util.js';

fs.mkdirSync(DATA_DIR, { recursive: true });
const t = businessDay(now());
const ev = [['date', 'time', 'title', 'notes'],
  [addDays(t, 1), '9:00 AM', 'FAKE: Holiday cookie decorating class', 'Back room, 12 seats'],
  [addDays(t, 3), '7:30 AM', 'FAKE: Office breakfast pickup rush', 'Extra pastry bake'],
  [addDays(t, 6), '', 'FAKE: Christmas menu orders cutoff reminder', 'Call 404-555-0199 to confirm'],
  [addDays(t, 9), '10:00 AM', 'FAKE: Health inspection window', ''],
  [addDays(t, 13), '', 'FAKE: <b>Staff party</b>', 'Text is shown as plain text, never HTML']];
fs.writeFileSync(path.join(DATA_DIR, 'events.csv'), ev.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(',')).join('\n'));
const keyFile = path.join(DATA_DIR, 'ezcater-ingest.key');
if (!fs.existsSync(keyFile)) {
  const key = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(keyFile, key, { mode: 0o600 });
  writeJSON('ezcater-ingest.json', { sha256: crypto.createHash('sha256').update(key).digest('hex'), note: 'TEST key for the prototype only' });
}
console.log('fake events + test ezCater key ready in', DATA_DIR);
