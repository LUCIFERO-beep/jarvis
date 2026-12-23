import { chat } from '../providers/index.js';
import { vault } from '../security/vault.js';

/**
 * Task router: simple requests stay on the active fast local model (Ollama qwen2.5:1.5b,
 * ~0.3 s warm); complex, multi-step or computer-use requests are reasoned through the
 * strong model configured in settings.router.reasoning - out of the box the Arcode
 * desktop app's local Freebuff bridge (http://127.0.0.1:4699/v1) serving
 * DeepSeek V4.1 Flash. The stronger model plans the work and emits the tool calls; the
 * active model executes/summarises when the strong model is unreachable, so a missing
 * bridge never blocks a reply.
 */

export const ROUTER_DEFAULTS = {
  enabled: true,
  mode: 'auto', // 'auto' = simple stays local, complex goes to reasoning; 'always' = every turn goes to reasoning
  reasoning: {
    providerId: 'arcode-freebuff',
    type: 'arcode',
    baseUrl: 'http://127.0.0.1:4699/v1',
    model: 'deepseek/deepseek-v4-flash-fast',
    fallbackModels: ['deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-flash-slow'],
    timeoutMs: 12000,
    keyRef: '',
    apiKey: '',
  },
  vision: true,
  visionModel: '',
};

export function routerConfig(settings) {
  const r = (settings && settings.router) || {};
  const reasoning = { ...ROUTER_DEFAULTS.reasoning, ...(r.reasoning || {}) };
  reasoning.fallbackModels = Array.isArray(reasoning.fallbackModels) ? reasoning.fallbackModels.filter(Boolean) : [];
  return {
    enabled: r.enabled !== false,
    mode: r.mode === 'always' ? 'always' : (r.mode === 'manual' ? 'manual' : 'auto'),
    reasoning,
    vision: r.vision !== false,
    visionModel: r.visionModel || '',
  };
}

/* ----------------------------- complexity check ----------------------------- */
const ACTION = /\b(open|launch|start|run|exec(ute)?|click|double[- ]?click|right[- ]?click|type|paste|scroll|drag|move (the )?(mouse|cursor)|press|hotkey|shortcut|navigate|go to|browse|search (the )?(web|google|youtube|for)|look up|download|upload|install|uninstall|update|upgrade|build|compile|deploy|create|make|generate|write|edit|modify|refactor|rewrite|fix|debug|solve|analy[sz]e|inspect|examine|compare|research|invest|summari[sz]e|translate|explain|plan|design|implement|configure|setup|set up|automate|schedule|book|order|buy|fill( in| out)?|submit|log ?in|sign ?in|sign ?up|register|send|reply|compose|email|message|whatsapp|play|pause|resume|skip|volume|mute|screenshot|screen ?shot|capture|record|monitor|watch|read|list|find|locate|organi[sz]e|sort|rename|move|copy|delete|remove|backup|restore|sync|convert|extract|unzip|zip|decrypt|encrypt|crack|patch|scan|test|benchmark|profile|optimize|clean|free up|shut ?down|restart|reboot|sleep|lock|unlock|close|kill|focus|switch|tab|window|app|application|program|browser|terminal|powershell|cmd|folder|directory|file|desktop|cursor|mouse|keyboard)\b/i;
const SEQUENCE = /\b(and then|then|after that|afterwards|next,|step[- ]by[- ]step|first .* (then|after)|finally|followed by|multi[- ]?step|one by one|in a row|workflow|pipeline|end[- ]to[- ]end|e2e)\b/i;
const AGENTIC = /\b(agent|computer use|use the computer|control (my|the) (pc|computer|desktop|mouse|keyboard)|take over|do it for me|handle (it|this)|automat(e|ion|ically)|by yourself|on your own|for me)\b/i;
const CODEISH = /```|`[^`]+`|\b[A-Za-z]:\\|\\\\|\.(exe|msi|bat|cmd|ps1|sh|py|js|mjs|cjs|ts|tsx|json|ya?ml|md|pdf|docx?|xlsx?|csv|png|jpe?g|zip|rar|7z|apk|jar|dll|so|bin|iso)\b/;
const GREETING = /^(hi+|hii+|hello+|hey+|yo+|sup|thanks?( you)?|thank you( so much| a lot)?|ok(ay)?|cool|nice|great|good (morning|afternoon|evening|night)|gm|gn|how are you( doing)?|how('s| is) it going|what'?s up|who are you|what('s| is) your name|what can you do|help)\b[\s!.,?]*$/i;
const SIMPLE_Q = /^(what('s| is) (the )?(time|date|day|weather)|what time is it|what('s| is) \d+\s*[+\-*/x×]\s*\d+|calculate \d+|define \w+|meaning of \w+|what does \w+ mean|spell \w+)\b/i;

/** Heuristic: does this request need planning, tools or the strong model? */
export function isComplexTask(input) {
  const s = String(input || '').trim();
  if (!s) return false;
  if (GREETING.test(s)) return false;
  if (SIMPLE_Q.test(s) && s.split(/\s+/).length <= 12 && !SEQUENCE.test(s)) return false;
  if (CODEISH.test(s)) return true;
  if (/\n\s*(\d+[.)]|[-*])\s+/.test(s)) return true;            // the user wrote a list of steps
  const words = s.split(/\s+/).length;
  if (s.length >= 160 || words >= 26) return true;
  if (SEQUENCE.test(s)) return true;
  if (AGENTIC.test(s)) return true;
  if (ACTION.test(s)) return true;
  if (/\?/.test(s) && words >= 12) return true;                 // long question
  return false;
}

/** Tools that mean the turn became a multi-step job regardless of the first sentence. */
export function isHeavyTool(tool) {
  return /^(computer_|re_|shell$|adb$|fs_write$|fs_delete$|open_app$|close_process$|mcp_|skill_|web_fetch$)/.test(String(tool || ''));
}

/* ----------------------------- provider resolution --------------------------- */
export function reasoningProvider(settings, modelOverride) {
  const cfg = routerConfig(settings).reasoning;
  if (!cfg.baseUrl) return null;
  const base = cfg.baseUrl.replace(/\/$/, '');
  const provider = {
    id: cfg.providerId || 'reasoning',
    label: 'Reasoning model (' + (modelOverride || cfg.model) + ')',
    type: cfg.type || 'arcode',
    baseUrl: base.endsWith('/v1') ? base : base + '/v1',
    model: modelOverride || cfg.model,
    keyRef: cfg.keyRef || undefined,
  };
  if (!provider.keyRef && cfg.apiKey) {
    // Stored encrypted in the vault on first use, never sent back through the API.
    vault.set('router_reasoning', cfg.apiKey);
    provider.keyRef = 'router_reasoning';
  }
  return provider;
}

/** Every model the router will try, in order. */
export function reasoningModels(settings) {
  const cfg = routerConfig(settings);
  const list = [];
  if (cfg.vision && cfg.visionModel) list.push(cfg.visionModel);
  if (cfg.reasoning.model) list.push(cfg.reasoning.model);
  for (const m of cfg.reasoning.fallbackModels || []) if (!list.includes(m)) list.push(m);
  return [...new Set(list)];
}

/** Is the reasoning endpoint alive and connected? (Arcode Freebuff reports 422 "not connected".) */
export async function probeReasoning(settings, timeoutMs = 2500) {
  const cfg = routerConfig(settings);
  const provider = reasoningProvider(settings);
  if (!provider) return { ok: false, error: 'no reasoning provider configured' };
  const started = Date.now();
  try {
    const r = await fetch(`${provider.baseUrl}/models`, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let models = [];
    try { models = (JSON.parse(text).data || []).map(m => m.id); } catch { /* not json */ }
    if (!r.ok) return { ok: false, status: r.status, error: `HTTP ${r.status}`, ms: Date.now() - started };
    const want = reasoningModels(settings);
    const present = want.filter(m => models.includes(m));
    const base = { baseUrl: provider.baseUrl, models, wanted: want, present, missing: want.filter(m => !models.includes(m)) };
    if (!models.length) return { ok: false, reachable: false, ready: false, error: 'no models listed', ...base, ms: Date.now() - started };
    // Listing models is not enough: some bridges (Arcode Freebuff) answer /models while
    // chat returns 422 "not connected". Send one tiny completion to test the real path.
    const model = present[0] || cfg.reasoning.model;
    try {
      await chat({ provider: { ...provider, model }, messages: [{ role: 'user', content: 'ping' }], maxTokens: 4, temperature: 0, signal: AbortSignal.timeout(Math.max(1500, Math.min(timeoutMs, 6000))) });
      return { ok: true, reachable: true, ready: true, model, ...base, ms: Date.now() - started };
    } catch (e) {
      const msg = String(e.message || e).replace(/^HTTP \d+:\s*/, '').slice(0, 200);
      return { ok: false, reachable: true, ready: false, model, error: msg || 'chat completion failed', ...base, ms: Date.now() - started };
    }
  } catch (e) {
    return { ok: false, reachable: false, ready: false, error: e.message, ms: Date.now() - started };
  }
}

/* -------------------------------- reasoning --------------------------------- */
const state = { last: null, calls: 0 };

export function routerStatus(settings) {
  const cfg = routerConfig(settings || {});
  const hasKey = Boolean((cfg.reasoning.apiKey && cfg.reasoning.apiKey !== '********') || (cfg.reasoning.keyRef && vault.has(cfg.reasoning.keyRef)));
  return { enabled: cfg.enabled, mode: cfg.mode, reasoning: { ...cfg.reasoning, apiKey: cfg.reasoning.apiKey ? '********' : '', hasKey }, vision: cfg.vision, visionModel: cfg.visionModel, models: reasoningModels(settings || {}), last: state.last, calls: state.calls };
}

/**
 * Ask the strong model. Tries each configured model in order with its own deadline so a
 * dead/limited model fails over quickly. Returns { ok, text, model, providerId, attempts, ms }.
 */
export async function reason({ settings, system, messages, onToken, timeoutMs, maxTokens = 1500, signal, models: only } = {}) {
  const cfg = routerConfig(settings);
  const provider = reasoningProvider(settings);
  if (!provider) return { ok: false, error: 'no reasoning provider configured', attempts: [] };
  const deadline = Number(timeoutMs) || Number(cfg.reasoning.timeoutMs) || 12000;
  const wanted = Array.isArray(only) ? only.filter(Boolean) : [];
  const models = wanted.length ? wanted : reasoningModels(settings);
  const attempts = [];
  const started = Date.now();
  state.calls++;
  for (const model of models) {
    const t0 = Date.now();
    try {
      const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(deadline)]) : AbortSignal.timeout(deadline);
      const res = await chat({ provider: { ...provider, model }, system, messages, stream: true, maxTokens, signal: sig, onToken });
      const ms = Date.now() - t0;
      const text = String(res.text || '').trim();
      if (!text) throw new Error('empty response from reasoning model');
      attempts.push({ model, ok: true, ms });
      state.last = { at: Date.now(), ok: true, model, ms, text, attempts };
      return { ok: true, text, model, providerId: provider.id, attempts, ms: Date.now() - started };
    } catch (e) {
      attempts.push({ model, ok: false, ms: Date.now() - t0, error: e.message });
      if (signal && signal.aborted) break;
    }
  }
  state.last = { at: Date.now(), ok: false, ms: Date.now() - started, attempts, error: attempts[attempts.length - 1]?.error || 'all reasoning models failed' };
  return { ok: false, error: state.last.error, attempts, ms: Date.now() - started };
}
