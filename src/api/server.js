import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { paths, Settings, DEFAULT_SETTINGS, log } from '../config.js';
import { bus } from '../core/events.js';
import { approvals, resolveApproval } from '../core/approvals.js';
import { runTurn } from '../core/orchestrator.js';
import { sessions, memories, agents, audit, mcpServers, fileVersions, dbInfo } from '../memory/store.js';
import { PROVIDER_TYPES, discoverModels, testProvider, chat, detectLocal } from '../providers/index.js';
import { listSkills, createSkill, runSkill, removeSkill, installSkill, generateSkill } from '../skills/manager.js';
import { connectServer, disconnectServer, listConnections, callTool, connectAll, describe } from '../mcp/manager.js';
import { status as skydiveStatus, probeSkydive, run as skydiveRun, activity as skydiveActivity, loadSkydive, saveSkydive } from '../skydive/index.js';
import { storageReport, pruneCache, backup, listBackups, restoreBackup, classify } from '../storage/manager.js';
import { syncNow, syncStatus, setBackend, buildBundle, backupChatNow } from '../cloud/sync.js';
import { checkUpdates, applyUpdate, dependencyHealth, version } from '../updater/manager.js';
import { systemSnapshot, topProcesses, killProcess } from '../system/monitor.js';
import { toolCatalogue, executeTool } from '../automation/tools.js';
import { vault } from '../security/vault.js';
import { ASSISTANT_MODES, ASSISTANT_TIERS, modeOf, tierOf, safeViolation, tierViolation, approvalNeeded, routineTool } from '../core/safety.js';
import { reToolInventory } from '../re/index.js';
import { computerStatus, computerInfo, computerWindows, computerUi, computerScreen, computerOcr, computerAct, computerFocus, computerSequence, shotPath } from '../computer/index.js';
import { routerConfig, routerStatus, probeReasoning, isComplexTask } from '../core/router.js';
import { ensureLocalAi } from '../core/local-ai.js';
import { featureStatus } from '../features/index.js';
import { searchSkills, installFromRegistry, uninstallSkill } from '../skills/registry.js';
import { ensureKicad, disconnectKicad, isMcpCallReadOnly } from '../features/kicad.js';
import { listAutomations, addAutomation, removeAutomation, parseWhen, parseWhenText, formatWhen, runAutomationNow } from '../features/scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(__dirname, '../../public');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wav': 'audio/wav' };

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new Error('invalid JSON body'); }
}

function sanitizeSettings(s) {
  const out = { ...s, providers: (s.providers || []).map(p => ({ ...p, hasKey: p.keyRef ? vault.has(p.keyRef) : false })) };
  if (out.router) {
    const r = { ...out.router };
    if (r.reasoning) r.reasoning = { ...r.reasoning, apiKey: '', hasKey: Boolean((r.reasoning.apiKey && r.reasoning.apiKey !== '********') || (r.reasoning.keyRef && vault.has(r.reasoning.keyRef))) };
    out.router = r;
  }
  return out;
}

/** Deep-merge the router patch; a redacted apiKey ("********" or "") keeps the stored key. */
function mergeRouter(curR, patch) {
  const cur = curR || {};
  const p = patch || {};
  const rc = cur.reasoning || {};
  const rp = p.reasoning || {};
  const nextKey = rp.apiKey === undefined ? rc.apiKey : (rp.apiKey === '********' ? rc.apiKey : rp.apiKey);
  return {
    ...cur, ...p,
    enabled: p.enabled === undefined ? cur.enabled !== false : Boolean(p.enabled),
    mode: ['auto', 'always', 'manual'].includes(p.mode) ? p.mode : (cur.mode || 'auto'),
    reasoning: { ...rc, ...rp, apiKey: nextKey || '' },
    vision: p.vision === undefined ? cur.vision !== false : Boolean(p.vision),
    visionModel: p.visionModel === undefined ? (cur.visionModel || '') : String(p.visionModel || ''),
  };
}

function routeTable() {
  const r = [];
  const add = (method, pattern, handler) => r.push({ method, pattern, handler });
  return { r, add };
}

export function createServer() {
  const { r, add } = routeTable();

  /* ------------------------------- static ------------------------------- */
  add('GET', /^\/(?!api\/)/, async (ctx) => {
    let file = path.join(PUBLIC, ctx.path === '/' ? 'index.html' : ctx.path.slice(1));
    if (!path.resolve(file).startsWith(PUBLIC)) { ctx.res.writeHead(403); return ctx.res.end('forbidden'); }
    if (!fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
    const ext = path.extname(file);
    ctx.res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(ctx.res);
  });

  /* -------------------------------- state ------------------------------- */
  add('GET', /^\/api\/state$/, async (ctx) => {
    const settings = Settings.load();
    send(ctx.res, 200, {
      version,
      settings: sanitizeSettings(settings),
      providerTypes: PROVIDER_TYPES,
      sessions: sessions.list(1),
      agents: agents.list(),
      skills: listSkills(),
      mcp: listConnections(),
      tools: toolCatalogue(),
      storage: { root: paths.root, cloud: settings.storage.cloudProvider },
      approvals: approvals.list(),
      events: bus.recent(40),
      dataRoot: paths.root,
      mode: modeOf(settings),
      tier: tierOf(settings),
      reTools: reToolInventory(),
      router: routerStatus(settings),
    });
  });

  /* --------------------------- voice recognition ---------------------------- */
  // Speech recognition in the Electron overlay is delegated to a hidden Edge helper page:
  // Electron's bundled Chromium has no speech service keys, Edge does (en-US + ta-IN).
  // Flow: page POST /voice/listen -> helper long-polls /voice/helper/next -> helper posts
  // interim/final results -> page polls /voice/state.
  const VOICE_LANGS = ['en-US', 'ta-IN'];
  const voiceJobs = new Map();
  let voiceSeq = 0, voiceHelperAt = 0;
  const voicePrune = () => { const now = Date.now(); for (const [id, j] of voiceJobs) if (now - j.at > 120000) voiceJobs.delete(id); };
  const voiceErr = (code) => code === 'not-allowed' || code === 'service-not-allowed' ? 'Microphone permission denied'
    : code === 'no-speech' ? 'No speech heard'
    : code === 'audio-capture' ? 'No microphone found'
    : code === 'language-not-supported' ? 'This language is not supported by the speech service'
    : code === 'network' ? 'Speech service unreachable'
    : code === 'helper-missing' ? 'Speech helper is not running - restart JARVIS.exe'
    : code ? 'Speech recognition error (' + code + ')' : 'Speech recognition failed';
  const voiceView = (j) => ({ id: j.id, lang: j.lang, state: j.state, text: j.text, interim: j.interim, error: j.error, level: j.state === 'listening' ? (j.level || 0) : 0, helper: Date.now() - voiceHelperAt < 2000 });
  add('POST', /^\/api\/voice\/listen$/, async (ctx) => {
    voicePrune();
    const lang = VOICE_LANGS.includes(ctx.body && ctx.body.lang) ? ctx.body.lang : 'en-US';
    const id = 'v' + Date.now().toString(36) + (++voiceSeq);
    const job = { id, lang, state: 'waiting', text: '', interim: '', error: null, level: 0, levelAt: 0, at: Date.now() };
    voiceJobs.set(id, job);
    log('voice', `job ${id} created lang=${lang}`);
    return send(ctx.res, 200, voiceView(job));
  });
  add('POST', /^\/api\/voice\/cancel$/, async (ctx) => {
    const job = voiceJobs.get(String((ctx.body && ctx.body.id) || ''));
    if (job && job.state !== 'done' && job.state !== 'error') job.state = 'cancelled';
    return send(ctx.res, 200, { ok: true });
  });
  add('POST', /^\/api\/voice\/helper\/next$/, async (ctx) => {
    voicePrune();
    voiceHelperAt = Date.now();
    const found = [...voiceJobs.values()].find(j => j.state === 'waiting');
    if (!found) return send(ctx.res, 200, { id: null });
    found.state = 'listening';
    found.at = Date.now();
    log('voice', `job ${found.id} listening lang=${found.lang}`);
    return send(ctx.res, 200, { id: found.id, lang: found.lang });
  });
  add('POST', /^\/api\/voice\/helper\/result$/, async (ctx) => {
    voiceHelperAt = Date.now();
    const b = ctx.body || {};
    const job = voiceJobs.get(String(b.id || ''));
    if (!job) return send(ctx.res, 404, { error: 'unknown voice job' });
    if (job.state === 'cancelled' || job.state === 'done' || job.state === 'error') return send(ctx.res, 200, { ok: true, state: job.state });
    if (b.error) { job.state = 'error'; job.error = voiceErr(String(b.error)); log('voice', `job ${job.id} error ${b.error} -> ${job.error}`); }
    else if (b.final != null) { job.state = 'done'; job.text = String(b.final); job.interim = ''; log('voice', `job ${job.id} final [${job.text}]`); }
    else if (b.interim != null) { job.interim = String(b.interim); }
    job.at = Date.now();
    return send(ctx.res, 200, { ok: true, state: job.state });
  });
  // Microphone loudness from the helper's meter (0..1, one short RMS sample). Kept only for
  // the job that is actually listening, so a stale sample can never drive the waveform.
  add('POST', /^\/api\/voice\/helper\/level$/, async (ctx) => {
    voiceHelperAt = Date.now();
    const b = ctx.body || {};
    const job = voiceJobs.get(String(b.id || ''));
    if (!job || job.state !== 'listening') return send(ctx.res, 200, { ok: false });
    const v = Number(b.level);
    job.level = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    job.levelAt = Date.now();
    job.at = Date.now();
    return send(ctx.res, 200, { ok: true });
  });
  add('POST', /^\/api\/voice\/helper\/end$/, async (ctx) => {
    voiceHelperAt = Date.now();
    const b = ctx.body || {};
    const job = voiceJobs.get(String(b.id || ''));
    if (job && job.state === 'listening') {
      if (b.error) { job.state = 'error'; job.error = voiceErr(String(b.error)); log('voice', `job ${job.id} ended error ${b.error} -> ${job.error}`); }
      else if (job.interim && !job.text) { job.state = 'done'; job.text = job.interim; job.interim = ''; log('voice', `job ${job.id} ended with interim [${job.text}]`); }
      else { job.state = 'done'; log('voice', `job ${job.id} ended`); }
      job.at = Date.now();
    }
    return send(ctx.res, 200, { ok: true });
  });
  add('GET', /^\/api\/voice\/state$/, async (ctx) => {
    const job = voiceJobs.get(String(ctx.query.get('id') || ''));
    if (!job) return send(ctx.res, 404, { error: 'voice job not found' });
    return send(ctx.res, 200, voiceView(job));
  });

  /* ------------------------------ settings ------------------------------ */
  add('GET', /^\/api\/settings$/, async (ctx) => send(ctx.res, 200, sanitizeSettings(Settings.load())));
  add('POST', /^\/api\/settings$/, async (ctx) => {
    const patch = ctx.body;
    const cur = Settings.load();
    const next = {
      ...cur, ...patch,
      permissions: { ...cur.permissions, ...(patch.permissions || {}) },
      storage: { ...cur.storage, ...(patch.storage || {}) },
      voice: {
        ...cur.voice, ...(patch.voice || {}),
        lang: ['en-US', 'ta-IN'].includes((patch.voice || {}).lang) ? patch.voice.lang : (['en-US', 'ta-IN'].includes(cur.voice && cur.voice.lang) ? cur.voice.lang : 'en-US'),
        mode: ((patch.voice || {}).mode !== undefined ? patch.voice.mode : cur.voice && cur.voice.mode) === true,
        wake: ((patch.voice || {}).wake !== undefined ? patch.voice.wake : cur.voice && cur.voice.wake) !== false,
        speak: ((patch.voice || {}).speak !== undefined ? patch.voice.speak : cur.voice && cur.voice.speak) !== false,
      },
      mode: ASSISTANT_MODES.includes(patch.mode) ? patch.mode : modeOf(cur),
      tier: ASSISTANT_TIERS.includes(patch.tier) ? patch.tier : tierOf(cur),
      autonomy: { ...cur.autonomy, ...(patch.autonomy || {}) },
      router: patch.router ? mergeRouter(cur.router, patch.router) : cur.router,
    };
    Settings.save(next);
    audit.log('settings.save', Object.keys(patch));
    if (next.mode !== modeOf(cur) || next.tier !== tierOf(cur)) {
      // Entering/leaving Computer Safe (or its Lockdown form) cancels any approval still waiting.
      if (next.mode === 'safe') for (const a of approvals.list()) resolveApproval(a.id, false);
      log('mode', `assistant mode -> ${next.mode}/${next.tier}`);
    }
    return send(ctx.res, 200, sanitizeSettings(next));
  });
  add('POST', /^\/api\/settings\/reset$/, async (ctx) => {
    Settings.save(structuredClone(DEFAULT_SETTINGS));
    return send(ctx.res, 200, sanitizeSettings(Settings.load()));
  });

  /* ------------------------------ providers ----------------------------- */
  add('GET', /^\/api\/providers$/, async (ctx) => {
    const s = Settings.load();
    return send(ctx.res, 200, { providers: (s.providers || []).map(p => ({ ...p, hasKey: p.keyRef ? vault.has(p.keyRef) : false })), activeProvider: s.activeProvider, types: PROVIDER_TYPES });
  });
  add('POST', /^\/api\/providers$/, async (ctx) => {
    const b = ctx.body || {};
    const type = b.type || 'custom';
    const def = PROVIDER_TYPES[type] || PROVIDER_TYPES.custom;
    const s = Settings.load();
    const id = b.id || 'prov_' + crypto.randomBytes(4).toString('hex');
    const keyRef = b.apiKey ? `${id}_key` : (b.keyRef || null);
    if (b.apiKey) vault.set(keyRef, b.apiKey);
    const entry = {
      id, type, label: b.label || def.label,
      baseUrl: b.baseUrl || def.baseUrl,
      model: b.model || (b.models && b.models[0]) || def.models[0],
      models: b.models || def.models || [],
      keyRef,
      createdAt: new Date().toISOString(),
    };
    const providers = [...(s.providers || []).filter(p => p.id !== id), entry];
    const activeProvider = s.activeProvider || id;
    Settings.save({ ...s, providers, activeProvider, activeModel: s.activeModel || entry.model });
    audit.log('provider.add', { id, type });
    return send(ctx.res, 200, { provider: { ...entry, hasKey: keyRef ? vault.has(keyRef) : false }, providerTypes: PROVIDER_TYPES });
  });
  add('DELETE', /^\/api\/providers\/([^/]+)$/, async (ctx, m) => {
    const s = Settings.load();
    const id = m[1];
    Settings.save({ ...s, providers: (s.providers || []).filter(p => p.id !== id), activeProvider: s.activeProvider === id ? null : s.activeProvider });
    return send(ctx.res, 200, { ok: true });
  });
  add('POST', /^\/api\/providers\/discover$/, async (ctx) => {
    const s = Settings.load();
    const p = (s.providers || []).find(x => x.id === ctx.body.id);
    if (!p) return send(ctx.res, 404, { error: 'provider not found' });
    const models = await discoverModels(p);
    if (Array.isArray(models)) {
      const providers = s.providers.map(x => x.id === p.id ? { ...x, models } : x);
      Settings.save({ ...s, providers });
      return send(ctx.res, 200, { models });
    }
    return send(ctx.res, 200, { error: models.error, models: p.models || [] });
  });
  add('POST', /^\/api\/providers\/test$/, async (ctx) => {
    const s = Settings.load();
    const p = (s.providers || []).find(x => x.id === ctx.body.id);
    if (!p) return send(ctx.res, 404, { error: 'provider not found' });
    try { return send(ctx.res, 200, await testProvider({ ...p, model: ctx.body.model || p.model })); }
    catch (e) { return send(ctx.res, 200, { ok: false, error: e.message }); }
  });
  add('POST', /^\/api\/providers\/activate$/, async (ctx) => {
    const s = Settings.load();
    const p = (s.providers || []).find(x => x.id === ctx.body.id);
    if (!p) return send(ctx.res, 404, { error: 'provider not found' });
    Settings.save({ ...s, activeProvider: p.id, activeModel: ctx.body.model || p.model });
    return send(ctx.res, 200, { ok: true, activeProvider: p.id, activeModel: ctx.body.model || p.model });
  });
  add('POST', /^\/api\/providers\/detect$/, async (ctx) => send(ctx.res, 200, { found: await detectLocal() }));

  /* -------------------------------- chat -------------------------------- */
  add('POST', /^\/api\/chat$/, async (ctx) => {
    const { message, sessionId, agent = 'main' } = ctx.body || {};
    if (!message || !String(message).trim()) return send(ctx.res, 400, { error: 'message required' });
    ctx.res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const emit = (evt) => ctx.res.write('data: ' + JSON.stringify(evt) + '\n\n');
    emit({ type: 'start', agent });
    try {
      // Make sure the local Ollama model is up before a turn (starts it if it was stopped).
      await ensureLocalAi().catch(() => {});
      const out = await runTurn({ sessionId, input: String(message), agentId: agent, onEvent: emit, voice: Boolean(ctx.body && ctx.body.voice) });
      emit({ type: 'done', ...out });
    } catch (e) {
      log('chat', 'error', e.message);
      emit({ type: 'error', error: e.message });
    }
    ctx.res.end();
  });

  /* ------------------------------ sessions ------------------------------ */
  add('GET', /^\/api\/sessions$/, async (ctx) => send(ctx.res, 200, { sessions: sessions.list(100) }));
  // Single chat: there is only ever one session. POST returns it (creating it if empty); DELETE is refused.
  add('POST', /^\/api\/sessions$/, async (ctx) => {
    const cur = sessions.list(1)[0] || sessions.create(ctx.body.title || 'New session', ctx.body.agent || 'main');
    return send(ctx.res, 200, { session: cur, single: true });
  });
  add('GET', /^\/api\/sessions\/([^/]+)$/, async (ctx, m) => {
    const s = sessions.get(m[1]);
    if (!s) return send(ctx.res, 404, { error: 'not found' });
    return send(ctx.res, 200, { session: s, messages: sessions.messages(s.id) });
  });
  add('DELETE', /^\/api\/sessions\/([^/]+)$/, async (ctx, m) => send(ctx.res, 403, { error: 'The single chat is cleared automatically when J.A.R.V.I.S shuts down; it cannot be deleted by hand.' }));

  /* ------------------------------- memory ------------------------------- */
  add('GET', /^\/api\/memory$/, async (ctx) => {
    const q = ctx.query.get('q');
    return send(ctx.res, 200, { memories: q ? memories.search(q, 20) : memories.list({ limit: 200 }), count: memories.count() });
  });
  add('POST', /^\/api\/memory$/, async (ctx) => {
    const m = memories.add({ text: ctx.body.text, kind: ctx.body.kind || 'fact', project: ctx.body.project || null, tags: ctx.body.tags || [] });
    return send(ctx.res, 200, { memory: m });
  });
  add('DELETE', /^\/api\/memory\/([^/]+)$/, async (ctx, m) => { memories.remove(m[1]); return send(ctx.res, 200, { ok: true }); });

  /* ------------------------------- agents ------------------------------- */
  add('GET', /^\/api\/agents$/, async (ctx) => send(ctx.res, 200, { agents: agents.list() }));
  add('POST', /^\/api\/agents$/, async (ctx) => send(ctx.res, 200, { agent: agents.create(ctx.body) }));
  add('PATCH', /^\/api\/agents\/([^/]+)$/, async (ctx, m) => {
    const a = agents.update(m[1], ctx.body);
    return a ? send(ctx.res, 200, { agent: a }) : send(ctx.res, 404, { error: 'not found' });
  });
  add('DELETE', /^\/api\/agents\/([^/]+)$/, async (ctx, m) => send(ctx.res, 200, { ok: agents.remove(m[1]) }));

  /* ------------------------------- skills ------------------------------- */
  add('GET', /^\/api\/skills$/, async (ctx) => send(ctx.res, 200, { skills: listSkills() }));
  add('POST', /^\/api\/skills$/, async (ctx) => send(ctx.res, 200, { skill: createSkill(ctx.body) }));
  add('POST', /^\/api\/skills\/install$/, async (ctx) => {
    try { return send(ctx.res, 200, { skill: await installSkill(ctx.body.source) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('POST', /^\/api\/skills\/generate$/, async (ctx) => {
    try { return send(ctx.res, 200, { skill: await generateSkill(ctx.body.description) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('POST', /^\/api\/skills\/([^/]+)\/run$/, async (ctx, m) => {
    try { return send(ctx.res, 200, await runSkill(m[1], ctx.body.input)); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('DELETE', /^\/api\/skills\/([^/]+)$/, async (ctx, m) => send(ctx.res, 200, { ok: removeSkill(m[1]) }));

  /* --------------------------- skills.sh registry -------------------------- */
  add('GET', /^\/api\/skills\/registry\/search$/, async (ctx) => {
    const q = ctx.query.get('q') || ctx.query.get('query') || '';
    try { return send(ctx.res, 200, { query: q, results: await searchSkills(q, Number(ctx.query.get('limit')) || 8) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('POST', /^\/api\/skills\/registry\/install$/, async (ctx) => {
    const ref = ctx.body && (ctx.body.ref || ctx.body.query || ctx.body.source);
    try { return send(ctx.res, 200, { installed: await installFromRegistry(ref) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  // DELETE /api/skills/:id already removes both code and skills.sh instruction skills (matched by id or name).

  /* ------------------- features: overview + automations ------------------- */
  add('GET', /^\/api\/features$/, async (ctx) => send(ctx.res, 200, { features: await featureStatus() }));
  add('GET', /^\/api\/automations$/, async (ctx) => send(ctx.res, 200, { automations: listAutomations().map(a => ({ ...a, whenText: a.nextAt ? formatWhen(a.nextAt) : null })) }));
  add('POST', /^\/api\/automations$/, async (ctx) => {
    try {
      const b = ctx.body || {};
      const when = typeof b.when === 'string' ? parseWhenText(b.when) : parseWhen(b.when || { in: b.in, at: b.at, every: b.every });
      if (!when) throw new Error('Could not read the time. Try "in 10 minutes", "6:30 pm" or "every day at 8 am".');
      const item = addAutomation({ task: b.task, when, repeat: b.repeat, name: b.name });
      return send(ctx.res, 200, { automation: { ...item, whenText: formatWhen(item.nextAt) } });
    } catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('DELETE', /^\/api\/automations\/([^/]+)$/, async (ctx, m) => send(ctx.res, 200, { ok: removeAutomation(m[1]) }));
  add('POST', /^\/api\/automations\/([^/]+)\/run$/, async (ctx, m) => {
    try { return send(ctx.res, 200, await runAutomationNow(m[1])); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });

  /* --------------------------------- mcp -------------------------------- */
  add('GET', /^\/api\/mcp$/, async (ctx) => send(ctx.res, 200, { servers: listConnections() }));
  add('POST', /^\/api\/mcp$/, async (ctx) => send(ctx.res, 200, { server: mcpServers.add(ctx.body) }));
  add('POST', /^\/api\/mcp\/kicad\/connect$/, async (ctx) => {
    try { const k = await ensureKicad(); return send(ctx.res, 200, { ok: true, id: k.server.id, live: k.live, toolCount: k.toolCount }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('POST', /^\/api\/mcp\/kicad\/disconnect$/, async (ctx) => send(ctx.res, 200, disconnectKicad()));
  add('POST', /^\/api\/mcp\/([^/]+)\/connect$/, async (ctx, m) => {
    try { return send(ctx.res, 200, { connection: await connectServer(m[1]) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('POST', /^\/api\/mcp\/([^/]+)\/disconnect$/, async (ctx, m) => send(ctx.res, 200, { ok: disconnectServer(m[1]) }));
  add('GET', /^\/api\/mcp\/([^/]+)$/, async (ctx, m) => send(ctx.res, 200, { connection: describe(m[1]) }));
  add('POST', /^\/api\/mcp\/([^/]+)\/call$/, async (ctx, m) => {
    try { return send(ctx.res, 200, { result: await callTool(m[1], ctx.body.tool, ctx.body.args) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('DELETE', /^\/api\/mcp\/([^/]+)$/, async (ctx, m) => { disconnectServer(m[1]); mcpServers.remove(m[1]); return send(ctx.res, 200, { ok: true }); });
  add('POST', /^\/api\/mcp\/connect-all$/, async (ctx) => send(ctx.res, 200, { results: await connectAll() }));

  /* ------------------------------- skydive ------------------------------ */
  add('GET', /^\/api\/skydive$/, async (ctx) => send(ctx.res, 200, { status: skydiveStatus(), activity: skydiveActivity() }));
  add('POST', /^\/api\/skydive\/config$/, async (ctx) => send(ctx.res, 200, { status: saveSkydive({ ...loadSkydive(), ...ctx.body }) }));
  add('POST', /^\/api\/skydive\/probe$/, async (ctx) => send(ctx.res, 200, { status: await probeSkydive({ ...loadSkydive(), ...(ctx.body || {}) }) }));
  add('POST', /^\/api\/skydive\/run$/, async (ctx) => {
    try { return send(ctx.res, 200, { result: await skydiveRun(ctx.body) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });

  /* ------------------------------- storage ------------------------------ */
  add('GET', /^\/api\/storage$/, async (ctx) => send(ctx.res, 200, { report: storageReport(), backups: listBackups(), sync: syncStatus() }));
  add('POST', /^\/api\/storage\/prune$/, async (ctx) => send(ctx.res, 200, { pruned: pruneCache(ctx.body.maxAgeHours ?? 72, ctx.body.quotaMb ?? 512) }));
  add('POST', /^\/api\/storage\/backup$/, async (ctx) => send(ctx.res, 200, { backup: backup(ctx.body.label || 'manual') }));
  add('POST', /^\/api\/storage\/restore$/, async (ctx) => {
    try { return send(ctx.res, 200, { restore: restoreBackup(ctx.body.name) }); }
    catch (e) { return send(ctx.res, 400, { error: e.message }); }
  });
  add('POST', /^\/api\/storage\/classify$/, async (ctx) => send(ctx.res, 200, { class: classify(ctx.body.path) }));

  /* -------------------------------- sync -------------------------------- */
  add('POST', /^\/api\/sync$/, async (ctx) => send(ctx.res, 200, await syncNow()));
  add('POST', /^\/api\/sync\/backend$/, async (ctx) => send(ctx.res, 200, { state: setBackend(ctx.body) }));
  // Back up the single RAM chat to the configured Storage -> Cloud Sync target (local folder / custom folder / WebDAV).
  add('POST', /^\/api\/chat\/backup$/, async (ctx) => send(ctx.res, 200, await backupChatNow()));
  add('GET', /^\/api\/chat\/backup$/, async (ctx) => send(ctx.res, 200, { chat: syncStatus().chatBackup || null }));
  add('GET', /^\/api\/sync\/bundle$/, async (ctx) => {
    const b = buildBundle();
    ctx.res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="jarvis-bundle.json"' });
    ctx.res.end(JSON.stringify(b));
  });

  /* ------------------------------- updates ------------------------------ */
  add('GET', /^\/api\/updates$/, async (ctx) => send(ctx.res, 200, { ...(await checkUpdates()), deps: await dependencyHealth() }));
  add('POST', /^\/api\/updates\/apply$/, async (ctx) => send(ctx.res, 200, await applyUpdate({ confirmed: Boolean(ctx.body.confirmed) })));

  /* ------------------------------- system ------------------------------- */
  add('GET', /^\/api\/system$/, async (ctx) => send(ctx.res, 200, { system: await systemSnapshot(), processes: await topProcesses(12), audit: audit.list(30) }));
  add('POST', /^\/api\/system\/kill$/, async (ctx) => send(ctx.res, 200, await killProcess(ctx.body.id)));

  /* ----------------------------- automation ----------------------------- */
  add('POST', /^\/api\/tools\/run$/, async (ctx) => {
    const name = ctx.body.tool;
    const args = ctx.body.args || {};
    const settings = Settings.load();
    const mode = modeOf(settings), tier = tierOf(settings);
    const dangerous = toolCatalogue().find(t => t.name === name)?.dangerous;
    if (mode === 'safe') {
      const why = safeViolation(name, args);
      if (why) return send(ctx.res, 403, { error: why, blocked: true, mode, tier });
    }
    // Computer Safe · Lockdown form refuses every dangerous tool outright (no prompt).
    const locked = tierViolation({ mode, tier }, dangerous, name);
    if (locked) return send(ctx.res, 403, { error: locked, blocked: true, mode, tier });
    if (approvalNeeded({ mode, tier }, dangerous, name, args || {}) && !(name === 'mcp_call' && isMcpCallReadOnly(args?.server, args?.tool))) {
      const { requestApproval } = await import('../core/approvals.js');
      const ok = await requestApproval({ tool: name, args, reason: 'Computer Safe Guard: manual run from Automation' });
      if (!ok) return send(ctx.res, 403, { error: 'denied', mode, tier });
    }
    return send(ctx.res, 200, { result: await executeTool(name, args, {}), mode, tier });
  });
  add('GET', /^\/api\/tools$/, async (ctx) => send(ctx.res, 200, { tools: toolCatalogue() }));
  add('GET', /^\/api\/audit$/, async (ctx) => send(ctx.res, 200, { audit: audit.list(Number(ctx.query.get('limit') || 100)) }));

  /* ----------------------------- approvals ------------------------------ */
  add('GET', /^\/api\/approvals$/, async (ctx) => send(ctx.res, 200, { approvals: approvals.list() }));
  add('POST', /^\/api\/approvals\/([^/]+)$/, async (ctx, m) => send(ctx.res, 200, { ok: resolveApproval(m[1], ctx.body.allow) }));

  /* -------------------------------- events ------------------------------ */
  add('GET', /^\/api\/events$/, async (ctx) => {
    ctx.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    ctx.res.write(': connected\n\n');
    const off = bus.subscribe((evt) => { try { ctx.res.write('data: ' + JSON.stringify(evt) + '\n\n'); } catch {} });
    const ping = setInterval(() => { try { ctx.res.write(': ping\n\n'); } catch {} }, 25000);
    ctx.req.on('close', () => { off(); clearInterval(ping); });
  });

  /* ------------------------------ computer use ------------------------------ */
  add('GET', /^\/api\/computer\/shot\/([^/]+)$/, async (ctx, m) => {
    const file = shotPath(m[1]);
    if (!file) return send(ctx.res, 404, { error: 'screenshot not found' });
    ctx.res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(ctx.res);
  });
  add('GET', /^\/api\/computer$/, async (ctx) => send(ctx.res, 200, await computerStatus()));
  add('GET', /^\/api\/computer\/windows$/, async (ctx) => send(ctx.res, 200, await computerWindows()));
  add('POST', /^\/api\/computer\/info$/, async (ctx) => send(ctx.res, 200, await computerInfo()));
  add('POST', /^\/api\/computer\/ui$/, async (ctx) => send(ctx.res, 200, await computerUi(ctx.body || {})));
  add('POST', /^\/api\/computer\/screen$/, async (ctx) => {
    const b = ctx.body || {};
    return send(ctx.res, 200, await computerScreen({ annotate: b.annotate === true, ocr: b.ocr === true, region: b.region, window: b.window, name: b.name, scale: b.scale }));
  });
  add('POST', /^\/api\/computer\/ocr$/, async (ctx) => send(ctx.res, 200, await computerOcr(ctx.body || {})));
  add('POST', /^\/api\/computer\/act$/, async (ctx) => send(ctx.res, 200, await computerAct(ctx.body || {})));
  add('POST', /^\/api\/computer\/focus$/, async (ctx) => send(ctx.res, 200, await computerFocus(ctx.body || {})));
  add('POST', /^\/api\/computer\/sequence$/, async (ctx) => send(ctx.res, 200, await computerSequence(ctx.body || {})));

  /* -------------------------------- router ------------------------------- */
  add('GET', /^\/api\/router$/, async (ctx) => {
    const s = Settings.load();
    const probe = await probeReasoning(s);
    return send(ctx.res, 200, { ...routerStatus(s), probe });
  });
  add('POST', /^\/api\/router$/, async (ctx) => {
    const s = Settings.load();
    const next = { ...s, router: mergeRouter(s.router, ctx.body || {}) };
    Settings.save(next);
    audit.log('router.save', Object.keys(ctx.body || {}));
    const probe = await probeReasoning(next);
    return send(ctx.res, 200, { ...routerStatus(next), probe });
  });
  add('POST', /^\/api\/router\/probe$/, async (ctx) => {
    const s = Settings.load();
    return send(ctx.res, 200, { probe: await probeReasoning(s, 3000), ...routerStatus(s) });
  });
  add('POST', /^\/api\/router\/classify$/, async (ctx) => {
    const text = String((ctx.body || {}).text || '');
    return send(ctx.res, 200, { text, complex: isComplexTask(text) });
  });

  add('GET', /^\/api\/health$/, async (ctx) => send(ctx.res, 200, { ok: true, version, root: paths.root, uptime: process.uptime() }));

  return (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const match = r.find(x => x.method === req.method && x.pattern.test(pathname));
    if (!match) return send(res, 404, { error: 'not found', path: pathname });
    const m = pathname.match(match.pattern);
    readBody(req).then(body => {
      match.handler({ req, res, body, query: url.searchParams, path: pathname }, m).catch(e => {
        log('api', 'error', e.message);
        if (!res.headersSent) send(res, 500, { error: e.message });
        else try { res.end(); } catch {}
      });
    }).catch(e => send(res, 400, { error: e.message }));
  };
}

export const serverVersion = version;
