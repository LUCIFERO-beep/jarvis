import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { paths, log } from '../config.js';
import { bus } from '../core/events.js';

/**
 * Computer use (J.A.R.V.I.S "Sky" control): real mouse, keyboard, screen, OCR and
 * accessibility-tree control of the Windows desktop.
 *
 * The heavy lifting lives in desktop/computer.py (DPI-aware, pyautogui + Pillow + Windows
 * UI Automation) and desktop/ocr.ps1 (the built-in Windows OCR engine). Every call
 * returns JSON; screenshots land in <data root>/computer and are served by
 * /api/computer/shot/<name> so the HUD can show what the assistant is looking at.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const HELPER = path.join(REPO, 'desktop', 'computer.py');
const OCR_PS1 = path.join(REPO, 'desktop', 'ocr.ps1');
const isWin = process.platform === 'win32';

const PYTHON = process.env.JARVIS_PYTHON || (isWin ? 'python' : 'python3');
const POWERSHELL = process.env.JARVIS_POWERSHELL || 'powershell.exe';

const shotDir = () => { const d = path.join(paths.data, 'computer'); fs.mkdirSync(d, { recursive: true }); return d; };
export const SHOT_URL_PREFIX = '/api/computer/shot/';

/** Absolute path of a screenshot by file name, or null when it is not one of ours. */
export function shotPath(name) {
  const safe = String(name || '').replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safe || safe.includes('..')) return null;
  const full = path.join(shotDir(), safe);
  return fs.existsSync(full) ? full : null;
}

function tmpJson(obj) {
  const f = path.join(os.tmpdir(), `jarvis-cu-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}.json`);
  fs.writeFileSync(f, JSON.stringify(obj ?? {}));
  return f;
}

/** Serialise every input action and screenshot so two calls never interleave on the desktop. */
let chain = Promise.resolve();
function serial(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

function runHelper(args, { timeout = 45000 } = {}) {
  return new Promise((resolve) => {
    execFile(PYTHON, [HELPER, ...args], { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const text = String(stdout || '').trim();
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try { const j = JSON.parse(lines[i]); if (j && typeof j === 'object') return resolve(j); } catch { /* keep looking */ }
      }
      if (err) {
        const msg = err.killed ? `computer helper timed out after ${timeout} ms` : (String(stderr || '').trim().split(/\r?\n/).pop() || err.message);
        return resolve({ ok: false, error: msg });
      }
      resolve({ ok: false, error: 'computer helper returned no JSON' });
    });
  });
}

function runOcr(file) {
  return new Promise((resolve) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_PS1, '-Path', file], { windowsHide: true, timeout: 25000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      const text = String(stdout || '').replace(/\r/g, '').trim();
      if (!text) return resolve({ text: '', lines: [], error: err ? err.message : 'no text recognised' });
      if (text.startsWith('[NO_OCR_ENGINE]')) return resolve({ text: '', lines: [], error: 'Windows OCR engine not available' });
      if (text.startsWith('[OCR_ERROR]')) return resolve({ text: '', lines: [], error: text.slice(11).trim() });
      const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
      resolve({ text: lines.join('\n'), lines });
    });
  });
}

function pythonAvailable() {
  return new Promise((resolve) => {
    execFile(PYTHON, ['-c', 'import pyautogui, PIL, win32clipboard, uiautomation; print("ok")'], { windowsHide: true, timeout: 15000 }, (err, stdout) => resolve(!err && /ok/.test(String(stdout))));
  });
}

let availCache = null;
export async function computerAvailable() {
  if (!isWin) return false;
  if (availCache !== null) return availCache;
  availCache = await pythonAvailable();
  return availCache;
}

/* ------------------------------- read-only ---------------------------------- */
export async function computerInfo() {
  return serial(async () => {
    const info = await runHelper(['info'], { timeout: 20000 });
    if (!info.ok) return info;
    const { width, height } = info.screen || {};
    return { ...info, available: await computerAvailable(), screenFile: path.join(shotDir(), 'current.png'), note: `Physical screen ${width}x${height} px; coordinates are physical pixels.` };
  });
}

export async function computerWindows() {
  const r = await runHelper(['windows'], { timeout: 20000 });
  return r;
}

/** UI Automation tree. Returns compact elements: {type, name, x, y, w, h, cx, cy, enabled}. */
export async function computerUi(opts = {}) {
  const max = Math.max(1, Math.min(Number(opts.max) || 60, 200));
  const spec = { max, depth: Math.max(1, Math.min(Number(opts.depth) || 5, 8)), filter: opts.filter || '', all: Boolean(opts.all) };
  if (opts.window) spec.window = opts.window;
  const f = tmpJson(spec);
  try {
    const r = await runHelper(['ui', '--json-file', f], { timeout: 30000 });
    if (!r.ok) return r;
    return { ...r, count: (r.elements || []).length };
  } finally { try { fs.unlinkSync(f); } catch {} }
}

/* ------------------------------- screenshot -------------------------------- */
export async function computerScreen(opts = {}) {
  let wipeTemp = null;
  const uiPromise = opts.annotate ? computerUi({ max: opts.max || 60, window: opts.window, all: false }).catch(() => null) : Promise.resolve(null);
  const ui = await uiPromise;
  const uiFile = ui && ui.ok && (ui.elements || []).length ? tmpJson(ui.elements.map((e, i) => ({ label: i + 1, x: e.x, y: e.y, w: e.w, h: e.h }))) : null;
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const file = path.join(shotDir(), opts.name ? String(opts.name).replace(/[^a-zA-Z0-9._-]/g, '') : `screen-${stamp}.png`);
  const args = ['shot', '--out', file];
  if (opts.region) args.push('--region', Array.isArray(opts.region) ? opts.region.join(',') : String(opts.region));
  if (uiFile) args.push('--marks-file', uiFile);
  if (opts.scale) args.push('--scale', String(opts.scale));
  try {
    const r = await runHelper(args, { timeout: 30000 });
    if (r.ok) wipeTemp = null;
    if (uiFile) wipeTemp = uiFile;
    if (opts.annotate && !file.endsWith('.png')) { /* annotate always keeps a png */ }
    const name = path.basename(file);
    const out = { ...r, url: SHOT_URL_PREFIX + encodeURIComponent(name), path: file };
    if (ui && ui.ok) {
      const labels = (ui.elements || []).map((e, i) => ({ n: i + 1, type: e.type, name: e.name, x: e.x, y: e.y, w: e.w, h: e.h, cx: e.cx, cy: e.cy }));
      out.annotate = { window: ui.window, bounds: ui.bounds, count: labels.length, labels, truncated: ui.truncated };
    } else if (opts.annotate) out.annotate = { error: (ui && ui.error) || 'no accessible elements' };
    if (opts.ocr) {
      const ocr = await runOcr(file);
      out.ocr = ocr.text.slice(0, 4000);
      out.ocrLines = (ocr.lines || []).length;
      out.ocrChars = ocr.text.length;
      if (ocr.error) out.ocrError = ocr.error;
    }
    return out;
  } finally {
    if (wipeTemp) { try { fs.unlinkSync(wipeTemp); } catch {} }
    if (uiFile && uiFile !== wipeTemp) { try { fs.unlinkSync(uiFile); } catch {} }
  }
}

/** OCR an image file that is already on disk, or grab a region first and OCR that. */
export async function computerOcr({ path: p, region } = {}) {
  let file = p ? String(p) : null;
  let url = null;
  if (!file) {
    const shot = await computerScreen({ region: region || undefined, ocr: false });
    if (!shot.ok) return shot;
    file = shot.path; url = shot.url;
  }
  if (!fs.existsSync(file)) return { ok: false, error: `file not found: ${file}` };
  const ocr = await runOcr(file);
  return { ok: Boolean(ocr.text) && !ocr.error, file, url, text: ocr.text.slice(0, 6000), lines: (ocr.lines || []).length, chars: ocr.text.length, ...(ocr.error && !ocr.text ? { error: ocr.error } : {}) };
}

/* --------------------------------- input ----------------------------------- */
const ALLOWED_ACTIONS = new Set(['move', 'click', 'drag', 'scroll', 'type', 'key', 'paste', 'wait']);
export async function computerAct(action = {}) {
  const act = { ...action, action: String(action.action || '').toLowerCase() };
  if (!ALLOWED_ACTIONS.has(act.action)) return { ok: false, error: `unsupported action "${action.action}"` };
  const f = tmpJson(act);
  try {
    const r = await runHelper(['act', '--json-file', f], { timeout: 45000 });
    bus.emit('computer.action', { action: act.action, ok: r.ok });
    return r;
  } finally { try { fs.unlinkSync(f); } catch {} }
}

export async function computerFocus(spec = {}) {
  const f = tmpJson(spec);
  try { return await runHelper(['focus', '--json-file', f], { timeout: 20000 }); }
  finally { try { fs.unlinkSync(f); } catch {} }
}

/** Run several steps back-to-back in one call, keeping the user oriented with a backdrop. */
export async function computerSequence({ steps = [], backdrop = null } = {}) {
  if (!Array.isArray(steps) || !steps.length) return { ok: false, error: 'sequence needs a non-empty steps array' };
  const list = steps.slice(0, 12);
  const results = [];
  let backdropFile = backdrop ? path.join(shotDir(), String(backdrop).replace(/[^a-zA-Z0-9._-]/g, '')) : null;
  if (!backdropFile || !fs.existsSync(backdropFile)) {
    const first = await computerScreen({ name: `backdrop-${Date.now().toString(36)}.png` });
    if (first.ok) backdropFile = first.path;
  }
  for (let i = 0; i < list.length; i++) {
    const s = list[i] || {};
    let r;
    if (String(s.action).toLowerCase() === 'wait') {
      await new Promise(res => setTimeout(res, Math.max(50, Math.min(Number(s.ms) || 400, 5000))));
      r = { ok: true, action: 'wait' };
    } else if (String(s.action).toLowerCase() === 'focus') {
      r = await computerFocus({ title: s.title, hwnd: s.hwnd });
    } else {
      r = await computerAct(s);
    }
    results.push({ i: i + 1, action: s.action, ok: Boolean(r.ok), error: r.error, cursor: r.cursor, foreground: r.foreground });
    if (!r.ok) break;
  }
  const after = await computerScreen({ ocr: false, annotate: false, name: `after-${Date.now().toString(36)}.png` });
  log('computer', 'sequence', { steps: list.length, ok: results.every(r => r.ok) });
  return {
    ok: results.every(r => r.ok) && after.ok,
    steps: results,
    before: backdropFile ? SHOT_URL_PREFIX + encodeURIComponent(path.basename(backdropFile)) : null,
    after: after.ok ? after.url : null,
    afterPath: after.ok ? after.path : null,
    cursor: after.cursor,
    foreground: after.foreground,
    note: 'Look at the "after" screenshot (computer_screen) to verify what changed before claiming success.',
  };
}

/* ------------------------------ tool adapters ------------------------------- */
/** Full status summary used by tools and the HUD "Computer" panel. */
export async function computerStatus() {
  const [available, info] = await Promise.all([computerAvailable(), computerInfo()]);
  if (!info.ok) return { ...info, available };
  const fg = info.foreground || {};
  return {
    ok: true,
    available,
    driver: 'python + pyautogui + PIL + Win32 + UI Automation (desktop/computer.py)',
    screen: info.screen,
    cursor: info.cursor,
    foreground: fg,
    windows: (info.windows || []).slice(0, 10).map(w => ({ hwnd: w.hwnd, title: w.title, x: w.x, y: w.y, w: w.w, h: w.h, minimized: w.minimized, foreground: w.foreground })),
    helper: 'src/computer/index.js',
  };
}
