/* J.A.R.V.I.S client — flat UI, editable dashboard widgets, no build step. */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------------------------- widgets -------------------------------- */
const WIDGET_TYPES = {
  status:   { label: 'Status dots',  span: 1, title: 'Status',        opts: { dotColor: 'accent' } },
  gauges:   { label: 'Gauges',       span: 2, title: 'System',        opts: { barColor: 'accent' } },
  clock:    { label: 'Clock',        span: 1, title: 'Clock',         opts: {} },
  activity: { label: 'Live activity', span: 1, title: 'Live activity', opts: {} },
  memory:   { label: 'Summary',      span: 1, title: 'Summary',       opts: {} },
  voice:    { label: 'Voice',        span: 1, title: 'Voice',         opts: {} },
  sessions: { label: 'Sessions',     span: 1, title: 'Sessions',      opts: {} },
  note:     { label: 'Note',         span: 2, title: 'Note',          opts: { text: '' } },
};
const DEFAULT_WIDGETS = [
  { id: 'w_status', type: 'status', title: 'Status', span: 1, opts: { dotColor: 'accent' } },
  { id: 'w_gauges', type: 'gauges', title: 'System', span: 2, opts: { barColor: 'accent' } },
  { id: 'w_activity', type: 'activity', title: 'Live activity', span: 1, opts: {} },
  { id: 'w_clock', type: 'clock', title: 'Clock', span: 1, opts: {} },
  { id: 'w_voice', type: 'voice', title: 'Voice', span: 1, opts: {} },
  { id: 'w_memory', type: 'memory', title: 'Summary', span: 1, opts: {} },
  { id: 'w_sessions', type: 'sessions', title: 'Sessions', span: 2, opts: {} },
  { id: 'w_note', type: 'note', title: 'Note', span: 2, opts: { text: '' } },
];
const DEFAULT_UI = { accent: '#4c9aff', widgets: DEFAULT_WIDGETS };

const state = {
  settings: null, sessions: [], agents: [], skills: [], mcp: [], tools: [],
  features: [], automations: [], registry: [],
  providerTypes: {}, activeSession: null, streaming: false, system: null,
  approvals: [], feed: [], editing: false, ui: { accent: DEFAULT_UI.accent, widgets: [] },
};

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'content-type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function toast(msg, bad = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 4200);
}

function md(text) {
  const blocks = [];
  let s = esc(text).replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\n)### (.+)/g, '$1<h3>$2</h3>')
    .replace(/(^|\n)## (.+)/g, '$1<h2>$2</h2>')
    .replace(/\n- /g, '\n• ');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
}

/* --------------------------------- ui settings ------------------------------ */
const saveTimers = {};
function saveUi(key, immediate = false) {
  const ui = { accent: state.ui.accent, widgets: state.ui.widgets, minimized: !!state.ui.minimized };
  clearTimeout(saveTimers[key]);
  const doSave = () => api('/settings', { method: 'POST', body: { ui } }).catch(e => toast(e.message, true));
  if (immediate) doSave(); else saveTimers.ui = setTimeout(doSave, 500);
}
function applyAccent(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return;
  state.ui.accent = hex;
  document.documentElement.style.setProperty('--accent', hex);
  const p = document.getElementById('accentPick');
  if (p) p.value = hex;
}
function loadUi(settings) {
  const saved = settings?.ui || {};
  state.ui.accent = /^#[0-9a-f]{6}$/i.test(saved.accent || '') ? saved.accent : DEFAULT_UI.accent;
  state.ui.widgets = Array.isArray(saved.widgets) && saved.widgets.length
    ? saved.widgets.filter(w => w && WIDGET_TYPES[w.type]).map(w => ({ id: w.id || 'w_' + Math.random().toString(36).slice(2, 8), type: w.type, title: w.title || WIDGET_TYPES[w.type].title, span: Math.min(4, Math.max(1, Number(w.span) || 1)), opts: { ...WIDGET_TYPES[w.type].opts, ...(w.opts || {}) } }))
    : structuredClone(DEFAULT_WIDGETS);
  state.ui.minimized = saved.minimized === true;
  applyAccent(state.ui.accent);
}
$('#accentPick').addEventListener('input', (e) => { applyAccent(e.target.value); saveUi('accent'); });
$('#accentPick').addEventListener('change', (e) => { applyAccent(e.target.value); saveUi('accent', true); });
$('#btnResetWidgets').onclick = () => {
  if (!confirm('Reset the dashboard to the default widgets?')) return;
  state.ui.widgets = structuredClone(DEFAULT_WIDGETS);
  applyAccent(DEFAULT_UI.accent);
  saveUi('reset', true);
  renderBoard();
  toast('Dashboard reset');
};
$('#btnEditWidgets').onclick = () => {
  state.editing = !state.editing;
  $('#btnEditWidgets').textContent = state.editing ? 'Done' : 'Edit widgets';
  $('#widgetPalette').hidden = !state.editing;
  renderBoard();
};

/* -------------------------------- widget board ------------------------------ */
function colorOf(v, fallback = 'var(--accent)') {
  if (!v || v === 'accent') return 'var(--accent)';
  return /^#[0-9a-f]{3,6}$/i.test(v) ? v : fallback;
}

function widgetBody(w) {
  const s = state.settings || {};
  const sys = state.system;
  switch (w.type) {
    case 'status': {
      const active = (s.providers || []).find(p => p.id === s.activeProvider) || (s.providers || [])[0];
      const c = colorOf(w.opts.dotColor);
      const cpu = sys ? sys.cpu.usagePct : null, mem = sys ? sys.mem.usedPct : null;
      const items = [
        ['provider', active ? `${active.label} · ${active.model || 'model'}` : 'no provider', c],
        ['cpu', sys ? `${cpu}%` : '--', sys ? (cpu > 90 ? 'var(--bad)' : cpu > 70 ? 'var(--warn)' : c) : c],
        ['memory', sys ? `${mem}%` : '--', sys ? (mem > 90 ? 'var(--bad)' : mem > 80 ? 'var(--warn)' : c) : c],
        ['mcp', `${state.mcp.filter(m => m.live).length} connected`, c],
      ];
      return `<div class="dots">${items.map(([t, v, col]) => `<span class="sdot"><i style="--c:${col}"></i>${esc(t)}: ${esc(v)}</span>`).join('')}</div>`;
    }
    case 'clock': {
      const d = new Date();
      return `<div class="big">${d.toLocaleTimeString([], { hour12: false })}</div><div class="sub">${esc(d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</div>`;
    }
    case 'gauges': {
      if (!sys) return '<div class="emptyw">Waiting for system data…</div>';
      const bar = colorOf(w.opts.barColor);
      const disk = sys.disks[0] ? Math.round(100 - sys.disks[0].free / sys.disks[0].total * 100) : 0;
      const rows = [
        ['CPU', sys.cpu.usagePct + '%', sys.cpu.usagePct],
        ['Memory', sys.mem.usedPct + '%', sys.mem.usedPct],
        ['Disk', sys.disks[0] ? disk + '%' : '--', disk],
        ['GPU', sys.gpu ? sys.gpu.util + '%' : 'n/a', sys.gpu ? sys.gpu.util : 0],
      ];
      return `<div class="gauges">${rows.map(([l, v, p]) => `<div class="gauge"><span class="label">${l}</span><div class="bar"><i style="width:${Math.max(0, Math.min(100, p))}%;--bar:${bar}"></i></div><span class="val">${v}</span></div>`).join('')}</div>`;
    }
    case 'activity': {
      if (!state.feed.length) return '<div class="emptyw">Nothing yet. Tool calls, syncs and MCP events show up here.</div>';
      return `<div class="feed">${state.feed.slice(0, 14).map(f => `<div class="row ${esc(f.kind || '')}"><b>${esc(f.time)}</b>${esc(f.text)}</div>`).join('')}</div>`;
    }
    case 'memory': {
      const active = (s.providers || []).find(p => p.id === s.activeProvider) || (s.providers || [])[0];
      return `<div class="kv">
        <span class="k">provider</span><span class="v">${esc(active ? active.label : 'none')}</span>
        <span class="k">model</span><span class="v">${esc(active ? active.model || '—' : '—')}</span>
        <span class="k">agents</span><span class="v">${state.agents.length}</span>
        <span class="k">skills</span><span class="v">${state.skills.length}</span>
        <span class="k">chat memory</span><span class="v">${state.sessions.length ? '1 · RAM only' : 'empty'}</span>
        <span class="k">tools</span><span class="v">${state.tools.length}</span>
      </div>`;
    }
    case 'voice':
      return `<div class="dots"><button class="ghost" data-voice>◉ ${voiceOn ? 'Stop listening' : 'Talk'}</button><span class="sdot">${esc(voiceOn ? 'Listening…' : 'Microphone closed')}</span></div>`;
    case 'sessions': {
      const cur = state.sessions[0];
      if (!cur) return '<div class="emptyw">No live chat yet. It starts when you send the first message; it lives in memory only and is cleared when J.A.R.V.I.S shuts down.</div>';
      return `<div class="list"><div class="item"><div class="main"><div class="t">${esc(cur.title)}</div><div class="d">one chat · ${cur.count || 0} messages · RAM only, cleared on shutdown · cloud backup available in Storage</div><div class="d"><button class="ghost" data-chat-backup>Back up to cloud</button></div></div></div></div>`;
    }
    case 'note':
      return `<textarea class="note" data-note rows="4" placeholder="Write anything here…">${esc(w.opts?.text || '')}</textarea>`;
    default:
      return '';
  }
}

function renderBoard() {
  const board = $('#widgetBoard');
  if (!board) return;
  const editing = state.editing;
  board.innerHTML = state.ui.widgets.map((w, i) => `
    <div class="wgt span${w.span} ${editing ? 'editing' : ''}" data-id="${esc(w.id)}">
      <div class="wgthead">
        <h4>${esc(w.title)}</h4>
        ${editing ? `<div class="wgtctl">
          <button data-wact="left" title="Move left" ${i === 0 ? 'disabled' : ''}>◀</button>
          <button data-wact="right" title="Move right" ${i === state.ui.widgets.length - 1 ? 'disabled' : ''}>▶</button>
          <button data-wact="span" title="Cycle width">⇔ ${w.span}</button>
          ${w.type === 'status' || w.type === 'gauges' ? '<button data-wact="color" title="Change dot/bar colour">●</button>' : ''}
          <button data-wact="rename" title="Rename">✎</button>
          <button data-wact="remove" title="Remove">✕</button>
        </div>` : ''}
      </div>
      <div class="wgtbody">${widgetBody(w)}</div>
    </div>`).join('');

  const pal = $('#widgetPalette');
  pal.innerHTML = '<span>Add widget:</span>' + Object.entries(WIDGET_TYPES).map(([k, v]) => `<button class="ghost" data-add="${k}">+ ${esc(v.label)}</button>`).join('');

  $$('[data-open-session]', board).forEach(b => b.onclick = () => openSession(b.dataset.openSession));
  $$('[data-voice]', board).forEach(b => b.onclick = toggleVoice);
  $$('[data-note]', board).forEach(t => t.addEventListener('input', () => {
    const w = state.ui.widgets.find(x => x.id === t.closest('.wgt').dataset.id);
    if (w) { w.opts.text = t.value; saveUi('note'); }
  }));
}

$('#widgetBoard').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-wact]');
  if (!btn) return;
  const wrap = btn.closest('.wgt');
  const idx = state.ui.widgets.findIndex(x => x.id === wrap.dataset.id);
  if (idx < 0) return;
  const w = state.ui.widgets[idx];
  const act = btn.dataset.wact;
  if (act === 'left' && idx > 0) { [state.ui.widgets[idx - 1], state.ui.widgets[idx]] = [state.ui.widgets[idx], state.ui.widgets[idx - 1]]; saveUi('move', true); renderBoard(); }
  else if (act === 'right' && idx < state.ui.widgets.length - 1) { [state.ui.widgets[idx + 1], state.ui.widgets[idx]] = [state.ui.widgets[idx], state.ui.widgets[idx + 1]]; saveUi('move', true); renderBoard(); }
  else if (act === 'span') { w.span = (w.span % 4) + 1; saveUi('span', true); renderBoard(); }
  else if (act === 'rename') {
    const t = prompt('Widget title:', w.title);
    if (t != null && t.trim()) { w.title = t.trim().slice(0, 60); saveUi('rename', true); renderBoard(); }
  }
  else if (act === 'color') {
    const key = w.type === 'status' ? 'dotColor' : 'barColor';
    const cur = w.opts[key] && w.opts[key] !== 'accent' ? w.opts[key] : state.ui.accent;
    const v = prompt('Colour as hex (or "accent" to follow the accent colour):', cur);
    if (v == null) return;
    const val = v.trim().toLowerCase();
    if (val === 'accent' || val === '') w.opts[key] = 'accent';
    else if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(val)) w.opts[key] = val;
    else return toast('Use a hex colour like #4cc38a or "accent"', true);
    saveUi('color', true); renderBoard();
  }
  else if (act === 'remove') { state.ui.widgets.splice(idx, 1); saveUi('remove', true); renderBoard(); toast('Widget removed'); }
});

$('#widgetPalette').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add]');
  if (!b) return;
  const type = b.dataset.add;
  const def = WIDGET_TYPES[type];
  state.ui.widgets.push({ id: type + '_' + Math.random().toString(36).slice(2, 7), type, title: def.title, span: def.span, opts: { ...def.opts } });
  saveUi('add', true);
  renderBoard();
});

/* --------------------------------- navigation ------------------------------- */
/* Features (browser, apps, automation, MCP, skills.sh, skydive, computer) are capabilities
   you ask for in chat or voice, not modes. The dock has one Features hub; the old view names
   stay valid as hub sub-pages so links and the hub cards still open them. */
const FEATURE_VIEWS = ['skills', 'mcp', 'skydive', 'computer', 'automation'];
function show(view) {
  if (!view) view = 'features';
  const railView = FEATURE_VIEWS.includes(view) ? 'features' : view;
  document.body.dataset.view = view;
  document.body.dataset.rail = railView;
  if (window.ItachiEye) window.ItachiEye.setVisible(view === 'chat' && !ambient.on);
  $$('.railbtn').forEach(b => b.classList.toggle('active', b.dataset.view === railView));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  location.hash = view;
  if (view === 'features') loadFeatures();
  if (view === 'cockpit') renderBoard();
  if (view === 'storage') loadStorage();
  if (view === 'updates') loadUpdates();
  if (view === 'skydive') loadSkydive();
  if (view === 'providers') loadRouter();
  if (view === 'computer') loadComputer();
  if (view === 'automation') { renderTools(); loadAutomations(); }
  if (view === 'skills') { renderSkills(); }
  if (view === 'mcp') { renderMcp(); }
  if (view === 'settings') renderRuntime();
  if (view === 'chat') {
    if (state.system && window.JarvisHud) window.JarvisHud.pushSystem(state.system);
    renderHomeFeed();
  }
}
$$('.railbtn').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));

/* --------------------------------- state ----------------------------------- */
async function loadState() {
  const s = await api('/state');
  state.settings = s.settings;
  state.sessions = s.sessions;
  state.agents = s.agents;
  state.skills = s.skills;
  state.mcp = s.mcp;
  state.tools = s.tools;
  state.providerTypes = s.providerTypes;
  syncApprovals(s.approvals || []);
  state.reTools = s.reTools || null;
  state.router = s.router || null;
  state.version = s.version || state.version;
  if (!state.uiLoaded) { loadUi(s.settings); state.uiLoaded = true; }
  renderAll();
}

/* ---------------------------------- modes ----------------------------------- */
/* Every mode has two switchable forms (settings.tier): standard and awakened.
   safe: Guard / Lockdown · unrestricted: Kira / Awakened · sharingan: Mangekyō / Eternal. */
const MODES = {
  safe: { label: 'Computer Safe', long: 'Computer Safe Mode', detail: 'asks before dangerous actions; destructive commands are blocked' },
  unrestricted: { label: 'No Restriction', long: 'No Restriction Mode', detail: 'runs every tool without asking' },
  sharingan: { label: 'Sharingan', long: 'Sharingan Mode', detail: 'reverse engineering anything — no approval prompts, plus re_analyze / re_strings / re_disasm' },
};
const FORMS = {
  safe: {
    standard: { label: 'Guard', long: 'Guard form', detail: 'asks before dangerous tools; catastrophic commands are blocked' },
    awakened: { label: 'Lockdown', long: 'Lockdown form', detail: 'blocks every dangerous tool outright — read-only tools only' },
  },
  unrestricted: {
    standard: { label: 'Kira', long: 'Kira form', detail: 'clean crimson Kira eye with electron-style orbits; every tool runs without asking' },
    awakened: { label: 'Awakened', long: 'Awakened Kira form', detail: 'deeper crimson, halo and cross-flare always lit, four blades' },
  },
  sharingan: {
    standard: { label: 'Mangekyō', long: 'Mangekyō form', detail: 'Kakashi’s three-blade pinwheel; every tool runs without asking plus RE tools' },
    awakened: { label: 'Eternal', long: 'Eternal Mangekyō form', detail: 'Madara Uchiha’s Eternal Mangekyō: three pinwheel arms with ringed eyes around a black pupil, black iris border split by three bars; every tool runs without asking plus RE tools' },
  },
};
function appMode() {
  const m = state.settings && state.settings.mode;
  return MODES[m] ? m : 'safe';
}
function appTier() {
  return state.settings && state.settings.tier === 'awakened' ? 'awakened' : 'standard';
}
function applyModeUi() {
  const m = appMode(), t = appTier(), form = FORMS[m][t];
  document.body.classList.toggle('mode-safe', m === 'safe');
  document.body.classList.toggle('mode-unrestricted', m === 'unrestricted');
  document.body.classList.toggle('mode-sharingan', m === 'sharingan');
  document.body.classList.toggle('tier-awakened', t === 'awakened');
  document.body.classList.toggle('tier-standard', t === 'standard');
  $$('#modeSwitch [data-mode]').forEach(b => {
    const on = b.dataset.mode === m;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $$('#tierSwitch [data-tier]').forEach(b => {
    const on = b.dataset.tier === t;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.textContent = FORMS[m][b.dataset.tier].label;
    b.title = FORMS[m][b.dataset.tier].long + ': ' + FORMS[m][b.dataset.tier].detail;
  });
  const f = $('#settingsForm');
  if (f && f.elements.mode) f.elements.mode.value = m;
  if (f && f.elements.tier) {
    f.elements.tier.value = t;
    for (const v of ['standard', 'awakened']) {
      const opt = [...f.elements.tier.options].find(o => o.value === v);
      if (opt) opt.textContent = (v === 'standard' ? 'Standard' : 'Awakened') + ' — ' + FORMS[m][v].label + ': ' + FORMS[m][v].detail;
    }
  }
  if (window.ItachiEye && window.ItachiEye.setMode) window.ItachiEye.setMode(m);
  if (window.ItachiEye && window.ItachiEye.setTier) window.ItachiEye.setTier(t);
}
async function setMode(mode) {
  // Only skip when settings are actually loaded and already on this mode; before the first
  // loadState() the default would read as 'safe' and swallow a click on Computer Safe.
  if (!MODES[mode] || (state.settings && state.settings.mode === mode)) return;
  const prev = appMode();
  state.settings = { ...(state.settings || {}), mode };
  applyModeUi();
  try {
    const next = await api('/settings', { method: 'POST', body: { mode } });
    state.settings = next;
    const form = FORMS[mode][appTier()];
    toast(MODES[mode].long + ' · ' + form.long + ' — ' + form.detail);
    feed(mode === 'safe' ? 'good' : 'bad', MODES[mode].long + ' · ' + form.long + ' enabled');
  } catch (err) {
    state.settings = { ...(state.settings || {}), mode: prev };
    toast('Could not change mode: ' + err.message, true);
  }
  applyModeUi();
}
async function setTier(tier) {
  if (!FORMS[appMode()][tier] || tier === appTier()) return;
  const prev = appTier();
  state.settings = { ...(state.settings || {}), tier };
  applyModeUi();
  try {
    const next = await api('/settings', { method: 'POST', body: { tier } });
    state.settings = next;
    const m = appMode(), form = FORMS[m][tier];
    toast(MODES[m].long + ' · ' + form.long + ' — ' + form.detail);
    feed(tier === 'awakened' ? 'bad' : 'good', MODES[m].long + ' · ' + form.long + ' enabled');
  } catch (err) {
    state.settings = { ...(state.settings || {}), tier: prev };
    toast('Could not change form: ' + err.message, true);
  }
  applyModeUi();
}
$$('#modeSwitch [data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
$$('#tierSwitch [data-tier]').forEach(b => b.addEventListener('click', () => setTier(b.dataset.tier)));

function renderAll() {
  applyModeUi();
  renderHeader();
  renderProviders();
  renderAgents();
  renderSkills();
  renderMcp();
  if (state.features.length) renderFeatures();
  if (document.body.dataset.view === 'features') loadFeatures();
  if (document.body.dataset.view === 'automation') loadAutomations();
  renderTools();
  renderRuntime();
  renderRouter();
  syncVoiceLangUi();
  fillSkydiveConfig();
  if (window.JarvisHud) window.JarvisHud.refreshConnections();
  renderHomeFeed();
  if ($('#view-cockpit').classList.contains('active')) renderBoard();
}

function renderHeader() {
  const s = state.settings || {};
  const active = (s.providers || []).find(p => p.id === s.activeProvider) || (s.providers || [])[0];
  const pill = $('#pillModel');
  pill.className = 'pill ' + (active ? 'ok' : 'warn');
  pill.querySelector('span').textContent = active ? `${active.label} · ${active.model || 'model?'}` : 'no provider — open Providers';
  const agentSel = $('#agentSelect');
  if (agentSel.dataset.filled !== '1') {
    agentSel.innerHTML = state.agents.map(a => `<option value="${esc(a.id)}">${esc(a.name)} · ${esc(a.role || '')}</option>`).join('');
    agentSel.dataset.filled = '1';
    if (state.agents.some(a => a.id === 'main')) agentSel.value = 'main';
  }
  const provSel = $('#agentProvider');
  if (provSel && provSel.dataset.filled !== '1') {
    provSel.innerHTML = '<option value="">Active provider</option>' + (s.providers || []).map(p => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');
    provSel.dataset.filled = '1';
  }
}

/* Single RAM chat: there is exactly one conversation. It is loaded only while the server is
   running and is wiped at boot/shutdown; no new-chat button, no session picker, no delete. */
async function loadSingleChat() {
  const cur = state.sessions[0];
  if (!cur) { state.activeSession = null; renderEmpty(); updateChatSub(); return; }
  try {
    const data = await api('/sessions/' + cur.id);
    state.activeSession = cur.id;
    const box = $('#messages');
    box.innerHTML = '';
    for (const m of data.messages) {
      if (m.role === 'tool') continue;
      addMessage(m.role, m.content, false);
    }
    if (!data.messages.length) renderEmpty();
    scrollBottom();
  } catch { renderEmpty(); }
  updateChatSub();
}
let chatBackupInfo = null;
function updateChatSub() {
  const el = $('#chatSub'); if (!el) return;
  const kb = chatBackupInfo?.bytes ? ` · cloud backup ${new Date(chatBackupInfo.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${Math.round(chatBackupInfo.bytes / 1024)} KB)` : '';
  el.textContent = 'One chat · RAM only · clears on shutdown' + kb;
  el.title = chatBackupInfo?.error ? 'Last cloud backup failed: ' + chatBackupInfo.error : (chatBackupInfo?.url || chatBackupInfo?.file || 'Back up to the Storage → Cloud Sync folder to keep a copy');
}
async function backupChat() {
  try {
    const r = await api('/chat/backup', { method: 'POST', body: {} });
    if (r.ok) { chatBackupInfo = r; toast(r.empty ? 'Nothing to back up yet.' : 'Chat backed up to cloud.'); }
    else toast('Cloud backup failed: ' + (r.error || 'unknown'), true);
  } catch (e) { toast('Cloud backup failed: ' + e.message, true); }
  updateChatSub();
  if ($('#view-storage')?.classList.contains('active')) loadStorage().catch(() => { });
}

const SUGGESTIONS = [
  'Take a screenshot, describe what is on screen and click the first button you see',
  'What can you do on this machine?',
  'Open Notepad, type a short hello note and take a screenshot to confirm',
  'Remember that I prefer short answers',
];
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Working late';
}
function renderEmpty() {
  const s = state.settings || {};
  const who = (s.userName && String(s.userName).trim()) || 'Sir';
  const d = new Date();
  const dateStr = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const noProvider = !(s.providers || []).length;
  $('#messages').innerHTML = `<div class="empty" id="chatEmpty">
    <div class="empty-kicker">J.A.R.V.I.S · SINGLE CONVERSATION</div>
    <h1>${esc(greeting())}, ${esc(who)}.</h1>
    <div class="empty-date">${esc(dateStr)}</div>
    <p>${noProvider ? 'No model is connected yet. Open <em>Providers</em> to add your own key or use the local Ollama model, then ask me anything.' : 'Ask, command, or say <em>remember that</em>. I run tools on this machine, read files, manage projects, and call any configured model.'}</p>
    <div class="suggest">${SUGGESTIONS.map(s => `<button data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>
    <div class="empty-note">Only one chat exists here. It is kept in memory while JARVIS runs and is erased automatically when JARVIS shuts down — so it can never pile up in laptop storage. Back it up to your cloud folder from the chat header or from Storage.</div>
  </div>`;
  $$('.suggest button').forEach(b => b.onclick = () => { $('#input').value = b.dataset.q; $('#composer').requestSubmit(); });
}
function scrollBottom() { const m = $('#messages'); m.scrollTop = m.scrollHeight; }

function addMessage(role, content, markdown = true) {
  const empty = $('#chatEmpty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = 'msg ' + (role === 'user' ? 'user' : 'assistant');
  el.innerHTML = `<div class="avatar">${role === 'user' ? 'YOU' : 'J'}</div><div class="bubble">${markdown ? md(content) : esc(content)}</div>`;
  $('#messages').append(el);
  scrollBottom();
  return el.querySelector('.bubble');
}

/* ----------------------------------- chat ---------------------------------- */
$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#input');
  const text = input.value.trim();
  if (!text || state.streaming) return;
  input.value = '';
  input.style.height = 'auto';
  state.streaming = true;
  $('#sendBtn').disabled = true;
  if (window.JarvisHud) window.JarvisHud.setBusy(true);
  if (window.ItachiEye) window.ItachiEye.setState('thinking');
  addMessage('user', text, false);
  const bubble = addMessage('assistant', '', true);
  bubble.innerHTML = '<span class="typing"></span>';
  const setBar = (t, on = true) => { const b = $('#aiBar'); if (!b) return; b.hidden = !on; $('#aiBarText').textContent = t || ''; };
  setBar('Thinking…');
  setAmbientMood('thinking');
  let finalText = '', failed = false, failMsg = '';

  try {
    const isVoiceTurn = state.voiceTurn === true;
    state.voiceTurn = false;
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: text, sessionId: state.activeSession, agent: $('#agentSelect').value || 'main', voice: isVoiceTurn }),
    });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', out = '', toolRow = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        let evt;
        try { evt = JSON.parse(line.slice(5)); } catch { continue; }
        if (evt.type === 'token') {
          out += evt.text;
          // Never flash a raw tool block in the chat: everything from the opening fence on is plumbing.
          const cut = out.search(/```(?:tool|tool_call|json)?\s*\{/);
          const shown = cut >= 0 ? out.slice(0, cut) : out;
          if (cut < 0 || shown.trim()) bubble.innerHTML = md(shown) + ' <span class="typing"></span>';
          scrollBottom();
        }
        else if (evt.type === 'segment') { out = evt.text; bubble.innerHTML = md(out); }
        else if (evt.type === 'status') {
          setBar(evt.text || '…', !evt.done);
          if (!out.trim() && bubble.querySelector('.typing')) bubble.innerHTML = `<span class="typing"></span> <span class="muted">${esc(evt.text || '')}</span>`;
          scrollBottom();
        }
        else if (evt.type === 'route') {
          if (evt.route === 'reasoning') { setBar(`Reasoning · ${evt.model} · ${evt.ms} ms`); feed('good', `router → ${evt.model}`); }
          else if (evt.route === 'local-fallback') { feed('bad', 'reasoning model unavailable: ' + (evt.error || 'offline')); }
          else if (evt.route === 'provider-fallback') { feed('bad', 'provider unreachable — using ' + (evt.model || evt.to)); }
        }
        else if (evt.type === 'tool.start') {
          out = '';
          bubble.innerHTML = '';
          const row = document.createElement('div');
          row.className = 'toolchip';
          row.textContent = `⚙ ${evt.tool}${evt.risk ? ' — ' + evt.risk : ''} …`;
          bubble.append(row); toolRow = row;
          setBar(`Running ${evt.tool}${evt.risk ? ' · ' + evt.risk : ''}…`);
          feed('tool', evt.tool + (evt.risk ? ' · ' + evt.risk : '')); scrollBottom();
        }
        else if (evt.type === 'tool.result') {
          if (toolRow) {
            toolRow.classList.add(evt.ok ? 'ok' : (evt.blocked ? 'blocked' : 'fail'));
            toolRow.textContent = `${evt.ok ? '✓' : evt.blocked ? '⛔' : '✕'} ${evt.tool}${evt.summary ? ' — ' + evt.summary : ''}`;
          }
          if (evt.url && /^\/api\/computer\/shot\//.test(evt.url)) {
            const wrap = document.createElement('div'); wrap.className = 'shotmsg';
            wrap.innerHTML = `<img src="${esc(evt.url)}" alt="screen JARVIS just captured" />`;
            bubble.append(wrap);
            if (typeof state.cuShots === 'undefined') state.cuShots = [];
            state.cuShots.unshift({ url: evt.url, tool: evt.tool, at: Date.now() });
            if ($('#view-computer').classList.contains('active')) loadComputer();
          }
          feed(evt.ok ? 'good' : 'bad', evt.tool + (evt.summary ? ': ' + evt.summary : ''));
          setBar(`Tool ${evt.tool} ${evt.ok ? 'finished' : (evt.blocked ? 'blocked' : 'failed')} · continuing…`);
          scrollBottom();
        }
        else if (evt.type === 'done') {
          state.activeSession = evt.sessionId; setBar('', false);
          if (evt.plan && evt.plan.steps && evt.plan.steps.length) feed('good', `done · ${evt.plan.steps.length} step(s)${evt.model ? ' · ' + evt.model : ''}`);
          if (evt.text) { out = evt.text; bubble.innerHTML = md(out); }
          else if (!failed && toolRow && !bubble.textContent.trim()) bubble.innerHTML = '<em class="muted">Done.</em>';
          finalText = out;
          loadState().catch(() => {});
        }
        else if (evt.type === 'error') {
          failed = true; failMsg = evt.error || 'Chat failed';
          bubble.innerHTML = `<span style="color:var(--bad)">${esc(failMsg)}</span>`;
          setBar('', false); toast(failMsg, true);
        }
      }
    }
    if (failed) { /* the error message stays in the bubble */ }
    else if (!out && toolRow) bubble.insertAdjacentHTML('beforeend', '<div class="muted">Done.</div>');
    else if (!out) bubble.innerHTML = '<em class="muted">(no reply)</em>';
  } catch (err) {
    failed = true; failMsg = err.message || 'Chat failed';
    bubble.innerHTML = `<span style="color:var(--bad)">${esc(failMsg)}</span>`;
    toast(failMsg, true);
  } finally {
    state.streaming = false;
    $('#sendBtn').disabled = false;
    setBar('', false);
    if (window.JarvisHud) window.JarvisHud.setBusy(false);
    if (voiceMode) voiceAfterReply(failed ? voiceFailureText(failMsg) : finalText);
    if (window.ItachiEye && !voiceOn && !(tts && tts.utter) && !state.streaming) window.ItachiEye.setState('ambient');
    if (!(tts && tts.utter)) setAmbientMood(ambientMood());
    refreshVoicePill();
    scrollBottom();
  }
});
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); } });
$('#input').addEventListener('input', (e) => { e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px'; });

/* ---------------------------------- feed ----------------------------------- */
function renderHomeFeed() {
  const box = $('#feed');
  if (!box) return;
  if (!state.feed.length) { box.innerHTML = '<div class="muted">Nothing yet. Tool calls, syncs and MCP events show up here.</div>'; return; }
  box.innerHTML = state.feed.slice(0, 24).map(f => `<div class="row ${esc(f.kind || '')}"><b>${esc(f.time)}</b>${esc(f.text)}</div>`).join('');
}
function feed(kind, text) {
  state.feed.unshift({ kind, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), text });
  state.feed = state.feed.slice(0, 40);
  const activeEl = document.activeElement;
  const typing = activeEl && activeEl.closest && activeEl.closest('#widgetBoard');
  if ($('#view-cockpit').classList.contains('active') && !typing && !state.editing) renderBoard();
  renderHomeFeed();
}

/* ---------------------------------- system --------------------------------- */
$('#btnVoice').onclick = toggleVoice;
if ($('#btnVoice2')) $('#btnVoice2').onclick = toggleVoice;

async function pollSystem() {
  try {
    const { system } = await api('/system');
    state.system = system;
    if (window.JarvisHud) window.JarvisHud.pushSystem(system);
    refreshLiveWidgets();
  } catch { }
}
/** Update only the live widget bodies so inputs and edit controls are never rebuilt. */
function refreshLiveWidgets() {
  if (!$('#view-cockpit').classList.contains('active')) return;
  for (const w of state.ui.widgets) {
    if (!['status', 'gauges', 'clock', 'memory', 'activity', 'voice'].includes(w.type)) continue;
    const body = document.querySelector(`.wgt[data-id="${CSS.escape(w.id)}"] .wgtbody`);
    if (!body) continue;
    if (w.type === 'activity' && document.activeElement && body.contains(document.activeElement)) continue;
    body.innerHTML = widgetBody(w);
    if (w.type === 'voice') { const b = body.querySelector('[data-voice]'); if (b) b.onclick = toggleVoice; }
  }
}

/* --------------------------------- providers -------------------------------- */
// Setup line under the Type select: where to get a key / what to leave blank.
function renderProviderHint() {
  const el = $('#provHint'), sel = $('#provType');
  if (!el || !sel) return;
  const t = (state.providerTypes || {})[sel.value] || {};
  el.textContent = t.hint || '';
}
function renderProviders() {
  const s = state.settings || {};
  const typeSel = $('#provType');
  if (typeSel.dataset.filled !== '1') {
    typeSel.innerHTML = Object.entries(state.providerTypes || {}).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    typeSel.dataset.filled = '1';
    typeSel.onchange = renderProviderHint;
  }
  renderProviderHint();
  const provs = s.providers || [];
  $('#providerList').innerHTML = provs.length ? provs.map(p => `
    <div class="item">
      <div class="main">
        <div class="t">${esc(p.label)} ${p.id === s.activeProvider ? '<span class="tag ok">active</span>' : ''}</div>
        <div class="d">${esc(p.type)} · ${esc(p.model || '')} · ${esc(p.baseUrl || '')} ${p.keyRef ? (p.hasKey ? '· key stored' : '· key missing') : '· no key'}</div>
      </div>
      <div class="actions">
        <button class="ghost" data-act="activate" data-id="${esc(p.id)}">Use</button>
        <button class="ghost" data-act="test" data-id="${esc(p.id)}">Test</button>
        <button class="ghost" data-act="discover" data-id="${esc(p.id)}">Models</button>
        <button class="ghost danger" data-act="del" data-id="${esc(p.id)}">Remove</button>
      </div>
    </div>`).join('') : '<div class="muted">Nothing configured yet. Paste a key, or start Ollama locally.</div>';

  $$('#providerList [data-act]').forEach(b => b.onclick = async () => {
    const id = b.dataset.id;
    try {
      if (b.dataset.act === 'activate') { await api('/providers/activate', { method: 'POST', body: { id } }); toast('Provider active'); }
      if (b.dataset.act === 'test') { b.textContent = '…'; const r = await api('/providers/test', { method: 'POST', body: { id } }); toast(r.ok ? `OK ${r.latencyMs}ms: ${r.sample}` : `Failed: ${r.error}`, !r.ok); b.textContent = 'Test'; }
      if (b.dataset.act === 'discover') { const r = await api('/providers/discover', { method: 'POST', body: { id } }); toast(r.error ? r.error : `${r.models.length} models`); }
      if (b.dataset.act === 'del') { if (!confirm('Remove provider?')) return; await api('/providers/' + id, { method: 'DELETE' }); }
      await loadState();
    } catch (e) { toast(e.message, true); }
  });
}
$('#providerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('/providers', {
      method: 'POST',
      body: {
        type: f.get('type'), label: f.get('label') || undefined, baseUrl: f.get('baseUrl') || undefined,
        apiKey: f.get('apiKey') || undefined, model: f.get('model') || undefined,
        models: f.get('model') ? [f.get('model')] : undefined,
      },
    });
    e.target.reset();
    toast('Provider added');
    await loadState();
  } catch (err) { toast(err.message, true); }
});
$('#btnDetect').onclick = async () => {
  try {
    const { found } = await api('/providers/detect', { method: 'POST', body: {} });
    if (!found.length) return toast('No local server found (start Ollama or llama.cpp)', true);
    for (const f of found) await api('/providers', { method: 'POST', body: { type: f.type, baseUrl: f.baseUrl } });
    toast(`Found ${found.length} local server(s)`);
    await loadState();
  } catch (e) { toast(e.message, true); }
};

/* ---------------------------------- agents --------------------------------- */
function renderAgents() {
  $('#agentList').innerHTML = state.agents.map(a => `
    <div class="item">
      <div class="main"><div class="t">${esc(a.name)} <span class="tag">${esc(a.role || '')}</span></div>
        <div class="d">${esc((a.system || '').slice(0, 130))}</div></div>
      <div class="actions">${a.builtin ? '<span class="tag">built in</span>' : `<button class="ghost danger" data-del="${esc(a.id)}">Remove</button>`}</div>
    </div>`).join('');
  $$('#agentList [data-del]').forEach(b => b.onclick = async () => { await api('/agents/' + b.dataset.del, { method: 'DELETE' }); await loadState(); });
}
$('#agentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('/agents', { method: 'POST', body: { name: f.get('name'), role: f.get('role'), system: f.get('system'), provider: f.get('provider') || null, model: f.get('model') || null } });
    e.target.reset();
    toast('Agent created');
    await loadState();
  } catch (err) { toast(err.message, true); }
});

/* ---------------------------------- features -------------------------------- */
const FEATURE_ICONS = {
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/>',
  cursor: '<path d="M6 3l12 8-5 1.4L16 19l-2.4 1-3-6.2L6 17z"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  app: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="1.5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  spark: '<path d="M12 3l2.2 5.4L20 10l-5.2 2.2L13 18l-2.2-5.3L5 10l5.4-1.6z"/>',
  plane: '<path d="M3 13l18-7-6 15-3-6z"/>',
};
async function loadFeatures() {
  const grid = $('#featureGrid');
  if (grid && !state.features.length) grid.innerHTML = '<div class="muted">Checking what is ready on this PC.</div>';
  try {
    const { features } = await api('/features');
    state.features = features || [];
    renderFeatures();
  } catch (e) { if (grid) grid.innerHTML = `<div class="muted">${esc(e.message)}</div>`; }
}
function wireSayButtons(root = document) {
  root.querySelectorAll('[data-say]').forEach(b => {
    if (b.dataset.sayWired) return;
    b.dataset.sayWired = '1';
    b.onclick = () => {
      const input = $('#input');
      if (!input) return;
      show('chat');
      input.value = b.dataset.say || '';
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 160) + 'px';
      if ($('#composer')) $('#composer').requestSubmit();
    };
  });
}
function renderFeatures() {
  const grid = $('#featureGrid');
  if (!grid) return;
  grid.innerHTML = state.features.length ? state.features.map(f => `
    <div class="featcard ${f.ready ? '' : 'off'}">
      <div class="featic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${FEATURE_ICONS[f.icon] || FEATURE_ICONS.spark}</svg></div>
      <div class="featbody">
        <div class="t">${esc(f.name)} <span class="tag ${f.ready ? 'ok' : 'warn'}">${f.ready ? 'ready' : 'unavailable'}</span></div>
        <div class="d">${esc(f.status || '')}</div>
        <div class="say">Try: <button type="button" class="chipsay" data-say="${esc(f.how || '')}">${esc(f.how || '')}</button></div>
      </div>
      <div class="actions">${f.view ? `<button type="button" class="ghost" data-open="${esc(f.view)}">Open</button>` : ''}</div>
    </div>`).join('') : '<div class="muted">No features reported.</div>';
  $$('#featureGrid [data-open]').forEach(b => b.onclick = () => show(b.dataset.open));
  wireSayButtons(grid);
  wireSayButtons($('#featureChips') || document.createElement('div'));
}
if ($('#btnFeaturesRefresh')) $('#btnFeaturesRefresh').onclick = () => loadFeatures();
wireSayButtons(document);

/* ------------------------------- skills.sh UI -------------------------------- */
async function searchRegistry(q) {
  const box = $('#registryResults');
  if (!box) return;
  box.innerHTML = '<div class="muted">Searching skills.sh.</div>';
  try {
    const { results } = await api('/skills/registry/search?q=' + encodeURIComponent(q || ''));
    state.registry = results || [];
    box.innerHTML = state.registry.length ? state.registry.map(r => `
      <div class="item">
        <div class="main"><div class="t">${esc(r.name)} <span class="tag">${Number(r.installs || 0).toLocaleString()} installs</span></div>
          <div class="d">${esc(r.source)}${r.description ? ' - ' + esc(r.description) : ''}</div></div>
        <div class="actions"><button class="ghost" data-reginst="${esc(`${r.source}@${r.skillId}`)}">Install</button></div>
      </div>`).join('') : '<div class="muted">No skills matched that search.</div>';
    $$('#registryResults [data-reginst]').forEach(b => b.onclick = () => installRegistry(b.dataset.reginst));
  } catch (e) { box.innerHTML = `<div class="muted">${esc(e.message)}</div>`; }
}
async function installRegistry(ref) {
  if (!ref) return;
  toast('Installing from skills.sh.');
  try {
    const r = await api('/skills/registry/install', { method: 'POST', body: { ref } });
    const s = r.installed && r.installed.skill;
    toast(`Installed ${s?.name || ref} from ${s?.source || 'skills.sh'}`);
    await loadState();
  } catch (e) { toast(e.message, true); }
}
if ($('#registrySearchForm')) $('#registrySearchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  searchRegistry(new FormData(e.target).get('q'));
});
if ($('#registryInstallForm')) $('#registryInstallForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const ref = String(new FormData(e.target).get('ref') || '').trim();
  if (ref) installRegistry(ref);
});

/* ------------------------------- automations UI ------------------------------ */
async function loadAutomations() {
  const box = $('#autoList');
  if (!box) return;
  try {
    const { automations } = await api('/automations');
    state.automations = automations || [];
    box.innerHTML = state.automations.length ? state.automations.map(a => `
      <div class="item">
        <div class="main"><div class="t">${esc(a.task || a.name || 'Automation')} <span class="tag ${a.enabled === false ? '' : 'ok'}">${a.enabled === false ? 'done' : (a.repeat ? 'repeats' : 'once')}</span></div>
          <div class="d">${esc(a.whenText || 'not scheduled')}${a.lastRunAt ? ' - last ran ' + new Date(a.lastRunAt).toLocaleString() : ''}${a.lastResult && a.lastResult.text ? ' - ' + esc(String(a.lastResult.text).slice(0, 140)) : ''}${a.lastResult && a.lastResult.error ? ' - ' + esc(String(a.lastResult.error).slice(0, 140)) : ''}</div></div>
        <div class="actions"><button class="ghost" data-autorun="${esc(a.id)}">Run now</button><button class="ghost danger" data-autorm="${esc(a.id)}">Remove</button></div>
      </div>`).join('') : '<div class="muted">No scheduled automations. Try "in 10 minutes" or "every day at 8 am".</div>';
    $$('#autoList [data-autorun]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await api(`/automations/${b.dataset.autorun}/run`, { method: 'POST', body: {} }); toast('Ran automation'); }
      catch (e) { toast(e.message, true); }
      await loadAutomations();
    });
    $$('#autoList [data-autorm]').forEach(b => b.onclick = async () => {
      await api('/automations/' + b.dataset.autorm, { method: 'DELETE' });
      await loadAutomations();
    });
  } catch (e) { box.innerHTML = `<div class="muted">${esc(e.message)}</div>`; }
}
if ($('#autoForm')) $('#autoForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const r = await api('/automations', { method: 'POST', body: { task: f.get('task'), when: f.get('when') } });
    toast('Scheduled for ' + (r.automation?.whenText || 'later'));
    e.target.reset();
    await loadAutomations();
  } catch (err) { toast(err.message, true); }
});

/* ---------------------------------- skills --------------------------------- */
function renderSkills() {
  $('#skillList').innerHTML = state.skills.length ? state.skills.map(s => `
    <div class="item">
      <div class="main"><div class="t">${esc(s.name)} <span class="tag">${esc(s.version || '1.0.0')}</span>${s.source && s.source !== 'local' ? ` <span class="tag ok">${esc(s.source)}</span>` : ''}${s.kind === 'instruction' ? ' <span class="tag">instructions</span>' : ''}</div>
        <div class="d">${esc(s.description || '')}</div></div>
      <div class="actions">${s.runner ? `<button class="ghost" data-run="${esc(s.id)}">Run</button>` : ''}<button class="ghost danger" data-rm="${esc(s.id)}">Remove</button></div>
    </div>`).join('') : '<div class="muted">No skills yet. Install from GitHub or generate one.</div>';
  $$('#skillList [data-run]').forEach(b => b.onclick = async () => {
    try { const r = await api(`/skills/${b.dataset.run}/run`, { method: 'POST', body: { input: '' } }); toast('Skill output: ' + JSON.stringify(r.result).slice(0, 140)); }
    catch (e) { toast(e.message, true); }
  });
  $$('#skillList [data-rm]').forEach(b => b.onclick = async () => {
    if (!confirm('Remove skill?')) return;
    await api('/skills/' + b.dataset.rm, { method: 'DELETE' });
    await loadState();
  });
}
$('#skillForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const src = new FormData(e.target).get('source');
  if (!src) return;
  toast('Installing…');
  try { await api('/skills/install', { method: 'POST', body: { source: src } }); toast('Installed'); await loadState(); }
  catch (err) { toast(err.message, true); }
});
$('#skillGenForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = new FormData(e.target).get('description');
  if (!d) return;
  toast('Generating skill with the active model…');
  try { await api('/skills/generate', { method: 'POST', body: { description: d } }); toast('Skill generated'); await loadState(); }
  catch (err) { toast(err.message, true); }
});

/* ----------------------------------- mcp ----------------------------------- */
function renderMcp() {
  $('#mcpList').innerHTML = state.mcp.length ? state.mcp.map(s => `
    <div class="item">
      <div class="main"><div class="t">${esc(s.name)} <span class="tag ${s.live ? 'ok' : ''}">${s.live ? 'connected · ' + s.toolCount + ' tools' : (s.last_status || 'disconnected')}</span></div>
        <div class="d">${esc(s.transport)} ${esc(s.command || '')} ${esc((s.args || []).join(' '))} ${esc(s.url || '')} ${s.last_error ? '· ' + esc(s.last_error) : ''}</div></div>
      <div class="actions">
        <button class="ghost" data-mcp="${esc(s.id)}">${s.live ? 'Reconnect' : 'Connect'}</button>
        <button class="ghost danger" data-mcprm="${esc(s.id)}">Remove</button>
      </div>
    </div>`).join('') : '<div class="muted">No MCP servers. Add one on the left.</div>';
  $$('#mcpList [data-mcp]').forEach(b => b.onclick = async () => {
    try { await api(`/mcp/${b.dataset.mcp}/connect`, { method: 'POST', body: {} }); toast('Connected'); await loadState(); }
    catch (e) { toast(e.message, true); }
  });
  $$('#mcpList [data-mcprm]').forEach(b => b.onclick = async () => {
    if (!confirm('Remove server?')) return;
    await api('/mcp/' + b.dataset.mcprm, { method: 'DELETE' });
    await loadState();
  });
  renderKicadPreset();
}
function renderKicadPreset() {
  const box = $('#kicadMcpStatus');
  if (!box) return;
  const k = (state.mcp || []).find(s => /kicad/i.test(s.name || '') || /kicad/i.test([s.command, ...(s.args || [])].join(' ')));
  box.innerHTML = k ? kv([
    ['name', k.name],
    ['status', k.live ? `connected - ${k.toolCount || 0} tools` : (k.last_status || 'registered, not connected')],
    ['command', [k.command, ...(k.args || [])].join(' ') || k.url || ''],
    ['last error', k.last_error || 'none'],
  ]) : '<div class="muted">Not registered yet. Connect it here or say "connect MCP with KiCad" in chat.</div>';
}
if ($('#btnKicadConnect')) $('#btnKicadConnect').onclick = async () => {
  const btn = $('#btnKicadConnect');
  const box = $('#kicadMcpStatus');
  btn.disabled = true;
  if (box) box.innerHTML = '<div class="muted">Starting KiCad MCP. The first run downloads it with uvx and can take a minute.</div>';
  try {
    const r = await api('/mcp/kicad/connect', { method: 'POST', body: {} });
    toast(`KiCad MCP connected - ${r.toolCount || 0} tools`);
    await loadState();
  } catch (e) {
    toast(e.message, true);
    if (box) box.innerHTML = `<div class="muted">${esc(e.message)}</div>`;
  } finally { btn.disabled = false; }
};
if ($('#btnKicadDisconnect')) $('#btnKicadDisconnect').onclick = async () => {
  try { await api('/mcp/kicad/disconnect', { method: 'POST', body: {} }); toast('KiCad MCP disconnected'); await loadState(); }
  catch (e) { toast(e.message, true); }
};
$('#mcpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('/mcp', {
      method: 'POST',
      body: {
        name: f.get('name'), transport: f.get('transport'), command: f.get('command') || null,
        args: String(f.get('args') || '').split(/\s+/).filter(Boolean), url: f.get('url') || null,
      },
    });
    e.target.reset();
    toast('Server added — connect when ready');
    await loadState();
  } catch (err) { toast(err.message, true); }
});

/* --------------------------------- skydive --------------------------------- */
async function loadSkydive() {
  try {
    const { status, activity } = await api('/skydive');
    const rows = [
      ['enabled', status.enabled ? 'yes' : 'no'], ['rest reachable', status.reachable ? 'yes' : 'no'],
      ['base url', status.baseUrl], ['decider', status.decider],
      ['installs', (status.installs || []).join(', ') || 'none detected'],
      ['native runner', status.native?.available ? 'installed at ' + status.native.home : 'not found'],
      ['local vision model', status.native?.model || (status.native?.models || []).join(', ') || 'none — run: ollama pull qwen3-vl:2b-instruct'],
      ['last probe', status.lastProbe?.at || 'never'],
      ['capabilities', (status.capabilities || []).map(c => c.kind + ':' + c.path).join(', ') || 'none'],
    ];
    if (status.native) $('#skydiveStatus').innerHTML = kv(rows);
    $('#skydiveLog').innerHTML = (activity || []).map(a => `<div class="item"><div class="main"><div class="t">${esc(a.task || '')}</div><div class="d">${esc(a.via)} · ${new Date(a.at).toLocaleString()} ${a.ms ? '· ' + a.ms + 'ms' : ''}</div></div><span class="tag">${esc(a.model || '')}</span></div>`).join('') || '<div class="muted">No runs yet.</div>';
    if ($('#skydiveUrl') && !$('#skydiveUrl').value) $('#skydiveUrl').value = status.baseUrl || '';
    if ($('#skydiveStt')) $('#skydiveStt').value = status.stt?.provider || 'browser';
    if ($('#skydiveDecider')) $('#skydiveDecider').value = status.decider || 'auto';
  } catch (e) { toast(e.message, true); }
}
function fillSkydiveConfig() { }
$('#skydiveForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/skydive/config', { method: 'POST', body: { baseUrl: $('#skydiveUrl').value, decider: $('#skydiveDecider').value, stt: { provider: $('#skydiveStt').value } } });
  toast('Saved');
  loadSkydive();
});
$('#btnProbe').onclick = async () => {
  try { await api('/skydive/probe', { method: 'POST', body: { baseUrl: $('#skydiveUrl').value } }); toast('Probe complete'); loadSkydive(); }
  catch (e) { toast(e.message, true); }
};
$('#skydiveRunForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const task = new FormData(e.target).get('task');
  $('#skydiveOut').textContent = 'running…';
  try { const r = await api('/skydive/run', { method: 'POST', body: { task } }); $('#skydiveOut').textContent = JSON.stringify(r, null, 2); loadSkydive(); }
  catch (err) { $('#skydiveOut').textContent = err.message; }
});

/* ---------------------------------- memory --------------------------------- */
async function loadMemory(q) {
  const { memories } = await api('/memory' + (q ? '?q=' + encodeURIComponent(q) : ''));
  $('#memoryList').innerHTML = memories.length ? memories.map(m => `
    <div class="item"><div class="main"><div class="t">${esc(m.text)}</div><div class="d">${esc(m.kind)} · ${new Date(m.created_at).toLocaleString()} ${m.score != null ? '· score ' + m.score.toFixed(2) : ''}</div></div>
    <button class="ghost danger" data-mem="${esc(m.id)}">Remove</button></div>`).join('') : '<div class="muted">Empty.</div>';
  $$('#memoryList [data-mem]').forEach(b => b.onclick = async () => { await api('/memory/' + b.dataset.mem, { method: 'DELETE' }); loadMemory($('#memSearch').value); });
}
$('#memoryForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  await api('/memory', { method: 'POST', body: { text: f.get('text'), kind: f.get('kind') } });
  e.target.reset();
  toast('Remembered');
  loadMemory();
});
$('#btnMemSearch').onclick = () => loadMemory($('#memSearch').value);
$('#memSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadMemory(e.target.value); });

/* Chat backup buttons (header + Storage page) */
$('#btnChatBackup').addEventListener('click', backupChat);
document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-chat-backup]')) backupChat(); });

/* ---------------------------------- storage -------------------------------- */
async function loadStorage() {
  const { report, backups, sync } = await api('/storage');
  $('#storageDetail').innerHTML = kv([
    ['root', report.root.path],
    ['database', `${(report.data.bytes / 1e6).toFixed(1)} MB`],
    ['cache', `${(report.cache.bytes / 1e6).toFixed(1)} MB · ${report.cache.files} files`],
    ['backups', `${(report.backups.bytes / 1e6).toFixed(1)} MB`],
    ['skills', `${report.skills.files} files`],
    ['logs', `${(report.logs.bytes / 1e3).toFixed(0)} KB`],
    ['tables', Object.entries(report.db.tables).map(([k, v]) => `${k}:${v}`).join('  ')],
  ]);
  $('#syncDetail').innerHTML = kv([
    ['backend', sync.backend], ['target', sync.target || '(default)'],
    ['last sync', sync.lastSync || 'never'], ['last error', sync.lastError || 'none'],
    ['bundle', `${(sync.bundleSize / 1024).toFixed(1)} KB`],
  ]);
  const cb = sync.chatBackup || null;
  chatBackupInfo = cb || null;
  if ($('#chatBackupDetail')) $('#chatBackupDetail').innerHTML = kv([
    ['chat', state.sessions.length ? '1 live conversation · in memory' : 'no live chat yet'],
    ['clears on shutdown', 'yes — automatic, cannot be deleted by hand'],
    ['cloud backend', sync.backend + (sync.target ? ' · ' + sync.target : '')],
    ['last chat backup', cb ? (new Date(cb.at).toLocaleString() + (cb.bytes ? ' · ' + Math.round(cb.bytes / 1024) + ' KB' : '')) : 'never'],
    ['backup file', cb ? (cb.url || cb.file || 'jarvis-chat.json') : 'jarvis-chat.json'],
    ['last backup error', cb?.error || 'none'],
  ]);
  if ($('#chatBackupAuto')) $('#chatBackupAuto').textContent = (state.settings?.storage?.chatBackup === false ? 'Auto backup is off' : 'Auto backup after each reply is on') + ' · dest: ' + (sync.target || (sync.root || '') + '/cloud');
  updateChatSub();
  $('#backupList').innerHTML = backups.length ? backups.map(b => `
    <div class="item"><div class="main"><div class="t">${esc(b.name)}</div><div class="d">${b.files} files · ${b.at ? new Date(b.at).toLocaleString() : ''}</div></div>
    <button class="ghost" data-restore="${esc(b.name)}">Restore</button></div>`).join('') : '<div class="muted">No backups.</div>';
  $$('#backupList [data-restore]').forEach(b => b.onclick = async () => {
    if (!confirm('Restore this backup over the data root?')) return;
    try { await api('/storage/restore', { method: 'POST', body: { name: b.dataset.restore } }); toast('Restored'); } catch (e) { toast(e.message, true); }
  });
}
$('#btnPrune').onclick = async () => { const r = await api('/storage/prune', { method: 'POST', body: {} }); toast(`Freed ${(r.pruned.freedBytes / 1e6).toFixed(1)} MB`); loadStorage(); };
$('#btnBackup').onclick = async () => { toast('Backing up…'); const r = await api('/storage/backup', { method: 'POST', body: { label: 'manual' } }); toast(`Copied ${r.backup.copied} files`); loadStorage(); };
if ($('#btnChatBackupNow')) $('#btnChatBackupNow').onclick = async () => { await backupChat(); loadStorage().catch(() => { }); };
$('#btnSync').onclick = async () => { const r = await api('/sync', { method: 'POST', body: {} }); toast(r.ok ? `Synced · ${r.lastMerged?.added || 0} merged` : r.error, !r.ok); loadStorage(); };
$('#syncForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  await api('/sync/backend', { method: 'POST', body: { backend: f.get('backend'), target: f.get('target') } });
  toast('Backend set');
  loadStorage();
});

/* --------------------------------- automation ------------------------------ */
function renderTools() {
  const sel = $('#toolSelect');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = state.tools.map(t => `<option value="${esc(t.name)}">${esc(t.name)}${t.dangerous ? ' (needs approval)' : ''}</option>`).join('');
  if (prev) sel.value = prev;
  $('#toolList').innerHTML = state.tools.map(t => `
    <div class="item"><div class="main"><div class="t">${esc(t.name)} ${t.dangerous ? '<span class="tag warn">approval</span>' : ''}</div>
    <div class="d">${esc(t.description)}</div></div></div>`).join('');
}
$('#toolSelect').onchange = (e) => {
  const t = state.tools.find(x => x.name === e.target.value);
  if (!t) return;
  const sample = {};
  for (const [k, type] of Object.entries(t.params || {})) sample[k] = type.includes('?') ? '' : type.includes('number') ? 0 : '';
  $('#toolForm').elements.args.value = JSON.stringify(sample, null, 2);
};
$('#toolForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  let args = {};
  try { args = JSON.parse(f.get('args') || '{}'); } catch { return toast('Arguments must be JSON', true); }
  $('#toolOut').textContent = 'running…';
  try { const r = await api('/tools/run', { method: 'POST', body: { tool: f.get('tool'), args } }); $('#toolOut').textContent = JSON.stringify(r.result, null, 2); }
  catch (err) { $('#toolOut').textContent = err.message; }
});

/* ---------------------------------- updates -------------------------------- */
async function loadUpdates() {
  try {
    const u = await api('/updates');
    $('#updateDetail').innerHTML = kv([
      ['installed', u.app.current], ['latest', u.app.latest || 'unknown'],
      ['update available', u.app.updateAvailable ? 'yes' : 'no'], ['node', u.deps.runtime.node],
      ['dependencies', u.deps.count + ' (' + u.deps.note + ')'], ['checked', new Date(u.at).toLocaleString()],
    ]);
    $('#releaseList').innerHTML = (u.releases || []).map(r => `
      <div class="item"><div class="main"><div class="t">${esc(r.tag)} ${esc(r.name || '')}</div>
      <div class="d">${r.at ? new Date(r.at).toLocaleDateString() : ''}</div></div>
      <button class="ghost" data-open="${esc(r.url)}">Open</button></div>`).join('') || '<div class="muted">No releases.</div>';
    $$('#releaseList [data-open]').forEach(b => b.onclick = () => window.open(b.dataset.open, '_blank'));
    $('#updateHistory').innerHTML = (u.history || []).slice().reverse().map(h => `<div class="item"><div class="main"><div class="t">${esc(h.status || 'staged')}</div><div class="d">${new Date(h.at).toLocaleString()} · snapshot ${esc(h.snapshot || '')}</div></div></div>`).join('') || '<div class="muted">No updates staged.</div>';
  } catch (e) { toast(e.message, true); }
}
$('#btnCheckUpdates').onclick = () => { toast('Checking GitHub…'); loadUpdates(); };
$('#btnApplyUpdate').onclick = async () => {
  if (!confirm('Stage the update? A full backup is taken first.')) return;
  const r = await api('/updates/apply', { method: 'POST', body: { confirmed: true } });
  toast(r.ok ? 'Snapshot taken; installer must be run by you' : r.error, !r.ok);
  loadUpdates();
};

/* --------------------------------- settings -------------------------------- */
function renderRuntime() {
  const s = state.settings || {};
  const f = $('#settingsForm');
  if (f && !f.dataset.filled) {
    f.elements.userName.value = s.userName || '';
    f.elements.assistantName.value = s.assistantName || '';
    f.elements.maxToolSteps.value = s.autonomy?.maxToolSteps ?? 8;
    f.elements.confirmDestructive.checked = s.permissions?.confirmDestructive !== false;
    f.elements.allowShell.checked = s.permissions?.allowShell !== false;
    f.elements.voiceLang.value = voiceLang();
    f.elements.mode.value = appMode();
    f.dataset.filled = '1';
  }
  if (f && f.elements.mode) f.elements.mode.value = appMode();
  syncVoiceOptsUi();
  const sys = state.system;
  if (sys && $('#runtimeDetail')) {
    const active = (s.providers || []).find(p => p.id === s.activeProvider);
    $('#runtimeDetail').innerHTML = kv([
      ['version', state.version || '1.6.0'], ['node', sys.node], ['host', sys.host],
      ['provider', active ? active.label : 'none'], ['model', active ? active.model || '—' : 'none'],
      ['mode', MODES[appMode()].long + ' · ' + FORMS[appMode()][appTier()].long + (appMode() === 'sharingan' && state.reTools ? ` · RE: ${[...(state.reTools.disassemblers || []), ...(state.reTools.decompilers || [])].join(', ') || 'static only'}` : '')],
      ['speech', VOICE_LANGS[voiceLang()].label],
    ]);
  }
}
$('#settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  await api('/settings', {
    method: 'POST',
    body: {
      userName: f.get('userName'), assistantName: f.get('assistantName'),
      autonomy: { maxToolSteps: Number(f.get('maxToolSteps') || 8) },
      permissions: { confirmDestructive: f.get('confirmDestructive') === 'on', allowShell: f.get('allowShell') === 'on' },
      voice: { lang: f.get('voiceLang') === 'ta-IN' ? 'ta-IN' : 'en-US', wake: f.get('voiceWake') === 'on', speak: f.get('voiceSpeak') === 'on' },
      mode: MODES[f.get('mode')] ? f.get('mode') : 'safe',
      tier: f.get('tier') === 'awakened' ? 'awakened' : 'standard',
    },
  });
  toast('Saved');
  await loadState();
});

/* --------------------------------- approvals ------------------------------- */
// Permission prompts are queued, never dropped: they also restore a minimized or
// hidden overlay and reconcile with /api/state so a lost SSE event cannot leave a
// tool request waiting until it times out.
const approvalQueue = [];
function approvalVisible() { return state.currentApproval && $('#approvalModal') && !$('#approvalModal').hidden; }
function paintApproval() {
  if (!state.currentApproval) { $('#approvalModal').hidden = true; return; }
  const a = state.currentApproval;
  $('#approvalText').textContent = `${a.tool} wants to run. Allow once?`;
  if ($('#approvalReason')) $('#approvalReason').textContent = a.reason ? `J.A.R.V.I.S wants to ${a.reason}` : '';
  $('#approvalArgs').textContent = JSON.stringify(a.args, null, 2);
  $('#approvalModal').hidden = false;
  try { if (window.chrome && window.chrome.webview) { /* embedded host */ } } catch { }
  if (window.JarvisVoice && window.JarvisVoice.voiceMode) { /* keep listening; prompt is visual + toast */ }
}
function nextApproval() {
  state.currentApproval = approvalQueue.shift() || null;
  paintApproval();
}
function showApproval(a) {
  if (!a || !a.id) return;
  if (state.currentApproval && state.currentApproval.id === a.id) { paintApproval(); return; }
  if (approvalQueue.some(q => q.id === a.id)) return;
  // A new, different request replaces one that is no longer pending on the server.
  if (state.currentApproval && approvalVisible()) { approvalQueue.push(a); }
  else { approvalQueue.unshift(a); }
  // The prompt must be reachable even when the HUD was collapsed to the ambient line or hidden.
  if (ambient.on) setMinimized(false, { silent: true, noSave: false });
  if (window.jarvisOverlay && window.jarvisOverlay.show) { try { window.jarvisOverlay.show(); } catch { } }
  if (!state.currentApproval) nextApproval();
  toast(`Permission needed: ${a.tool}`);
}
function resolveApprovalUi(allow) {
  const a = state.currentApproval;
  state.currentApproval = null;
  paintApproval();
  nextApproval();
  if (a) api('/approvals/' + a.id, { method: 'POST', body: { allow: !!allow } }).catch(e => toast(e.message, true));
}
function syncApprovals(list) {
  const live = Array.isArray(list) ? list : [];
  const ids = new Set(live.map(a => a.id));
  state.approvals = live;
  for (let i = approvalQueue.length - 1; i >= 0; i--) if (!ids.has(approvalQueue[i].id)) approvalQueue.splice(i, 1);
  if (state.currentApproval && !ids.has(state.currentApproval.id)) state.currentApproval = null;
  for (const a of live) {
    if (state.currentApproval && state.currentApproval.id === a.id) { state.currentApproval = { ...state.currentApproval, ...a }; continue; }
    if (!approvalQueue.some(q => q.id === a.id)) approvalQueue.push(a);
  }
  if (!state.currentApproval) nextApproval(); else paintApproval();
}
$('#btnApprove').onclick = () => resolveApprovalUi(true);
$('#btnDeny').onclick = () => resolveApprovalUi(false);

/* ---------------------------------- events --------------------------------- */
function connectEvents() {
  const es = new EventSource('/api/events');
  es.onmessage = (m) => {
    let evt;
    try { evt = JSON.parse(m.data); } catch { return; }
    if (evt.type === 'approval.request') { showApproval(evt); feed('bad', 'approval: ' + evt.tool); }
    else if (evt.type === 'approval.resolved' || evt.type === 'approval.expired') {
      if (state.currentApproval && state.currentApproval.id === evt.id) { state.currentApproval = null; paintApproval(); nextApproval(); }
      else { const i = approvalQueue.findIndex(q => q.id === evt.id); if (i >= 0) approvalQueue.splice(i, 1); }
      if (evt.type === 'approval.expired') toast('Permission request timed out', true);
    }
    else if (evt.type === 'tool.start') feed('', 'tool ' + evt.tool);
    else if (evt.type === 'tool.error') feed('bad', evt.tool + ': ' + evt.error);
    else if (evt.type === 'memory.added') feed('good', 'memory saved');
    else if (evt.type === 'sync.done' || evt.type === 'sync.error') feed(evt.type === 'sync.done' ? 'good' : 'bad', evt.type);
    else if (evt.type === 'mcp.connected' || evt.type === 'mcp.error') feed(evt.type.endsWith('error') ? 'bad' : 'good', evt.type + ' ' + (evt.id || ''));
  };
  es.onerror = () => { es.close(); setTimeout(connectEvents, 4000); };
}

/* ----------------------------------- voice --------------------------------- */
const VOICE_LANGS = { 'en-US': { label: 'English', speech: 'en-US' }, 'ta-IN': { label: 'Tamil', speech: 'ta-IN' } };
function voiceLang() {
  const l = state.settings && state.settings.voice && state.settings.voice.lang;
  return VOICE_LANGS[l] ? l : 'en-US';
}
function syncVoiceLangUi() {
  const cur = voiceLang();
  $$('#voiceLangs [data-vlang]').forEach(b => {
    const on = b.dataset.vlang === cur;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const form = $('#settingsForm');
  if (form && form.elements.voiceLang) form.elements.voiceLang.value = cur;
}
async function setVoiceLang(lang) {
  if (!VOICE_LANGS[lang] || lang === voiceLang()) return;
  const wasMode = voiceMode;
  if (wasMode) clearTimeout(voiceCycleTimer);
  if (voiceSession || recognition) stopVoice();
  const prev = voiceLang();
  state.settings = { ...(state.settings || {}), voice: { ...((state.settings || {}).voice || {}), lang } };
  syncVoiceLangUi();
  try {
    const next = await api('/settings', { method: 'POST', body: { voice: { lang } } });
    if (next && next.voice) state.settings = { ...state.settings, ...next };
    toast('Speech recognition: ' + VOICE_LANGS[lang].label);
  } catch (err) {
    state.settings = { ...state.settings, voice: { ...((state.settings || {}).voice || {}), lang: prev } };
    toast('Could not save speech language: ' + err.message, true);
  }
  syncVoiceLangUi();
  refreshVoicePill();
  if (wasMode && voiceMode) voiceCycleRestart(false);
}
$$('#voiceLangs [data-vlang]').forEach(b => b.addEventListener('click', () => setVoiceLang(b.dataset.vlang)));

let recognition = null, voiceSession = null, voiceOn = false;
function voiceErrorText(code, lang) {
  const label = (VOICE_LANGS[lang] || VOICE_LANGS['en-US']).label;
  return code === 'not-allowed' || code === 'service-not-allowed' ? 'Microphone permission denied'
    : code === 'no-speech' ? 'No speech heard'
    : code === 'audio-capture' ? 'No microphone found'
    : code === 'language-not-supported' ? label + ' recognition is not supported by the speech service'
    : code === 'network' ? 'Speech service unreachable'
    : code === 'aborted' ? ''
    : code === 'helper-missing' ? 'Speech helper is not running — restart JARVIS.exe'
    : code ? 'Speech recognition error (' + code + ')'
    : 'Speech recognition failed';
}
function voiceUi(on, detail) {
  voiceOn = on;
  state.voiceLevel = 0;
  const pill = $('#btnVoice');
  if (pill) pill.classList.toggle('on', on);
  const orb = $('#btnVoice2'); if (orb) orb.classList.toggle('on', on);
  if (!on && $('#voiceState') && detail) $('#voiceState').textContent = detail;
  if (window.JarvisHud) window.JarvisHud.setBusy(!!on, 'listen');
  if (window.ItachiEye && !tts.utter) window.ItachiEye.setState(on ? 'listening' : 'ambient');
  refreshVoicePill();
  applyAmbientMood();
  refreshLiveWidgets();
  syncVoiceLangUi();
}
function voiceFinish(text) {
  voiceSession = null;
  const input = $('#input');
  voiceUi(false);
  let said = String(text || '').trim();
  if (!said) { if (input) input.value = ''; voiceFail(voiceErrorText('no-speech', voiceLang())); return; }
  // Voice mode: with the wake word on, only "Jarvis …" (or "Hey Jarvis …") starts a turn;
  // the bare name wakes the assistant and it listens once more for the request.
  if (voiceMode && voiceWakeOn() && !voiceCycleFree) {
    const w = extractWake(said);
    if (!w) { if (input) input.value = ''; wakeMisses++; voiceCycleRestart(wakeMisses >= 3); return; }
    wakeMisses = 0;
    said = w.rest;
    if (!said) {
      if (input) input.value = '';
      if (window.ItachiEye && window.ItachiEye.sfx) { try { window.ItachiEye.sfx('wake', .7); } catch { } }
      voiceCycleRestart(false, true);
      return;
    }
  }
  voiceCycleFree = false; wakeMisses = 0;
  if (input) input.value = said;
  if (voiceMode) {
    voiceModeBusy = true;
    refreshVoicePill();
    setAmbientMood('thinking');
  }
  show('chat');
  state.voiceTurn = true;
  const submit = () => $('#composer').requestSubmit();
  if (state.streaming) setTimeout(() => { if (!state.streaming) submit(); }, 300);
  else submit();
}
function voiceFail(message) {
  voiceSession = null;
  voiceUi(false);
  if (voiceMode) {
    const benign = !message || /No speech heard|aborted|no-speech/i.test(message);
    if (message && !benign) { toast(message, true); feed('bad', message); }
    voiceCycleRestart(!benign);
    return;
  }
  if (message) toast(message, true);
}
function stopVoice() {
  if (voiceSession) {
    const s = voiceSession;
    s.cancelled = true;
    voiceSession = null;
    api('/voice/cancel', { method: 'POST', body: { id: s.id } }).catch(() => { });
    voiceUi(false);
    return;
  }
  if (recognition) {
    const r = recognition;
    recognition = null;
    try { r.abort(); } catch { }
    voiceUi(false);
  }
}
// Desktop overlay: Electron's Chromium has no speech service keys, so recognition is
// delegated to the hidden Edge helper page through /api/voice/*.
async function pollVoice(session, lang) {
  if (session.cancelled || voiceSession !== session) return;
  try {
    const v = await api('/voice/state?id=' + encodeURIComponent(session.id));
    if (session.cancelled || voiceSession !== session) return;
    state.voiceLevel = v.state === 'listening' ? (Number(v.level) || 0) : 0;
    if (v.state === 'done') {
      state.voiceLevel = 0;
      if (v.text) voiceFinish(v.text); else voiceFail(voiceErrorText('no-speech', lang));
      return;
    }
    if (v.state === 'error') { state.voiceLevel = 0; voiceFail(v.error || voiceErrorText('', lang)); return; }
    if (v.state === 'cancelled') { state.voiceLevel = 0; voiceFail(''); return; }
    if (v.interim) $('#input').value = v.interim;
    if (!v.helper) {
      if (!session.waited) session.waited = Date.now();
      if (Date.now() - session.waited > 4500) {
        session.cancelled = true;
        api('/voice/cancel', { method: 'POST', body: { id: session.id } }).catch(() => { });
        voiceFail(voiceErrorText('helper-missing', lang));
        return;
      }
    } else session.waited = 0;
    setTimeout(() => pollVoice(session, lang), 180);
  } catch (err) {
    if (session.cancelled || voiceSession !== session) return;
    if (Date.now() - session.started > 8000) { voiceFail('Speech service unreachable'); return; }
    setTimeout(() => pollVoice(session, lang), 400);
  }
}
async function startOverlayVoice(lang) {
  let job;
  try { job = await api('/voice/listen', { method: 'POST', body: { lang } }); }
  catch (err) { toast('Could not start speech recognition: ' + err.message, true); return; }
  const session = { id: job.id, cancelled: false, started: Date.now(), waited: 0 };
  voiceSession = session;
  voiceUi(true);
  pollVoice(session, lang);
}
function startBrowserVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { const why = 'Speech recognition is not available in this browser'; if (voiceMode) { toast(why, true); setVoiceMode(false); } else toast(why, true); return; }
  const lang = voiceLang();
  const rec = new SR();
  recognition = rec;
  rec.lang = VOICE_LANGS[lang].speech;
  rec.maxAlternatives = 1;
  rec.interimResults = true;
  rec.continuous = !!voiceMode;
  rec.onresult = (e) => {
    const text = [...e.results].map(r => r[0].transcript).join(' ').trim();
    const input = $('#input');
    if (input) input.value = text;
    if (e.results[e.results.length - 1].isFinal) {
      rec.__done = true;
      if (recognition === rec) recognition = null;
      try { rec.stop(); } catch { }
      voiceUi(false);
      voiceFinish(text);
    }
  };
  rec.onerror = (e) => {
    const code = (e && e.error) || '';
    if (rec.__done) return;
    rec.__done = true;
    if (recognition === rec) recognition = null;
    voiceUi(false);
    const why = voiceErrorText(code, lang);
    if (voiceMode) {
      const benign = /no-speech|aborted/i.test(code);
      if (why && !benign) { toast(why, true); feed('bad', why); }
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture' || code === 'language-not-supported') { setVoiceMode(false); return; }
      voiceCycleRestart(!benign);
      return;
    }
    if (why) toast(why, true);
  };
  rec.onend = () => {
    if (rec.__done) return;
    rec.__done = true;
    if (recognition === rec) recognition = null;
    voiceUi(false);
    if (voiceMode) voiceCycleRestart(false);
  };
  voiceUi(true);
  try { rec.start(); } catch (err) {
    if (recognition === rec) recognition = null;
    voiceUi(false);
    toast('Could not start microphone: ' + err.message, true);
    if (voiceMode) voiceCycleRestart(true);
  }
}
function toggleVoice() {
  // While a reply is being spoken, the talk key/click interrupts it.
  if (tts.utter) { interruptSpeaking(); return; }
  if (voiceMode) {
    // In voice mode the talk key never leaves the mode (the VOICE MODE button or
    // Ctrl+Alt+Shift+E does). While the mic is waiting for the wake word it skips the wake
    // word for this one turn; pressed again it drops that turn and goes back to wake standby.
    if (state.streaming) return;
    if (voiceSession || recognition) {
      if (voiceWakeOn() && !voiceCycleFree) {
        voiceCycleFree = true;
        feed('good', 'voice: wake word skipped for this turn');
        refreshVoicePill();
        return;
      }
      voiceCycleFree = false;
      stopVoice();
      voiceModeBusy = false;
      voiceCycleRestart(false);
      return;
    }
    voiceCycleFree = true;
    startVoiceCycle(false);
    return;
  }
  if (voiceSession || recognition) { stopVoice(); return; }
  if (window.jarvisOverlay) startOverlayVoice(voiceLang());
  else startBrowserVoice();
}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && ['v', 'V', 'j', 'J'].includes(e.key)) { e.preventDefault(); toggleVoice(); }
  if (e.key === 'Escape' && ambient.on) { e.preventDefault(); setMinimized(false); }
});
// Global Ctrl+Alt+J / Ctrl+Alt+Shift+V forwarded by the Electron overlay host (works even when the HUD isn't focused).
if (window.jarvisOverlay && window.jarvisOverlay.onVoice) window.jarvisOverlay.onVoice(() => toggleVoice());
if (window.jarvisOverlay && window.jarvisOverlay.onToggleMinimize) window.jarvisOverlay.onToggleMinimize(() => setMinimized(!ambient.on));
if (window.jarvisOverlay && window.jarvisOverlay.onExitVoice) window.jarvisOverlay.onExitVoice(() => { if (voiceMode) setVoiceMode(false); else stopVoice(); });

/* ======================= ITACHI-style voice mode (1.6.0) ======================= */
// Voice mode keeps the assistant in a spoken loop: listen → wake word ("Jarvis", "Hey Jarvis",
// "ஜார்விஸ்") or the talk key → think → answer aloud through the OS speech voices → listen again.
// It survives silence, can be interrupted while speaking, and works while minimized to the
// ambient voice line. Settings persist in settings.voice.{mode,wake,speak}.
// The wake name may be said at the start ("Jarvis, what time is it", "Hey Jarvis ...") or, as
// people naturally speak, at the end ("Hey, how are you, Jarvis?"). Common mis-hearings and
// the Tamil form are accepted; the name (and an adjacent greeting) is removed from the request.
const VOICE_WAKE_RE = /(?:^|[\s,.;:!?\-])(?:(?:hey|ok|okay|hi|hello)[\s,]+)?(?:jarvis|jervis|jarves|jarvis'?s|j\.?\s*a\.?\s*r\.?\s*v\.?\s*i\.?\s*s\.?|ஜார்விஸ்)(?=$|[\s,.;:!?\-])/i;
function extractWake(text) {
  const said = String(text || '');
  const m = said.match(VOICE_WAKE_RE);
  if (!m) return null;
  const before = said.slice(0, m.index), after = said.slice(m.index + m[0].length);
  let rest = (before + ' ' + after).replace(/\s+/g, ' ').replace(/\s*([,.?!])\s*/g, '$1 ').replace(/,\s*([?!.])/g, '$1').trim();
  rest = rest.replace(/^[\s,.;:!?\-]+/, '').replace(/^(?:hey|ok|okay|hi|hello)\b[\s,.:;!?\-]*/i, '').trim();
  return { rest };
}
function voiceFailureText(msg) {
  const m = String(msg || '');
  if (/No AI provider configured/i.test(m)) return 'Sorry sir, no AI provider is configured. Add one in Providers.';
  if (/Cannot reach|fetch failed|ECONNREFUSED|ENOTFOUND|unreachable|is the server running/i.test(m)) return "Sorry sir, I can't reach the AI provider right now. Check that its server is running.";
  if (/401|403|unauthor|invalid.*key/i.test(m)) return 'Sorry sir, the AI provider rejected the API key.';
  if (/429|rate limit|quota/i.test(m)) return 'Sorry sir, the AI provider is rate limited right now.';
  return 'Sorry sir, the request failed. ' + m.slice(0, 140);
}
let voiceMode = false;
let voiceModeBusy = false;
let voiceCycleFree = false;
let wakeMisses = 0;
let voiceCycleTimer = 0;
let ttsSuppress = false;
const tts = { utter: null, level: 0, boundary: 0 };
function voiceWakeOn() { const v = (state.settings && state.settings.voice) || {}; return v.wake !== false; }
function voiceSpeakOn() { const v = (state.settings && state.settings.voice) || {}; return v.speak !== false; }
function syncVoiceOptsUi() {
  const w = $('#chkWake'), sp = $('#chkSpeak');
  if (w) w.checked = voiceWakeOn();
  if (sp) sp.checked = voiceSpeakOn();
  const f = $('#settingsForm');
  if (f && f.elements.voiceWake) { f.elements.voiceWake.checked = voiceWakeOn(); f.elements.voiceSpeak.checked = voiceSpeakOn(); }
}
async function saveVoiceOpts(patch) {
  const prev = { ...((state.settings && state.settings.voice) || {}) };
  state.settings = { ...(state.settings || {}), voice: { ...prev, ...patch } };
  syncVoiceOptsUi();
  updateVoiceModeUi();
  try {
    const next = await api('/settings', { method: 'POST', body: { voice: patch } });
    if (next && next.voice) state.settings = { ...state.settings, ...next };
  } catch (err) {
    state.settings = { ...state.settings, voice: prev };
    toast('Could not save voice setting: ' + err.message, true);
  }
  syncVoiceOptsUi();
  updateVoiceModeUi();
}
function updateVoiceModeUi() {
  const b = $('#btnVoiceMode');
  if (b) { b.classList.toggle('on', voiceMode); b.textContent = voiceMode ? 'Voice mode · on' : 'Voice mode'; b.setAttribute('aria-pressed', voiceMode ? 'true' : 'false'); }
  const w = $('#chkWake'), sp = $('#chkSpeak');
  if (w) w.checked = voiceWakeOn();
  if (sp) sp.checked = voiceSpeakOn();
}
function setVoiceMode(on, opts = {}) {
  on = !!on;
  if (on === voiceMode) return;
  voiceMode = on;
  document.body.classList.toggle('voice-mode', on);
  wakeMisses = 0; voiceCycleFree = false; ttsSuppress = false;
  clearTimeout(voiceCycleTimer);
  updateVoiceModeUi();
  state.settings = { ...(state.settings || {}), voice: { ...((state.settings || {}).voice || {}), mode: on } };
  if (!opts.noSave) api('/settings', { method: 'POST', body: { voice: { mode: on } } }).catch(() => { });
  if (on) {
    feed('good', 'voice mode on');
    if (!opts.silent) toast('Voice mode on — ' + (voiceWakeOn() ? 'say “Jarvis”' : 'speak freely') + ' · Ctrl+Alt+J to talk · Ctrl+Alt+Shift+E to exit');
    if (!voiceSession && !recognition && !state.streaming && !tts.utter) voiceCycleRestart(false);
  } else {
    if (voiceSession || recognition) stopVoice();
    if (tts.utter) stopSpeaking();
    voiceModeBusy = false;
    feed('good', 'voice mode off');
    if (!opts.silent) toast('Voice mode off');
    if (window.ItachiEye && !voiceOn) window.ItachiEye.setState('ambient');
  }
  refreshVoicePill();
  applyAmbientMood();
}
function startVoiceCycle(useWake) {
  if (!voiceMode || voiceSession || recognition) return;
  if (state.streaming || tts.utter) return;
  clearTimeout(voiceCycleTimer);
  if (window.jarvisOverlay) startOverlayVoice(voiceLang());
  else startBrowserVoice();
}
function voiceCycleRestart(fast, keepFree) {
  clearTimeout(voiceCycleTimer);
  if (!voiceMode) return;
  if (!keepFree) voiceCycleFree = false;
  const delay = fast ? 220 : 480;
  voiceCycleTimer = setTimeout(() => {
    if (!voiceMode || voiceSession || recognition) return;
    if (state.streaming || tts.utter || voiceModeBusy) return;
    startVoiceCycle(voiceWakeOn());
  }, delay);
}
/* ------------------------------- speech output ------------------------------- */
function ttsVoiceFor(lang) {
  const s = window.speechSynthesis; if (!s) return null;
  let vs = [];
  try { vs = s.getVoices() || []; } catch { vs = []; }
  const base = String(lang || 'en-US').toLowerCase();
  const match = vs.filter(v => String(v.lang || '').replace('_', '-').toLowerCase().startsWith(base));
  if (!match.length) return null;
  const pref = base.startsWith('ta') ? /tamil|valluvar|natural/i : /zira|aria|jenny|sonia|natural|google us english/i;
  return match.find(v => pref.test(v.name)) || match[0];
}
function speechPlain(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~#>|]+/g, ' ')
    .replace(/\n{2,}\s*(?:User|Human)\s*:[\s\S]*$/i, ' ') // local role-play models continue a fake transcript: speak only the real answer
    .replace(/\s+/g, ' ')
    .trim();
}
function speechChunks(plain) {
  const words = plain.split(' ').filter(Boolean);
  const out = []; let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > 170) { out.push(cur); cur = ''; }
    cur = cur ? cur + ' ' + w : w;
  }
  if (cur) out.push(cur);
  return out;
}
let ttsVoiceWarned = false;
function stopSpeaking() {
  if (!tts.utter) return;
  const u = tts.utter; tts.utter = null; tts.level = 0;
  try { window.speechSynthesis.cancel(); } catch { }
  void u;
}
function speakReply(text) {
  const synth = window.speechSynthesis;
  const plain = speechPlain(text);
  if (!synth || !plain) return false;
  const lang = voiceLang();
  let voice = ttsVoiceFor(lang);
  let useLang = voice ? (voice.lang || lang) : lang;
  if (!voice) {
    voice = ttsVoiceFor('en-US'); useLang = voice ? (voice.lang || 'en-US') : 'en-US';
    if (lang === 'ta-IN' && !ttsVoiceWarned) {
      ttsVoiceWarned = true;
      toast('No Tamil speech voice is installed — replies are spoken with the English voice');
      feed('bad', 'tts: no Tamil voice, using English');
      if (!voice) return false;
    }
  }
  const chunks = speechChunks(plain);
  if (!chunks.length) return false;
  const v = (state.settings && state.settings.voice) || {};
  const rate = Math.max(0.5, Math.min(2, Number(v.rate) || 1));
  const pitch = Math.max(0, Math.min(2, Number(v.pitch) || 1));
  let idx = 0;
  try { if (synth.paused) synth.resume(); } catch { }
  const speakNext = () => {
    if (idx >= chunks.length) { tts.utter = null; tts.level = 0; voiceAfterSpeak(); return; }
    const u = new SpeechSynthesisUtterance(chunks[idx++]);
    u.lang = useLang; if (voice) u.voice = voice; u.rate = rate; u.pitch = pitch; u.volume = 1;
    tts.utter = u;
    u.onstart = () => {
      if (tts.utter !== u) return;
      tts.level = 0.42; tts.boundary = performance.now();
      if (window.ItachiEye) window.ItachiEye.setState('speaking');
      if (window.JarvisHud) window.JarvisHud.setBusy(true, 'speak');
      setAmbientMood('speaking');
      refreshVoicePill();
    };
    u.onboundary = () => {
      if (tts.utter !== u) return;
      tts.level = Math.max(tts.level, 0.42 + Math.random() * 0.58);
      tts.boundary = performance.now();
    };
    u.onend = () => {
      if (tts.utter !== u) return;
      tts.utter = null; tts.level = 0;
      speakNext();
    };
    u.onerror = () => {
      if (tts.utter !== u) return;
      tts.utter = null; tts.level = 0;
      voiceAfterSpeak();
    };
    try { synth.speak(u); } catch { tts.utter = null; tts.level = 0; voiceAfterSpeak(); }
  };
  tts.utter = { pending: true };
  tts.level = 0;
  speakNext();
  return true;
}
function interruptSpeaking() {
  // Talking over the assistant (talk key/click, or the wake word being recognised) stops the voice.
  if (!tts.utter) return;
  ttsSuppress = true;
  stopSpeaking();
  voiceAfterSpeak();
}
function voiceAfterReply(text) {
  voiceModeBusy = false;
  const clean = text && String(text).trim() ? String(text) : '';
  if (ttsSuppress) { ttsSuppress = false; voiceAfterSpeak(); return; }
  if (voiceMode && voiceSpeakOn() && clean) {
    const ok = speakReply(clean);
    if (ok) return;
  }
  voiceAfterSpeak();
}
function voiceAfterSpeak() {
  if (window.JarvisHud) window.JarvisHud.setBusy(!!voiceOn, 'listen');
  if (!voiceMode) {
    if (window.ItachiEye && !voiceOn) window.ItachiEye.setState('ambient');
    refreshVoicePill(); applyAmbientMood();
    return;
  }
  if (window.ItachiEye) window.ItachiEye.setState(voiceOn ? 'listening' : 'ambient');
  refreshVoicePill(); applyAmbientMood();
  // Listen again for the next request (no restart while the mic pipeline is still open).
  if (!voiceSession && !recognition) voiceCycleRestart(false);
}
function refreshVoicePill() {
  const lang = voiceLang();
  const speaking = !!tts.utter;
  const vp = $('#voicePill');
  if (vp) vp.textContent = speaking ? 'Speaking…' : voiceOn ? ('Listening ' + lang.slice(0, 2).toUpperCase() + '…') : (voiceMode ? 'Voice mode · ' + (voiceWakeOn() ? 'say “Jarvis”' : 'listening') : 'Microphone closed');
  const st = $('#voiceState');
  const text = speaking ? 'Speaking…' : voiceOn ? ('Listening · ' + VOICE_LANGS[lang].label + '…') : state.streaming ? 'Thinking…' : voiceMode ? (voiceWakeOn() ? 'Voice mode · say “Jarvis”' : 'Voice mode · listening') : 'Ready';
  if (st) {
    if (st.textContent !== text) st.textContent = text;
    st.classList.toggle('speaking', speaking);
    st.classList.toggle('warm', !speaking && !voiceOn && voiceMode && !state.streaming);
  }
  const cap = $('#ambientCap');
  if (cap) {
    const show = ambient.on && (speaking || voiceOn || state.streaming || voiceMode);
    if (cap.textContent !== text) cap.textContent = text;
    cap.classList.toggle('on', show);
  }
}
function applyAmbientMood() {
  const el = $('#ambientLine'); if (!el) return;
  const m = ambient.mood;
  if (el.dataset.mood !== m) {
    el.dataset.mood = m;
    for (const k of ['idle', 'listening', 'speaking', 'thinking', 'warm']) el.classList.toggle(k, k === m);
  }
}
function setAmbientMood(m) { ambient.mood = m; applyAmbientMood(); }

/* ================= ITACHI-style minimize: the ambient voice line (1.6.0) ================= */
// ITACHI's resting form is one short line at the top edge of the screen: 41 fine strokes that
// stay still when idle, breathe while thinking, answer to a voice when one is heard or spoken.
// In the desktop overlay the Electron host shrinks the window to a small always-on-top strip
// (260×58 DIP, top-centre of the work area) so the desktop stays visible around the line.
const ambient = { on: false, g: null, items: [], level: 0, mood: 'idle', raf: 0, last: 0, w: 260, h: 48 };
function ambientMood() {
  if (tts.utter) return 'speaking';
  if (voiceOn) return 'listening';
  if (state.streaming) return 'thinking';
  if (voiceMode) return 'warm';
  return 'idle';
}
function ambientInit() {
  const c = $('#ambientBars'); if (!c) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  ambient.w = 260; ambient.h = 48;
  c.width = Math.round(ambient.w * dpr); c.height = Math.round(ambient.h * dpr);
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  ambient.g = g;
  ambient.items = Array.from({ length: 41 }, () => '.');
}
function ambientStep(now) {
  const m = ambient.mood, it = ambient.items, N = it.length, mid = (N - 1) / 2;
  if (m === 'idle' || m === 'warm') { for (let i = 0; i < N; i++) it[i] = '.'; return; }
  if (m === 'thinking') {
    const pos = (((now * 0.11) % 1) * (N + 10)) - 5;
    for (let i = 0; i < N; i++) it[i] = (Math.abs(i - pos) < 14 && i % 2 === 0) ? '|' : '.';
    return;
  }
  // listening / speaking: strokes rise from the middle with loudness and taper to the ends
  const lv = ambient.level;
  for (let i = 0; i < N; i++) {
    const taper = 1 - Math.abs(i - mid) / (mid + 1);
    const seed = ((i * 37) % 11) / 11;
    it[i] = (lv > 0.015 && lv * 3.2 * Math.pow(taper, 1.15) > 0.22 + seed * 0.85) ? '|' : '.';
  }
}
function ambientDraw(now) {
  const g = ambient.g; if (!g) return;
  const W = ambient.w, H = ambient.h, MID = 17, N = ambient.items.length, PITCH = 6, X0 = (W - (N - 1) * PITCH) / 2;
  const m = ambient.mood, lv = ambient.level;
  g.clearRect(0, 0, W, H);
  const ink = m === 'listening' ? [178, 236, 255] : m === 'speaking' ? [176, 255, 226] : m === 'thinking' ? [206, 228, 248] : m === 'warm' ? [182, 214, 240] : [156, 212, 242];
  // Soft halo while a voice is live (the same bloom ITACHI draws behind the line).
  if ((m === 'listening' || m === 'speaking') && lv > 0.02) {
    g.save(); g.translate(W / 2, MID); g.scale(1, 0.22);
    const hg = g.createRadialGradient(0, 0, 0, 0, 0, 128);
    hg.addColorStop(0, `rgba(${ink[0]},${ink[1]},${ink[2]},${0.34 * Math.min(1, lv * 1.6)})`);
    hg.addColorStop(1, `rgba(${ink[0]},${ink[1]},${ink[2]},0)`);
    g.fillStyle = hg; g.beginPath(); g.arc(0, 0, 128, 0, Math.PI * 2); g.fill(); g.restore();
  }
  g.font = '600 15px Consolas, "Cascadia Mono", "Courier New", monospace';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const mid = (N - 1) / 2;
  const runner = (((now * 0.20) % 1) * (N + 8)) - 4;
  for (let i = 0; i < N; i++) {
    const d = Math.abs(i - mid) / mid;               // 0 centre .. 1 ends
    let a = 0.62 - 0.32 * d;
    let sc = 1;
    if (m === 'warm') { a = 0.32 + 0.16 * (1 - d) + 0.42 * Math.exp(-((i - runner) ** 2) / 5); }
    else if (m === 'thinking') { a = 0.28 + 0.5 * Math.max(0, 1 - Math.abs(i - ((((now * 0.11) % 1) * (N + 10)) - 5)) / 14); }
    else if (m === 'listening' || m === 'speaking') {
      a = 0.42 + 0.46 * (1 - d) + 0.2 * Math.min(1, lv * 2);
      sc = 1 + Math.min(1, lv * 1.3) * (1 - d) * Math.abs(Math.sin(now * 7.5 + i * 1.9)) * 0.9;
    }
    a = Math.max(0.08, Math.min(1, a));
    g.save();
    g.translate(X0 + i * PITCH, MID);
    if (ambient.items[i] === '|' && sc > 1) g.scale(1, sc);
    g.shadowColor = `rgba(${ink[0]},${ink[1]},${ink[2]},${a})`;
    g.shadowBlur = ambient.items[i] === '|' || m === 'listening' || m === 'speaking' ? 7 : 4;
    g.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},${a})`;
    g.fillText(ambient.items[i], 0, 0);
    g.restore();
  }
  // amber runner for voice mode standing by ("warm")
  if (m === 'warm') {
    g.save(); g.shadowColor = 'rgba(255,196,110,.95)'; g.shadowBlur = 9; g.fillStyle = 'rgba(255,214,150,.95)';
    g.fillText('|', X0 + runner * PITCH, MID); g.restore();
  }
}
function ambientFrame(ts) {
  ambient.raf = 0;
  if (!ambient.on) return;
  const now = ts / 1000;
  const dt = ambient.last ? Math.min(.12, now - ambient.last) : .016; ambient.last = now;
  const m = ambientMood();
  ambient.mood = m;
  const target = m === 'listening' ? (state.voiceLevelSmooth || 0) : m === 'speaking' ? tts.level : 0;
  ambient.level = ambient.level * (1 - dt * 7) + target * (dt * 7);
  applyAmbientMood();
  ambientStep(now);
  ambientDraw(now);
  ambient.raf = requestAnimationFrame(ambientFrame);
}
function setMinimized(on, opts = {}) {
  on = !!on;
  if (on === ambient.on) return;
  ambient.on = on;
  ambient.last = 0; ambient.level = 0;
  document.documentElement.classList.toggle('minimized', on);
  document.body.classList.toggle('minimized', on);
  state.ui.minimized = on;
  if (on) {
    if (!ambient.g) ambientInit();
    ambient.mood = ambientMood();
    applyAmbientMood();
    if (window.ItachiEye) window.ItachiEye.setVisible(false);
    refreshVoicePill();
    if (!ambient.raf) ambient.raf = requestAnimationFrame(ambientFrame);
  } else {
    if (ambient.raf) { cancelAnimationFrame(ambient.raf); ambient.raf = 0; }
    if (window.ItachiEye) {
      window.ItachiEye.setVisible(document.body.dataset.view === 'chat');
      if (window.ItachiEye.layout) window.ItachiEye.layout();
    }
    refreshVoicePill();
    setAmbientMood(ambientMood());
  }
  if (!opts.noSave) saveUi('minimized', true);
  if (window.jarvisOverlay && window.jarvisOverlay.setMinimized) {
    try { window.jarvisOverlay.setMinimized(on).then(() => { if (window.ItachiEye && !on && window.ItachiEye.layout) window.ItachiEye.layout(); }).catch(() => { }); } catch { }
  }
  if (!opts.silent) toast(on ? 'Minimized to the voice line — click it or press Ctrl+Alt+Shift+H to restore' : 'Restored');
}
// 11 fps tick: drives the sidebar waveform and the eye's voice meter from the real level
// (microphone RMS from the helper while listening, word boundaries while speaking).
setInterval(() => {
  let lv = 0, active = false;
  if (tts.utter) {
    active = true; lv = tts.level;
    if (performance.now() - tts.boundary > 150) tts.level = Math.max(0.1, tts.level * 0.9);
  } else if (voiceOn) { active = true; lv = state.voiceLevel || 0; }
  state.voiceLevelSmooth = (state.voiceLevelSmooth || 0) * 0.55 + lv * 0.45;
  if (window.ItachiEye && window.ItachiEye.setLevel) window.ItachiEye.setLevel(active ? state.voiceLevelSmooth : 0);
  const bars = $$('#btnVoice2 + .voice-wave i');
  if (bars.length) {
    if (active) {
      const v = state.voiceLevelSmooth, n = bars.length;
      bars.forEach((b, i) => {
        const taper = 1 - Math.abs(i - (n - 1) / 2) / (n / 2 + 1);
        const h = 3 + Math.round(Math.min(1, v * 1.5) * 23 * taper);
        b.style.animation = 'none'; b.style.height = h + 'px';
        b.style.opacity = String(0.5 + 0.5 * Math.min(1, v * 2));
        b.style.boxShadow = v > 0.3 ? '0 0 8px #8fe0ff' : 'none';
      });
    } else if (bars[0].style.animation) {
      bars.forEach(b => { b.style.animation = ''; b.style.height = ''; b.style.opacity = ''; b.style.boxShadow = ''; });
    }
  }
  if ($('#btnVoice') && ($('#btnVoice').classList.contains('on') || prevVoiceOn !== voiceOn)) { prevVoiceOn = voiceOn; refreshVoicePill(); }
  if (ambient.on) { ambient.mood = ambientMood(); applyAmbientMood(); }
}, 90);
let prevVoiceOn = false;
if ($('#btnVoiceMode')) $('#btnVoiceMode').onclick = () => setVoiceMode(!voiceMode);
if ($('#btnMinimize')) $('#btnMinimize').onclick = () => setMinimized(true);
if ($('#btnMinimize2')) $('#btnMinimize2').onclick = () => setMinimized(true);
if ($('#ambientLine')) {
  const al = $('#ambientLine');
  al.addEventListener('click', () => { if (ambient.on) setMinimized(false); });
  al.addEventListener('keydown', (e) => { if (ambient.on && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setMinimized(false); } });
  al.addEventListener('dblclick', () => setMinimized(false));
}
if ($('#chkWake')) $('#chkWake').addEventListener('change', (e) => saveVoiceOpts({ wake: !!e.target.checked }));
if ($('#chkSpeak')) $('#chkSpeak').addEventListener('change', (e) => saveVoiceOpts({ speak: !!e.target.checked }));
// Small debug/test surface for the voice and minimize features.
window.JarvisVoice = {
  get mode() { return voiceMode; },
  get listening() { return voiceOn; },
  get speaking() { return !!tts.utter; },
  get wake() { return voiceWakeOn(); },
  get speak() { return voiceSpeakOn(); },
  setMode: setVoiceMode, toggleVoice, speak: speakReply, interrupt: interruptSpeaking,
  get minimized() { return ambient.on; }, setMinimized,
};

/* -------------------------------- task router ------------------------------- */
state.router = null;
function renderRouter(r) {
  r = r || state.router;
  if (!r) return;
  const cfg = r.reasoning || {}, pr = r.probe || {};
  if ($('#routerEnabled')) $('#routerEnabled').checked = r.enabled !== false;
  if ($('#routerMode')) $('#routerMode').value = r.mode || 'auto';
  if ($('#routerModel') && document.activeElement !== $('#routerModel')) $('#routerModel').value = cfg.model || '';
  if ($('#routerBaseUrl') && document.activeElement !== $('#routerBaseUrl')) $('#routerBaseUrl').value = cfg.baseUrl || '';
  if ($('#routerFallbacks') && document.activeElement !== $('#routerFallbacks')) $('#routerFallbacks').value = (cfg.fallbackModels || []).join(', ');
  if ($('#routerVisionModel') && document.activeElement !== $('#routerVisionModel')) $('#routerVisionModel').value = r.visionModel || '';
  const last = r.last;
  const box = $('#routerStatus');
  if (box) box.innerHTML = kv([
    ['router', r.enabled === false ? 'off' : (r.mode || 'auto')],
    ['active fast model', (state.settings && state.settings.activeProvider ? state.settings.activeProvider + ' · ' + (state.settings.activeModel || '') : '—')],
    ['reasoning model', cfg.model || '—'],
    ['fallback models', (cfg.fallbackModels || []).join(', ') || '—'],
    ['endpoint', cfg.baseUrl || '—'],
    ['endpoint probe', pr.ok ? `ready · ${pr.model || cfg.model || ''} · ${(pr.models || []).length} models · ${pr.ms || 0} ms` : (pr.reachable ? `endpoint up, model not ready · ${String(pr.error || 'chat failed').slice(0, 90)}` : `offline · ${String(pr.error || 'not reachable').slice(0, 70)}`)],
    ['wanted models', (r.models || []).join(', ') || '—'],
    ['available', (pr.present || []).join(', ') || '—'],
    ['last hand-off', last ? `${last.ok ? 'ok' : 'failed'} · ${last.model || (last.attempts && last.attempts[0] && last.attempts[0].model) || ''} · ${last.ms} ms` : 'not used yet'],
    ['last error', last && !last.ok ? String(last.error || '').slice(0, 90) : '—'],
    ['hand-offs', String(r.calls || 0)],
  ]);
}
async function loadRouter(probe = false) {
  try { const r = await api('/router'); state.router = r; renderRouter(r); }
  catch (e) { toast('Router: ' + e.message, true); }
}
if ($('#routerForm')) $('#routerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fallbacks = $('#routerFallbacks').value.split(',').map(s => s.trim()).filter(Boolean);
  try {
    const r = await api('/router', { method: 'POST', body: { enabled: $('#routerEnabled').checked, mode: $('#routerMode').value, visionModel: $('#routerVisionModel').value.trim(), reasoning: { model: $('#routerModel').value.trim(), baseUrl: $('#routerBaseUrl').value.trim(), fallbackModels: fallbacks } } });
    state.router = r; renderRouter(r);
    const pr = r.probe || {};
    const state_ = pr.ok ? 'reasoning model ready' : (pr.reachable ? 'endpoint up, model not ready' : 'endpoint not reachable');
    feed(pr.ok ? 'good' : 'bad', 'router saved · ' + state_);
    toast('Router saved · ' + state_);
  } catch (err) { toast(err.message, true); }
});
if ($('#btnRouterProbe')) $('#btnRouterProbe').onclick = async () => {
  const out = $('#routerOut');
  try {
    const r = await api('/router/probe', { method: 'POST', body: {} });
    state.router = r; renderRouter(r);
    if (out) { out.hidden = false; out.textContent = JSON.stringify(r.probe || {}, null, 2).slice(0, 1400); }
  } catch (err) { toast(err.message, true); }
};

/* --------------------------------- computer -------------------------------- */
state.cuShots = []; state.cuLog = []; state.cuLast = null;
function cuLog(text, bad) {
  state.cuLog.unshift({ at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), text, bad: Boolean(bad) });
  state.cuLog = state.cuLog.slice(0, 30);
  const box = $('#cuLog');
  if (box) box.innerHTML = state.cuLog.map(l => `<div class="row ${l.bad ? 'bad' : 'good'}"><b>${esc(l.at)}</b>${esc(l.text)}</div>`).join('');
  feed(bad ? 'bad' : 'good', 'computer: ' + text);
}
async function loadComputer() {
  try {
    const st = await api('/computer');
    state.computer = st;
    if ($('#cuStatus')) $('#cuStatus').innerHTML = kv([
      ['driver', st.available ? 'ready — cursor, keyboard, screen, OCR, UI Automation' : 'unavailable — needs Python with pyautogui, Pillow, pywin32, uiautomation'],
      ['screen', st.screen ? `${st.screen.width} × ${st.screen.height} px (physical)` : '—'],
      ['cursor', st.cursor ? `${st.cursor.x}, ${st.cursor.y}` : '—'],
      ['foreground', (st.foreground && st.foreground.title) || '—'],
      ['windows', String((st.windows || []).length)],
    ]);
    if ($('#cuWindows')) $('#cuWindows').innerHTML = (st.windows || []).map(w => `<div class="item"><div class="main"><div class="t">${esc(w.title)}</div><div class="d">hwnd ${w.hwnd} · ${w.w}×${w.h} at ${w.x},${w.y}${w.foreground ? ' · foreground' : ''}${w.minimized ? ' · minimized' : ''}</div></div><button class="ghost" data-cu-focus="${w.hwnd}">Focus</button></div>`).join('') || '<div class="muted">No visible windows found.</div>';
    $$('#cuWindows [data-cu-focus]').forEach(b => b.onclick = async () => {
      const r = await api('/computer/focus', { method: 'POST', body: { hwnd: Number(b.dataset.cuFocus) } }).catch(e => ({ ok: false, error: e.message }));
      cuLog(r.ok ? `focused “${r.title}”` : 'focus failed: ' + r.error, !r.ok);
      loadComputer();
    });
  } catch (e) {
    if ($('#cuStatus')) $('#cuStatus').innerHTML = `<div class="muted">${esc(e.message)}</div>`;
  }
  renderCuShots();
}
function renderCuShots() {
  const wrap = $('#cuShotWrap'); if (!wrap) return;
  const top = state.cuShots[0];
  if (!top) { wrap.hidden = true; return; }
  wrap.hidden = false;
  const img = $('#cuShotImg'); img.src = top.url;
  const ocrBox = $('#cuOcr'); const meta = top.meta || {};
  if (ocrBox) {
    if (meta.ocr || meta.ocrError) { ocrBox.hidden = false; ocrBox.textContent = (meta.ocr || '') + (meta.ocrError ? '\n' + meta.ocrError : ''); }
    else ocrBox.hidden = true;
  }
}
async function cuShot(ocr) {
  try {
    const annotate = $('#cuAnnotate') && $('#cuAnnotate').checked === true;
    cuLog((ocr ? 'screenshot + OCR' : 'screenshot') + (annotate ? ' + annotations' : ''));
    const r = await api('/computer/screen', { method: 'POST', body: { annotate, ocr: Boolean(ocr) } });
    if (!r.ok) { cuLog('screenshot failed: ' + r.error, true); return; }
    state.cuLast = r;
    state.cuShots.unshift({ url: r.url, at: Date.now(), meta: r });
    state.cuShots = state.cuShots.slice(0, 12);
    renderCuShots();
    cuLog(`captured ${r.width}×${r.height} · cursor ${r.cursor.x},${r.cursor.y} · ${r.foreground || 'desktop'} · ${r.url}`);
  } catch (e) { cuLog('screenshot failed: ' + e.message, true); }
}
async function cuAct(body, label) {
  try {
    if (state.cuBusy) return;
    state.cuBusy = true;
    cuLog(label || ('action ' + body.action));
    const r = await api('/computer/act', { method: 'POST', body });
    state.cuBusy = false;
    if (r.ok) { cuLog(`${label || body.action} ✓ · cursor ${r.cursor.x},${r.cursor.y} · ${r.foreground || ''}`); loadComputer(); }
    else { cuLog(`${label || body.action} failed: ${r.error || 'unknown error'}`, true); }
  } catch (e) { state.cuBusy = false; cuLog('action failed: ' + e.message, true); }
}
if ($('#btnCuRefresh')) $('#btnCuRefresh').onclick = () => loadComputer();
if ($('#btnCuShot')) $('#btnCuShot').onclick = () => cuShot(false);
if ($('#btnCuShotOcr')) $('#btnCuShotOcr').onclick = () => cuShot(true);
if ($('#cuShotImg')) $('#cuShotImg').addEventListener('click', (e) => {
  const img = e.currentTarget;
  if (!img.naturalWidth) return;
  const rect = img.getBoundingClientRect();
  const k = img.naturalWidth / rect.width;
  const x = Math.round((e.clientX - rect.left) * k), y = Math.round((e.clientY - rect.top) * k);
  cuAct({ action: 'click', x, y }, `click ${x}, ${y}`);
});
if ($('#cuDpad')) $$('[data-cu]').forEach(b => b.addEventListener('click', async () => {
  const what = b.dataset.cu;
  const st = state.computer || await api('/computer').catch(() => null);
  const cur = (st && st.cursor) || { x: 960, y: 540 };
  const step = 70;
  if (what === 'up') return cuAct({ action: 'move', x: cur.x, y: Math.max(0, cur.y - step) }, 'move up');
  if (what === 'down') return cuAct({ action: 'move', x: cur.x, y: cur.y + step }, 'move down');
  if (what === 'left') return cuAct({ action: 'move', x: Math.max(0, cur.x - step), y: cur.y }, 'move left');
  if (what === 'right') return cuAct({ action: 'move', x: cur.x + step, y: cur.y }, 'move right');
  if (what === 'click') return cuAct({ action: 'click', button: 'left' }, 'click');
  if (what === 'dclick') return cuAct({ action: 'click', button: 'left', clicks: 2 }, 'double-click');
  if (what === 'rclick') return cuAct({ action: 'click', button: 'right' }, 'right-click');
  if (what === 'scrollup') return cuAct({ action: 'scroll', amount: 3, x: cur.x, y: cur.y }, 'scroll up');
  if (what === 'scrolldown') return cuAct({ action: 'scroll', amount: -3, x: cur.x, y: cur.y }, 'scroll down');
}));
if ($('#cuGotoForm')) $('#cuGotoForm').addEventListener('submit', (e) => { e.preventDefault(); const x = Number($('#cuGoX').value), y = Number($('#cuGoY').value); if (Number.isFinite(x) && Number.isFinite(y)) cuAct({ action: 'move', x, y }, `move to ${x}, ${y}`); });
if ($('#cuTypeForm')) $('#cuTypeForm').addEventListener('submit', (e) => { e.preventDefault(); const text = $('#cuTypeText').value; if (!text) return; $('#cuTypeText').value = ''; cuAct({ action: 'type', text }, `type "${text.slice(0, 40)}"`); });
if ($('#cuPasteForm')) $('#cuPasteForm').addEventListener('submit', (e) => { e.preventDefault(); const text = $('#cuPasteText').value; if (!text) return; $('#cuPasteText').value = ''; cuAct({ action: 'paste', text }, `paste "${text.slice(0, 40)}"`); });
if ($('#cuKeyForm')) $('#cuKeyForm').addEventListener('submit', (e) => { e.preventDefault(); const key = $('#cuKeyText').value.trim(); if (!key) return; $('#cuKeyText').value = ''; cuAct({ action: 'key', key }, `press ${key}`); });

/* ---------------------------------- helpers -------------------------------- */
function kv(pairs) {
  return `<div class="kv">${pairs.map(([k, v]) => `<span class="k">${esc(k)}</span><span class="v">${esc(v ?? '—')}</span>`).join('')}</div>`;
}
function tickClock() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\b(am|pm)\b/i, m => m.toUpperCase());
  const dl = $('#dateLine');
  if (dl) dl.textContent = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}
setInterval(tickClock, 1000);
tickClock();
setInterval(() => { if ($('#view-cockpit').classList.contains('active')) renderBoard(); }, 60000);

/* ----------------------------------- boot ---------------------------------- */
(async () => {
  try {
    await loadState();
    renderEmpty();
    loadSingleChat();
    api('/chat/backup').then(r => { chatBackupInfo = r.chat || null; updateChatSub(); }).catch(() => { });
    const startView = (location.hash || '#chat').slice(1);
    show(document.getElementById('view-' + startView) ? startView : 'chat');
    updateVoiceModeUi();
    if (state.ui.minimized) setMinimized(true, { noSave: true, silent: true });
    if (state.settings?.voice?.mode) setVoiceMode(true, { silent: true, noSave: true });
    loadMemory();
    if (!navigator.onLine) $('#pillNet').className = 'pill bad';
    if ((state.settings?.providers || []).length === 0) setTimeout(() => toast('No AI provider yet — open Providers and add a key or start Ollama'), 900);
  } catch (e) {
    toast('Cannot reach the core: ' + e.message, true);
  }
  pollSystem();
  setInterval(pollSystem, 5000);
  if (!location.search.includes('nostream')) connectEvents();
  // Safety net beside SSE: if an approval.request event was missed (reconnect, reload),
  // the next poll shows the prompt anyway. syncApprovals never re-prompts resolved ids.
  setInterval(async () => { try { const a = await api('/approvals'); syncApprovals(a.approvals || []); } catch { } }, 3000);
})();
