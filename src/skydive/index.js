import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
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
 *
 * v1.9.6: OpenSkydive's installed Windows brain is a WebSocket app server
 * (127.0.0.1:8765) with no REST API. The same brain ships a CLI agent loop
 * (`python -B -m openskydive.cli run --live --provider ollama:<model>`), so
 * when the REST bridge is absent J.A.R.V.I.S drives that brain natively:
 * screen capture, SendInput clicks/keys, line-command parsing and its own
 * safety gate. Local Ollama supplies the vision-language planner model.
 */
const FILE = () => path.join(paths.config, 'skydive.json');

const DEFAULTS = {
  enabled: false,
  baseUrl: process.env.JARVIS_SKYDIVE_URL || 'http://127.0.0.1:3000',
  paths: { health: '/api/health', agents: '/api/agents', run: '/api/agents/run', stt: '/api/stt', sessions: '/api/sessions' },
  auth: { header: 'authorization', keyRef: 'skydive' },
  decider: 'auto',
  stt: { provider: 'browser', model: 'whisper-1', language: 'en' },
  nativeModel: '',      // '' = auto-pick an installed Ollama vision model
  nativeMaxTurns: 12,
  nativeMaxSeconds: 480,
  nativeModels: [],
  nativeVision: null,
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
    'C:\\Program Files (x86)\\OpenSkydive',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenSkydive'),
  ].filter(Boolean);
  return candidates.filter(p => { try { return fs.existsSync(p); } catch { return false; } });
}

/**
 * Locate the installed OpenSkydive brain that we can run as a native agent loop.
 * Returns { home, python, cli } or null. The bundled Python holds the package.
 */
export function nativeInstall() {
  const homes = [...new Set(detectedInstall())];
  for (const home of homes) {
    const pyCandidates = process.platform === 'win32'
      ? [path.join(home, 'brain', 'python', 'python.exe'), path.join(home, 'python', 'python.exe'), path.join(home, 'python.exe')]
      : [path.join(home, 'brain', 'python', 'bin', 'python3'), path.join(home, 'bin', 'python3'), '/usr/bin/python3'];
    const siteCandidates = process.platform === 'win32'
      ? [path.join(home, 'brain', 'python', 'Lib', 'site-packages', 'openskydive', 'cli.py'), path.join(home, 'Lib', 'site-packages', 'openskydive', 'cli.py')]
      : [path.join(home, 'brain', 'python', 'lib', 'site-packages', 'openskydive', 'cli.py'), path.join(home, 'lib', 'site-packages', 'openskydive', 'cli.py')];
    const python = pyCandidates.find(p => { try { return fs.existsSync(p); } catch { return false; } });
    const cli = siteCandidates.find(p => { try { return fs.existsSync(p); } catch { return false; } }) || (python ? siteCandidates[0] : null);
    if (python && cli && fs.existsSync(cli)) return { home, python, cli };
  }
  return null;
}

/* ------------------------- local vision model (Ollama) ------------------------- */

const OLLAMA_URL = () => process.env.JARVIS_OLLAMA_URL || 'http://127.0.0.1:11434';

export async function ollamaModels(timeout = 2000) {
  try {
    const r = await fetch(OLLAMA_URL() + '/api/tags', { signal: AbortSignal.timeout(timeout) });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.models || []).map(m => m.name).filter(Boolean);
  } catch { return []; }
}

const VISION_RE = /(?:qwen3?-?vl|qwen2\.5vl|llava|minicpm-v|moondream|gemma3|granite3\.2-vision|internvl|phi-?4|vision|-vl[:@])/i;

/** Rank an Ollama model for OpenSkydive's screenshot planner; -1 means unusable. */
function visionRank(name) {
  if (!name || /embed/i.test(name)) return -1;
  // qwen3-vl thinking tags (qwen3-vl:4b, *-thinking*) spend the whole token budget on
  // reasoning and never emit command lines; only the -instruct tags work as planners.
  if (/^qwen3-vl[:@]/i.test(name) && !/instruct/i.test(name)) return -1;
  if (!VISION_RE.test(name)) return -1;
  if (!/instruct/i.test(name)) return 1;
  // Live bench: qwen3-vl:4b-instruct follows OpenSkydive's line protocol and emits done "summary"
  // in one turn (~90 s/turn on CPU); 2b-instruct is kept as fallback for very small machines
  // because it drifts into `task done 1`. Other instruct-tagged vision models rank below both.
  const size = parseFloat((name.match(/(\d+(?:\.\d+)?)b/i) || [0, 0])[1]);
  if (/^qwen3-vl[:@]/i.test(name)) return size >= 4 ? 5 : size >= 2 ? 3 : 2;
  return 4;
}

export function pickVisionModel(models, preferred = '') {
  const list = Array.isArray(models) ? models : [];
  if (preferred) {
    const want = preferred.startsWith('ollama:') ? preferred.slice(7) : preferred;
    const hit = list.find(m => m === preferred || m === want);
    if (hit && visionRank(hit) > 0) return hit;
  }
  const ranked = list.filter(m => visionRank(m) > 0);
  if (!ranked.length) return null;
  // Higher rank first; among equals, the smaller parameter count (faster prompt eval on CPU/4 GB GPUs);
  // then alphabetical so the choice is stable across Ollama restarts.
  ranked.sort((a, b) => {
    const r = visionRank(b) - visionRank(a);
    if (r) return r;
    const sa = parseFloat((a.match(/(\d+(?:\.\d+)?)b/i) || [0, 999])[1]);
    const sb = parseFloat((b.match(/(\d+(?:\.\d+)?)b/i) || [0, 999])[1]);
    return sa - sb || a.localeCompare(b);
  });
  return ranked[0];
}

/** Load the planner model into Ollama and keep it warm so the agent's first turn is not a cold start. */
async function warmOllama(model, timeout = 120000) {
  try {
    const r = await fetch(OLLAMA_URL() + '/api/generate', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt: 'ok', stream: false, keep_alive: '10m', options: { num_predict: 1, temperature: 0 } }),
      signal: AbortSignal.timeout(timeout),
    });
    return r.ok;
  } catch { return false; }
}

/**
 * Local SSE keep-alive relay in front of Ollama's OpenAI-compatible endpoint.
 *
 * OpenSkydive reads the model's HTTP stream with a fixed 60 s read timeout, while a
 * vision prefill on a CPU-only (or partially offloaded) machine can take longer
 * before Ollama emits its first token. The relay answers with 200 + text/event-stream
 * immediately, sends an SSE comment every 8 s to keep the read alive, then pipes
 * Ollama's real stream through unchanged. Listens on loopback only, one run at a time.
 */
function startKeepaliveProxy() {
  return new Promise((resolve) => {
    const upstreamBase = OLLAMA_URL().replace(/\/$/, '') + '/v1';
    const active = new Set();
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url || '')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"only POST /v1/chat/completions is relayed"}}');
        return;
      }
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', async () => {
        const body = Buffer.concat(chunks);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': keep-alive\n\n');
        const beat = setInterval(() => { try { res.write(': keep-alive\n\n'); } catch { /* closed */ } }, 8000);
        active.add(beat);
        const abort = new AbortController();
        const onClose = () => abort.abort();
        res.on('close', onClose);
        try {
          const r = await fetch(upstreamBase + '/chat/completions', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: abort.signal,
          });
          if (!r.ok || !r.body) {
            const t = await r.text().catch(() => '');
            res.write(`data: ${JSON.stringify({ error: { message: `ollama HTTP ${r.status}: ${t.slice(0, 300)}` } })}\n\n`);
            res.write('data: [DONE]\n\n');
          } else {
            const reader = r.body.getReader();
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              res.write(Buffer.from(value));
            }
          }
        } catch (e) {
          if (!abort.signal.aborted) {
            try { res.write(`data: ${JSON.stringify({ error: { message: 'relay: ' + e.message } })}\n\n`); res.write('data: [DONE]\n\n'); } catch { /* closed */ }
          }
        } finally {
          clearInterval(beat); active.delete(beat);
          res.removeListener('close', onClose);
          try { res.end(); } catch { /* closed */ }
        }
      });
    });
    server.on('error', () => resolve(null));
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ url: `http://127.0.0.1:${port}/v1`, close: () => { for (const b of active) clearInterval(b); active.clear(); try { server.close(); } catch { /* closed */ } } });
    });
  });
}

/** Parse the printed agent transcript of `openskydive run` into a compact result. */
export function parseNativeOutput(text) {
  const out = { status: null, turns: 0, commands: 0, summary: '', lastCommand: '', doneLine: '', says: [], error: '', timedOut: false };
  const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim()).filter(Boolean);
  for (const line of lines) {
    const body = line.replace(/^\[\s*[\d.]+\]\s*/, '');
    let m = body.match(/^result:\s+(\w+)\s+after\s+(\d+)\s+turn\(s\),\s+(\d+)\s+command\(s\)(?::\s*(.*))?$/);
    if (m) {
      out.status = m[1].toLowerCase();
      out.turns = Number(m[2]) || 0;
      out.commands = Number(m[3]) || 0;
      out.summary = (m[4] || '').replace(/\s*\[[^\]]*\]\s*$/, '').trim();
      continue;
    }
    m = body.match(/^done\s+"([\s\S]*)"$/);
    if (m) { out.doneLine = m[1]; continue; }
    m = body.match(/^say(?::\s*)?"([\s\S]*)"/);
    if (m) { out.says.push(m[1]); continue; }
    m = body.match(/^cmd\s+\d+\.\d+\s+(.+)$/);
    if (m) { out.lastCommand = m[1]; continue; }
    if (/^error\b|^provider error|^Traceback|Error:/i.test(body)) { out.error = out.error ? out.error + ' | ' + body : body; }
  }
  if (!out.summary && out.doneLine) out.summary = out.doneLine;
  if (!out.summary && out.says.length) out.summary = out.says[out.says.length - 1];
  return out;
}

function killTree(child) {
  if (!child || !child.pid) return;
  try { child.kill(); } catch { /* already gone */ }
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* best effort */ }
  }
}

/**
 * Drive the installed OpenSkydive brain natively on a live desktop task.
 * Returns { via: 'openskydive-native', ok, status, summary, text, turns, commands, model, ms }
 * or { ok:false, noModel:true, error } when no vision planner is installed.
 */
export async function runNative({ task, model = null, onProgress = null, dryRun = false } = {}) {
  const cleanTask = String(task || '').trim();
  if (!cleanTask) return { ok: false, noModel: false, error: 'no task given' };
  const inst = nativeInstall();
  if (!inst) return { ok: false, noModel: false, error: 'No local OpenSkydive install found (looked in ' + detectedInstall().join(', ') + ')' };
  const cfg = loadSkydive();
  const models = await ollamaModels();
  const pick = pickVisionModel(models, model || cfg.nativeModel);
  if (!pick) {
    const why = cfg.nativeModel
      ? `Ollama model "${cfg.nativeModel}" is not installed (installed: ${models.join(', ') || 'none'}). Pull it with: ollama pull ${cfg.nativeModel}`
      : `no vision-capable Ollama model is installed (installed: ${models.join(', ') || 'none'}). Pull one with: ollama pull qwen3-vl:2b-instruct`;
    return { ok: false, noModel: true, error: why, model: null, models };
  }

  const runsDir = path.join(paths.data, 'skydive', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const maxTurns = Math.max(1, Math.min(40, Number(cfg.nativeMaxTurns) || 12));
  const maxSeconds = Math.max(30, Math.min(900, Number(cfg.nativeMaxSeconds) || 240));
  // Small VLMs drift into the task-list command (`task done 1`) instead of `done "..."` and
  // re-issue steps that already show ok in Confirmed commands. Restate the closing line and
  // the no-repeat rule; leaving `done` allowed in the same turn as the last action matters.
  const taskText = [
    cleanTask,
    '',
    'When the whole task is complete, write the final command on its own line as: done "short summary of what you did"',
    'If Confirmed commands already show a step as ok, do not repeat it; if the screenshot shows the result, finish with done.',
  ].join('\n');
  const args = [
    '-B', '-m', 'openskydive.cli', 'run',
    '--provider', 'ollama:' + pick,
    '--text', taskText,
    ...(dryRun ? ['--dry-run'] : ['--live', '--yes-live', '--no-confirm']),
    '--quiet',
    '--max-turns', String(maxTurns),
    '--capture-backend', 'mss',
    '--runs-dir', runsDir,
  ];
  // Cold-loading a 2-4B VLM takes longer than the provider's 60 s read timeout;
  // warm it in Ollama first so the agent's first turn sees a hot model.
  await warmOllama(pick);
  const started = Date.now();
  // The brain's bundled config defaults are fine; cwd is our own data dir (no stray openskydive.toml).
  // USERPROFILE/HOME point at an isolated OpenSkydive home so its task list (tasks.sqlite) starts
  // clean per run and never mixes with the user's own OpenSkydive sessions.
  const cwd = path.join(paths.data, 'skydive');
  const home = path.join(cwd, 'home');
  // A fresh OpenSkydive home per run: tasks.sqlite would otherwise carry earlier runs' task
  // list ("#1 [active] ...") into the new prompt and confuse the planner.
  try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* locked file on Windows: best effort */ }
  fs.mkdirSync(home, { recursive: true });
  const proxy = await startKeepaliveProxy();
  const env = {
    ...process.env,
    NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1',
    PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1',
    USERPROFILE: home, HOME: home,
    // OpenSkydive's own wall-clock cap defaults to 120 s, shorter than the CPU vision turns
    // need; line it up with our kill timer and turn cap.
    OPENSKYDIVE_MAX_SECONDS: String(maxSeconds),
    OPENSKYDIVE_MAX_TURNS: String(maxTurns),
    ...(proxy ? { OPENSKYDIVE_OLLAMA_BASE_URL: proxy.url, OPENSKYDIVE_ALLOW_CLEARTEXT_BASE_URL: '1' } : {}),
  };

  const result = await new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let done = false;
    let child;
    try {
      child = spawn(inst.python, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: -1, output: '', timedOut: false, spawnError: e.message });
    }
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, maxSeconds * 1000);
    const onData = (chunk) => {
      const s = chunk.toString('utf8');
      output += s;
      if (output.length > 240000) output = output.slice(-200000);
      for (const line of s.split(/\r?\n/)) {
        const m = line.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').match(/^\[\s*[\d.]+\]\s+(cmd\s+\d+\.\d+\s+.+|turn\s+\d+:.*|say:\s*.*)$/);
        if (m && onProgress) { try { onProgress(m[1].trim()); } catch { /* listener error */ } }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const finish = (code, extra = {}) => {
      if (done) return; done = true;
      clearTimeout(timer);
      resolve({ code, output, timedOut, ...extra });
    };
    child.on('error', (e) => finish(-1, { spawnError: e.message }));
    child.on('close', (code) => finish(code));
  });
  if (proxy) proxy.close();

  const ms = Date.now() - started;
  const parsed = parseNativeOutput(result.output);
  parsed.timedOut = result.timedOut;
  const ok = !result.timedOut && parsed.status === 'done';
  let summary = parsed.summary;
  if (!summary && ok) summary = cleanTask + ' (completed; OpenSkydive printed no summary)';
  let error = '';
  if (result.spawnError) error = 'Could not start OpenSkydive: ' + result.spawnError;
  else if (result.timedOut) error = `OpenSkydive did not finish within ${maxSeconds}s and was stopped`;
  else if (!ok) error = parsed.error || (parsed.status
    ? `OpenSkydive ended as "${parsed.status}" after ${parsed.turns} turn(s) and ${parsed.commands} command(s)${parsed.summary ? ': ' + parsed.summary : ''}`
    : `OpenSkydive exited with code ${result.code} without a result`);
  else if (parsed.error && /provider error/i.test(parsed.error)) { /* provider hiccup already recovered per logs */ }

  const text = String(result.output || '').slice(-6000);
  const session = {
    at: Date.now(), task: cleanTask, via: 'openskydive-native', ms, ok,
    model: pick, status: parsed.status || (ok ? 'done' : 'failed'),
    turns: parsed.turns, commands: parsed.commands,
    summary: String(summary || error || '').slice(0, 600),
    ...(error ? { error: error.slice(0, 600) } : {}),
  };
  try { const fresh = loadSkydive(); saveSkydive({ ...fresh, sessions: [...(fresh.sessions || []), session] }); } catch { /* history best effort */ }
  log('skydive', `native run ${ok ? 'done' : 'failed'} model=${pick} turns=${parsed.turns} commands=${parsed.commands} ms=${ms}`);
  bus.emit('skydive.run', { ok, model: pick, turns: parsed.turns, commands: parsed.commands, ms });
  return { via: 'openskydive-native', ok, status: parsed.status || (ok ? 'done' : 'failed'), summary: summary || '', text: text || summary || error, model: pick, turns: parsed.turns, commands: parsed.commands, ms, error };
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
  const inst = nativeInstall();
  const models = inst ? await ollamaModels() : [];
  const visionModel = pickVisionModel(models, cfg.nativeModel);
  const native = { installed: Boolean(inst), home: inst?.home || null, python: inst?.python || null, ollamaModels: models, visionModel, ready: Boolean(inst && visionModel) };
  const next = saveSkydive({
    ...cfg,
    paths: { ...cfg.paths, ...(found.find(f => f.kind === 'health') ? { health: found.find(f => f.kind === 'health').path } : {}), ...(found.find(f => f.kind === 'agents') ? { agents: found.find(f => f.kind === 'agents').path } : {}) },
    enabled: found.length > 0,
    nativeModels: models,
    nativeVision: visionModel,
    lastProbe: { at: new Date().toISOString(), baseUrl: cfg.baseUrl, reachable: found.length > 0, native },
    capabilities: found,
  });
  bus.emit('skydive.probe', { reachable: found.length > 0, nativeReady: native.ready });
  return next;
}

export function status() {
  const cfg = loadSkydive();
  const inst = nativeInstall();
  return {
    ...cfg,
    reachable: Boolean(cfg.lastProbe?.reachable),
    installs: detectedInstall(),
    localBridge: true,
    native: {
      available: Boolean(inst),
      home: inst?.home || null,
      python: inst?.python || null,
      model: pickVisionModel(cfg.nativeModels || [], cfg.nativeModel) || cfg.nativeModel || cfg.nativeVision || null,
      models: cfg.nativeModels || [],
      maxTurns: cfg.nativeMaxTurns,
      maxSeconds: cfg.nativeMaxSeconds,
    },
  };
}

/**
 * Run a task through OpenSkydive: REST bridge when reachable, otherwise the
 * installed native OpenSkydive brain (CLI agent loop + local vision model),
 * otherwise the legacy single-shot local model.
 */
export async function run({ task, agent = 'main', provider = null, model = null } = {}) {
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
      log('skydive', 'remote failed, trying native/local:', e.message);
    }
  }
  if (nativeInstall()) {
    const nat = await runNative({ task, model: model || null });
    if (!nat.noModel) return nat;
    log('skydive', 'native runner unavailable:', nat.error);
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
