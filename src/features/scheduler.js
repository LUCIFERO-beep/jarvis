import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths, log } from '../config.js';
import { bus } from '../core/events.js';

/**
 * Automations = one-off / repeating tasks J.A.R.V.I.S runs later.
 * Stored in <root>/config/automations.json. A 15 s timer in the server checks what is due
 * and runs the task through the normal chat turn (same tools, same approvals/safety).
 */

const FILE = () => path.join(paths.config, 'automations.json');

const UNIT_MS = {
  second: 1000, sec: 1000, s: 1000,
  minute: 60_000, min: 60_000,
  hour: 3_600_000, hr: 3_600_000, h: 3_600_000,
  day: 86_400_000, d: 86_400_000,
  week: 604_800_000, wk: 604_800_000, w: 604_800_000,
};

export function parseDuration(text) {
  const s = String(text || '').toLowerCase().replace(/\ban?\b/g, '1').trim();
  const m = s.match(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|hours?|hrs?|days?|d|weeks?|wks?|w)\b/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2].replace(/s$/, '');
  const ms = UNIT_MS[unit] ?? UNIT_MS[unit.slice(0, 3)] ?? UNIT_MS[m[2][0]];
  return ms ? Math.round(n * ms) : null;
}

/** "6:30 pm", "6 pm", "18:45", "at 7" -> {h, m} in 24h local time, or null. */
export function parseClock(text) {
  const s = String(text || '').toLowerCase().trim();
  const m = s.match(/\b(?:at\s+|@\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\b/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (!Number.isFinite(h) || h > 23 || min > 59) return null;
  const mer = (m[3] || '').replace(/\./g, '');
  if (mer) {
    if (h < 1 || h > 12) return null;
    if (mer === 'pm' && h !== 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
  } else if (!m[2] && h >= 1 && h <= 7 && /\b(evening|night|tonight|afternoon)\b/.test(s)) {
    h += 12;
  }
  return { h, m: min };
}

/** Next local Date at h:m after `from` (tomorrow if that time already passed or is this minute). */
export function nextClockDate(from, h, m) {
  const d = new Date(from);
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0);
  if (at.getTime() <= from + 1000) at.setDate(at.getDate() + 1);
  return at.getTime();
}

export function formatWhen(ts, now = Date.now()) {
  const d = new Date(ts);
  const diff = ts - now;
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (diff < 86_400_000 && d.toDateString() === new Date(now).toDateString()) return 'today at ' + time;
  if (d.toDateString() === new Date(now + 86_400_000).toDateString()) return 'tomorrow at ' + time;
  return d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Parse a free-form time phrase: "in 10 minutes", "tomorrow at 7 am", "every day at 8 am", "6:30 pm". */
export function parseWhenText(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/\bevery\b/i.test(s)) {
    const everyM = s.match(/\bevery\s+(.+)$/i);
    if (everyM) {
      let body = everyM[1].trim();
      let at = null;
      const atM = body.match(/\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)/i);
      if (atM) { at = parseClock(atM[1]); body = body.replace(/\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?/i, '').trim(); }
      const key = body.toLowerCase().replace(/^(?:a|an|one)\s+/, '');
      const named = { day: '1 day', morning: '1 day', evening: '1 day', night: '1 day', afternoon: '1 day', hour: '1 hour', minute: '1 minute', week: '1 week', month: '30 days', monday: '1 week', tuesday: '1 week', wednesday: '1 week', thursday: '1 week', friday: '1 week', saturday: '1 week', sunday: '1 week' };
      const ms = parseDuration(key) || parseDuration('1 ' + key) || (named[key] ? parseDuration(named[key]) : null);
      if (ms) return { kind: 'every', every: key || body, ms, at };
    }
  }
  if (/^\s*(?:in|after)\s+/i.test(s) || /^\s*\d+(?:\.\d+)?\s*(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)\b/i.test(s)) {
    const ms = parseDuration(s);
    if (ms) return { kind: 'in', text: s, ms };
  }
  if (/\d/.test(s)) {
    const clock = parseClock(s);
    if (clock) {
      if (/\btomorrow\b/i.test(s)) clock.dayOffset = 1;
      return { kind: 'at', text: s, clock };
    }
  }
  return null;
}

export function parseWhen(when = {}) {
  if (when.in != null) {
    const ms = parseDuration(when.in);
    if (ms) return { kind: 'in', text: String(when.in), ms };
  }
  if (when.kind === 'in' && when.text) {
    const ms = parseDuration(when.text);
    if (ms) return { kind: 'in', text: String(when.text), ms };
  }
  if (when.kind !== 'at' && typeof when.text === 'string' && /^\s*(?:in\s+|after\s+)\d/i.test(when.text)) {
    const ms = parseDuration(when.text);
    if (ms) return { kind: 'in', text: when.text, ms };
  }
  if (when.every != null) {
    const every = String(when.every).trim();
    const ms = parseDuration(every) || parseDuration('1 ' + every);
    const at = when.at ? (typeof when.at === 'object' ? { h: when.at.h, m: when.at.m || 0 } : parseClock(when.at)) : null;
    if (ms) return { kind: 'every', every, ms, at };
  }
  if (when.at != null || (when.kind === 'at' && (when.clock || when.text))) {
    const rawAt = when.at != null ? when.at : when.clock;
    let text, clock;
    if (rawAt && typeof rawAt === 'object') {
      clock = { h: Number(rawAt.h), m: Number(rawAt.m || 0) };
      if (rawAt.dayOffset) clock.dayOffset = Number(rawAt.dayOffset);
      text = `${clock.h}:${String(clock.m).padStart(2, '0')}`;
    } else {
      text = when.at != null ? String(when.at) : String(when.text || '');
      clock = when.clock && typeof when.clock === 'object' ? when.clock : parseClock(text);
    }
    if (clock && Number.isFinite(clock.h) && clock.h >= 0 && clock.h <= 23 && Number.isFinite(clock.m) && clock.m >= 0 && clock.m <= 59) {
      const clean = { h: clock.h, m: clock.m };
      if (clock.dayOffset) clean.dayOffset = clock.dayOffset;
      return { kind: 'at', text, clock: clean };
    }
  }
  if (when.cron) return { kind: 'cron', cron: String(when.cron) };
  if (typeof when.text === 'string' && when.text.trim()) return parseWhenText(when.text);
  return null;
}

export function nextRun(when, from = Date.now()) {
  if (!when) return null;
  if (when.kind === 'in') return from + when.ms;
  if (when.kind === 'at') {
    if (when.clock.dayOffset) {
      const d = new Date(from);
      d.setDate(d.getDate() + when.clock.dayOffset);
      d.setHours(when.clock.h, when.clock.m, 0, 0);
      if (d.getTime() <= from + 1000) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    return nextClockDate(from, when.clock.h, when.clock.m);
  }
  if (when.kind === 'every') {
    if (when.at) return nextClockDate(from, when.at.h, when.at.m);
    return from + when.ms;
  }
  return null;
}

function readAll() {
  try { const j = JSON.parse(fs.readFileSync(FILE(), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function writeAll(list) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify(list, null, 2));
}

/** Remove expired one-offs so the list stays clean (list returns active + recent done). */
export function listAutomations(now = Date.now()) {
  return readAll()
    .filter(a => a.enabled || (a.lastRunAt && now - a.lastRunAt < 7 * 86_400_000))
    .sort((a, b) => (a.nextAt || 0) - (b.nextAt || 0));
}

export function addAutomation({ task, when, name, repeat } = {}) {
  const text = String(task || '').trim();
  if (!text) throw new Error('A scheduled task needs something to do');
  const parsed = parseWhen(when || {});
  if (!parsed) throw new Error('I could not read the time. Say e.g. "in 10 minutes", "at 6:30 pm" or "every day at 8 am".');
  const now = Date.now();
  const isRepeat = typeof repeat === 'boolean' ? repeat : parsed.kind === 'every';
  const item = {
    id: 'aut_' + crypto.randomBytes(5).toString('hex'),
    name: String(name || text).slice(0, 80),
    task: text.slice(0, 2000),
    when: parsed,
    repeat: isRepeat,
    enabled: true,
    createdAt: now,
    nextAt: nextRun(parsed, now),
    lastRunAt: null,
    lastResult: null,
  };
  const list = readAll();
  list.push(item);
  writeAll(list);
  bus.emit('automation.added', { id: item.id, name: item.name, nextAt: item.nextAt });
  return item;
}

export function removeAutomation(id) {
  const list = readAll();
  const next = list.filter(a => a.id !== id);
  if (next.length === list.length) return false;
  writeAll(next);
  bus.emit('automation.removed', { id });
  return true;
}

export function setAutomationEnabled(id, enabled) {
  const list = readAll();
  const a = list.find(x => x.id === id);
  if (!a) return null;
  a.enabled = Boolean(enabled);
  if (a.enabled) a.nextAt = nextRun(a.when, Date.now());
  writeAll(list);
  return a;
}

/** Run the task now through the full chat/tool turn. */
export async function executeAutomation(a) {
  const started = Date.now();
  let result;
  try {
    const { runTurn } = await import('../core/orchestrator.js');
    const out = await runTurn({ input: a.task, agentId: 'main', persist: false });
    result = { ok: true, text: String(out?.text || '').slice(0, 4000), ms: Date.now() - started };
  } catch (e) {
    result = { ok: false, error: e.message, ms: Date.now() - started };
  }
  bus.emit('automation.ran', { id: a.id, name: a.name, ok: result.ok });
  return result;
}

export async function runAutomationNow(id) {
  const list = readAll();
  const a = list.find(x => x.id === id);
  if (!a) throw new Error('automation not found');
  const result = await executeAutomation(a);
  a.lastRunAt = Date.now();
  a.lastResult = result;
  if (!a.repeat) a.enabled = false;
  writeAll(list);
  return { id, result };
}

async function tick() {
  const now = Date.now();
  const list = readAll();
  let dirty = false;
  for (const a of list) {
    if (!a.enabled || !a.nextAt || a.nextAt > now) continue;
    a.lastRunAt = now;
    a.lastResult = await executeAutomation(a);
    dirty = true;
    if (a.repeat) {
      const next = nextRun(a.when, now + 500);
      a.nextAt = next && next > now ? next : null;
      if (!a.nextAt) a.enabled = false;
    } else {
      a.enabled = false;
    }
  }
  if (dirty) writeAll(list);
}

let timer = null;
export function startScheduler() {
  if (timer) return timer;
  timer = setInterval(() => { tick().catch(e => log('automation', e.message)); }, 15_000);
  timer.unref?.();
  setTimeout(() => { tick().catch(e => log('automation', e.message)); }, 4000).unref?.();
  return timer;
}
export function stopScheduler() { if (timer) clearInterval(timer); timer = null; }
