import { spawn } from 'node:child_process';
import { mcpServers } from '../memory/store.js';
import { bus } from '../core/events.js';
import { log } from '../config.js';

/**
 * Minimal, transport-agnostic MCP client.
 * stdio: spawn + newline-delimited JSON-RPC 2.0.
 * http: POST JSON-RPC to a streamable-HTTP endpoint.
 */
class StdioClient {
  constructor(server) {
    this.server = server;
    this.seq = 1;
    this.pending = new Map();
    this.tools = [];
    this.resources = [];
    this.buf = '';
  }
  async connect() {
    const env = { ...process.env, ...(this.server.env || {}) };
    this.proc = spawn(this.server.command, this.server.args || [], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: process.platform === 'win32' });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this.onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (d) => log('mcp:' + this.server.name, d.trim().slice(0, 300)));
    this.proc.on('exit', (code) => {
      this.alive = false;
      mcpServers.status(this.server.id, 'stopped', `exit ${code}`);
      bus.emit('mcp.stopped', { id: this.server.id, code });
    });
    this.alive = true;
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {}, resources: {}, prompts: {} },
      clientInfo: { name: 'jarvis', version: '1.0.0' },
    });
    this.notify('notifications/initialized', {});
    await this.refresh();
    mcpServers.status(this.server.id, 'connected');
    return this;
  }
  onData(chunk) {
    this.buf += chunk;
    const lines = this.buf.split('\n');
    this.buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message || 'MCP error')) : resolve(msg.result);
      }
    }
  }
  request(method, params = {}, timeout = 30000) {
    const id = this.seq++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP timeout: ${method}`)); }, timeout);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(payload);
    });
  }
  notify(method, params = {}) {
    try { this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); } catch {}
  }
  async refresh() {
    try { this.tools = (await this.request('tools/list')).tools || []; } catch { this.tools = []; }
    try { this.resources = (await this.request('resources/list')).resources || []; } catch { this.resources = []; }
  }
  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args || {} }, 120000);
  }
  close() { try { this.proc.kill(); } catch {} this.alive = false; }
}

class HttpClient {
  constructor(server) {
    this.server = server;
    this.seq = 1;
    this.tools = [];
    this.resources = [];
    this.alive = false;
  }
  async rpc(method, params = {}) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (this.server.env?.Authorization) headers.authorization = this.server.env.Authorization;
    const r = await fetch(this.server.url, {
      method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: this.seq++, method, params }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw new Error(`MCP HTTP ${r.status}`);
    const text = await r.text();
    const line = text.split('\n').find(l => l.startsWith('data:'));
    const body = line ? line.slice(5).trim() : text;
    const msg = JSON.parse(body);
    if (msg.error) throw new Error(msg.error.message || 'MCP error');
    return msg.result;
  }
  async connect() {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jarvis', version: '1.0.0' } });
    this.alive = true;
    await this.refresh();
    mcpServers.status(this.server.id, 'connected');
    return this;
  }
  async refresh() {
    try { this.tools = (await this.rpc('tools/list')).tools || []; } catch { this.tools = []; }
    try { this.resources = (await this.rpc('resources/list')).resources || []; } catch { this.resources = []; }
  }
  async callTool(name, args) { return this.rpc('tools/call', { name, arguments: args || {} }); }
  close() { this.alive = false; }
}

const clients = new Map();

export async function connectServer(id) {
  const server = mcpServers.get(id);
  if (!server) throw new Error('server not found');
  if (clients.has(id)) return describe(id);
  const client = server.transport === 'http' ? new HttpClient(server) : new StdioClient(server);
  try {
    await client.connect();
    clients.set(id, client);
    bus.emit('mcp.connected', { id, tools: client.tools.length });
    return describe(id);
  } catch (e) {
    mcpServers.status(id, 'error', e.message);
    bus.emit('mcp.error', { id, error: e.message });
    throw e;
  }
}

export function disconnectServer(id) {
  const c = clients.get(id);
  if (c) { c.close(); clients.delete(id); }
  mcpServers.status(id, 'disconnected');
  return true;
}

export function toolMeta(serverId, toolName) {
  const c = clients.get(serverId);
  const t = c && c.tools.find(x => x.name === toolName);
  return t ? { name: t.name, description: t.description, annotations: t.annotations || {}, inputSchema: t.inputSchema } : null;
}

export function describe(id) {
  const c = clients.get(id);
  if (!c) return null;
  return {
    id, alive: c.alive, tools: c.tools.map(t => ({ name: t.name, description: t.description, schema: t.inputSchema })),
    resources: c.resources.map(r => ({ uri: r.uri, name: r.name, mimeType: r.mimeType })),
  };
}

export function listConnections() {
  return mcpServers.list().map(s => ({ ...s, live: clients.has(s.id), toolCount: clients.get(s.id)?.tools.length || 0 }));
}

export async function callTool(serverId, tool, args) {
  const c = clients.get(serverId);
  if (!c) throw new Error('server not connected');
  bus.emit('mcp.tool', { server: serverId, tool });
  return c.callTool(tool, args);
}

export async function connectAll() {
  const enabled = mcpServers.list().filter(s => s.enabled);
  const results = await Promise.allSettled(enabled.map(s => connectServer(s.id)));
  return results.map((r, i) => ({ id: enabled[i].id, ok: r.status === 'fulfilled', error: r.reason?.message }));
}

export function stopAll() { for (const [, c] of clients) c.close(); clients.clear(); }

/** Expose every connected MCP tool to the agent tool protocol. */
export function mcpToolCatalogue() {
  const out = [];
  for (const [id, c] of clients) {
    for (const t of c.tools) out.push({ server: id, name: t.name, description: t.description, schema: t.inputSchema });
  }
  return out;
}
