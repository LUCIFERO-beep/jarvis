import { vault } from '../security/vault.js';

/**
 * Universal provider layer.
 * Every provider is described by a small adapter: endpoint, auth style,
 * request shape, response shape. Adding one is data, not core code.
 */

export const PROVIDER_TYPES = {
  openai: {
    label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyName: 'openai', style: 'openai',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
    hint: 'Create an API key at https://platform.openai.com/api-keys and paste it above. Leave Base URL and Default model blank to use the preset.',
  },
  anthropic: {
    label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', keyName: 'anthropic', style: 'anthropic',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-5-haiku-latest'],
    hint: 'Create an API key at https://console.anthropic.com/settings/keys and paste it above.',
  },
  aistudio: {
    label: 'Google AI Studio (Gemini)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyName: 'aistudio', style: 'openai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash', 'gemini-2.0-flash-lite'],
    hint: "Get a free API key at https://aistudio.google.com/apikey, paste it above and press Add Provider. Uses Google AI Studio's OpenAI-compatible Gemini endpoint, so the key works straight away. Leave Base URL and Default model blank.",
  },
  gemini: {
    label: 'Google Gemini (native API)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', keyName: 'gemini', style: 'gemini',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    hint: 'Native Gemini API style. Most people want Google AI Studio (Gemini) above. Key from https://aistudio.google.com/apikey.',
  },
  openrouter: {
    label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyName: 'openrouter', style: 'openai',
    models: ['openrouter/auto', 'anthropic/claude-sonnet-4.5', 'google/gemini-2.5-flash', 'meta-llama/llama-3.3-70b-instruct:free'],
    hint: 'Create a key at https://openrouter.ai/keys and paste it above - gives access to many models through one key.',
  },
  groq: {
    label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', keyName: 'groq', style: 'openai',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'],
    hint: 'Create a free API key at https://console.groq.com/keys and paste it above.',
  },
  ollama: {
    label: 'Ollama (local)', baseUrl: 'http://127.0.0.1:11434', keyName: null, style: 'ollama',
    models: ['llama3.1', 'qwen2.5', 'mistral', 'gemma3'],
    hint: 'No API key needed. Install Ollama from https://ollama.com, run "ollama pull qwen2.5:1.5b", then press Detect Local Servers (or just Add Provider).',
  },
  llamacpp: {
    label: 'llama.cpp server', baseUrl: 'http://127.0.0.1:8080/v1', keyName: null, style: 'openai',
    models: ['local-model'],
    hint: 'Local server, no key. Start llama-server from https://github.com/ggml-org/llama.cpp (default port 8080), then Add Provider and Test. Set the model name to the one llama-server prints on startup if it is not local-model.',
  },
  opencode: {
    label: 'OpenCode', baseUrl: 'http://127.0.0.1:4096/v1', keyName: 'opencode', style: 'openai',
    models: ['opencode/big-pickle'],
    hint: 'Local OpenCode server at http://127.0.0.1:4096/v1. Start it with "opencode serve" (see https://opencode.ai/docs/server/) and paste a key only if you configured one.',
  },
  arcode: {
    // Arcode desktop app's local OpenAI-compatible gateway (the AI Horde relay it uses at
    // 127.0.0.1:8768; its Kaggle gateways are 8765 batch / 8766 live and take the same shape).
    label: 'Arcode (local gateway)', baseUrl: 'http://127.0.0.1:8768/v1', keyName: 'arcode', style: 'openai',
    hint: 'Optional: only if you run the Arcode desktop app on this PC. Its local gateway listens on 127.0.0.1:8768/v1 and usually needs no key - Add Provider and Test. Replies come from whatever model Arcode is hosting, so expect slower answers; for fast local chat use Ollama instead.',
    models: [
      'koboldcpp/L3-8B-Stheno-v3.2',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
      'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
      'koboldcpp/mini-magnum-12b-v1.1',
      'koboldcpp/Llama-3-Lumimaid-8B-v0.1',
      'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_XS',
      'koboldcpp/Qwen3.5-35B-A3B-heretic-v2',
      'aphrodite/TheDrummer/Skyfall-31B-v4.2',
    ],
  },
  custom: {
    label: 'Custom (OpenAI-compatible)', baseUrl: '', keyName: 'custom', style: 'openai', models: [],
    hint: 'Any endpoint that speaks /chat/completions (LM Studio, vLLM, llama.cpp, KoboldCpp, a proxy...). Enter its Base URL (ending in /v1), key if it needs one, and model id.',
  },
};

export function providerKey(provider) {
  if (!provider) return null;
  return provider.keyRef || (provider.type ? `prov_${provider.type}` : null);
}

function authHeaders(provider) {
  const key = provider.keyRef ? vault.get(provider.keyRef) : null;
  if (provider.style === 'anthropic') {
    return { 'x-api-key': key || '', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
  }
  if (provider.style === 'gemini') return { 'content-type': 'application/json' };
  const h = { 'content-type': 'application/json' };
  if (key) h.authorization = `Bearer ${key}`;
  if (provider.type === 'openrouter') {
    h['HTTP-Referer'] = 'http://localhost:7700';
    h['X-Title'] = 'J.A.R.V.I.S';
  }
  return h;
}

function withKey(url, provider) {
  if (provider.style !== 'gemini') return url;
  const key = provider.keyRef ? vault.get(provider.keyRef) : null;
  return key ? url + (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(key) : url;
}

function normalise(provider) {
  const def = PROVIDER_TYPES[provider.type] || PROVIDER_TYPES.custom;
  return {
    ...provider,
    baseUrl: (provider.baseUrl || def.baseUrl || '').replace(/\/$/, ''),
    style: def.style,
    model: provider.model || (provider.models && provider.models[0]) || def.models[0],
  };
}

/** Discover models for a configured provider. */
export async function discoverModels(provider) {
  const p = normalise(provider);
  try {
    if (p.style === 'ollama') {
      const r = await fetch(`${p.baseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error(`Ollama HTTP ${r.status}`);
      const j = await r.json();
      return (j.models || []).map(m => m.name);
    }
    if (p.style === 'gemini') {
      const r = await fetch(withKey(`${p.baseUrl}/models`, p), { headers: authHeaders(p), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`Gemini HTTP ${r.status}`);
      const j = await r.json();
      return (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
    }
    if (p.style === 'anthropic') return PROVIDER_TYPES.anthropic.models;
    const r = await fetch(`${p.baseUrl}/models`, { headers: authHeaders(p), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const list = (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
    return list.length ? list : (PROVIDER_TYPES[p.type]?.models || []);
  } catch (e) {
    return { error: e.message };
  }
}

export async function testProvider(provider) {
  const started = Date.now();
  const res = await chat({ provider, messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxTokens: 24 });
  return { ok: true, latencyMs: Date.now() - started, sample: (res.text || '').trim().slice(0, 80), model: res.model };
}

/**
 * One chat call across every provider style.
 * @returns {Promise<{text:string, model:string, usage?:object}>}
 */
export async function chat(args) {
  const p = normalise(args.provider);
  try {
    return await chatRaw(args);
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    // Network-level failure (server not running, connection refused, DNS): say which provider is
    // unreachable and where, so the HUD and voice mode can explain it instead of "fetch failed".
    if (e instanceof TypeError || /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|socket hang up/i.test(msg)) {
      throw new Error(`Cannot reach ${p.label || p.type || 'AI provider'} at ${p.baseUrl} — is the server running?`);
    }
    throw e;
  }
}

async function chatRaw({ provider, messages, system, stream = false, onToken = null, maxTokens = 2048, temperature = 0.6, signal }) {
  const p = normalise(provider);
  const model = p.model;
  if (!p.baseUrl) throw new Error('provider has no base URL');
  const timeout = AbortSignal.timeout(180000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;

  if (p.style === 'ollama') {
    const body = {
      model,
      stream: Boolean(stream),
      keep_alive: '30m',
      messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
      options: { temperature, num_predict: maxTokens },
    };
    const r = await fetch(`${p.baseUrl}/api/chat`, { method: 'POST', headers: authHeaders(p), body: JSON.stringify(body), signal: sig });
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 300)}`);
    if (!stream) {
      const j = await r.json();
      return { text: j.message?.content || '', model, usage: { input: j.prompt_eval_count, output: j.eval_count } };
    }
    return readNdjson(r, j => j.message?.content || '', onToken, model);
  }

  if (p.style === 'anthropic') {
    const sys = system || messages.find(m => m.role === 'system')?.content;
    const msgs = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content) }));
    const body = { model, max_tokens: maxTokens, temperature, messages: msgs, ...(sys ? { system: sys } : {}), stream: Boolean(stream) };
    const r = await fetch(`${p.baseUrl}/messages`, { method: 'POST', headers: authHeaders(p), body: JSON.stringify(body), signal: sig });
    if (!r.ok) throw new Error(`Anthropic ${r.status}: ${(await r.text()).slice(0, 300)}`);
    if (!stream) {
      const j = await r.json();
      return { text: (j.content || []).map(c => c.text || '').join(''), model, usage: j.usage };
    }
    return readSse(r, (evt) => {
      if (evt.type === 'content_block_delta' && evt.delta?.text) return evt.delta.text;
      return '';
    }, onToken, model);
  }

  if (p.style === 'gemini') {
    const sys = system || messages.find(m => m.role === 'system')?.content;
    const contents = messages.filter(m => m.role !== 'system').map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content) }],
    }));
    const body = { contents, generationConfig: { temperature, maxOutputTokens: maxTokens }, ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}) };
    const base = `${p.baseUrl}/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
    const r = await fetch(withKey(base, p), { method: 'POST', headers: authHeaders(p), body: JSON.stringify(body), signal: sig });
    if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const pull = (j) => (j.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('');
    if (!stream) {
      const j = await r.json();
      return { text: pull(j), model, usage: j.usageMetadata };
    }
    return readSse(r, j => pull(j), onToken, model);
  }

  // OpenAI-compatible (openai, openrouter, groq, ollama-openai, custom, opencode)
  const body = {
    model,
    messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
    temperature,
    max_tokens: maxTokens,
    stream: Boolean(stream),
  };
  const r = await fetch(`${p.baseUrl}/chat/completions`, { method: 'POST', headers: authHeaders(p), body: JSON.stringify(body), signal: sig });
  if (!r.ok) throw new Error(`${p.type || 'provider'} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  if (!stream) {
    const j = await r.json();
    return { text: j.choices?.[0]?.message?.content || '', model: j.model || model, usage: j.usage };
  }
  return readSse(r, (j) => j.choices?.[0]?.delta?.content || '', onToken, model);
}

async function readSse(response, extract, onToken, model) {
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let j;
      try { j = JSON.parse(payload); } catch { continue; }
      // Some bridges (Arcode Freebuff) answer HTTP 200 and then report failure as an SSE
      // event {"error":{...}}. Surface it instead of returning an empty "successful" reply.
      if (j && j.error) throw new Error(`${model || 'provider'} stream error: ${j.error.message || (typeof j.error === 'string' ? j.error : JSON.stringify(j.error))}`.slice(0, 300));
      const piece = extract(j);
      if (piece) { full += piece; if (onToken) onToken(piece); }
    }
  }
  return { text: full, model };
}

async function readNdjson(response, extract, onToken, model) {
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      if (j && j.error) throw new Error(`${model || 'provider'} stream error: ${j.error.message || (typeof j.error === 'string' ? j.error : JSON.stringify(j.error))}`.slice(0, 300));
      const piece = extract(j);
      if (piece) { full += piece; if (onToken) onToken(piece); }
    }
  }
  return { text: full, model };
}

export async function detectLocal() {
  const found = [];
  for (const [type, base] of [['ollama', 'http://127.0.0.1:11434'], ['llamacpp', 'http://127.0.0.1:8080'], ['opencode', 'http://127.0.0.1:4096']]) {
    try {
      const r = await fetch(base + (type === 'ollama' ? '/api/tags' : '/v1/models'), { signal: AbortSignal.timeout(1200) });
      if (r.ok) found.push({ type, baseUrl: base });
    } catch { /* not running */ }
  }
  return found;
}
