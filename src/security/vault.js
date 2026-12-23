import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { paths } from '../config.js';

/**
 * Secrets at rest. A random 32-byte key is created next to the vault with
 * owner-only permissions and used with AES-256-GCM. Values never reach disk
 * in plaintext and never leave the API (only a fingerprint is exposed).
 */
const KEY = (() => {
  try {
    return Buffer.from(fs.readFileSync(paths.keyFile, 'utf8').trim(), 'hex');
  } catch {
    const k = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(paths.keyFile), { recursive: true });
    fs.writeFileSync(paths.keyFile, k.toString('hex'), { mode: 0o600 });
    return k;
  }
})();

function readAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.secretsFile, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function writeAll(obj) {
  const tmp = paths.secretsFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(tmp, paths.secretsFile);
}

export const vault = {
  set(name, value) {
    const all = readAll();
    if (value == null || value === '') { delete all[name]; writeAll(all); return; }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
    const enc = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
    all[name] = { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: enc.toString('base64') };
    writeAll(all);
  },
  get(name) {
    const all = readAll();
    const rec = all[name];
    if (!rec) return null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(rec.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(rec.data, 'base64')), decipher.final()]).toString('utf8');
    } catch { return null; }
  },
  has(name) { return Boolean(readAll()[name]); },
  names() { return Object.keys(readAll()); },
  fingerprint(name) {
    const v = this.get(name);
    if (!v) return null;
    return crypto.createHash('sha256').update(v).digest('hex').slice(0, 8) + '[' + (os.userInfo().username) + ']';
  },
};
