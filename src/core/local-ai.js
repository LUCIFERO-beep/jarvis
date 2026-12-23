import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Settings, log } from '../config.js';

/**
 * Local AI resilience: J.A.R.V.I.S runs its fast model on Ollama, so a stopped Ollama
 * must not leave chat and voice mode silent. Every call checks the configured local
 * Ollama endpoint; if it is down and an ollama.exe is installed, `ollama serve` is
 * started hidden (detached) and waited for. Once up it stays up; the server also runs
 * this on a timer, so a reboot or a crashed Ollama heals itself.
 */

async function probe(url, ms = 1500) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return r.status > 0;
  } catch { return false; }
}

function findOllamaExe() {
  const local = process.env.LOCALAPPDATA || '';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const candidates = [
    process.env.OLLAMA_EXE,
    local && path.join(local, 'Programs', 'Ollama', 'ollama.exe'),
    path.join(pf, 'Ollama', 'ollama.exe'),
  ].filter(Boolean);
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch { /* next */ } }
  return null;
}

const state = { starting: null, lastStartAttempt: 0, lastLogAt: 0, restarts: 0 };

async function startOllama() {
  const exe = findOllamaExe();
  if (!exe) return { started: false, error: 'ollama.exe not found' };
  if (state.starting) return state.starting;
  state.starting = (async () => {
    try {
      const child = spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      state.lastStartAttempt = Date.now();
      log('ai', `Ollama was not answering; started "${exe} serve" (pid ${child.pid || '?'})`);
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 300));
        if (await probe('http://127.0.0.1:11434/api/tags', 800)) { state.restarts++; return { started: true, pid: child.pid }; }
      }
      return { started: true, ready: false };
    } catch (e) {
      return { started: false, error: e.message };
    } finally {
      state.starting = null;
    }
  })();
  return state.starting;
}

/**
 * Make sure configured local Ollama providers are answering. Fast when healthy
 * (one ~2 ms localhost probe); starts `ollama serve` when down (at most once a minute).
 * Returns a list of actions taken.
 */
export async function ensureLocalAi(settings = Settings.load()) {
  const actions = [];
  const ollamas = (settings.providers || []).filter(p => p.enabled !== false && p.type === 'ollama');
  if (!ollamas.length) return actions;
  for (const p of ollamas) {
    const base = String(p.baseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
    let host = '';
    try { host = new URL(base).hostname; } catch { continue; }
    if (!/^(127\.|localhost$|::1$|\[::1\]$)/i.test(host)) continue;
    if (await probe(base + '/api/tags', 1200)) continue;
    // Down. If another call is starting it, wait for that; otherwise start (throttled).
    if (!state.starting && Date.now() - state.lastStartAttempt < 60_000) {
      actions.push({ provider: p.id, baseUrl: base, action: 'skipped-throttled' });
      continue;
    }
    const r = state.starting ? await state.starting : await startOllama();
    if (r.error && Date.now() - state.lastLogAt > 10 * 60_000) {
      state.lastLogAt = Date.now();
      log('ai', `Ollama at ${base} is down and could not be started: ${r.error}`);
    }
    actions.push({ provider: p.id, baseUrl: base, ...r });
  }
  return actions;
}

/** Is the local Ollama endpoint currently answering? */
export async function ollamaUp(baseUrl = 'http://127.0.0.1:11434') {
  return probe(String(baseUrl).replace(/\/$/, '') + '/api/tags', 1200);
}
