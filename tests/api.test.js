import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startFakeProvider } from './fixtures/fake-provider.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-api-'));
process.env.JARVIS_DATA_DIR = dir;
process.env.JARVIS_QUIET = '1';
process.env.JARVIS_REPO = 'techgptoffical/ITACHI';

let fake, server, base, jarvis;

before(async () => {
  fake = await startFakeProvider({ toolOnce: true });
  const { createServer } = await import('../src/api/server.js');
  const handler = createServer();
  server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  jarvis = base;
});

after(async () => {
  await new Promise(r => server.close(r));
  await fake.close();
});

const get = async (p) => (await fetch(base + p)).json();
const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json();

test('health endpoint answers', async () => {
  const h = await get('/api/health');
  assert.equal(h.ok, true);
  assert.ok(h.version);
});

test('state exposes agents, tools and provider types', async () => {
  const s = await get('/api/state');
  assert.ok(s.agents.length >= 9);
  assert.ok(s.tools.some(t => t.name === 'shell'));
  assert.ok(s.providerTypes.openai);
  assert.ok(s.skills !== undefined);
});

test('settings round-trip and permissions merge', async () => {
  const saved = await post('/api/settings', { userName: 'Tony', permissions: { confirmDestructive: false } });
  assert.equal(saved.userName, 'Tony');
  assert.equal(saved.permissions.confirmDestructive, false);
  assert.equal(saved.permissions.allowShell, true);
});

test('speech recognition accepts English and Tamil only, and voice jobs round-trip', async () => {
  const ta = await post('/api/settings', { voice: { lang: 'ta-IN' } });
  assert.equal(ta.voice.lang, 'ta-IN');
  const hi = await post('/api/settings', { voice: { lang: 'hi-IN' } });
  assert.equal(hi.voice.lang, 'ta-IN');
  const en = await post('/api/settings', { voice: { lang: 'en-US' } });
  assert.equal(en.voice.lang, 'en-US');

  const job = await post('/api/voice/listen', { lang: 'ta-IN' });
  assert.equal(job.lang, 'ta-IN');
  assert.equal(job.state, 'waiting');
  const next = await post('/api/voice/helper/next', {});
  assert.equal(next.id, job.id);
  assert.equal(next.lang, 'ta-IN');
  await post('/api/voice/helper/result', { id: job.id, interim: 'vanakkam' });
  let st = await get('/api/voice/state?id=' + job.id);
  assert.equal(st.interim, 'vanakkam');
  await post('/api/voice/helper/result', { id: job.id, final: 'vanakkam jarvis' });
  st = await get('/api/voice/state?id=' + job.id);
  assert.equal(st.state, 'done');
  assert.equal(st.text, 'vanakkam jarvis');

  // Unknown language falls back to English; a cancelled job ignores a late result.
  const bad = await post('/api/voice/listen', { lang: 'hi-IN' });
  assert.equal(bad.lang, 'en-US');
  await post('/api/voice/cancel', { id: bad.id });
  await post('/api/voice/helper/result', { id: bad.id, final: 'should be ignored' });
  st = await get('/api/voice/state?id=' + bad.id);
  assert.equal(st.state, 'cancelled');
  assert.equal(st.text, '');
});

test('v1.6.0 voice mode + minimize: voice settings, mic level meter, ambient line and host wiring', async () => {
  // Voice mode options round-trip and are sanitised to booleans; language stays EN/TA.
  let r = await post('/api/settings', { voice: { wake: false, speak: false, mode: true } });
  assert.equal(r.voice.wake, false);
  assert.equal(r.voice.speak, false);
  assert.equal(r.voice.mode, true);
  assert.equal(r.voice.lang, 'en-US');
  r = await post('/api/settings', { voice: { wake: 'yes', speak: 0, mode: 'on' } });
  assert.equal(r.voice.wake, true);
  assert.equal(r.voice.speak, true);
  assert.equal(r.voice.mode, false);
  await post('/api/settings', { voice: { wake: true, speak: true } });

  // Microphone loudness is accepted only for a job that is actually listening, clamped to 0..1.
  const job = await post('/api/voice/listen', { lang: 'en-US' });
  const early = await post('/api/voice/helper/level', { id: job.id, level: 0.9 });
  assert.equal(early.ok, false);
  assert.equal((await get('/api/voice/state?id=' + job.id)).level, 0);
  const next = await post('/api/voice/helper/next', {});
  assert.equal(next.id, job.id);
  assert.equal((await post('/api/voice/helper/level', { id: job.id, level: 0.734 })).ok, true);
  assert.equal((await get('/api/voice/state?id=' + job.id)).level, 0.734);
  await post('/api/voice/helper/level', { id: job.id, level: 7 });
  assert.equal((await get('/api/voice/state?id=' + job.id)).level, 1);
  await post('/api/voice/helper/level', { id: job.id, level: 'loud' });
  assert.equal((await get('/api/voice/state?id=' + job.id)).level, 0);
  await post('/api/voice/cancel', { id: job.id });
  await post('/api/voice/helper/level', { id: job.id, level: 0.5 });
  assert.equal((await get('/api/voice/state?id=' + job.id)).level, 0);

  // Static wiring: ambient line, minimize hotkey (ITACHI-style collapse, not hide), wake-word +
  // speech-output voice mode, helper microphone meter.
  const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  const main = read('desktop/electron/main.cjs');
  assert.match(main, /ambientRect\(\)/);
  assert.match(main, /overlay:set-minimized/);
  assert.match(main, /Control\+Alt\+Shift\+H[\s\S]{0,220}overlay:toggle-minimize/);
  assert.match(main, /Control\+Alt\+Shift\+E[\s\S]{0,220}overlay:exit-voice/);
  assert.match(main, /autoplay-policy/);
  const preload = read('desktop/electron/preload.cjs');
  assert.match(preload, /setMinimized/);
  assert.match(preload, /onToggleMinimize/);
  assert.match(preload, /onExitVoice/);
  const html = read('public/index.html');
  assert.match(html, /id="ambientLine"/);
  assert.match(html, /id="ambientBars"/);
  assert.match(html, /id="btnMinimize"/);
  assert.match(html, /id="btnVoiceMode"/);
  assert.match(html, /name="voiceWake"/);
  assert.match(html, /name="voiceSpeak"/);
  const app = read('public/app.js');
  assert.match(app, /const VOICE_WAKE_RE/);
  assert.match(app, /function speakReply\(/);
  assert.match(app, /function setMinimized\(/);
  assert.match(app, /SpeechSynthesisUtterance/);
  assert.match(app, /function ambientFrame\(/);
  assert.match(read('public/eye.js'), /setLevel\(v\)/);
  assert.match(read('public/voice-helper.js'), /\/api\/voice\/helper\/level/);
  assert.match(read('public/voice-helper.js'), /getUserMedia/);

  // v1.6.0 follow-up: a natural phrase with the wake name at the end, the friendly failure
  // text for voice mode, and provider fallback when the active provider is not running.
  assert.match(app, /function extractWake\(/);
  assert.match(app, /function voiceFailureText\(/);
  assert.match(app, /provider-fallback/);
  assert.match(read('src/core/orchestrator.js'), /route: 'provider-fallback'/);
  const { chat } = await import('../src/providers/index.js');
  await assert.rejects(
    () => chat({ provider: { id: 'dead', type: 'custom', label: 'Dead Gateway', baseUrl: 'http://127.0.0.1:9/v1', model: 'none', keyRef: null }, messages: [{ role: 'user', content: 'hi' }] }),
    /Cannot reach Dead Gateway at http:\/\/127\.0\.0\.1:9\/v1/
  );

  // The wake-name matcher itself (evaluated from the page source against sample transcripts).
  const vm = await import('node:vm');
  const fnSrc = app.slice(app.indexOf('const VOICE_WAKE_RE'), app.indexOf('function voiceFailureText'));
  const ctx = vm.createContext({});
  vm.runInContext(fnSrc + '; this.extractWake = extractWake;', ctx);
  assert.equal(ctx.extractWake('Hey, how are you, Jarvis?').rest, 'how are you?');
  assert.equal(ctx.extractWake('Jarvis, what time is it?').rest, 'what time is it?');
  assert.equal(ctx.extractWake('hey jarvis open youtube').rest, 'open youtube');
  assert.equal(ctx.extractWake('Jarvis.').rest, '');
  assert.equal(ctx.extractWake('what is the time'), null);
  assert.equal(ctx.extractWake('jarvis').rest, '');
});

test('assistant modes: Computer Safe blocks destructive tools and No Restriction runs without approval', async () => {
  const safe = await post('/api/settings', { mode: 'safe' });
  assert.equal(safe.mode, 'safe');
  const bad = await post('/api/settings', { mode: 'chaos' });
  assert.equal(bad.mode, 'safe');

  // Computer Safe refuses a catastrophic shell command immediately (no approval prompt).
  const blocked = await fetch(base + '/api/tools/run', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'shell', args: { command: 'shutdown /s /t 0' } }),
  });
  assert.equal(blocked.status, 403);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.blocked, true);
  assert.match(blockedBody.error, /Computer Safe Mode blocked/);

  // No Restriction runs a dangerous tool directly without waiting for approval.
  const unrestricted = await post('/api/settings', { mode: 'unrestricted' });
  assert.equal(unrestricted.mode, 'unrestricted');
  const state = await get('/api/state');
  assert.equal(state.mode, 'unrestricted');
  const ran = await post('/api/tools/run', { tool: 'shell', args: { command: 'echo jarvis-mode-ok' } });
  assert.equal(ran.mode, 'unrestricted');
  assert.equal(ran.result.ok, true);
  assert.match(ran.result.stdout, /jarvis-mode-ok/);

  // Sharingan mode: accepted, lists the RE tools, and runs dangerous tools without asking.
  const sh = await post('/api/settings', { mode: 'sharingan' });
  assert.equal(sh.mode, 'sharingan');
  const shState = await get('/api/state');
  assert.equal(shState.mode, 'sharingan');
  for (const t of ['re_analyze', 're_strings', 're_disasm']) assert.ok(shState.tools.some(x => x.name === t), t + ' listed');
  assert.ok(shState.reTools && Array.isArray(shState.reTools.disassemblers));
  const shRun = await post('/api/tools/run', { tool: 'shell', args: { command: 'echo sharingan-ok' } });
  assert.equal(shRun.mode, 'sharingan');
  assert.match(shRun.result.stdout, /sharingan-ok/);

  // Back to safe for the rest of the suite.
  await post('/api/settings', { mode: 'safe' });
});

test('every mode has two switchable forms: tier sanitization, Lockdown blocks all dangerous tools, awakened eye', async () => {
  // Invalid tiers fall back to standard; the default is standard.
  const def = await get('/api/settings');
  assert.equal(def.tier, 'standard');
  const bad = await post('/api/settings', { tier: 'overdrive' });
  assert.equal(bad.tier, 'standard');
  const st0 = await get('/api/state');
  assert.equal(st0.tier, 'standard');

  // Computer Safe · Guard (standard): a dangerous but non-catastrophic tool is allowed to reach the approval prompt.
  await post('/api/settings', { mode: 'safe', tier: 'standard' });
  // Computer Safe · Lockdown (awakened): every dangerous tool is refused outright with 403 and no prompt.
  const aw = await post('/api/settings', { mode: 'safe', tier: 'awakened' });
  assert.equal(aw.mode, 'safe');
  assert.equal(aw.tier, 'awakened');
  assert.equal((await get('/api/state')).tier, 'awakened');
  const locked = await fetch(base + '/api/tools/run', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'fs_write', args: { path: path.join(os.tmpdir(), 'jarvis-lockdown-should-not-exist.txt'), content: 'x' } }),
  });
  assert.equal(locked.status, 403);
  const lockedBody = await locked.json();
  assert.equal(lockedBody.blocked, true);
  assert.equal(lockedBody.tier, 'awakened');
  assert.match(lockedBody.error, /Lockdown blocked fs_write/);
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'jarvis-lockdown-should-not-exist.txt')), false);
  // Read-only tools still work in Lockdown.
  const ro = await post('/api/tools/run', { tool: 'fs_list', args: { path: os.tmpdir() } });
  assert.equal(ro.tier, 'awakened');
  assert.ok(Array.isArray(ro.result.entries));
  // Catastrophic shell is still blocked in Lockdown as well.
  const cat = await fetch(base + '/api/tools/run', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'shell', args: { command: 'shutdown /s /t 0' } }),
  });
  assert.equal(cat.status, 403);

  // Awakened form is accepted in every mode and does not loosen unrestricted / sharingan.
  for (const mode of ['unrestricted', 'sharingan']) {
    const r = await post('/api/settings', { mode, tier: 'awakened' });
    assert.equal(r.mode, mode);
    assert.equal(r.tier, 'awakened');
    const ran = await post('/api/tools/run', { tool: 'shell', args: { command: 'echo form-ok' } });
    assert.equal(ran.tier, 'awakened');
    assert.match(ran.result.stdout, /form-ok/);
  }

  // Eye + UI wiring: tier switch, setTier, awakened sentinel, CSS forms.
  const eye = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  assert.match(eye, /get tier\(\) \{ return state\.tier; \}/);
  assert.match(eye, /function setTier\(t\) \{/);
  assert.match(eye, /const awk = state\.tier === 'awakened';/);
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /async function setTier\(tier\) \{/);
  assert.match(app, /tier: f\.get\('tier'\) === 'awakened' \? 'awakened' : 'standard'/);
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="tierSwitch"/);
  assert.match(html, /<select name="tier">/);
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  for (const m of ['safe', 'unrestricted', 'sharingan']) assert.match(css, new RegExp(`body\\.mode-${m}\\.tier-awakened \\.frame`));

  // Back to the default form for the rest of the suite.
  await post('/api/settings', { mode: 'safe', tier: 'standard' });
});

test('Arcode local gateway is a provider type, and the eye shaders dissolve before the canvas edge', async () => {
  const { PROVIDER_TYPES } = await import('../src/providers/index.js');
  assert.equal(PROVIDER_TYPES.arcode.baseUrl, 'http://127.0.0.1:8768/v1');
  assert.equal(PROVIDER_TYPES.arcode.style, 'openai');
  assert.ok(PROVIDER_TYPES.arcode.models.includes('koboldcpp/L3-8B-Stheno-v3.2'));
  const types = await get('/api/providers');
  assert.ok(types.types && types.types.arcode);

  // v1.5.7: the deep-click glows/flares/rings must fade at the canvas border (no visible square)
  // and the flash glow must stay inside the canvas instead of R.v*4.2.
  const eye = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  assert.match(eye, /float edgeFade\(\) \{/);
  assert.equal((eye.match(/edgeFade\(\)/g) || []).length >= 6, true);
  assert.equal(/quad\('glow', X\.v - R\.v/.test(eye), false);
  assert.match(eye, /if \(flash > \.004\) quad\('glow', X\.v - gRad, Y\.v - gRad, gRad \* 2, gRad \* 2/);
  assert.match(eye, /rHud = Math\.min\(W, H\) \* \.34/);
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /#hudEye \{[^}]*height: clamp\(300px, 60vh, 540px\)/);

  // v1.5.8: local Ollama requests keep the model loaded between replies (fast follow-ups).
  const providers = fs.readFileSync(new URL('../src/providers/index.js', import.meta.url), 'utf8');
  assert.match(providers, /keep_alive: '30m'/);
});

let re;
before(async () => { re = await import('../src/re/index.js'); });

test('eye shader sentinel: Sharingan pinwheel only renders in Sharingan mode', async () => {
  const src = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  // Exactly 0/1/2 sentinel in the unused fourth uMood channel (0 plain, 1 Mangekyō, 2 Eternal);
  // the shader and draw() must agree.
  assert.match(src, /mood = \[flood, 0, 0, sharingan \? \(awk \? 2 : 1\) : 0\]/);
  assert.match(src, /let mood = \[0, 0, 0, 0\]/);
  assert.match(src, /uMood\.w > \.5 \? 0\. : uC\.w/);
  assert.match(src, /if \(uMood\.w > \.5 && uMood\.w < 1\.5\) \{/);
  assert.match(src, /if \(uMood\.w > 1\.5\) \{/);
  assert.equal(/uMood\.w > 700|731/.test(src), false);
  // v1.5.9: Eternal is Madara Uchiha's real Mangekyō geometry drawn INSTEAD of Kakashi's wheel:
  // a 23-point pinwheel-arm polygon, ring "eyes" at radius 0.60 / 0.20 with thickness 0.10,
  // solid pupil 0.187, black iris border 0.933..1.0, and three gap bars for the awakened (Eternal) sentinel.
  assert.match(src, /float madaraArm\(vec2 q\)/);
  assert.match(src, /const vec2 A\[23\] = vec2\[23\]\(/);
  assert.match(src, /vec2\(0\.007, 0\.836\), vec2\(0\.161, 0\.713\)/);
  assert.match(src, /float ring = abs\(length\(q - vec2\(0\.0, 0\.600\)\) - 0\.200\) - 0\.050;/);
  assert.match(src, /float dM = r0m - \.187;/);
  assert.match(src, /if \(uMood\.w >= 1\.9\) \{/);
  assert.match(src, /mood = \[flood, 0, 0, sharingan \? \(awk \? 2 : 1\) : 0\];/);
  assert.match(src, /dM = min\(dM, max\(abs\(pG\.x\) - \.2333, \.6667 - pG\.y\)\);/);
  assert.match(src, /dM = min\(dM, abs\(r0m - \.9667\) - \.0333\);/);
  // the old four-blade sweep / ringed-pupil / collar version and the twin pinwheel are gone
  assert.equal(/float f4 = a4 \/ TAU \* 4\.;|float collar4 = |float hw4 = |float f4 = |vec2\(0\.0, -0\.25\)/.test(src), false);
  assert.equal(/float a2 = atan|float bl2 = |spin \* \.85/.test(src), false);
});

test('v1.5.9 task router: complex tasks go to the reasoning model, small talk stays fast and local', async () => {
  const { isComplexTask, routerConfig, reasoningModels, ROUTER_DEFAULTS } = await import('../src/core/router.js');
  assert.equal(isComplexTask('hi'), false);
  assert.equal(isComplexTask('thanks!'), false);
  assert.equal(isComplexTask('what time is it'), false);
  assert.equal(isComplexTask('what is 12 * 7'), false);
  assert.equal(isComplexTask('Remember that I prefer short answers'), false);
  assert.equal(isComplexTask('Open Notepad and type hello, then take a screenshot'), true);
  assert.equal(isComplexTask('Take a screenshot and describe what is on screen'), true);
  assert.equal(isComplexTask('Find the 5 largest files in Downloads and delete the duplicates'), true);
  assert.equal(isComplexTask('Analyze C:\\tools\\sample.exe and summarize its imports'), true);
  assert.equal(isComplexTask('Explain how a transformer works in detail'), true);
  // defaults: Arcode desktop Freebuff bridge, DeepSeek V4.1 Flash first
  assert.equal(ROUTER_DEFAULTS.reasoning.baseUrl, 'http://127.0.0.1:4699/v1');
  assert.equal(ROUTER_DEFAULTS.reasoning.model, 'deepseek/deepseek-v4-flash-fast');
  const models = reasoningModels({});
  assert.deepEqual(models, ['deepseek/deepseek-v4-flash-fast', 'deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-flash-slow']);
  const cfg = routerConfig({ router: { mode: 'always', reasoning: { model: 'x/y', fallbackModels: ['a'] } } });
  assert.equal(cfg.mode, 'always');
  assert.equal(cfg.reasoning.baseUrl, 'http://127.0.0.1:4699/v1'); // defaults still merged
  assert.deepEqual(cfg.reasoning.fallbackModels, ['a']);
  assert.equal(routerConfig({ router: { mode: 'nonsense' } }).mode, 'auto');
  assert.equal(routerConfig({ router: { enabled: false } }).enabled, false);
});

test('v1.5.9 computer use + router API: tools registered, settings round-trip, approval rules', async () => {
  const { tools, riskOf, toolRegistry } = await import('../src/automation/tools.js');
  for (const name of ['computer_info', 'computer_windows', 'computer_screen', 'computer_ocr', 'computer_ui', 'computer_focus', 'computer_act', 'computer_sequence']) {
    assert.ok(toolRegistry.get(name), `${name} registered`);
  }
  const dangerous = tools.filter(t => t.name.startsWith('computer_') && t.dangerous).map(t => t.name).sort();
  assert.deepEqual(dangerous, ['computer_act', 'computer_focus', 'computer_sequence']);
  assert.equal(toolRegistry.get('computer_screen').dangerous, false);
  assert.match(riskOf('computer_act', { action: 'click', x: 10, y: 20 }), /left click at \(10, 20\)/);
  assert.match(riskOf('computer_sequence', { steps: [{ action: 'click', x: 1, y: 2 }, { action: 'type', text: 'hello' }] }), /2 computer steps: left click at \(1, 2\); type "hello"/);

  // router settings round-trip through the API; the inline key is redacted on the way out
  const saved = await post('/api/router', { mode: 'always', reasoning: { model: 'deepseek/deepseek-v4-flash', apiKey: 'k-test-123' } });
  assert.equal(saved.mode, 'always');
  assert.equal(saved.reasoning.model, 'deepseek/deepseek-v4-flash');
  assert.equal(saved.reasoning.apiKey, '********');
  assert.equal(saved.reasoning.hasKey, true);
  const settings = await get('/api/settings');
  assert.equal(settings.router.mode, 'always');
  assert.equal(settings.router.reasoning.apiKey, '');
  assert.equal(settings.router.reasoning.baseUrl, 'http://127.0.0.1:4699/v1'); // untouched field survives the merge
  // re-saving with the redacted key must not wipe the stored key, and explicitly clearing it does
  const again = await post('/api/router', { reasoning: { apiKey: '********', fallbackModels: ['m1'] } });
  assert.equal(again.reasoning.hasKey, true);
  assert.deepEqual(again.reasoning.fallbackModels, ['m1']);
  const cleared = await post('/api/router', { mode: 'auto', reasoning: { apiKey: '', model: 'deepseek/deepseek-v4-flash-fast' } });
  assert.equal(cleared.mode, 'auto');
  assert.equal(cleared.reasoning.hasKey, false);
  const cls = await post('/api/router/classify', { text: 'Open Chrome and search for the weather in Chennai' });
  assert.equal(cls.complex, true);
  const simple = await post('/api/router/classify', { text: 'hello there' });
  assert.equal(simple.complex, false);

  // computer status endpoint answers even on a headless test machine (no screenshots taken)
  const cu = await get('/api/computer');
  assert.equal(typeof cu.available, 'boolean');
  assert.ok(cu.driver && cu.driver.includes('pyautogui'));
  // path traversal on the screenshot route is refused
  const bad = await fetch(jarvis + '/api/computer/shot/..%2F..%2Fsettings.json');
  assert.equal(bad.status, 404);
  // leave the router off for the remaining tests so chat always runs against the fake local provider
  const off = await post('/api/router', { enabled: false, mode: 'auto' });
  assert.equal(off.enabled, false);
});

test('core click unlock is mode-specific: Kira burst, tomoe only in Computer Safe, Sharingan pinwheel whirl', async () => {
  const src = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  // deep (click) marks: tomoe marks and the melt wheel render ONLY in Computer Safe.
  assert.match(src, /const mark = \(i\) => deep \? \(safe \? out4\(\(d - Cue\.DeepCage\[i\] - \.20\) \/ \.30\) : 0\)/);
  assert.match(src, /const melt_ = deep \? \(safe \? ease\(/);
  // No Restriction keeps flood=1 and never dips the aperture; Sharingan floods violet-magenta.
  assert.match(src, /const flood = deep \? \(safe \? rise : unrestricted \? 1 : Math\.min\(1, \.86 \+ \.14 \* rise\)\)/);
  // Shader motion-blur branch for the pinwheel during the deep spin, keyed on uB.w (blur).
  assert.match(src, /if \(uB\.w > \.02\) \{/);
  assert.match(src, /taps = 6; float sb = 0\., se = 0\.;/);
  // Mode-specific shockwaves / flares / CSS deep tints.
  assert.match(src, /mode-specific unlock shockwaves/);
  assert.match(src, /if \(burst > \.02\) \{/);
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /body\.mode-sharingan\.deep \.frame/);
  assert.match(css, /body\.mode-unrestricted\.deep \.frame/);
  // Switching mode must close an active deep state instead of carrying it over.
  assert.match(src, /if \(next === state\.mode\) return;\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(state\.deep\) relax\(\);/);
});

test('Sharingan reverse-engineering toolkit: PE analysis, strings, archive and disasm fallback', async () => {
  // Analyze the running Node executable (a real PE) without executing it.
  const pe = re.analyzeFile(process.execPath);
  assert.equal(pe.format, 'PE');
  assert.ok(pe.size > 100000);
  assert.match(pe.sha256, /^[0-9a-f]{64}$/);
  assert.equal(pe.bits, 64);
  assert.ok(pe.pe.sections.length >= 4);
  assert.ok(pe.pe.sections.some(s => s.name === '.text'));
  assert.ok(pe.findings.length > 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-re-'));
  const textPath = path.join(dir, 'notes.txt');
  fs.writeFileSync(textPath, 'hello jarvis\nhttp://example.test/payload\npassword=hunter2\n');
  assert.equal(re.analyzeFile(textPath).format, 'text');
  const sample = Buffer.concat([
    Buffer.from('hello jarvis\nhttp://example.test/payload\npassword=hunter2\n', 'latin1'),
    Buffer.from('K\x00i\x00r\x00a\x00-\x00w\x00i\x00d\x00e\x00-\x00s\x00t\x00r\x00i\x00n\x00g\x00', 'latin1'),
  ]);
  const samplePath = path.join(dir, 'sample.bin');
  fs.writeFileSync(samplePath, sample);
  const an = re.analyzeFile(samplePath);
  assert.equal(an.format, 'binary');
  const st = re.extractStrings(samplePath, { encoding: 'both', min: 4 });
  const texts = st.strings.map(s => s.text);
  assert.ok(texts.includes('hello jarvis'));
  assert.ok(texts.includes('Kira-wide-string'));
  assert.ok(st.interesting.urls.some(u => u.includes('example.test')));
  assert.ok(st.interesting.secrets.length > 0);

  // A hand-built minimal ZIP local file header (empty archive with EOCD) is detected as ZIP-like.
  const zipLike = Buffer.from('504b0304', 'hex');
  const zpath = path.join(dir, 'tiny.zip'); fs.writeFileSync(zpath, zipLike);
  assert.equal(re.analyzeFile(zpath).format, 'ZIP');

  // Forcing an unavailable disassembler falls back cleanly with entry-point hex + inventory.
  // (A real tool such as MSVC dumpbin would otherwise be auto-discovered on this machine.)
  const dis = await re.disassembleFile(samplePath, { tool: 'radare2' });
  assert.equal(dis.ok, false);
  assert.equal(dis.error, 'no disassembler installed');
  assert.ok(Array.isArray(dis.available));
  assert.ok(dis.preview.entryPointHex);
});

test('provider can be added, tested and listed without leaking the key', async () => {
  const added = await post('/api/providers', { type: 'custom', label: 'Fake', baseUrl: fake.url, apiKey: 'sk-secret-test-value', model: 'fake-1' });
  assert.equal(added.provider.hasKey, true);
  assert.equal(JSON.stringify(added).includes('sk-secret-test-value'), false);
  const tested = await post('/api/providers/test', { id: added.provider.id });
  assert.equal(tested.ok, true);
  const listed = await get('/api/providers');
  assert.equal(listed.providers.length, 1);
  assert.equal(listed.providers[0].hasKey, true);
});

test('chat streams tokens, executes a tool, and persists the session', async () => {
  const res = await fetch(base + '/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'check the machine', agent: 'main' }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /"type":"token"/);
  assert.match(text, /"type":"tool.start"/);
  assert.match(text, /"type":"done"/);
  const done = text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5))).find(e => e.type === 'done');
  const session = await get('/api/sessions/' + done.sessionId);
  assert.ok(session.messages.length >= 2);
});

test('memory add, search, delete', async () => {
  const added = await post('/api/memory', { text: 'The workshop code is 4417', kind: 'fact' });
  const search = await get('/api/memory?q=workshop%20code');
  assert.ok(search.memories.some(m => m.id === added.memory.id));
  await fetch(base + '/api/memory/' + added.memory.id, { method: 'DELETE' });
  const after = await get('/api/memory?q=workshop%20code');
  assert.equal(after.memories.some(m => m.id === added.memory.id), false);
});

test('tool run works and storage reports the data root', async () => {
  const r = await post('/api/tools/run', { tool: 'system_info', args: {} });
  assert.ok(r.result.hostname);
  const st = await get('/api/storage');
  assert.ok(st.report.root.path.length > 3);
  assert.ok(st.report.db.tables.sessions >= 1);
});

test('skills can be created and run', async () => {
  const s = await post('/api/skills', { name: 'Unit probe', description: 'test', code: 'export default async function run(input){ return { ok: true, input }; }' });
  const run = await post(`/api/skills/${s.skill.id}/run`, { input: 'abc' });
  assert.deepEqual(run.result, { ok: true, input: 'abc' });
});

test('backup produces a manifest and restore path', async () => {
  const b = await post('/api/storage/backup', { label: 'test' });
  assert.ok(fs.existsSync(path.join(b.backup.dir, 'manifest.json')));
  const list = await get('/api/storage');
  assert.ok(list.backups.length >= 1);
});

test('update check parses GitHub releases', async () => {
  const u = await get('/api/updates');
  assert.ok(u.app.current);
  assert.ok(Array.isArray(u.releases));
});

test('sync writes a bundle locally', async () => {
  const r = await post('/api/sync', {});
  assert.equal(r.ok, true);
  assert.ok(fs.existsSync(path.join(dir, 'cloud')));
});

test('unknown route is 404 JSON', async () => {
  const res = await fetch(base + '/api/nope');
  assert.equal(res.status, 404);
  const j = await res.json();
  assert.equal(j.error, 'not found');
});

/* ---------------------------------- v1.7.0 ---------------------------------- */

const sseChat = async (message) => {
  const res = await fetch(base + '/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, agent: 'main' }),
  });
  const text = await res.text();
  const evts = text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5)));
  return { done: evts.find(e => e.type === 'done') || {}, error: evts.find(e => e.type === 'error'), events: evts };
};

test('v1.7.0 feature detection: capabilities are asked for in plain language, not modes', async () => {
  const { detectFeature } = await import('../src/features/index.js');

  let f = detectFeature('open youtube and search iron man');
  assert.deepEqual({ k: f.kind, m: f.mode, s: f.site, q: f.query }, { k: 'browser', m: 'search', s: 'youtube', q: 'iron man' });
  f = detectFeature('youtube search iron man');
  assert.deepEqual({ m: f.mode, s: f.site, q: f.query }, { m: 'search', s: 'youtube', q: 'iron man' });
  f = detectFeature('search for best laptops');
  assert.equal(f.query, 'best laptops');
  f = detectFeature('play iron man on youtube');
  assert.deepEqual({ m: f.mode, s: f.site, q: f.query }, { m: 'search', s: 'youtube', q: 'iron man' });
  f = detectFeature('open notepad');
  assert.deepEqual({ k: f.kind, n: f.name }, { k: 'app_open', n: 'notepad' });

  f = detectFeature('open video editor put this effect here');
  assert.equal(f.kind, 'video_effect');
  f = detectFeature('open capcut and add a glow effect here');
  assert.equal(f.kind, 'video_effect');
  assert.equal(f.effect, 'glow');

  f = detectFeature('design a pcb with kicad for an esp32 blinking led');
  assert.equal(f.kind, 'kicad_design');
  assert.equal(f.description, 'an esp32 blinking led');
  assert.equal(detectFeature('design a pcb').kind, 'kicad_design');
  f = detectFeature('connect MCP with KiCad');
  assert.deepEqual({ k: f.kind, s: f.server }, { k: 'mcp_connect', s: 'kicad' });
  f = detectFeature('disconnect mcp kicad');
  assert.equal(f.kind, 'mcp_disconnect');
  assert.equal(detectFeature('list mcp servers').kind, 'mcp_list');

  f = detectFeature('search skills.sh for kicad');
  assert.deepEqual({ k: f.kind, q: f.query }, { k: 'skills_search', q: 'kicad' });
  f = detectFeature('install react best practices from skills.sh');
  assert.equal(f.kind, 'skills_install');
  assert.match(f.query, /react/);

  f = detectFeature('remind me in 10 minutes to check the build');
  assert.equal(f.kind, 'automation_add');
  assert.equal(f.task, 'check the build');
  assert.equal(f.when.ms, 600000);
  f = detectFeature('set a timer for 5 minutes');
  assert.equal(f.kind, 'automation_add');
  assert.equal(f.when.ms, 300000);
  f = detectFeature('remind me tomorrow at 7 am to call mom');
  assert.equal(f.task, 'call mom');
  assert.equal(f.when.kind, 'at');
  assert.equal(f.when.clock.h, 7);
  assert.equal(f.when.clock.dayOffset, 1);
  f = detectFeature('every day at 8 am check the weather');
  assert.equal(f.kind, 'automation_add');
  assert.equal(f.repeat, true);
  assert.equal(f.when.at.h, 8);
  assert.equal(detectFeature('list automations').kind, 'automation_list');
  f = detectFeature('cancel all automations');
  assert.deepEqual({ k: f.kind, t: f.target }, { k: 'automation_cancel', t: 'all' });

  assert.equal(detectFeature('skydive status').kind, 'skydive_status');
  assert.equal(detectFeature('what is the capital of France?'), null);
  assert.equal(detectFeature('who are you'), null);

  // v1.9.4 live-session regression: voice transcripts wrap the command in conversational
  // chatter. "Yes, can you hear me open YouTube and search Qatari club?" dropped to the
  // offline local model because the lead-in broke feature detection.
  for (const said of [
    'Yes, can you hear me open YouTube and search Qatari club?',
    'Jarvis, can you hear me? Open YouTube and find Karkadi club.',
    'Hey Jarvis, are you there? please open YouTube and search Qatari club',
    'yeah jarvis can you hear me now open notepad',
  ]) {
    const got = detectFeature(said);
    assert.ok(got, `voice lead-in was not stripped: ${said}`);
  }
  f = detectFeature('Yes, can you hear me open YouTube and search Qatari club?');
  assert.deepEqual({ k: f.kind, m: f.mode, s: f.site, q: f.query }, { k: 'browser', m: 'search', s: 'youtube', q: 'Qatari club' });
  assert.equal(detectFeature('yeah jarvis can you hear me now open notepad').kind, 'app_open');
});

test('v1.7.0 apps, skill refs and scheduler helpers', async () => {
  const { buildTarget, buildSearch, resolveSite } = await import('../src/features/apps.js');
  assert.equal(resolveSite('yt'), 'youtube');
  const yt = buildSearch('youtube', 'iron man');
  assert.match(yt.url, /youtube\.com\/results\?search_query=iron%20man/);
  const gh = buildTarget({ site: 'github', query: 'kicad' });
  assert.match(gh.url, /github\.com\/search\?q=kicad/);
  assert.equal(buildTarget({ url: 'https://example.com/watch?v=1' }).url, 'https://example.com/watch?v=1');

  const { parseSkillRef } = await import('../src/skills/registry.js');
  assert.deepEqual(parseSkillRef('aklofas/kicad-happy@kicad'), { source: 'aklofas/kicad-happy', skillId: 'kicad' });
  assert.deepEqual(parseSkillRef('aklofas/kicad-happy'), { source: 'aklofas/kicad-happy', skillId: null });
  assert.deepEqual(parseSkillRef('https://skills.sh/aklofas/kicad-happy/kicad'), { source: 'aklofas/kicad-happy', skillId: 'kicad' });
  assert.equal(parseSkillRef('kicad'), null);

  const { parseWhen } = await import('../src/features/scheduler.js');
  assert.equal(parseWhen({ in: '5 minutes' }).ms, 300000);
  const at = parseWhen({ at: { h: 8, m: 0, dayOffset: 1 } });
  assert.deepEqual({ k: at.kind, h: at.clock.h, m: at.clock.m, d: at.clock.dayOffset }, { k: 'at', h: 8, m: 0, d: 1 });
  const ev = parseWhen({ every: '1 day', at: { h: 8, m: 0 } });
  assert.equal(ev.kind, 'every');
  assert.equal(ev.ms, 86400000);
  assert.equal(ev.at.h, 8);
});

test('v1.7.0 /api/features lists ready capabilities', async () => {
  const { features } = await get('/api/features');
  assert.ok(Array.isArray(features));
  const ids = features.map(f => f.id);
  for (const id of ['browser', 'computer', 'apps', 'automation', 'mcp', 'kicad', 'skills', 'skydive']) assert.ok(ids.includes(id), `missing feature ${id}`);
  const byId = Object.fromEntries(features.map(f => [f.id, f]));
  assert.equal(byId.browser.ready, true);
  assert.equal(byId.skills.ready, true);
  assert.equal(byId.browser.view, null);
  assert.equal(byId.skills.view, 'skills');
  assert.equal(byId.mcp.view, 'mcp');
});

test('v1.7.0 automations API schedules, lists, rejects bad times and removes', async () => {
  const a = await post('/api/automations', { task: 'check the build', when: 'in 10 minutes' });
  assert.ok(a.automation && a.automation.id);
  assert.equal(a.automation.task, 'check the build');
  assert.match(a.automation.whenText, /today at|tomorrow at/);
  const b = await post('/api/automations', { task: 'call mom', when: 'tomorrow at 7 am' });
  assert.equal(b.automation.repeat, false);
  assert.match(b.automation.whenText, /tomorrow at 7:00 AM/);
  const c = await post('/api/automations', { task: 'water plants', when: 'every day at 8 am' });
  assert.equal(c.automation.repeat, true);
  const bad = await post('/api/automations', { task: 'nothing', when: 'whenever' });
  assert.equal(bad.automation, undefined);
  assert.match(bad.error, /Could not read the time/);

  const listed = await get('/api/automations');
  const ids = listed.automations.map(x => x.id);
  assert.ok(ids.includes(a.automation.id) && ids.includes(b.automation.id) && ids.includes(c.automation.id));

  for (const x of [a, b, c]) await fetch(base + '/api/automations/' + x.automation.id, { method: 'DELETE' });
  const after = await get('/api/automations');
  assert.equal(after.automations.some(x => x.id === a.automation.id), false);
});

test('v1.7.0 feature fast-path answers in chat without a model', async () => {
  const auto = await post('/api/automations', { task: 'check the build', when: 'in 10 minutes' });
  const list = await sseChat('list automations');
  assert.equal(list.done.route, 'feature');
  assert.equal(list.done.feature, 'automation_list');
  assert.equal(list.done.model, 'feature:automation_list');
  assert.match(list.done.text, /check the build/);

  const vid = await sseChat('open video editor put this effect here');
  assert.equal(vid.done.feature, 'video_effect');
  assert.match(vid.done.text, /video editor/i);

  const sky = await sseChat('skydive status');
  assert.equal(sky.done.feature, 'skydive_status');
  assert.ok(sky.done.text.length > 10);

  await fetch(base + '/api/automations/' + auto.automation.id, { method: 'DELETE' });
});

test('v1.7.0 Computer Safe Guard only asks for important actions: browser/app open run, shell/MCP writes ask, Lockdown blocks', async () => {
  const { toolRegistry } = await import('../src/automation/tools.js');
  const { approvalNeeded, routineTool, tierViolation } = await import('../src/core/safety.js');
  const browser = toolRegistry.get('browser');
  const appOpen = toolRegistry.get('app_open');
  const ran = [];
  const origBrowser = browser.run, origApp = appOpen.run;
  browser.run = async (args) => { ran.push({ tool: 'browser', args }); const t = args.url || ''; return { ok: true, url: t, site: args.site || null, query: args.query || null, label: /youtube/.test(t) ? 'YouTube' : 'page' }; };
  appOpen.run = async (args) => { ran.push({ tool: 'app_open', args }); return { ok: true, name: args.name || 'notepad' }; };
  try {
    // unit rules
    const guard = { mode: 'safe', tier: 'standard' };
    assert.equal(routineTool('browser'), true);
    assert.equal(routineTool('app_open'), true);
    assert.equal(routineTool('skydive_call', { action: 'status' }), true);
    assert.equal(routineTool('skydive_call', { action: 'run' }), false);
    assert.equal(approvalNeeded(guard, true, 'browser'), false);
    assert.equal(approvalNeeded(guard, true, 'app_open'), false);
    assert.equal(approvalNeeded(guard, true, 'skydive_call', { action: 'run' }), true);
    assert.equal(approvalNeeded(guard, true, 'shell', { command: 'echo hi' }), true);
    assert.equal(approvalNeeded(guard, true, 'computer_act', { action: 'click' }), true);
    assert.equal(approvalNeeded(guard, true, 'mcp_call', { server: 'kicad', tool: 'kicad_create_new_project' }), true);
    assert.equal(approvalNeeded({ mode: 'unrestricted', tier: 'standard' }, true, 'shell'), false);
    assert.equal(approvalNeeded({ mode: 'safe', tier: 'awakened' }, true, 'shell'), false);
    assert.match(tierViolation({ mode: 'safe', tier: 'awakened' }, true, 'browser'), /Lockdown blocked browser/);

    await post('/api/settings', { mode: 'safe', tier: 'standard' });
    // Guard: routine browser search runs straight away, no approval left pending
    const search = await sseChat('open youtube and search iron man');
    assert.equal(search.done.route, 'feature');
    assert.equal(search.done.feature, 'browser');
    assert.match(search.done.text, /Opened YouTube and searched for "iron man"/);
    assert.equal((await get('/api/approvals')).approvals.length, 0);
    assert.equal(ran.at(-1).tool, 'browser');
    assert.equal(ran.at(-1).args.url, 'https://www.youtube.com/results?search_query=iron%20man');
    assert.equal(ran.at(-1).args.query, 'iron man');
    // "open youtube" alone opens youtube.com directly with no prompt
    const visit = await sseChat('open youtube');
    assert.match(visit.done.text, /Opened YouTube/);
    assert.equal(ran.at(-1).args.url, 'https://www.youtube.com');
    assert.equal((await get('/api/approvals')).approvals.length, 0);
    // opening an app is routine too
    const app = await sseChat('open notepad');
    assert.equal(app.done.feature, 'app_open');
    assert.match(app.done.text, /Opened notepad/);
    assert.equal((await get('/api/approvals')).approvals.length, 0);

    // Guard: the manual Automation run route uses the same rule - a routine browser call runs
    const direct = await post('/api/tools/run', { tool: 'browser', args: { url: 'https://www.youtube.com' } });
    assert.equal(direct.result && direct.result.ok, true);
    assert.equal((await get('/api/approvals')).approvals.length, 0);

    // Guard: an important write still asks first and waits for the answer (denied -> file not written)
    const target = path.join(dir, 'guard-important-write.txt');
    const pending = post('/api/tools/run', { tool: 'fs_write', args: { path: target, content: 'x' } });
    let ask = null;
    for (let i = 0; i < 70 && !ask; i++) {
      await new Promise(r => setTimeout(r, 80));
      ask = (await get('/api/approvals')).approvals.find(a => a.tool === 'fs_write');
    }
    assert.ok(ask, 'expected a Guard approval request for fs_write');
    assert.equal(ask.tool, 'fs_write');
    await post('/api/approvals/' + ask.id, { allow: false });
    const denied = await pending;
    assert.equal(denied.error, 'denied');
    assert.equal(fs.existsSync(target), false);
    assert.equal((await get('/api/approvals')).approvals.length, 0);

    // Guard: a computer-use click (important - moves the real pointer) asks as well
    let askCu = null;
    const cuPending = post('/api/tools/run', { tool: 'computer_act', args: { action: 'click', x: 5, y: 5 } });
    for (let i = 0; i < 70 && !askCu; i++) {
      await new Promise(r => setTimeout(r, 80));
      askCu = (await get('/api/approvals')).approvals.find(a => a.tool === 'computer_act');
    }
    assert.ok(askCu, 'expected a Guard approval request for computer_act');
    await post('/api/approvals/' + askCu.id, { allow: false });
    assert.equal((await cuPending).error, 'denied');

    // Lockdown still blocks routine browser outright with no prompt and without running it
    const lock = await post('/api/settings', { mode: 'safe', tier: 'awakened' });
    assert.equal(lock.tier, 'awakened');
    const before = ran.length;
    const blocked = await sseChat('open youtube and search iron man');
    assert.equal(blocked.done.feature, 'browser');
    assert.match(blocked.done.text, /Lockdown blocked/);
    // v1.9.4: the refusal tells the user how to allow it instead of a dead-end technical line
    assert.match(blocked.done.text, /Switch Computer Safe to the Guard form/);
    assert.equal(ran.length, before);
    assert.equal((await get('/api/approvals')).approvals.length, 0);
    await post('/api/settings', { mode: 'safe', tier: 'standard' });
  } finally {
    browser.run = origBrowser;
    appOpen.run = origApp;
  }
});

test('v1.7.0 frontend hub: Features dock entry, hub view, skills.sh + KiCad + automation UI wiring', async () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  // one Features rail button replaces the old five feature-as-mode buttons
  const rail = html.slice(html.indexOf('id="rail"'), html.indexOf('</nav>', html.indexOf('id="rail"')));
  assert.match(rail, /data-view="features"/);
  for (const old of ['skills', 'mcp', 'skydive', 'computer', 'automation']) assert.doesNotMatch(rail, new RegExp(`data-view="${old}"`));
  // hub view and sub-panels exist
  for (const id of ['view-features', 'featureGrid', 'featureChips', 'view-skills', 'registrySearchForm', 'registryInstallForm', 'registryResults', 'view-mcp', 'btnKicadConnect', 'btnKicadDisconnect', 'kicadMcpStatus', 'view-automation', 'autoForm', 'autoList']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  // JS wires the hub: feature views keep the Features rail lit, registry + automation + kicad handled
  assert.match(js, /FEATURE_VIEWS\s*=\s*\['skills', 'mcp', 'skydive', 'computer', 'automation'\]/);
  assert.match(js, /async function loadFeatures\(\)/);
  assert.match(js, /\/skills\/registry\/search\?q=/);
  assert.match(js, /\/skills\/registry\/install/);
  assert.match(js, /\/mcp\/kicad\/connect/);
  assert.match(js, /\/automations/);
  assert.match(css, /\.featgrid/);
  assert.match(css, /\.chip\b/);
  // nothing in the frontend still tries to show the old automation/skydive/computer views from the rail
  assert.doesNotMatch(js, /data-view="(skydive|computer|automation|skills|mcp)"/);
});

test('v1.7.0 voice turns: role-play transcript tail trimmed, voice flag sent with the turn', async () => {
  const { sanitizeModelText } = await import('../src/core/orchestrator.js');
  assert.equal(sanitizeModelText('4\n\nUser: jarvis, meaning of life?\nAssistant: 42'), '4');
  assert.equal(sanitizeModelText('4\nUser: next question\nAssistant: another answer'), '4');
  assert.equal(sanitizeModelText('Here:\n```js\nconst a = 1;\n```\n\nUser: next\nAssistant: ok'), 'Here:\n```js\nconst a = 1;\n```');
  assert.equal(sanitizeModelText('Plain answer with no transcript'), 'Plain answer with no transcript');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /voice: isVoiceTurn/);
  assert.match(js, /state\.voiceTurn = true/);
  const orch = fs.readFileSync(new URL('../src/core/orchestrator.js', import.meta.url), 'utf8');
  assert.match(orch, /if \(voice && local && local\.type !== 'ollama'/);
  const srv = fs.readFileSync(new URL('../src/api/server.js', import.meta.url), 'utf8');
  assert.match(srv, /voice: Boolean\(ctx\.body && ctx\.body\.voice\)/);
});

test('v1.8.0 bring-your-own-provider presets (Google AI Studio) and No Restriction Kira eye', async () => {
  const { PROVIDER_TYPES } = await import('../src/providers/index.js');
  // Google AI Studio preset: OpenAI-compatible Gemini endpoint with current models + where to get a key
  const studio = PROVIDER_TYPES.aistudio;
  assert.ok(studio, 'aistudio provider preset registered');
  assert.equal(studio.label, 'Google AI Studio (Gemini)');
  assert.equal(studio.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(studio.style, 'openai');
  assert.equal(studio.keyName, 'aistudio');
  assert.ok(studio.models.includes('gemini-2.5-flash'));
  assert.match(studio.hint, /aistudio\.google\.com\/apikey/);
  // every provider type explains how to connect it
  for (const [type, def] of Object.entries(PROVIDER_TYPES)) {
    assert.ok(def.label && def.style, type + ' has label/style');
    assert.ok(typeof def.hint === 'string' && def.hint.length > 30, type + ' has a setup hint');
  }
  for (const type of ['openai', 'anthropic', 'gemini', 'openrouter', 'groq', 'ollama', 'custom']) assert.ok(PROVIDER_TYPES[type], type + ' preset');
  // provider list is exposed to the UI with the preset
  const listed = await get('/api/providers');
  assert.ok(listed.types.aistudio);
  const stateTypes = (await get('/api/state')).providerTypes;
  assert.ok(stateTypes.aistudio && stateTypes.aistudio.hint);

  // UI: hint element under the Type selector is wired; No Restriction form labels are Kira / Awakened
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="provHint"/);
  assert.match(html, /Standard — Guard \/ Kira \/ Mangekyō/);
  assert.match(html, /Awakened — Lockdown \/ Awakened Kira \/ Eternal Mangekyō/);
  assert.match(js, /function renderProviderHint\(\)/);
  assert.match(js, /renderProviderHint\(\);/);
  assert.match(js, /label: 'Kira', long: 'Kira form'/);
  assert.match(js, /label: 'Awakened', long: 'Awakened Kira form'/);
  const { FORM_NAMES } = await import('../src/core/safety.js');
  assert.deepEqual(FORM_NAMES.unrestricted, { standard: 'Kira', awakened: 'Awakened' });
  // Eye: No Restriction is the plain crimson Kira eye (shader sentinel 0), Awakened Kira stays crimson too
  const eye = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  assert.match(eye, /mood = \[flood, 0, 0, sharingan \? \(awk \? 2 : 1\) : 0\];/);
  assert.match(eye, /if \(swing < \.01 \|\| small\) return;/);
  // the shader pinwheel is Sharingan only: 0.5..1.5 is Kakashi's wheel, >1.5 is Madara's (>=1.9 adds the Eternal bars)
  assert.match(eye, /if \(uMood\.w > \.5 && uMood\.w < 1\.5\) \{/);
  assert.match(eye, /if \(uMood\.w > 1\.5\) \{/);
  assert.match(eye, /if \(uMood\.w >= 1\.9\) \{/);
});

test('v1.8.0 public repo hygiene: no real keys in the tree; ignore file excludes runtime data/artifacts', async () => {
  const ig = fs.readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');
  for (const pat of ['node_modules/', 'logs/', 'artifacts/', '*.log']) assert.ok(ig.includes(pat), '.gitignore has ' + pat);
  const files = ['src/providers/index.js', 'src/api/server.js', 'src/config.js', 'public/app.js', 'README.md', 'package.json'];
  for (const f of files) {
    const c = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    assert.equal(/sk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}|AIza[0-9A-Za-z_-]{35}|gsk_[A-Za-z0-9]{30,}/.test(c), false, f + ' has no live API key');
  }
});

test('v1.9.0 No Restriction eye is Kira / Awakened Kira again, with electron orbits restored', async () => {
  const eye = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const safety = fs.readFileSync(new URL('../src/core/safety.js', import.meta.url), 'utf8');
  // sentinel 0 for No Restriction in both forms -> plain crimson Kira iris, no Kakashi/Madara wheel
  assert.equal(/unrestricted \? \(awk \? 2 : 1\.7\)/.test(eye), false);
  assert.match(eye, /mood = \[flood, 0, 0, sharingan \? \(awk \? 2 : 1\) : 0\];/);
  // orbits are no longer gated off for No Restriction
  assert.match(eye, /if \(swing < \.01 \|\| small\) return;/);
  assert.equal(/small \|\| unrestricted\) return/.test(eye), false);
  // Kira branch: crimson flood stays 1, halo + red blades + Kira cross-flare + Awakened four blades
  assert.match(eye, /if \(unrestricted\) \{[\s\S]{0,900}const mp = state\.still \? \.7 : \(awk \? \.86/);
  assert.match(eye, /\/\/ Kira cross-flare/);
  // form names + UI labels + orchestrator prompt agree
  const { FORM_NAMES } = await import('../src/core/safety.js');
  assert.deepEqual(FORM_NAMES.unrestricted, { standard: 'Kira', awakened: 'Awakened' });
  assert.match(safety, /unrestricted: \{ standard: 'Kira', awakened: 'Awakened' \}/);
  assert.match(js, /label: 'Kira', long: 'Kira form'/);
  assert.match(js, /label: 'Awakened', long: 'Awakened Kira form'/);
  assert.match(html, /Standard — Guard \/ Kira \/ Mangekyō/);
  assert.match(html, /Awakened — Lockdown \/ Awakened Kira \/ Eternal Mangekyō/);
  // the Madara shader path still exists for Sharingan Eternal (never removed)
  assert.match(eye, /float madaraArm\(vec2 q\)/);
  assert.match(eye, /if \(uMood\.w > 1\.5\) \{/);
});

test('v1.9.2 mode and form switches animate the eye and play sound cues', async () => {
  const eye = fs.readFileSync(new URL('../public/eye.js', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // transition state + helper
  assert.match(eye, /let morphT = -1, morphDir = 1, morphSeq = 0; const MORPH_DUR = \.95;/);
  assert.match(eye, /function morphEye\(\) \{/);
  assert.match(eye, /if \(state\.ready\) \{ morphEye\(\); sfx\('shift', \.62\); \}/);
  assert.match(eye, /if \(state\.ready\) \{\n      morphEye\(\);\n      if \(next === 'awakened'\) \{ sfx\('reveal', \.62\); sfx\('tick', \.30\); \}/);
  assert.match(eye, /else \{ sfx\('dismiss', \.62\); sfx\('tick', \.30\); \}/);
  // draw uses the transition: pop, flash, shockwave rings + rim glint
  assert.match(eye, /const morphing = morphT >= 0, mo = morphing \? sat\(morphT \/ MORPH_DUR\) : 1;/);
  assert.match(eye, /if \(morphing\) fl = Math\.max\(fl, \.85 \* Math\.pow\(1 - mo, 2\.4\)\);/);
  assert.match(eye, /if \(morphing && !state\.still\) \{/);
  assert.match(eye, /Ring\(102 \+ 150 \* out4\(u\), 4\.4 \* \(1 - u\) \+ \.7, 0, 1, al\(tone, fade \* \.95\), \.80, -11, I\);/);
  assert.match(eye, /Ring\(112, 2\.6, fract\(-morphDir \* mo \* 1\.4\), \.22, al\(tone, fade \* \.85\), \.70, 3, I, 1\);/);
  // loop keeps running while morphing
  assert.match(eye, /relaxT >= 0 \|\| morphT >= 0 \|\| state\.eye/);
  assert.match(eye, /get morphing\(\) \{ return morphT >= 0; \}/);
  // sound cues exist on disk (the names used by the switch)
  for (const n of ['shift', 'reveal', 'dismiss', 'tick']) assert.ok(fs.existsSync(new URL('../public/sounds/' + n + '.wav', import.meta.url)), 'sound ' + n);
  // suspended AudioContext: cues are queued until resume; first gesture wakes audio
  assert.match(eye, /if \(ctx\.state !== 'running'\) \{ ctx\.resume\(\)\.then\(\(\) => playBuf\(ctx, name, vol\)\)\.catch\(\(\) => \{ \}\); return null; \}/);
  assert.match(eye, /window\.addEventListener\('pointerdown', wakeAudio, \{ capture: true, passive: true \}\);/);
  assert.match(eye, /window\.addEventListener\('keydown', wakeAudio, \{ capture: true, passive: true \}\);/);
  // app click handlers route through ItachiEye.setMode/setTier (applyModeUi)
  assert.ok(js.includes("$$('#modeSwitch [data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));"));
  assert.ok(js.includes("$$('#tierSwitch [data-tier]').forEach(b => b.addEventListener('click', () => setTier(b.dataset.tier)));"));
  assert.ok(js.includes('if (window.ItachiEye && window.ItachiEye.setMode) window.ItachiEye.setMode(m);'));
  assert.ok(js.includes('if (window.ItachiEye && window.ItachiEye.setTier) window.ItachiEye.setTier(t);'));
});

test('v1.9.3 single RAM chat: one conversation, no delete, cleared on shutdown, cloud backup snapshot', async () => {
  // two turns always land in the same single session
  const a = await sseChat('skydive status');
  const b = await sseChat('skydive status');
  assert.ok(a.done.sessionId);
  assert.equal(b.done.sessionId, a.done.sessionId);
  const list = await get('/api/sessions');
  assert.equal(list.sessions.length, 1);
  assert.equal(list.sessions[0].id, a.done.sessionId);
  // "New" returns the same single chat instead of creating another
  const again = await post('/api/sessions', { title: 'another' });
  assert.equal(again.single, true);
  assert.equal(again.session.id, a.done.sessionId);
  assert.equal((await get('/api/sessions')).sessions.length, 1);
  // deleting the chat by hand is refused
  const del = await fetch(base + '/api/sessions/' + a.done.sessionId, { method: 'DELETE' });
  assert.equal(del.status, 403);
  assert.equal((await get('/api/sessions')).sessions.length, 1);
  // the chat is snapshotted to the cloud folder as jarvis-chat.json after replies
  const chatFile = path.join(dir, 'cloud', 'jarvis-chat.json');
  for (let i = 0; i < 40 && !fs.existsSync(chatFile); i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(fs.existsSync(chatFile), 'jarvis-chat.json written');
  const snap = JSON.parse(fs.readFileSync(chatFile, 'utf8'));
  assert.equal(snap.kind, 'jarvis-chat');
  assert.equal(snap.session.id, a.done.sessionId);
  assert.ok(snap.messages.length >= 4);
  // the sync bundle never carries the RAM chat (it is backed up separately)
  const { buildBundle } = await import('../src/cloud/sync.js');
  assert.deepEqual(buildBundle().sessions, []);
  // the store clear() wipes every session and message (called at boot and shutdown)
  const { sessions } = await import('../src/memory/store.js');
  assert.ok(sessions.clear() >= 1);
  assert.equal(sessions.list(10).length, 0);
  // frontend: no session picker / new-chat / delete controls; single-chat loader + cloud backup buttons
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.ok(!html.includes('id="btnNewSession"'));
  assert.ok(!html.includes('id="sessionSelect"'));
  assert.match(html, /id="chatSub"/);
  assert.match(html, /id="btnChatBackup"/);
  assert.match(html, /id="btnChatBackupNow"/);
  assert.match(html, /Chat memory — single conversation/);
  assert.match(js, /async function loadSingleChat\(\)/);
  assert.match(js, /async function backupChat\(\)/);
  assert.ok(!js.includes('function renderSessions()'));
  assert.ok(!js.includes('function startNewChat()'));
  assert.match(js, /api\('\/chat\/backup'/);
  assert.match(css, /comfortable single RAM chat/);
  // server: boot/shutdown purge + single-session routes + backup endpoints
  const srv = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(srv, /const purgedAtBoot = sessions\.clear\(\);/);
  assert.match(srv, /sessions\.clear\(\); \} catch \{ \}/);
  const api = fs.readFileSync(new URL('../src/api/server.js', import.meta.url), 'utf8');
  assert.match(api, /sessions: sessions\.list\(1\),/);
  assert.ok(api.includes('backupChatNow()'));
  assert.ok(api.includes('chatBackup || null'));
  assert.match(api, /single: true/);
  const orch = fs.readFileSync(new URL('../src/core/orchestrator.js', import.meta.url), 'utf8');
  assert.match(orch, /persist = true/);
  assert.match(orch, /autoCloudBackup\(\);/);
  assert.match(orch, /function autoCloudBackup\(\)/);
});

test('v1.9.4 live-session fixes: honest fallback note and refusal override', async () => {
  const orch = fs.readFileSync(new URL('../src/core/orchestrator.js', import.meta.url), 'utf8');
  const feat = fs.readFileSync(new URL('../src/features/index.js', import.meta.url), 'utf8');
  // the blocked-tool result tells the model explicitly not to claim the action happened
  assert.match(orch, /The action was BLOCKED and did NOT happen/);
  // when the reasoning model failed and a local fallback answered, the reply says so (chat + voice)
  assert.match(orch, /reasoningTriedAndFailed/);
  assert.match(orch, /the strong reasoning model is offline, so this reply came from the local fallback/);
  // a turn whose tool calls were all refused cannot end with the model's claimed success
  assert.match(orch, /blockedSteps\.length && !okSteps\.length && lastBlockedReason/);
  // Lockdown refusals point to the way out; voice chatter is stripped before feature detection
  assert.match(feat, /Switch Computer Safe to the Guard form/);
  assert.match(feat, /can\\s\+you\|could\\s\+you\|would\\s\+you\|will\\s\+you\|do\\s\+you\|did\\s\+you\)\\s\+\(\?:hear\|see\)\\s\+me/);
});

test('v1.9.5 Skydive reports an unreachable bridge + offline reasoning instead of fake work', async () => {
  const orch = fs.readFileSync(new URL('../src/core/orchestrator.js', import.meta.url), 'utf8');
  const feat = fs.readFileSync(new URL('../src/features/index.js', import.meta.url), 'utf8');
  assert.match(orch, /const fallback = reasoningTriedAndFailed && !usedReasoning;/);
  assert.match(orch, /return \{ sessionId: keep \? session\.id : null, text: finalText, trace, model: usedModel, route, plan, fallback \};/);
  assert.match(feat, /Skydive could not run this task: \$\{why\}/);
  assert.match(feat, /Start OpenSkydive's server on \$\{sd\.baseUrl\} or reconnect the reasoning model/);
  assert.match(feat, /ok: false, error: why/);
  const { detectFeature } = await import('../src/features/index.js');
  const f = detectFeature('Jarvis, skydive open VS Code and create a new file solar for a 3D solar system website');
  assert.equal(f.kind, 'skydive_run');
  assert.match(f.task, /open VS Code and create a new file solar/);
});

test('v1.9.6 native OpenSkydive runner: install detection, vision model pick, transcript parser', async () => {
  const sky = await import('../src/skydive/index.js');
  assert.equal(typeof sky.runNative, 'function');
  assert.equal(typeof sky.nativeInstall, 'function');
  // pre-existing vision model wins; non-vision models are ignored
  assert.equal(sky.pickVisionModel(['qwen2.5:1.5b', 'qwen3-vl:4b']), null); // thinking tag never emits command lines
  assert.equal(sky.pickVisionModel(['qwen2.5:1.5b', 'qwen3-vl:4b', 'qwen3-vl:2b-instruct']), 'qwen3-vl:2b-instruct');
  assert.equal(sky.pickVisionModel(['qwen3-vl:2b-instruct', 'qwen3-vl:4b-instruct']), 'qwen3-vl:4b-instruct');
  assert.equal(sky.pickVisionModel(['qwen3-vl:4b-instruct', 'qwen3-vl:4b']), 'qwen3-vl:4b-instruct');
  assert.equal(sky.pickVisionModel(['qwen2.5:1.5b']), null);
  assert.equal(sky.pickVisionModel(['qwen2.5:1.5b', 'qwen3-vl:8b-instruct'], 'qwen3-vl:8b-instruct'), 'qwen3-vl:8b-instruct');
  assert.equal(sky.pickVisionModel(['qwen3-vl:8b-instruct'], 'qwen3-vl:4b-instruct'), 'qwen3-vl:8b-instruct'); // missing preferred falls back
  // transcript parsing of the CLI agent loop output
  const p = sky.parseNativeOutput('[  1.750] cmd 1.1  click 640 360\n[  1.760] done "opened VS Code"\n[  2.100] result: done after 1 turn(s), 3 command(s): opened VS Code');
  assert.equal(p.status, 'done'); assert.equal(p.turns, 1); assert.equal(p.commands, 3); assert.equal(p.summary, 'opened VS Code');
  const fail = sky.parseNativeOutput('[  9.1] result: stopped after 4 turn(s), 7 command(s): max turns reached');
  assert.equal(fail.status, 'stopped'); assert.equal(fail.commands, 7);
  // status exposes the native runner and feature detection routes skydive tasks
  const st = sky.status();
  assert.ok(st.native && typeof st.native.available === 'boolean');
  assert.ok(Array.isArray(st.installs));
});
