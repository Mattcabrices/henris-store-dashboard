import { now } from '../../lib/util.js';
import { FakeToastReader } from './fake-toast.js';
import { ToastReader } from './toast.js';
// POS_SOURCE=fake (default for the prototype) or toast.
export function posReader() {
  const kind = process.env.POS_SOURCE || 'fake';
  if (kind === 'toast') return new ToastReader();
  return new FakeToastReader(now);
}
