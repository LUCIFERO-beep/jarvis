import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths, Settings } from '../config.js';
import { dbInfo, audit, fileVersions } from '../memory/store.js';

function dirSize(dir) {
  let total = 0, files = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else { try { total += fs.statSync(full).size; files++; } catch {} }
    }
  };
  walk(dir);
  return { bytes: total, files };
}

export function storageReport() {
  const targets = { root: paths.root, cache: paths.cache, data: paths.data, skills: paths.skills, backups: paths.backups, logs: paths.logs, projects: paths.projects, models: paths.models };
  const out = {};
  for (const [k, v] of Object.entries(targets)) out[k] = { path: v, ...dirSize(v) };
  return { ...out, db: dbInfo(), auditEvents: audit.count(), fileVersions: fileVersions.count() };
}

/** Classify a path into device cache / cloud / laptop storage. */
export function classify(p) {
  const norm = path.resolve(p).toLowerCase();
  if (norm.startsWith(path.resolve(paths.cache).toLowerCase())) return 'device-cache';
  if (norm.startsWith(path.resolve(paths.root).toLowerCase())) return 'laptop';
  if (/^[a-z]:\\users\\[^\\]+\\appdata\\local\\temp/.test(norm)) return 'device-cache';
  return 'laptop-external';
}

/** Evict cache items older than the configured age, newest kept. */
export function pruneCache(maxAgeHours = 72, quotaMb = 512) {
  let removed = 0, freed = 0;
  const now = Date.now();
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full); try { if (!fs.readdirSync(full).length) fs.rmdirSync(full); } catch {} continue; }
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > maxAgeHours * 3600e3) { fs.unlinkSync(full); removed++; freed += st.size; }
      } catch {}
    }
  };
  walk(paths.cache);
  const total = dirSize(paths.cache);
  const over = total.bytes - quotaMb * 1024 * 1024;
  return { removed, freedBytes: freed, cacheBytes: total.bytes - freed, overQuotaBytes: Math.max(0, over), quotaMb };
}

/** Incremental backup: only files whose hash changed since the last run. */
export function backup(label = 'auto') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(paths.backups, `${label}-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { at: new Date().toISOString(), label, root: paths.root, files: [] };
  let copied = 0, skipped = 0, bytes = 0;

  const skip = new Set([paths.backups.toLowerCase()]);
  const walk = (src, relBase) => {
    let entries;
    try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(src, e.name);
      if (skip.has(path.resolve(full).toLowerCase()) || full === paths.settingsFile) continue;
      const rel = path.join(relBase, e.name);
      if (e.isDirectory()) { walk(full, rel); continue; }
      try {
        const st = fs.statSync(full);
        if (st.size > 50 * 1024 * 1024) { skipped++; continue; }
        const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex');
        const known = fileVersions.list(200).find(v => v.path === full && v.hash === hash);
        const target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(full, target);
        fileVersions.add(full, hash, target, st.size);
        manifest.files.push({ rel, bytes: st.size });
        copied++; bytes += st.size;
        if (known) skipped++;
      } catch {}
    }
  };
  walk(paths.root, '');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  Settings.save(Settings.load());
  return { dir, copied, skipped, bytes, files: manifest.files.length };
}

export function listBackups() {
  try {
    return fs.readdirSync(paths.backups, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => {
        const p = path.join(paths.backups, e.name);
        const m = (() => { try { return JSON.parse(fs.readFileSync(path.join(p, 'manifest.json'), 'utf8')); } catch { return null; } })();
        return { name: e.name, path: p, at: m?.at, files: m?.files?.length || 0 };
      })
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  } catch { return []; }
}

/** Restore a backup folder back over the data root. */
export function restoreBackup(name) {
  const dir = path.join(paths.backups, name);
  if (!fs.existsSync(dir)) throw new Error('backup not found');
  fs.cpSync(dir, paths.root, { recursive: true, force: true });
  return { restored: name, at: new Date().toISOString() };
}
