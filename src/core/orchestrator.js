import { bus } from './events.js';
import { Settings, log } from '../config.js';
import { chat } from '../providers/index.js';
import { sessions, memories, agents, audit } from '../memory/store.js';
import { executeTool, toolsPrompt, toolRegistry, riskOf } from '../automation/tools.js';
import { modeOf, tierOf, safeViolation, tierViolation, routineTool, FORM_NAMES } from './safety.js';
import { routerConfig, isComplexTask, isHeavyTool, reason, reasoningModels } from './router.js';
import { shotPath } from '../computer/index.js';
import { detectFeature, runFeature, featuresPrompt } from '../features/index.js';
import { isMcpCallReadOnly } from '../features/kicad.js';
import fs from 'node:fs';
import path from 'node:path';

const TOOL_PROTOCOL = `
## Tools
You can act on this computer. To call a tool, output a fenced block exactly like this and nothing else in it:

\`\`\`tool
{"tool": "shell", "args": {"command": "Get-Date"}}
\`\`\`

Rules:
- One tool per block. You may use a tool, read its result, then continue.
- Never invent tool results. If a tool fails, say so and try another route.
- Prefer fs_read/fs_list over shell for inspection. Use shell for builds, git, npm, PowerShell.
- You can see and drive the real desktop: computer_info, computer_windows, computer_screen (screenshot; annotate=true labels UI elements), computer_ui (accessibility tree with element centres), computer_focus, computer_act (move/click/drag/scroll/type/key/paste), computer_sequence (several steps, returns before/after screenshots).
- For any desktop task: screenshot first, act on element centres from computer_ui or the annotated screenshot, then screenshot again to verify. Coordinates are physical screen pixels. Never click blind.
- computer_act / computer_sequence / computer_focus are shown to the user for approval in Computer Safe and refused in Lockdown; No Restriction and Sharingan run them directly.
- Keep tool arguments small and exact. After a tool result, continue until the job is done, then answer briefly.

Available tools:
`;

function compactSystem({ settings, agent }) {
  const mode = modeOf(settings), tier = tierOf(settings), form = FORM_NAMES[mode][tier];
  const guard = mode === 'safe'
    ? `Mode: COMPUTER SAFE / ${form}.${tier === 'awakened' ? ' Dangerous tools (shell, fs_write, fs_delete, open_app, adb, computer_act, computer_sequence, computer_focus) are blocked - only read-only tools work.' : ' Dangerous tools need approval; catastrophic shell commands are blocked.'}`
    : `Mode: ${mode.toUpperCase()} / ${form}. Every tool runs without asking.`;
  return [
    `You are J.A.R.V.I.S., the operating assistant on this Windows PC. User: ${settings.userName || 'Sir'}. ${guard}`,
    'Be brief and direct. Use a tool when the user wants something done; never invent results.',
    TOOL_PROTOCOL + toolsPrompt() + '\n' + featuresPrompt(),
  ].join('\n');
}

function buildSystem({ agent, memories: mem, settings, extra }) {
  const mode = modeOf(settings), tier = tierOf(settings), form = FORM_NAMES[mode][tier];
  const modeLine = mode === 'unrestricted'
    ? `Assistant mode: NO RESTRICTION · ${form} form. Every tool, including shell, file writes and deletes, runs without asking.${tier === 'awakened' ? ' Awakened form: act decisively and finish the whole job in one pass.' : ' Act freely.'}`
    : mode === 'sharingan'
      ? `Assistant mode: SHARINGAN · ${form} form (Kakashi's Mangekyō${tier === 'awakened' ? ', Eternal Mangekyō — Madara Uchiha\'s' : ''}) — reverse-engineering focus. Every tool runs without asking. For any binary, APK/JAR/ZIP, firmware, script or program analysis: first re_analyze the target, then re_strings to harvest indicators, then re_disasm to disassemble/decompile; use shell for unpacking (7z, unzip), hashing or further tooling. Report format, behaviour, imports/exports, indicators and risks.${tier === 'awakened' ? ' Eternal form: go deeper — cover every section, import, indicator and risk, and cross-check with a second tool where possible.' : ''}`
      : tier === 'awakened'
        ? 'Assistant mode: COMPUTER SAFE · Lockdown form. Every dangerous tool (shell, fs_write, fs_delete, open_app, adb, computer_act, computer_sequence, computer_focus) is refused outright; only read-only tools work. Do not attempt dangerous tools; explain what is blocked and give the user the exact commands to run themselves.'
        : 'Assistant mode: COMPUTER SAFE · Guard form. Dangerous tools need the user\'s approval and catastrophic system commands are refused. Suggest safe steps.';
  return [
    agent?.system || 'You are J.A.R.V.I.S., a precise and capable AI operating assistant.',
    `You run inside JARVIS on ${process.platform}. The user is ${settings.userName || 'Sir'}. Today is ${new Date().toDateString()}.`,
    modeLine,
    'Be direct. Lead with the answer. Use markdown sparingly. Do not describe tools you are about to use; use them.',
    TOOL_PROTOCOL + toolsPrompt(),
    featuresPrompt(),
    mem.length ? `## Long-term memory that may be relevant\n${mem.map(m => `- (${m.kind}) ${m.text}`).join('\n')}` : '',
    extra || '',
  ].filter(Boolean).join('\n\n');
}

const FENCE = /```(?:tool|tool_call|json)?\s*(\{[\s\S]*?\})\s*```/i;
const BARE = /(?:^|\n)\s*(\{"tool"\s*:\s*"[^"]+"[\s\S]*?\})\s*(?:\n|$)/;

export function parseToolCall(text) {
  for (const re of [FENCE, BARE]) {
    const m = re.exec(text || '');
    if (!m) continue;
    try {
      const obj = JSON.parse(m[1]);
      if (obj && obj.tool) return { call: { tool: String(obj.tool), args: obj.args || obj.arguments || {} }, raw: m[0] };
    } catch { /* keep looking */ }
  }
  return null;
}

function chooseProvider(settings, agent) {
  const providers = settings.providers || [];
  if (!providers.length) return null;
  const wanted = agent?.provider ? providers.find(p => p.id === agent.provider) : null;
  const active = settings.activeProvider ? providers.find(p => p.id === settings.activeProvider) : null;
  const chosen = wanted || active || providers.find(p => p.type === 'ollama') || providers[0];
  return { ...chosen, model: agent?.model || chosen.model || settings.activeModel };
}

function dataUrlForShot(url) {
  try {
    const name = decodeURIComponent(String(url).split('/').pop());
    const file = shotPath(name);
    if (!file) return null;
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    const st = fs.statSync(file);
    if (st.size > 8 * 1024 * 1024) return null;
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  } catch { return null; }
}

/** Attach the latest screenshot to the last user message for vision-capable models. */
function withScreenshot(messages, url, enabled) {
  if (!enabled || !url) return messages;
  const data = dataUrlForShot(url);
  if (!data) return messages;
  const out = messages.map(m => ({ ...m }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role !== 'user') continue;
    const text = typeof out[i].content === 'string' ? out[i].content : JSON.stringify(out[i].content);
    out[i] = { role: 'user', content: [{ type: 'text', text: `${text}\n\nLatest screenshot of the screen (physical pixels):` }, { type: 'image_url', image_url: { url: data } }] };
    break;
  }
  return out;
}

function resultForModel(out) {
  let s;
  try { s = JSON.stringify(out); } catch { s = String(out); }
  return s.length > 5200 ? s.slice(0, 5200) + '…(truncated)' : s;
}

function briefResult(tool, out) {
  if (!out || typeof out !== 'object') return String(out ?? '').slice(0, 140);
  if (out.error) return String(out.error).slice(0, 160);
  if (out.blocked || out.denied) return String(out.reason || 'blocked').slice(0, 160);
  if (tool === 'shell') return `${out.ok ? 'exit 0' : 'exit ' + out.code} · ${String(out.stdout || out.stderr || '').trim().slice(0, 80)}`;
  if (tool === 'computer_screen') return out.ok ? `captured ${out.width}x${out.height}${out.ocr ? ` · OCR ${out.ocrLines || 0} lines` : ''}${out.annotate?.count ? ` · ${out.annotate.count} labelled controls` : ''}` : String(out.error || 'capture failed');
  if (tool === 'computer_act') return out.ok ? `${out.action} ok · cursor ${out.cursor?.x},${out.cursor?.y}` : String(out.error || 'failed');
  if (tool === 'computer_sequence') return out.ok ? `${out.steps?.length || 0} steps ok` : String(out.steps?.find(s => !s.ok)?.error || out.error || 'failed');
  if (tool === 'computer_ui') return out.ok ? `${out.count} controls in "${out.window || 'window'}"` : String(out.error || 'failed');
  if (tool === 'computer_focus') return out.ok ? `focused "${out.title}"` : String(out.error || 'failed');
  if (tool === 'computer_info') return `${out.screen?.width}x${out.screen?.height} · cursor ${out.cursor?.x},${out.cursor?.y}`;
  if (tool === 'computer_windows') return `${(out.windows || []).length} windows`;
  if (tool === 'computer_ocr') return `OCR ${out.lines || 0} lines`;
  return String(out.ok === false ? (out.error || 'failed') : 'ok').slice(0, 120);
}

/**
 * Runs one user turn: memory recall -> router (complex tasks go to the reasoning model,
 * simple ones stay on the fast local model) -> tool loop -> memory write.
 * Emits SSE-friendly events on the bus and returns the final text.
 */
/** Small local/role-play models sometimes keep writing a fake transcript after their answer
 * ("4\n\nUser: ...\nAssistant: ..."). Keep only the real reply, and never cut inside a code fence. */
export function sanitizeModelText(text) {
  let s = String(text || '').replace(/\r/g, '');
  const m = s.match(/\n{2,}\s*(?:User|Human)\s*:/i) || s.match(/\n\s*(?:User|Human)\s*:[^\n]*\n\s*(?:Assistant|Jarvis|J\.A\.R\.V\.I\.S)\s*:/i);
  if (m && m.index > 0) {
    const fences = (s.slice(0, m.index).match(/```/g) || []).length;
    if (fences % 2 === 0) s = s.slice(0, m.index);
  }
  return s.trim();
}

export async function runTurn({ sessionId, input, agentId = 'main', onEvent = () => {}, skipFeatures = false, voice = false, persist = true }) {
  const settings = Settings.load();
  const agent = agents.get(agentId) || agents.get('main');
  // Single RAM chat: a user turn always continues the one live session (or starts it).
  // Background jobs pass persist:false so they never create a second chat or pollute it.
  const keep = persist !== false;
  let session = null;
  if (keep) {
    session = (sessionId && sessions.get(sessionId)) || sessions.list(1)[0];
    if (!session) session = sessions.create(input.slice(0, 60), agentId);
    sessions.addMessage(session.id, 'user', input);
    sessions.maybeTitle(session.id, input);
  }
  audit.log('chat', { session: session ? session.id : 'task', chars: input.length, agent: agent.id });

  const mem = memories.search(input, 6);
  // Features (web/app control, KiCad MCP PCB flow, skills.sh, automation, Skydive)
  // are invoked straight from a plain request, before any model is chosen.
  if (!skipFeatures) {
    const feature = detectFeature(input, settings);
    if (feature) {
      onEvent({ type: 'status', phase: 'feature', text: `Feature: ${String(feature.kind).replace(/_/g, ' ')}` });
      let fr;
      try { fr = await runFeature(feature, { settings, onEvent }); }
      catch (e) { fr = { handled: true, reply: `The ${String(feature.kind).replace(/_/g, ' ')} feature failed: ${e.message}` }; }
      if (fr && fr.handled) {
        const text = String(fr.reply || '').trim() || 'Done.';
        if (keep) {
          sessions.addMessage(session.id, 'assistant', text);
          bus.emit('chat.done', { session: session.id, ms: 0 });
          autoCloudBackup();
        }
        return {
          sessionId: keep ? session.id : null, text, model: 'feature:' + feature.kind, route: 'feature', feature: feature.kind,
          trace: [{ tool: 'feature:' + feature.kind, ok: true }], plan: { steps: [], screenshots: [] },
        };
      }
    }
  }
  const history = keep ? sessions.messages(session.id).slice(-24).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })) : [];
  const messages = [...history];
  const maxSteps = Math.max(1, settings.autonomy?.maxToolSteps ?? 8);
  let local = chooseProvider(settings, agent);
  const rcfg = routerConfig(settings);
  const firstReason = rcfg.enabled && rcfg.mode !== 'manual' && (rcfg.mode === 'always' ? true : isComplexTask(input));
  // A voice turn should get a quick, clean answer. When the active provider is a local
  // gateway on loopback (e.g. the Arcode/KoboldCpp bridge) and Ollama is configured too,
  // answer the spoken turn with Ollama instead of waiting on a slow role-play model.
  if (voice && local && local.type !== 'ollama' && /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(local.baseUrl || '')) {
    const ob = (settings.providers || []).find(p => p.type === 'ollama');
    if (ob) {
      onEvent({ type: 'route', route: 'voice-local', from: local.id, to: ob.id, model: ob.model || 'qwen2.5:1.5b' });
      local = { ...ob, model: ob.model || 'qwen2.5:1.5b' };
    }
  }
  const cloud = local && !['ollama', 'llamacpp'].includes(local.type);
  const heavySteps = Math.max(maxSteps, 12);
  let routerDead = false;
  let heavyTurn = false;
  let lastShot = null;
  let finalText = '';
  let usedReasoning = false;
  let usedModel = local?.model || null;
  let route = 'local';
  const trace = [];
  const plan = { steps: [], screenshots: [] };
  const fullSystem = () => buildSystem({ agent, memories: mem, settings });

  const noteShot = (out) => {
    const candidates = [];
    if (out && typeof out === 'object') {
      if (typeof out.url === 'string') candidates.push(out.url);
      if (typeof out.after === 'string') candidates.push(out.after);
    }
    for (const u of candidates) {
      if (!/^\/api\/computer\/shot\//.test(u)) continue;
      lastShot = u;
      if (!plan.screenshots.includes(u)) plan.screenshots.push(u);
    }
  };

  let lastVisible = '';
  let lastBlockedReason = '';
  let reasoningTriedAndFailed = false;
  let exhausted = true;
  for (let step = 0; step < heavySteps; step++) {
    const isFirst = step === 0;
    const wantReason = rcfg.enabled && !routerDead && (isFirst ? firstReason : (heavyTurn || rcfg.mode === 'always'));
    let text = '';
    let viaReasoning = false;

    if (wantReason) {
      const vision = rcfg.vision && Boolean(lastShot);
      const firstModel = reasoningModels(settings)[0];
      onEvent({ type: 'status', phase: 'reasoning', text: `Reasoning with ${firstModel}…` });
      const t0 = Date.now();
      const r = await reason({
        settings, system: fullSystem(), messages: withScreenshot(messages, lastShot, vision),
        onToken: (t) => onEvent({ type: 'token', text: t }),
        maxTokens: 1800,
        models: vision ? [rcfg.visionModel || rcfg.reasoning.model] : undefined,
      });
      if (r.ok) {
        text = String(r.text || '').trim();
        viaReasoning = true; usedReasoning = true; usedModel = r.model; route = 'reasoning';
        const note = r.attempts.length > 1 ? ` (${r.attempts.filter(a => !a.ok).length} model(s) skipped)` : '';
        onEvent({ type: 'route', route: 'reasoning', model: r.model, provider: r.providerId, ms: r.ms, attempts: r.attempts.length });
        onEvent({ type: 'status', phase: 'reasoning', text: `Planned by ${r.model} · ${r.ms} ms${note}`, done: true });
        trace.push({ kind: 'reasoning', model: r.model, ms: r.ms, attempts: r.attempts });
      } else {
        routerDead = true;
        reasoningTriedAndFailed = true;
        onEvent({ type: 'route', route: 'local-fallback', error: r.error, attempts: r.attempts, ms: Date.now() - t0 });
        onEvent({ type: 'status', phase: 'reasoning', text: `Reasoning model unavailable (${String(r.error || 'offline').slice(0, 70)}) — using ${local?.model || 'local model'}`, done: true });
        trace.push({ kind: 'reasoning-failed', attempts: r.attempts });
      }
    }

    if (!viaReasoning) {
      if (!local) throw new Error('No AI provider configured. Add one in Providers (a key, or a local Ollama server).');
      let streamed = '';
      let result = null;
      const sys = cloud ? fullSystem() : compactSystem({ settings, agent });
      const localMessages = (visionWanted(rcfg, lastShot) && /vision|llava|moondream|gemma3|minicpm|qwen2\.5vl|qwen3-vl/i.test(local.model || ''))
        ? withScreenshot(messages, lastShot, true) : messages;
      try {
        result = await chat({ provider: local, system: sys, messages: localMessages, stream: true, maxTokens: cloud ? 3000 : 1400, onToken: (t) => { streamed += t; onEvent({ type: 'token', text: t }); } });
      } catch (e) {
        // The active provider did not answer (its local server is stopped, key refused, ...):
        // try the other configured providers, local Ollama first, so a turn still gets a reply.
        const fallback = (settings.providers || [])
          .filter(p => p.id !== local.id)
          .sort((a, b) => (a.type === 'ollama' ? 0 : 1) - (b.type === 'ollama' ? 0 : 1));
        let recovered = false, lastErr = e;
        for (const fb of fallback) {
          try {
            streamed = '';
            result = await chat({ provider: fb, system: sys, messages: localMessages, stream: true, maxTokens: 1400, onToken: (t) => { streamed += t; onEvent({ type: 'token', text: t }); } });
            recovered = true;
            usedModel = result.model || fb.model;
            onEvent({ type: 'route', route: 'provider-fallback', from: local.id, to: fb.id, model: usedModel, error: e.message });
            bus.emit('provider.fallback', { from: local.id, to: fb.id });
            break;
          } catch (fe) { lastErr = fe; }
        }
        if (!recovered) {
          audit.log('chat.error', { error: lastErr.message });
          throw lastErr;
        }
      }
      text = String(result.text || streamed || '').trim();
      if (!isFirst) onEvent({ type: 'route', route: 'local', model: result.model || local.model, ms: 0 });
    }

    const parsed = parseToolCall(text);
    if (!parsed) { finalText = text || lastVisible; exhausted = false; break; }

    const visible = text.replace(parsed.raw, '').trim();
    if (visible) { finalText = visible; lastVisible = visible; onEvent({ type: 'segment', text: visible }); }

    const { tool, args } = parsed.call;
    const def = toolRegistry.get(tool);
    const laptop = Boolean(local && !cloud && !/vision|llava|moondream|gemma3|minicpm|qwen2\.5vl|qwen3-vl/i.test(local.model || ''));
    onEvent({ type: 'tool.start', tool, args, risk: riskOf(tool, args || {}) });
    bus.emit('tool.start', { tool, args });
    const mode = modeOf(settings), tier = tierOf(settings);
    let out;
    const dangerous = Boolean(def?.dangerous);
    // Computer Safe: catastrophic commands are refused in both forms; the Lockdown form
    // (awakened) additionally refuses every dangerous tool outright before any approval prompt.
    const blocked = mode === 'safe' ? (safeViolation(tool, args) || tierViolation({ mode, tier }, dangerous, tool)) : null;
    const started = Date.now();
    if (blocked) {
      log('safe', 'blocked', tool, blocked);
      lastBlockedReason = blocked;
      out = { denied: true, blocked: true, reason: blocked };
    } else if (!def) {
      out = { error: `unknown tool: ${tool}. Available: ${[...toolRegistry.keys()].join(', ')}` };
    } else {
      out = await executeTool(tool, args, {
        approve: async ({ tool: name, args: a }) => {
          if (mode !== 'safe') return true; // No Restriction and Sharingan run dangerous tools directly
          if (tier === 'awakened') return false; // Lockdown blocks dangerous tools
          if (routineTool(name, a)) return true; // Guard: opening a page/app is routine, no prompt
          if (name === 'mcp_call' && isMcpCallReadOnly(a?.server, a?.tool)) return true; // read-only MCP query
          // Computer Safe · Guard: ask the user, in the chat card, with a one-line risk summary.
          const { requestApproval } = await import('./approvals.js');
          return requestApproval({ tool: name, args: a, reason: riskOf(name, a) });
        },
      });
    }
    const ms = Date.now() - started;
    noteShot(out);
    const ok = Boolean(out && !out.error && !out.blocked && !out.denied && out.ok !== false);
    trace.push({ tool, args, ok, ms, blocked: blocked || undefined });
    plan.steps.push({ tool, ok, ms, summary: briefResult(tool, out) });
    onEvent({ type: 'tool.result', tool, ok, ms, summary: briefResult(tool, out), url: (out && (out.url || out.after)) || null, blocked: Boolean(blocked) });
    bus.emit('tool.done', { tool, ms });

    messages.push({ role: 'assistant', content: text });
    const guardNote = ok || blocked || out?.denied ? '' : ` The tool failed - read the error and fix the cause.`;
    const blockNote = blocked ? ' The action was BLOCKED and did NOT happen: say so plainly and do not claim it was done.' : '';
    const uiNote = laptop ? ' Computer tools (computer_*) are not available on this model; use shell/PowerShell or browser tools instead.' : '';
    messages.push({ role: 'user', content: `Result of ${tool}:\n${resultForModel(out)}\n\nContinue the task. If it is finished, give the final answer to the user without another tool call.${guardNote}${blockNote}${uiNote}` });
    if (isHeavyTool(tool)) heavyTurn = true;
    if (laptop) heavyTurn = false; // the tiny local model must never lead a computer session; the reasoning model does
    finalText = visible || finalText;
  }

  if (!finalText) finalText = lastVisible || (plan.steps.length ? 'Done — the steps above completed.' : 'Done.');
  if (plan.steps.length && lastVisible && !finalText.includes(lastVisible)) finalText = lastVisible;
  if (exhausted && plan.steps.length && routerDead === false) {
    finalText = (lastVisible ? lastVisible + '\n\n' : '') + 'Reached the tool-step limit before finishing. Narrow the task and I will continue.';
  }
  // A turn whose every tool call was refused must never end with a model-claimed success
  // ("Done — the steps above completed." or echoed text): report the refusal and how to lift it.
  {
    const blockedSteps = trace.filter(t => t.blocked);
    const okSteps = trace.filter(t => t.ok);
    if (blockedSteps.length && !okSteps.length && lastBlockedReason) {
      finalText = /^Computer Safe Lockdown blocked/i.test(lastBlockedReason)
        ? `${lastBlockedReason}. Switch Computer Safe to the Guard form, or turn on No Restriction, to allow it.`
        : lastBlockedReason;
    }
  }
  // When the strong reasoning model was attempted and unreachable, the reply came from the small
  // local fallback (which can invent actions or echo earlier turns). Say so in the reply itself,
  // so chat and voice users both hear it instead of trusting a fabricated answer.
  if (reasoningTriedAndFailed && !usedReasoning && finalText) {
    const fb = local?.model || 'local fallback';
    finalText = `${finalText}\n\nNote: the strong reasoning model is offline, so this reply came from the local fallback (${fb}) and any action it claims may not have run.`;
  }
  finalText = sanitizeModelText(finalText);
  if (keep) {
    sessions.addMessage(session.id, 'assistant', finalText);
    autoCloudBackup();
  }
  const first = finalText.slice(0, 90);
  if (/remember|note that|my name is|i prefer|always |never /i.test(input) && first) {
    memories.add({ text: `${input.slice(0, 300)} -> ${first}`, kind: 'conversation', importance: 0.6 });
  }
  bus.emit('chat.done', { session: keep ? session.id : 'task', ms: 0 });
  // v1.9.5: tell callers when the reply came from the small fallback (so Skydive and other
  // features can say "the reasoning model is offline" instead of passing gibberish off as work).
  const fallback = reasoningTriedAndFailed && !usedReasoning;
  return { sessionId: keep ? session.id : null, text: finalText, trace, model: usedModel, route, plan, fallback };
}

/* Snapshot the single RAM chat to the Storage -> Cloud Sync target after each reply
   when storage.chatBackup is on. Fire-and-forget: never blocks or fails the reply. */
function autoCloudBackup() {
  try {
    if (Settings.load().storage?.chatBackup === false) return;
    import('../cloud/sync.js').then(m => m.backupChatNow()).catch(() => { });
  } catch { }
}

function visionWanted(rcfg, shot) { return Boolean(rcfg.vision && shot); }
