import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { paths } from '../config.js';

const DB = new DatabaseSync(paths.db);
DB.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

DB.exec(`
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, title TEXT, agent TEXT DEFAULT 'main',
  created_at INTEGER, updated_at INTEGER, pinned INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
  tool TEXT, meta TEXT, created_at INTEGER,
  FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, kind TEXT DEFAULT 'fact', text TEXT NOT NULL,
  tags TEXT, project TEXT, vector TEXT, importance REAL DEFAULT 0.5,
  created_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, name TEXT, role TEXT, system TEXT, tools TEXT,
  provider TEXT, model TEXT, created_at INTEGER, builtin INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY, name TEXT, transport TEXT, command TEXT, args TEXT,
  url TEXT, env TEXT, enabled INTEGER DEFAULT 1, created_at INTEGER,
  last_status TEXT, last_error TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, detail TEXT, at INTEGER
);
CREATE TABLE IF NOT EXISTS file_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT, hash TEXT,
  backup_path TEXT, bytes INTEGER, at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_msg_session ON messages(session_id, id);
CREATE INDEX IF NOT EXISTS idx_mem_project ON memories(project);
`);

const now = () => Date.now();
const uid = (p) => p + '_' + crypto.randomBytes(8).toString('hex');

/* ---------- local semantic vectors (hashed bag of words, 256 dims) ---------- */
const STOP = new Set('the a an and or of to in is it for on with that this be as at by from'.split(' '));
export function embed(text) {
  const v = new Float32Array(256);
  const words = String(text || '').toLowerCase().match(/[a-z0-9+#._-]{2,}/g) || [];
  for (const w of words) {
    if (STOP.has(w)) continue;
    const h = crypto.createHash('md5').update(w).digest();
    const i = ((h[0] << 8) | h[1]) % 256;
    const sign = h[2] % 2 ? 1 : -1;
    v[i] += sign * (1 + Math.min(w.length, 12) / 12);
  }
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return Array.from(v);
}
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

/* --------------------------------- sessions -------------------------------- */
export const sessions = {
  create(title = 'New session', agent = 'main') {
    const id = uid('ses');
    DB.prepare('INSERT INTO sessions(id,title,agent,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id, title, agent, now(), now());
    return this.get(id);
  },
  get(id) {
    return DB.prepare('SELECT * FROM sessions WHERE id=?').get(id) || null;
  },
  list(limit = 50) {
    return DB.prepare('SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id=s.id) AS count FROM sessions s ORDER BY updated_at DESC LIMIT ?').all(limit);
  },
  rename(id, title) { DB.prepare('UPDATE sessions SET title=?, updated_at=? WHERE id=?').run(title, now(), id); },
  remove(id) { DB.prepare('DELETE FROM sessions WHERE id=?').run(id); },
  /* Single RAM chat: called at boot and shutdown so the chat never survives a restart. */
  clear() { const n = DB.prepare('SELECT COUNT(*) AS n FROM sessions').get().n; DB.exec('DELETE FROM messages; DELETE FROM sessions;'); try { DB.exec('VACUUM'); } catch { } return n; },
  touch(id) { DB.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(now(), id); },
  messages(id) { return DB.prepare('SELECT * FROM messages WHERE session_id=? ORDER BY id').all(id); },
  addMessage(sessionId, role, content, tool = null, meta = null) {
    DB.prepare('INSERT INTO messages(session_id,role,content,tool,meta,created_at) VALUES(?,?,?,?,?,?)')
      .run(sessionId, role, String(content ?? ''), tool, meta ? JSON.stringify(meta) : null, now());
    this.touch(sessionId);
  },
  maybeTitle(sessionId, text) {
    const s = this.get(sessionId);
    if (!s || s.title !== 'New session') return;
    const title = String(text).replace(/\s+/g, ' ').trim().slice(0, 60) || 'New session';
    this.rename(sessionId, title);
  },
};

/* --------------------------------- memories -------------------------------- */
export const memories = {
  add({ text, kind = 'fact', tags = [], project = null, importance = 0.5 }) {
    const id = uid('mem');
    DB.prepare(`INSERT INTO memories(id,kind,text,tags,project,vector,importance,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(id, kind, text, JSON.stringify(tags), project, JSON.stringify(embed(text)), importance, now(), now());
    return { id, text, kind, tags, project, created_at: now() };
  },
  list({ project = null, limit = 100 } = {}) {
    const rows = project
      ? DB.prepare('SELECT * FROM memories WHERE project=? ORDER BY updated_at DESC LIMIT ?').all(project, limit)
      : DB.prepare('SELECT * FROM memories ORDER BY updated_at DESC LIMIT ?').all(limit);
    return rows.map(r => ({ ...r, tags: JSON.parse(r.tags || '[]'), vector: undefined }));
  },
  search(query, limit = 8) {
    const q = embed(query);
    const rows = DB.prepare('SELECT * FROM memories').all();
    return rows
      .map(r => ({ ...r, tags: JSON.parse(r.tags || '[]'), score: cosine(q, JSON.parse(r.vector || '[]')) }))
      .filter(r => r.score > 0.08)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ vector, ...r }) => r);
  },
  remove(id) { DB.prepare('DELETE FROM memories WHERE id=?').run(id); },
  count() { return DB.prepare('SELECT COUNT(*) AS n FROM memories').get().n; },
};

/* ---------------------------------- agents --------------------------------- */
const BUILTIN_AGENTS = [
  { id: 'main', name: 'J.A.R.V.I.S', role: 'Main assistant', system: 'You are J.A.R.V.I.S., a precise, capable AI operating assistant. Be concise, act with available tools, and report what you did.', tools: 'all' },
  { id: 'coding', name: 'Forge', role: 'Coding agent', system: 'You are Forge, a senior full-stack engineer. Write complete, runnable code. Use filesystem and shell tools to inspect and modify projects. Explain changes briefly.', tools: 'all' },
  { id: 'research', name: 'Oracle', role: 'Research agent', system: 'You are Oracle, a research analyst. Gather facts from the web, cite sources, and summarise with structure and confidence levels.', tools: 'all' },
  { id: 'browser', name: 'Sentry', role: 'Browser agent', system: 'You are Sentry, a browser automation agent. Navigate, read and act on pages, and report findings precisely.', tools: 'all' },
  { id: 'automation', name: 'Relay', role: 'Automation agent', system: 'You are Relay, a Windows and Android automation agent. Build multi-step automation with shell, process and ADB tools, and verify each step.', tools: 'all' },
  { id: 'files', name: 'Archivist', role: 'File management agent', system: 'You are Archivist, a file and project librarian. Keep storage tidy, back things up, and never delete without stating exactly what will be lost.', tools: 'all' },
  { id: 'sysadmin', name: 'Warden', role: 'System administration agent', system: 'You are Warden, a Windows systems administrator. Diagnose and repair system state with the smallest safe change.', tools: 'all' },
  { id: 'troubleshoot', name: 'Medic', role: 'Troubleshooting agent', system: 'You are Medic, a debugging specialist. Form hypotheses, test them, and fix root causes rather than symptoms.', tools: 'all' },
  { id: 'models', name: 'Curator', role: 'AI model management agent', system: 'You are Curator, an AI provider and model specialist. Benchmark, compare and select models for each task.', tools: 'all' },
];
for (const a of BUILTIN_AGENTS) {
  DB.prepare('INSERT OR IGNORE INTO agents(id,name,role,system,tools,provider,model,created_at,builtin) VALUES(?,?,?,?,?,?,?,?,1)')
    .run(a.id, a.name, a.role, a.system, a.tools, null, null, now());
}

export const agents = {
  list() { return DB.prepare("SELECT * FROM agents ORDER BY (id='main') DESC, builtin DESC, name").all(); },
  get(id) { return DB.prepare('SELECT * FROM agents WHERE id=?').get(id) || null; },
  create({ id, name, role, system, tools = 'all', provider = null, model = null }) {
    id = id || uid('agt');
    DB.prepare('INSERT INTO agents(id,name,role,system,tools,provider,model,created_at,builtin) VALUES(?,?,?,?,?,?,?,?,0)')
      .run(id, name, role || 'Custom agent', system || '', tools, provider, model, now());
    return this.get(id);
  },
  update(id, patch) {
    const cur = this.get(id);
    if (!cur) return null;
    DB.prepare('UPDATE agents SET name=?,role=?,system=?,tools=?,provider=?,model=? WHERE id=?')
      .run(patch.name ?? cur.name, patch.role ?? cur.role, patch.system ?? cur.system, patch.tools ?? cur.tools, patch.provider ?? cur.provider, patch.model ?? cur.model, id);
    return this.get(id);
  },
  remove(id) {
    const a = this.get(id);
    if (!a || a.builtin) return false;
    DB.prepare('DELETE FROM agents WHERE id=?').run(id);
    return true;
  },
};

/* ------------------------------- mcp servers ------------------------------- */
export const mcpServers = {
  list() { return DB.prepare('SELECT * FROM mcp_servers ORDER BY name').all().map(r => ({ ...r, args: JSON.parse(r.args || '[]'), env: JSON.parse(r.env || '{}'), enabled: !!r.enabled })); },
  get(id) { return this.list().find(s => s.id === id) || null; },
  add({ name, transport = 'stdio', command = null, args = [], url = null, env = {} }) {
    const id = uid('mcp');
    DB.prepare('INSERT INTO mcp_servers(id,name,transport,command,args,url,env,enabled,created_at) VALUES(?,?,?,?,?,?,?,1,?)')
      .run(id, name, transport, command, JSON.stringify(args), url, JSON.stringify(env), now());
    return this.get(id);
  },
  setEnabled(id, enabled) { DB.prepare('UPDATE mcp_servers SET enabled=? WHERE id=?').run(enabled ? 1 : 0, id); },
  status(id, status, error = null) { DB.prepare('UPDATE mcp_servers SET last_status=?, last_error=? WHERE id=?').run(status, error, id); },
  remove(id) { DB.prepare('DELETE FROM mcp_servers WHERE id=?').run(id); },
};

/* ---------------------------------- audit ---------------------------------- */
export const audit = {
  log(kind, detail) {
    DB.prepare('INSERT INTO audit(kind,detail,at) VALUES(?,?,?)').run(kind, JSON.stringify(detail), now());
    if (audit.count() > 2000) DB.exec('DELETE FROM audit WHERE id NOT IN (SELECT id FROM audit ORDER BY id DESC LIMIT 1500)');
  },
  list(limit = 100) { return DB.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, detail: (() => { try { return JSON.parse(r.detail); } catch { return r.detail; } })() })); },
  count() { return DB.prepare('SELECT COUNT(*) AS n FROM audit').get().n; },
};

/* ------------------------------ file versions ------------------------------ */
export const fileVersions = {
  add(path, hash, backupPath, bytes) {
    DB.prepare('INSERT INTO file_versions(path,hash,backup_path,bytes,at) VALUES(?,?,?,?,?)').run(path, hash, backupPath, bytes, now());
    DB.prepare(`DELETE FROM file_versions WHERE id NOT IN (SELECT id FROM file_versions ORDER BY id DESC LIMIT 200)`).run();
  },
  list(limit = 50) { return DB.prepare('SELECT * FROM file_versions ORDER BY id DESC LIMIT ?').all(limit); },
  count() { return DB.prepare('SELECT COUNT(*) AS n FROM file_versions').get().n; },
};

export const dbInfo = () => {
  const t = {};
  for (const { name } of DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    t[name] = DB.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n;
  }
  return { file: paths.db, tables: t };
};
