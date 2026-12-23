import fs from 'node:fs';
import path from 'node:path';
import { paths, Settings, log } from '../config.js';
import { bus } from '../core/events.js';
import { chat } from '../providers/index.js';

/**
 * OpenSkydive bridge.
 *
 * OpenSkydive deployments differ, so the bridge is configuration-driven:
 * a base URL, a health path, an agents path and a run path. It probes the
 * documented shapes first and remembers whatever answered, so the dashboard
 * shows real capabilities instead of guesses.
 */
const FILE = () => path.join(paths.config, 'skydive.json');

const DEFAULTS = {
  enabled: false,
  baseUrl: process.env.JARVIS_SKYDIVE_URL || 'http://127.0.0.1:3000',
  paths: { health: '/api/health', agents: '/api/agents', run: '/api/agents/run', stt: '/api/stt', sessions: '/api/sessions' },
  auth: { header: 'authorization', keyRef: 'skydive' },
  decider: 'auto',
  stt: { provider: 'browser', model: 'whisper-1', language: 'en' },
  lastProbe: null,
  capabilities: [],
  sessions: [],
};

export function loadSkydive() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE(), 'utf8')) }; }
  catch { return structuredClone(DEFAULTS); }
}
export function saveSkydive(cfg) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const clean = { ...cfg, sessions: (cfg.sessions || []).slice(-40) };
  fs.writeFileSync(FILE(), JSON.stringify(clean, null, 2));
  return clean;
}

function detectedInstall() {
  const candidates = [
    process.env.OPENSKYDIVE_HOME,
    path.join(paths.root, 'openskydive'),
    'C:\\OpenSkydive',
    'C:\\Program Files\\OpenSkydive',
  ].filter(Boolean);
  return candidates.filter(p => { try { return fs.existsSync(p); } catch { return false; } });
}

async function probe(url, timeout = 2500) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: r.ok, status: r.status, json, text: text.slice(0, 400) };
  } catch (e) { return { ok: false, error: e.message }; }
}

const HEALTH_SHAPES = ['/api/health', '/health', '/healthz', '/api/status', '/v1/health'];
const AGENT_SHAPES = ['/api/agents', '/agents', '/api/assistants', '/api/v1/agents'];

export async function probeSkydive(cfg = loadSkydive()) {
  const found = [];
  for (const p of HEALTH_SHAPES) {
    const r = await probe(cfg.baseUrl.replace(/\/$/, '') + p);
    if (r.ok) { found.push({ kind: 'health', path: p, sample: r.json || r.text }); break; }
  }
  for (const p of AGENT_SHAPES) {
    const r = await probe(cfg.baseUrl.replace(/\/$/, '') + p);
    if (r.ok) { found.push({ kind: 'agents', path: p, count: Array.isArray(r.json) ? r.json.length : Array.isArray(r.json?.agents) ? r.json.agents.length : null, sample: r.json }); break; }
  }
  const next = saveSkydive({
    ...cfg,
    paths: { ...cfg.paths, ...(found.find(f => f.kind === 'health') ? { health: found.find(f => f.kind === 'health').path } : {}), ...(found.find(f => f.kind === 'agents') ? { agents: found.find(f => f.kind === 'agents').path } : {}) },
    enabled: found.length > 0,
    lastProbe: { at: new Date().toISOString(), baseUrl: cfg.baseUrl, reachable: found.length > 0 },
    capabilities: found,
  });
  bus.emit('skydive.probe', { reachable: found.length > 0 });
  return next;
}

export function status() {
  const cfg = loadSkydive();
  return {
    ...cfg,
    reachable: Boolean(cfg.lastProbe?.reachable),
    installs: detectedInstall(),
    localBridge: true,
  };
}

/** Run a task through OpenSkydive when reachable; otherwise execute locally with the tool agent. */
export async function run({ task, agent = 'main', provider = null, model = null }) {
  const cfg = loadSkydive();
  if (cfg.enabled && cfg.lastProbe?.reachable) {
    const headers = { 'content-type': 'application/json' };
    try {
      const r = await fetch(cfg.baseUrl.replace(/\/$/, '') + cfg.paths.run, {
        method: 'POST', headers,
        body: JSON.stringify({ task, agent, provider, model }),
        signal: AbortSignal.timeout(120000),
      });
      const body = await r.text();
      const session = { at: Date.now(), task, via: 'skydive', status: r.status, body: body.slice(0, 2000) };
      saveSkydive({ ...cfg, sessions: [...cfg.sessions, session] });
      return { via: 'skydive', ok: r.ok, status: r.status, result: body.slice(0, 4000) };
    } catch (e) {
      log('skydive', 'remote failed, local fallback:', e.message);
    }
  }
  const settings = Settings.load();
  const p = (settings.providers || []).find(x => x.id === (provider || settings.activeProvider)) || settings.providers?.[0];
  if (!p) return { via: 'local', ok: false, error: 'no provider configured' };
  const started = Date.now();
  const res = await chat({
    provider: { ...p, model: model || p.model },
    system: 'You are the execution decider of an autonomous agent. Plan the task in numbered steps, then answer with the final result. Be concise.',
    messages: [{ role: 'user', content: task }],
    maxTokens: 1500,
  });
  const session = { at: Date.now(), task, via: 'local-bridge', ms: Date.now() - started, model: p.model };
  saveSkydive({ ...cfg, sessions: [...(cfg.sessions || []), session] });
  return { via: 'local-bridge', ok: true, result: res.text, model: p.model, ms: session.ms };
}

export function activity() {
  const cfg = loadSkydive();
  return (cfg.sessions || []).slice(-30).reverse();
}
