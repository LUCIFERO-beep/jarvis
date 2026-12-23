import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { paths, log } from '../config.js';
import { bus } from '../core/events.js';
import { chat } from '../providers/index.js';
import { Settings } from '../config.js';
import { audit } from '../memory/store.js';

const REGISTRY_CACHE = path.join(paths.cache, 'skill-registry.json');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'skill';

function readManifest(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'skill.json'), 'utf8'));
    return { ...m, dir, id: path.basename(dir) };
  } catch { return null; }
}

export function listSkills() {
  const out = [];
  for (const entry of fs.readdirSync(paths.skills, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const m = readManifest(path.join(paths.skills, entry.name));
    if (m) out.push({
      ...m, entry: fs.existsSync(path.join(paths.skills, entry.name, 'index.js')) ? 'index.js' : null,
      runner: fs.existsSync(path.join(paths.skills, entry.name, 'index.js')),
      instructions: fs.existsSync(path.join(paths.skills, entry.name, 'SKILL.md')) ? 'SKILL.md' : null,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Instruction-only skill (e.g. from skills.sh): SKILL.md knowledge, no executable code. */
export function createInstructionSkill({ name, description, body, source = 'skills.sh', sourceUrl = '', skillId = '', installs = 0, tags = [] }) {
  if (!name) throw new Error('skill needs a name');
  const dir = assertSafe(path.join(paths.skills, slug(name)));
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    name, description: description || '', version: '1.0.0', author: String(source || '').split('/')[0] || 'skills.sh', tags,
    source, sourceUrl, skillId, installs, kind: 'instruction',
    createdAt: new Date().toISOString(),
    input: { type: 'object', properties: { input: { type: 'string' } } },
  };
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), String(body || ''), 'utf8');
  if (fs.existsSync(path.join(dir, 'index.js'))) fs.unlinkSync(path.join(dir, 'index.js'));
  audit.log('skill.install', { name, source, sourceUrl });
  bus.emit('skill.created', { name, source });
  return readManifest(dir);
}

function assertSafe(dir) {
  const base = path.resolve(paths.skills);
  const target = path.resolve(dir);
  if (!target.startsWith(base + path.sep)) throw new Error('skill path escapes the skills folder');
  return target;
}

export function createSkill({ name, description, code, version = '1.0.0', author = 'you', tags = [], source = 'local' }) {
  if (!name) throw new Error('skill needs a name');
  const dir = assertSafe(path.join(paths.skills, slug(name)));
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    name, description: description || '', version, author, tags, source,
    createdAt: new Date().toISOString(),
    input: { type: 'object', properties: { input: { type: 'string' } } },
  };
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'index.js'), code || defaultSkillCode(name));
  audit.log('skill.create', { name, dir });
  bus.emit('skill.created', { name });
  return readManifest(dir);
}

function defaultSkillCode(name) {
  return `/** ${name} — returns a short report. Edit freely. */
export default async function run(input, ctx) {
  return { skill: ${JSON.stringify(name)}, input, at: new Date().toISOString() };
}
`;
}

export async function runSkill(id, input, ctx = {}) {
  const s = listSkills().find(x => x.id === id || x.name === id);
  if (!s) throw new Error('skill not found');
  if (!s.entry) return { skill: s.name, note: 'manifest-only skill: no code to run', input };
  const file = path.join(s.dir, s.entry);
  const mod = await import('file://' + file.replace(/\\/g, '/') + `?v=${Date.now()}`);
  const fn = mod.default || mod.run;
  if (typeof fn !== 'function') throw new Error('skill has no default export function');
  const started = Date.now();
  const result = await fn(input, { shell: ctx.shell, memory: ctx.memory, log });
  return { skill: s.name, ms: Date.now() - started, result };
}

export function removeSkill(id) {
  const s = listSkills().find(x => x.id === id);
  if (!s) return false;
  fs.rmSync(s.dir, { recursive: true, force: true });
  bus.emit('skill.removed', { id });
  return true;
}

/** Install from a GitHub repo (zipball), a raw skill.json URL, or a local folder path. */
export async function installSkill(source) {
  if (!source) throw new Error('source required');
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+/.test(source)) {
    const m = source.match(/github\.com\/([^/]+)\/([^/#?]+)/);
    const [, owner, repo] = m;
    const api = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers: { 'user-agent': 'JARVIS' } });
    if (!api.ok) throw new Error(`github lookup failed: ${api.status}`);
    const info = await api.json();
    const zipUrl = `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${info.default_branch || 'main'}`;
    const tmpZip = path.join(paths.cache, `${owner}-${repo}.zip`);
    const buf = Buffer.from(await (await fetch(zipUrl, { headers: { 'user-agent': 'JARVIS' } })).arrayBuffer());
    fs.writeFileSync(tmpZip, buf);
    const tmpDir = path.join(paths.cache, 'extract-' + Date.now());
    fs.mkdirSync(tmpDir, { recursive: true });
    if (process.platform === 'win32') {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${tmpZip}' -DestinationPath '${tmpDir}' -Force`], { stdio: 'ignore' });
    } else {
      execFileSync('unzip', ['-q', tmpZip, '-d', tmpDir]);
    }
    const root = fs.readdirSync(tmpDir, { withFileTypes: true }).find(d => d.isDirectory());
    const srcDir = path.join(tmpDir, root.name);
    const found = findManifest(srcDir);
    if (!found) throw new Error('no skill.json in that repository');
    const manifest = JSON.parse(fs.readFileSync(found, 'utf8'));
    const dir = assertSafe(path.join(paths.skills, slug(manifest.name || repo)));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(path.dirname(found), dir, { recursive: true });
    audit.log('skill.install', { source, name: manifest.name });
    bus.emit('skill.installed', { name: manifest.name, source });
    return readManifest(dir);
  }
  if (/^https?:\/\//.test(source)) {
    const r = await fetch(source, { headers: { 'user-agent': 'JARVIS' } });
    if (!r.ok) throw new Error(`download failed: ${r.status}`);
    const text = await r.text();
    const manifest = JSON.parse(text);
    return createSkill({ name: manifest.name, description: manifest.description, code: manifest.code, version: manifest.version, source });
  }
  const dir = assertSafe(source);
  const found = findManifest(dir);
  if (!found) throw new Error('no skill.json at that path');
  const manifest = JSON.parse(fs.readFileSync(found, 'utf8'));
  const target = assertSafe(path.join(paths.skills, slug(manifest.name)));
  fs.cpSync(path.dirname(found), target, { recursive: true });
  return readManifest(target);
}

function findManifest(dir, depth = 0) {
  if (depth > 3) return null;
  const direct = path.join(dir, 'skill.json');
  if (fs.existsSync(direct)) return direct;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
    const nested = findManifest(path.join(dir, e.name), depth + 1);
    if (nested) return nested;
  }
  return null;
}

/** Natural-language skill generation using the active provider. */
export async function generateSkill(description) {
  const settings = Settings.load();
  const provider = (settings.providers || []).find(p => p.id === settings.activeProvider) || settings.providers?.[0];
  if (!provider) throw new Error('configure a provider first');
  const prompt = `Write a JARVIS skill as strict JSON with keys: name, description, version, code.
"code" is a complete ES module string ending with "export default async function run(input, ctx) { ... }" that returns a JSON-serialisable result.
It runs in Node.js 22+ on Windows with top-level fetch available; no imports other than "node:*". No network keys.
Skill request: ${description}
Answer with JSON only.`;
  const res = await chat({ provider, messages: [{ role: 'user', content: prompt }], maxTokens: 1600 });
  const raw = res.text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const spec = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  return createSkill({ name: spec.name, description: spec.description || description, code: spec.code, version: spec.version, source: 'generated' });
}

export function skillRegistry() {
  try { return JSON.parse(fs.readFileSync(REGISTRY_CACHE, 'utf8')); } catch { return []; }
}
