import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { paths, log } from '../config.js';
import { memories } from '../memory/store.js';
import { bus } from '../core/events.js';
import { analyzeFile, extractStrings, disassembleFile } from '../re/index.js';
import { computerTools, describeAct } from '../computer/tools.js';
import { featureTools } from '../features/tools.js';

const isWin = process.platform === 'win32';

function run(command, { cwd = process.cwd(), timeout = 120000, shell = true } = {}) {
  return new Promise((resolve) => {
    exec(command, { cwd, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout || '').slice(0, 20000), stderr: String(stderr || '').slice(0, 8000) });
    });
  });
}

function safeResolve(p) {
  const full = path.resolve(p.replace(/^~/, os.homedir()));
  return full;
}

export const toolRegistry = new Map();

export function defineTool(def) {
  toolRegistry.set(def.name, def);
}

const DANGEROUS = new Set(['shell', 'fs_write', 'fs_delete', 'open_app', 'adb', 'close_process']);

export const tools = [
  {
    name: 'shell', dangerous: true,
    description: 'Run a shell command (PowerShell on Windows) and return stdout/stderr. Use for system, git, npm, file and automation tasks.',
    params: { command: 'string', cwd: 'string?' },
    async run({ command, cwd }) {
      const res = await run(command, { cwd: cwd ? safeResolve(cwd) : process.cwd() });
      return res;
    },
  },
  {
    name: 'fs_list', dangerous: false,
    description: 'List a directory. Returns names, sizes and types.',
    params: { path: 'string' },
    async run({ path: p }) {
      const dir = safeResolve(p || '.');
      const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500).map(e => {
        let size = 0;
        try { size = e.isFile() ? fs.statSync(path.join(dir, e.name)).size : 0; } catch {}
        return { name: e.name, dir: e.isDirectory(), size };
      });
      return { path: dir, entries };
    },
  },
  {
    name: 'fs_read', dangerous: false,
    description: 'Read a text file (max 200 KB).',
    params: { path: 'string' },
    async run({ path: p }) {
      const full = safeResolve(p);
      const st = fs.statSync(full);
      if (st.size > 200 * 1024) throw new Error('file larger than 200 KB');
      return { path: full, content: fs.readFileSync(full, 'utf8') };
    },
  },
  {
    name: 'fs_write', dangerous: true,
    description: 'Write or overwrite a text file. Creates parent folders. Keeps a versioned backup of an existing file.',
    params: { path: 'string', content: 'string' },
    async run({ path: p, content }) {
      const full = safeResolve(p);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      if (fs.existsSync(full)) {
        const dir = path.join(paths.backups, 'files', new Date().toISOString().slice(0, 10));
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(full, path.join(dir, path.basename(full) + '.' + Date.now()));
      }
      fs.writeFileSync(full, content, 'utf8');
      return { path: full, bytes: Buffer.byteLength(content) };
    },
  },
  {
    name: 'fs_delete', dangerous: true,
    description: 'Delete a file or empty folder. Only inside the JARVIS data folder or a path the user names.',
    params: { path: 'string' },
    async run({ path: p }) {
      const full = safeResolve(p);
      const trash = path.join(paths.backups, 'deleted');
      fs.mkdirSync(trash, { recursive: true });
      if (fs.statSync(full).isFile()) {
        fs.copyFileSync(full, path.join(trash, path.basename(full) + '.' + Date.now()));
        fs.unlinkSync(full);
      } else fs.rmdirSync(full);
      return { deleted: full, recoveredFrom: trash };
    },
  },
  {
    name: 'open_app', dangerous: true,
    description: 'Open an application, file or URL with the default handler.',
    params: { target: 'string' },
    async run({ target }) {
      if (isWin) await run(`Start-Process "${String(target).replace(/"/g, '')}"`, { shell: 'powershell.exe' });
      else await run(`open "${target}" || xdg-open "${target}"`);
      return { opened: target };
    },
  },
  {
    name: 'system_info', dangerous: false,
    description: 'Hardware, OS, memory, uptime and disk summary of this machine.',
    params: {},
    async run() {
      return {
        hostname: os.hostname(), platform: os.platform(), release: os.release(), arch: os.arch(),
        cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, totalMemGb: +(os.totalmem() / 1e9).toFixed(1),
        freeMemGb: +(os.freemem() / 1e9).toFixed(1), uptimeHours: +(os.uptime() / 3600).toFixed(1),
        home: os.homedir(), node: process.version,
      };
    },
  },
  {
    name: 'process_list', dangerous: false,
    description: 'List running processes with CPU and memory, highest first.',
    params: { limit: 'number?' },
    async run({ limit = 25 }) {
      const cmd = isWin
        ? `Get-Process | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First ${limit} Id,ProcessName,@{n='MemMB';e={[math]::Round($_.WorkingSet64/1MB,1)}} | ConvertTo-Json -Compress`
        : `ps -eo pid,comm,%cpu,%mem --sort=-%mem | head -${limit}`;
      const out = await run(cmd, { shell: isWin ? 'powershell.exe' : true });
      return { output: out.stdout || out.stderr };
    },
  },
  {
    name: 'memory_save', dangerous: false,
    description: 'Persist an important fact, preference or project note into long-term memory.',
    params: { text: 'string', kind: 'string?', project: 'string?' },
    async run({ text, kind = 'fact', project = null }) {
      const m = memories.add({ text, kind, project });
      bus.emit('memory.added', { text: m.text });
      return m;
    },
  },
  {
    name: 'memory_search', dangerous: false,
    description: 'Semantic search over long-term memory.',
    params: { query: 'string' },
    async run({ query }) { return memories.search(query, 8); },
  },
  {
    name: 'web_fetch', dangerous: false,
    description: 'Fetch a URL and return readable text (first 6000 chars).',
    params: { url: 'string' },
    async run({ url }) {
      const r = await fetch(url, { headers: { 'user-agent': 'JARVIS/1.0' }, signal: AbortSignal.timeout(20000) });
      const html = await r.text();
      const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ').trim();
      return { status: r.status, url, text: text.slice(0, 6000) };
    },
  },
  {
    name: 'adb', dangerous: true,
    description: 'Run an Android ADB command (devices, shell, push, pull, install).',
    params: { args: 'string' },
    async run({ args }) { return run(`adb ${args}`, { timeout: 60000 }); },
  },
  {
    name: 're_analyze', dangerous: false,
    description: 'Sharingan static analysis of a file: format (PE/.NET/ELF/Mach-O/APK/JAR/ZIP/DEX/WASM/PDF/text), hashes, entropy, sections, imports, exports, overlays, packer and signature indicators.',
    params: { path: 'string' },
    async run({ path: p }) { return analyzeFile(p); },
  },
  {
    name: 're_strings', dangerous: false,
    description: 'Extract ASCII and UTF-16LE strings from a binary with file offsets; groups interesting hits (URLs, IPs, registry keys, emails, DLL/EXE names, suspicious APIs, secret-like words).',
    params: { path: 'string', min: 'number?', max: 'number?', encoding: 'both|ascii|wide?' },
    async run({ path: p, min, max, encoding }) { return extractStrings(p, { min, max, encoding }); },
  },
  {
    name: 're_disasm', dangerous: false,
    description: 'Disassemble or decompile a binary using the best installed tool (ilspycmd/ildasm for .NET, dumpbin/objdump/llvm-objdump/radare2 for natives, javap for Java). Falls back to entry-point hex preview plus an inventory of installed tools.',
    params: { path: 'string', tool: 'string?', filter: 'regex?', limit: 'number?' },
    async run({ path: p, tool, filter, limit }) { return disassembleFile(p, { tool, filter, limit }); },
  },
];

for (const t of computerTools) tools.push(t);
for (const t of featureTools) tools.push(t);
for (const t of tools) defineTool(t);

/** One-line description of what a dangerous call is about to do, for the approval prompt. */
export function riskOf(name, args = {}) {
  if (name === 'computer_act') return describeAct(args);
  if (name === 'computer_sequence') {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    return `${steps.length} computer step${steps.length === 1 ? '' : 's'}: ` + steps.slice(0, 4).map(s => describeAct(s)).join('; ') + (steps.length > 4 ? '; …' : '');
  }
  if (name === 'computer_focus') return `bring window "${args.title || args.hwnd || '?'}" to the front`;
  if (name === 'shell') return `run shell command: ${String(args.command || '').slice(0, 120)}`;
  if (name === 'fs_write') return `write file ${args.path || '?'}`;
  if (name === 'fs_delete') return `delete ${args.path || '?'}`;
  if (name === 'open_app') return `open ${args.target || '?'}`;
  if (name === 'app_open') return `open app ${args.name || '?'}`;
  if (name === 'browser') return `open browser on ${args.url || (args.site ? args.site : '')}${args.query ? (args.site ? ' and search ' : ' search ') + '"' + args.query + '"' : ''}`.trim();
  if (name === 'mcp_call') return `MCP ${args.server || 'kicad'}: ${args.tool || '?'}`;
  if (name === 'skydive_call') return `Skydive ${args.action || 'status'}${args.task ? ': ' + String(args.task).slice(0, 80) : ''}`;
  return `run ${name}`;
}

export function toolCatalogue() {
  return [...toolRegistry.values()].map(t => ({ name: t.name, description: t.description, params: t.params, dangerous: !!t.dangerous }));
}

export function toolsPrompt() {
  const lines = [...toolRegistry.values()].map(t => `- ${t.name}(${Object.keys(t.params || {}).join(', ')}): ${t.description}`);
  return lines.join('\n');
}

export async function executeTool(name, args = {}, { approve } = {}) {
  const tool = toolRegistry.get(name);
  if (!tool) throw new Error(`unknown tool: ${name}`);
  const needsApproval = tool.dangerous;
  if (needsApproval && approve) {
    const ok = await approve({ tool: name, args });
    if (!ok) return { denied: true, reason: 'user denied' };
  }
  const started = Date.now();
  log('tool', name, args);
  try {
    const result = await tool.run(args || {});
    bus.emit('tool.done', { tool: name, ms: Date.now() - started });
    return result;
  } catch (e) {
    bus.emit('tool.error', { tool: name, error: e.message });
    return { error: e.message };
  }
}
