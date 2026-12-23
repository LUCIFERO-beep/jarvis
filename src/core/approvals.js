import crypto from 'node:crypto';
import { bus } from './events.js';

const pending = new Map();

/**
 * Suspends an action until the user answers in the UI (or it times out).
 * Used for anything that writes, deletes, launches, or runs a shell.
 */
export function requestApproval({ tool, args, reason, ttlMs = 120000 }) {
  const id = 'apr_' + crypto.randomBytes(6).toString('hex');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      bus.emit('approval.expired', { id });
      resolve(false);
    }, ttlMs);
    pending.set(id, { id, tool, args, reason, resolve: (ok) => { clearTimeout(timer); resolve(ok); } });
    bus.emit('approval.request', { id, tool, args, reason });
  });
}

export function resolveApproval(id, allow) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  p.resolve(Boolean(allow));
  bus.emit('approval.resolved', { id, allow: Boolean(allow) });
  return true;
}

export const approvals = {
  list: () => [...pending.values()].map(({ resolve, ...rest }) => rest),
};
