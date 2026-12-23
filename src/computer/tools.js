import { computerInfo, computerWindows, computerUi, computerScreen, computerOcr, computerAct, computerFocus, computerSequence } from './index.js';

/**
 * Computer-use tools exposed to the assistant. Read-only observation (info / windows /
 * screen / UI tree) is safe; anything that moves the pointer, types or changes focus is
 * "dangerous": Computer Safe · Guard asks first, Lockdown refuses, No Restriction and
 * Sharingan run it straight away.
 *
 * Coordinates are PHYSICAL screen pixels. Use computer_screen first, then the element
 * centre from computer_ui (cx, cy) - never guess coordinates blind.
 */

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : undefined; }
function int(v) { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : undefined; }
function asList(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const j = JSON.parse(v); return Array.isArray(j) ? j : []; } catch { return []; } }
  return [];
}

function cleanAct(a = {}) {
  const o = { action: a.action };
  for (const k of ['x', 'y', 'x2', 'y2', 'duration', 'settle', 'interval', 'pause', 'ms']) if (a[k] !== undefined && a[k] !== '') o[k] = num(a[k]);
  for (const k of ['clicks', 'amount', 'count']) if (a[k] !== undefined && a[k] !== '') o[k] = int(a[k]);
  if (a.button) o.button = String(a.button);
  if (a.text !== undefined) o.text = String(a.text);
  if (a.key !== undefined) o.key = String(a.key);
  if (a.keys !== undefined && !o.key) o.key = String(a.keys);
  if (a.horizontal) o.horizontal = true;
  return o;
}

/** Short human description of what an input action will do - shown in the approval dialog. */
export function describeAct(a = {}) {
  const act = cleanAct(a);
  switch (act.action) {
    case 'move': return `move the pointer to (${act.x ?? '?'}, ${act.y ?? '?'})`;
    case 'click': return `${act.clicks > 1 ? act.clicks + 'x ' : ''}${act.button || 'left'} click at (${act.x ?? 'cursor'}, ${act.y ?? 'cursor'})`;
    case 'drag': return `drag from (${act.x ?? '?'}, ${act.y ?? '?'}) to (${act.x2 ?? '?'}, ${act.y2 ?? '?'})`;
    case 'scroll': return `scroll ${act.amount ?? 3} ${act.horizontal ? 'horizontally' : 'notches'}${act.x != null ? ` at (${act.x}, ${act.y})` : ''}`;
    case 'type': return `type "${String(act.text || '').slice(0, 60)}${String(act.text || '').length > 60 ? '…' : ''}"`;
    case 'paste': return `paste "${String(act.text || '').slice(0, 60)}${String(act.text || '').length > 60 ? '…' : ''}"`;
    case 'key': return `press ${act.key || '?'}${act.count > 1 ? ' x' + act.count : ''}`;
    case 'wait': return `wait ${act.ms ?? 400} ms`;
    default: return `mouse/keyboard action ${act.action || '?'}`;
  }
}

function regionArg(r) {
  if (Array.isArray(r)) return r.map(Number);
  if (typeof r === 'string' && r.trim()) return r.trim();
  return undefined;
}

export const computerTools = [
  {
    name: 'computer_info', dangerous: false, readOnly: true,
    description: 'Read-only desktop status: physical screen size, cursor position, foreground window title and the list of visible windows. Start here if you only need context.',
    params: {},
    async run() { return computerInfo(); },
  },
  {
    name: 'computer_windows', dangerous: false, readOnly: true,
    description: 'List visible top-level windows with hwnd, title, process id, screen rectangle (x, y, w, h), minimized flag and which one is foreground.',
    params: {},
    async run() { return computerWindows(); },
  },
  {
    name: 'computer_screen', dangerous: false, readOnly: true,
    description: 'Capture the screen (or a region) to a PNG and return its URL plus cursor, foreground window and capture time. annotate=true also draws boxes and lists labelled UI elements (with their centres cx, cy) - use it to click accurately. ocr=true adds Windows OCR text and works on any image file already on disk. region=[x,y,w,h] in physical pixels. The screenshot is shown to the user in the HUD.',
    params: { annotate: 'boolean?', ocr: 'boolean?', region: 'number[4]?', window: 'string?', name: 'string?', scale: 'number?' },
    async run({ annotate, ocr, region, window: win, name, scale }) {
      return computerScreen({ annotate: annotate === true || annotate === 'true', ocr: ocr === true || ocr === 'true', region: regionArg(region), window: win, name, scale: num(scale) });
    },
  },
  {
    name: 'computer_ocr', dangerous: false, readOnly: true,
    description: 'Read text from an image file (PNG/JPG/BMP, e.g. a previous computer_screen capture) or from the screen rectangle [x,y,w,h]. Uses the built-in Windows OCR engine; returns text and line count.',
    params: { path: 'string?', region: 'number[4]?' },
    async run({ path: p, region }) {
      return computerOcr({ path: p, region: regionArg(region) });
    },
  },
  {
    name: 'computer_ui', dangerous: false, readOnly: true,
    description: 'Accessibility tree (UI Automation) of the foreground window or a named window: interactive controls with type, name and screen rectangle / centre (cx, cy). filter is a case-insensitive substring on name/type. all=true includes static text. Use this to find buttons and fields, then computer_act at cx, cy.',
    params: { window: 'string?', filter: 'string?', max: 'number?', depth: 'number?', all: 'boolean?' },
    async run(args) { return computerUi(args); },
  },
  {
    name: 'computer_focus', dangerous: true,
    description: 'Bring a window to the foreground by title (exact or partial match) or hwnd, restoring it if minimized.',
    params: { title: 'string?', hwnd: 'number?' },
    async run({ title, hwnd }) { return computerFocus({ title, hwnd: hwnd ? int(hwnd) : undefined }); },
  },
  {
    name: 'computer_act', dangerous: true,
    description: 'Mouse or keyboard action at physical screen pixels. action: move (x,y) | click (optional x,y; button left/right/middle; clicks 1-3) | drag (x,y to x2,y2) | scroll (amount, positive=up; optional x,y) | type (text; clipboard paste for non-ASCII) | key (key or combo like "enter", "ctrl+l", "alt+tab"; count; count for repeats) | paste (text) | wait (ms). The active window receives keys. After acting, call computer_screen to verify what changed.',
    params: { action: 'string', x: 'number?', y: 'number?', x2: 'number?', y2: 'number?', button: 'left|right|middle?', clicks: 'number?', amount: 'number?', horizontal: 'boolean?', text: 'string?', key: 'string?', count: 'number?', ms: 'number?', duration: 'number?' },
    async run(a) { return computerAct(cleanAct(a)); },
  },
  {
    name: 'computer_sequence', dangerous: true,
    description: 'Run up to 12 input steps in one call (e.g. click a field, type, key enter, click a button) and get back the before/after screenshot URLs. Each step is an object: {"action":"click","x":..,"y":..} | {"action":"move","x":..,"y":..} | {"action":"type","text":".."} | {"action":"key","key":"enter"} | {"action":"scroll","amount":-3,"x":..,"y":..} | {"action":"drag","x":..,"y":..,"x2":..,"y2":..} | {"action":"wait","ms":400} | {"action":"focus","title":".."}. Stops at the first failed step. Verify with the returned after screenshot.',
    params: { steps: 'object[]', backdrop: 'string?' },
    async run({ steps, backdrop }) {
      const list = asList(steps).map(s => (s && s.action && String(s.action).toLowerCase() === 'focus') ? { action: 'focus', title: s.title, hwnd: s.hwnd ? int(s.hwnd) : undefined } : cleanAct(s || {}));
      return computerSequence({ steps: list, backdrop });
    },
  },
];
