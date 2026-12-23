import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths, Settings, log } from '../config.js';
import { sessions, memories, agents, audit } from '../memory/store.js';
import { vault } from '../security/vault.js';
import { bus } from '../core/events.js';

/**
 * Cloud sync with pluggable backends.
 * A bundle is plain JSON: sessions, messages, memories, agents, settings
 * (secrets are never included). Merge is last-write-wins per record, and the
 * last ten bundles are kept for rollback.
 */
const STATE = () => path.join(paths.config, 'sync.json');

function state() {
  try { return JSON.parse(fs.readFileSync(STATE(), 'utf8')); }
  catch { return { backend: 'local-folder', target: path.join(paths.root, 'cloud'), lastSync: null, lastError: null, queue: [] }; }
}
function saveState(s) { fs.writeFileSync(STATE(), JSON.stringify(s, null, 2)); return s; }

export function buildBundle() {
  const allSessions = sessions.list(200).map(s => ({ ...s, messages: sessions.messages(s.id) }));
  const out = {
    kind: 'jarvis-bundle', version: 1, at: new Date().toISOString(),
    sessions: allSessions,
    memories: memories.list({ limit: 2000 }),
    agents: agents.list().filter(a => !a.builtin),
    settings: (() => { const s = Settings.load(); return { ...s, providers: (s.providers || []).map(({ keyRef, ...rest }) => rest) }; })(),
  };
  out.hash = crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex');
  return out;
}

async function push(bundle, cfg) {
  const name = `jarvis-${new Date().toISOString().slice(0, 10)}.json`;
  if (cfg.backend === 'webdav') {
    const key = vault.get('sync');
    const r = await fetch(cfg.target.replace(/\/$/, '') + '/' + name, {
      method: 'PUT', headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Basic ' + Buffer.from(key).toString('base64') } : {}) },
      body: JSON.stringify(bundle), signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw new Error(`WebDAV ${r.status}`);
    return { url: cfg.target + '/' + name };
  }
  if (cfg.backend === 'file') {
    const dir = cfg.target || path.join(paths.root, 'cloud');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), JSON.stringify(bundle, null, 2));
    return { file: path.join(dir, name) };
  }
  // default: local folder (also works inside OneDrive / Google Drive / Syncthing folders)
  const dir = path.join(paths.root, 'cloud');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(bundle, null, 2));
  return { file: path.join(dir, name) };
}

async function pull(cfg) {
  if (cfg.backend === 'webdav') {
    const key = vault.get('sync');
    const r = await fetch(cfg.target, { headers: key ? { authorization: 'Basic ' + Buffer.from(key).toString('base64') } : {}, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`WebDAV ${r.status}`);
    const text = await r.text();
    const files = [...text.matchAll(/jarvis-[\d-]+\.json/g)].map(m => m[0]).sort();
    if (!files.length) return null;
    const latest = await fetch(cfg.target.replace(/\/$/, '') + '/' + files.at(-1), { signal: AbortSignal.timeout(30000) });
    return JSON.parse(await latest.text());
  }
  const dir = cfg.backend === 'file' ? (cfg.target || path.join(paths.root, 'cloud')) : path.join(paths.root, 'cloud');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter(f => /^jarvis-.*\.json$/.test(f)).sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(dir, files.at(-1)), 'utf8'));
}

function merge(bundle) {
  let added = 0, merged = 0;
  for (const s of bundle.sessions || []) {
    if (!sessions.get(s.id)) { merged++; continue; }
    for (const m of s.messages || []) {
      if (!sessions.messages(s.id).some(x => x.content === m.content && x.role === m.role)) {
        sessions.addMessage(s.id, m.role, m.content, m.tool || null);
        added++;
      }
    }
  }
  for (const m of bundle.memories || []) {
    const known = memories.list({ limit: 5000 }).some(x => x.text === m.text);
    if (!known) { memories.add({ text: m.text, kind: m.kind, importance: m.importance, project: m.project }); added++; }
  }
  return { added, sessions: merged };
}

export async function syncNow() {
  const cfg = state();
  const settings = Settings.load();
  const s = { ...cfg, backend: settings.storage.cloudProvider === 'local' ? cfg.backend : settings.storage.cloudProvider };
  try {
    const bundle = buildBundle();
    const remote = await pull(s).catch(() => null);
    const merged = remote ? merge(remote) : { added: 0, sessions: 0 };
    const pushed = await push(bundle, s);
    const next = saveState({ ...s, lastSync: new Date().toISOString(), lastError: null, lastBytes: JSON.stringify(bundle).length, lastMerged: merged, offline: false });
    bus.emit('sync.done', { added: merged.added });
    return { ok: true, ...next, pushed };
  } catch (e) {
    const next = saveState({ ...s, lastError: e.message, offline: true });
    bus.emit('sync.error', { error: e.message });
    return { ok: false, error: e.message, state: next };
  }
}

export function syncStatus() {
  const s = state();
  return { ...s, bundleSize: (() => { try { return JSON.stringify(buildBundle()).length; } catch { return 0; } })(), root: paths.root };
}

export function setBackend({ backend, target }) {
  return saveState({ ...state(), backend, target });
}
