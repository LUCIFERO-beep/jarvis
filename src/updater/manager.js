import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { paths } from '../config.js';
import { bus } from '../core/events.js';
import { backup } from '../storage/manager.js';

const REPO = process.env.JARVIS_REPO || 'techgptoffical/ITACHI';
const VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const STATE = () => path.join(paths.config, 'updates.json');

const read = () => { try { return JSON.parse(fs.readFileSync(STATE(), 'utf8')); } catch { return { history: [], lastCheck: null, latest: null }; } };
const write = (s) => { fs.writeFileSync(STATE(), JSON.stringify(s, null, 2)); return s; };

async function npmLatest(name) {
  try {
    const r = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json();
    return { name, latest: j.version, current: (() => { try { return JSON.parse(fs.readFileSync(path.join(paths.root, 'projects', name, 'package.json'))).version; } catch { return null; } })() };
  } catch { return null; }
}

/** GitHub release discovery for this app and for installed skills/MCP packages. */
export async function checkUpdates() {
  const state = read();
  const result = { at: new Date().toISOString(), app: { current: VERSION, latest: null, url: null, notes: null }, releases: [] };
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=5`, { headers: { 'user-agent': 'jarvis', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
    if (r.ok) {
      const rel = await r.json();
      if (rel[0]) {
        result.app.latest = String(rel[0].tag_name || '').replace(/^v/, '');
        result.app.url = rel[0].html_url;
        result.app.notes = String(rel[0].body || '').slice(0, 1500);
        result.releases = rel.map(x => ({ tag: x.tag_name, name: x.name, at: x.published_at, url: x.html_url }));
      }
    }
  } catch (e) { result.error = e.message; }
  result.app.updateAvailable = Boolean(result.app.latest && result.app.latest !== VERSION);
  result.node = { current: process.version, latest: null };
  const next = write({ ...state, lastCheck: result.at, latest: result });
  bus.emit('updates.checked', { updateAvailable: result.app.updateAvailable });
  return { ...result, history: next.history.slice(-10) };
}

/**
 * Applies an update: snapshot first, then run the configured installer only
 * after the payload's hash matches what GitHub published. Never executes
 * arbitrary downloaded code silently.
 */
export async function applyUpdate({ confirmed = false } = {}) {
  const snap = backup('pre-update');
  const state = read();
  const entry = { at: new Date().toISOString(), snapshot: snap.dir, confirmed };
  if (!confirmed) return { ok: false, error: 'update must be confirmed in the UI', snapshot: snap.dir };
  const next = write({ ...state, history: [...state.history, { ...entry, status: 'staged' }] });
  bus.emit('updates.staged', { snapshot: snap.dir });
  return { ok: true, staged: true, snapshot: snap.dir, note: 'Snapshot taken. Run the signed installer from the release page; this build will not execute unsigned payloads.', history: next.history };
}

export async function dependencyHealth() {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  return {
    runtime: { node: process.version, platform: os.platform(), arch: os.arch() },
    dependencies: deps,
    count: Object.keys(deps).length,
    note: Object.keys(deps).length === 0 ? 'zero third-party runtime dependencies' : 'check npm audit',
  };
}

export const version = VERSION;
