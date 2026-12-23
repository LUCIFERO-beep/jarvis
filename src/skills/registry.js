import fs from 'node:fs';
import path from 'node:path';
import { paths, log } from '../config.js';
import { listSkills, createInstructionSkill, removeSkill } from './manager.js';

/**
 * skills.sh integration (the open agent-skills registry at https://skills.sh).
 *
 * skills.sh lists skills as <owner>/<repo>/<skillId>; the actual instructions live in
 * the public GitHub repo as a SKILL.md file. Search uses https://skills.sh/api/search,
 * install downloads that SKILL.md (raw.githubusercontent.com) and stores it as a
 * J.A.R.V.I.S instruction skill under <data root>/skills/<name>/SKILL.md, which the
 * chat/orchestrator prompt reads in. No npx install step and no arbitrary code runs.
 */

const API = 'https://skills.sh/api/search';
const CACHE = () => path.join(paths.cache, 'skills-search.json');
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

function cacheRead() {
  try { const j = JSON.parse(fs.readFileSync(CACHE(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function cacheWrite(obj) {
  try { fs.mkdirSync(path.dirname(CACHE()), { recursive: true }); fs.writeFileSync(CACHE(), JSON.stringify(obj, null, 2)); } catch { /* cache is best effort */ }
}

function cleanItem(s) {
  return {
    id: String(s.id || ''),
    source: String(s.source || ''),
    skillId: String(s.skillId || s.name || ''),
    name: String(s.name || s.skillId || ''),
    installs: Number(s.installs) || 0,
  };
}

/** Search skills.sh. Returns [{id, source, skillId, name, installs}] or throws a readable error. */
export async function searchSkills(query, limit = 8) {
  const q = String(query || '').trim();
  if (!q) throw new Error('what should I search skills.sh for?');
  const key = q.toLowerCase() + '|' + limit;
  const cache = cacheRead();
  const hit = cache[key];
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.results;
  let r;
  try {
    r = await fetch(`${API}?q=${encodeURIComponent(q)}`, { headers: { 'user-agent': 'JARVIS', accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    if (hit) return hit.results;
    throw new Error('Could not reach skills.sh (' + e.message + '). Check the internet connection and try again.');
  }
  if (!r.ok) {
    if (hit) return hit.results;
    throw new Error(`skills.sh search returned HTTP ${r.status}`);
  }
  let j;
  try { j = await r.json(); } catch { throw new Error('skills.sh returned something that was not JSON'); }
  const results = (Array.isArray(j.skills) ? j.skills : []).map(cleanItem).filter(x => x.source && x.skillId).slice(0, limit);
  cache[key] = { at: Date.now(), results };
  cacheWrite(cache);
  return results;
}

/** Parse "owner/repo", "owner/repo@skill", "skills.sh/owner/repo/skill" or a URL. */
export function parseSkillRef(ref) {
  let s = String(ref || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return null; }
    if (!/(^|\.)skills\.sh$/i.test(u.hostname)) return null;
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.length >= 2) return { source: parts[0] + '/' + parts[1], skillId: parts.slice(2).join('/') || null };
    return null;
  }
  s = s.replace(/^skills\.sh\//i, '').replace(/^\/+|\/+$/g, '');
  const at = s.indexOf('@');
  let source = s, skillId = null;
  if (at > 0) { source = s.slice(0, at); skillId = s.slice(at + 1) || null; }
  const parts = source.split('/').filter(Boolean);
  if (parts.length >= 2) {
    if (parts.length > 2 && /^skills?$/i.test(parts[2])) return { source: parts[0] + '/' + parts[1], skillId: skillId || parts[3] || null };
    return { source: parts[0] + '/' + parts[1], skillId: skillId || (parts[2] || null) };
  }
  return null;
}

async function ghJson(url, timeout = 20_000) {
  const r = await fetch(url, { headers: { 'user-agent': 'JARVIS', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(timeout) });
  return r;
}

async function repoTree(owner, repo) {
  for (const branch of ['HEAD', 'main', 'master']) {
    try {
      const r = await ghJson(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${branch}?recursive=1`);
      if (r.status === 404) continue;
      if (r.status === 403) { const j = await r.json().catch(() => ({})); throw new Error('GitHub API rate limit reached' + (j.message ? ': ' + j.message : '')); }
      if (!r.ok) continue;
      const j = await r.json();
      if (Array.isArray(j.tree)) return { tree: j.tree, branch };
    } catch (e) { if (/rate limit/i.test(e.message)) throw e; }
  }
  return null;
}

async function fetchRaw(owner, repo, filePath, branch = 'HEAD') {
  for (const b of [branch, 'main', 'master', 'HEAD']) {
    try {
      const r = await fetch(`https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${b}/${filePath.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'user-agent': 'JARVIS' }, signal: AbortSignal.timeout(20_000) });
      if (r.ok) return await r.text();
    } catch { /* try next branch */ }
  }
  return null;
}

/**
 * Find the SKILL.md that belongs to skillId/name inside a repo tree.
 * Repo folders often drop the publisher prefix (skills/react-best-practices for
 * vercel-react-best-practices), so candidates are ranked by folder and then confirmed
 * by the SKILL.md frontmatter name. Never picks an unrelated skill just because it
 * sorts first, unless the repo has no better match at all.
 */
async function resolveSkillFile(owner, repo, branch, tree, skillId, name) {
  const files = tree.filter(e => e.type === 'blob' && /(^|\/)SKILL\.md$/i.test(e.path));
  if (!files.length) return null;
  const lower = String(skillId || '').toLowerCase();
  const lname = String(name || '').toLowerCase();
  const dirOf = (p) => p.split('/').slice(-2, -1)[0]?.toLowerCase() || '';
  const pathRank = (p) => {
    const d = dirOf(p);
    if (lower && d === lower) return 0;
    if (lname && d === lname) return 1;
    if (lower && d && (lower.endsWith('-' + d) || d.endsWith('-' + lower))) return 2;
    return 3;
  };
  const ranked = files.map((f, i) => ({ f, r: pathRank(f.path), i })).sort((a, b) => a.r - b.r || a.i - b.i);
  if (ranked[0].r === 0 && ranked.filter(x => x.r === 0).length === 1) {
    const md = await fetchRaw(owner, repo, ranked[0].f.path, branch);
    if (md) return { path: ranked[0].f.path, md };
  }
  let best = null;
  for (const cand of ranked.slice(0, 16)) {
    const md = await fetchRaw(owner, repo, cand.f.path, branch);
    if (!md) continue;
    const fm = md.match(/^---\s*\n([\s\S]*?)\n---/);
    const raw = fm && (fm[1].match(/^\s*name\s*:\s*(.+)$/im) || [])[1];
    const nm = String(raw || '').trim().replace(/^["']|["']$/g, '').toLowerCase();
    if (nm && (nm === lower || nm === lname || (lower && lower.endsWith('-' + nm)))) return { path: cand.f.path, md };
    if (!best || cand.r < best.r) best = { path: cand.f.path, md, r: cand.r };
  }
  return best;
}

/** Pull the one-line description from YAML frontmatter or the first prose line. */
export function describeSkill(md) {
  const s = String(md || '');
  const fm = s.match(/^---\s*\n([\s\S]*?)\n---/);
  if (fm) {
    const d = fm[1].match(/^\s*description\s*:\s*(.+)$/im);
    if (d) return d[1].trim().replace(/^["']|["']$/g, '').slice(0, 240);
  }
  const lines = s.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^#/.test(l) && !/^---/.test(l) && !/^```/.test(l));
  return (lines[0] || '').replace(/[*_`]/g, '').slice(0, 200);
}

/** Skill name from frontmatter or the containing folder. */
function skillNameFrom(md, filePath, fallback) {
  const fm = String(md || '').match(/^---\s*\n([\s\S]*?)\n---/);
  if (fm) { const n = fm[1].match(/^\s*name\s*:\s*(.+)$/im); if (n) return n[1].trim().replace(/^["']|["']$/g, '').replace(/[^a-z0-9-]+/gi, '-').slice(0, 60); }
  const dir = filePath.split('/').slice(-2, -1)[0];
  const ref = String(fallback || '').trim();
  return NAME_RE.test(dir || '') && dir && !/^skills?$/i.test(dir) ? dir : (NAME_RE.test(ref) ? ref : 'skill');
}

/**
 * Install an instruction skill from skills.sh.
 * ref: "owner/repo", "owner/repo@skill", a skills.sh URL, or a free-text query
 * (the top search hit is used). Returns { skill, picked }.
 */
export async function installFromRegistry(ref, { search = true } = {}) {
  const raw = String(ref || '').trim();
  if (!raw) throw new Error('say which skill from skills.sh to install');
  let parsed = parseSkillRef(raw);
  let picked = null;
  if (!parsed) {
    if (!search) throw new Error('expected owner/repo or owner/repo@skill');
    const hits = await searchSkills(raw, 8);
    if (!hits.length) throw new Error(`No skill on skills.sh matches "${raw}".`);
    const exact = hits.find(h => h.name.toLowerCase() === raw.toLowerCase() || h.skillId.toLowerCase() === raw.toLowerCase());
    picked = exact || hits[0];
    parsed = { source: picked.source, skillId: picked.skillId };
    ref = picked.id || `${picked.source}/${picked.skillId}`;
  }
  if (parsed.skillId && !picked) {
    try {
      const hits = await searchSkills(parsed.skillId, 8);
      picked = hits.find(h => h.source.toLowerCase() === parsed.source.toLowerCase() && (h.skillId.toLowerCase() === parsed.skillId.toLowerCase() || h.id.toLowerCase() === `${parsed.source}/${parsed.skillId}`.toLowerCase())) || null;
      if (!picked) {
        const direct = hits.find(h => h.source.toLowerCase() === parsed.source.toLowerCase());
        if (direct) picked = direct;
      }
    } catch { /* offline search: GitHub still may work */ }
  }
  const [owner, repo] = parsed.source.split('/');
  if (!owner || !repo) throw new Error(`Could not read "${raw}" as owner/repo on skills.sh`);
  const treeInfo = await repoTree(owner, repo);
  if (!treeInfo) throw new Error(`Repository ${parsed.source} was not found on GitHub (or GitHub is unreachable).`);
  const file = await resolveSkillFile(owner, repo, treeInfo.branch, treeInfo.tree, parsed.skillId || picked?.skillId, picked?.name);
  if (!file) throw new Error(`${parsed.source} has no SKILL.md file, so it is not a skills.sh skill.`);
  const md = file.md || await fetchRaw(owner, repo, file.path, treeInfo.branch);
  if (!md) throw new Error(`Could not download ${file.path} from ${parsed.source}.`);
  const fallbackName = picked?.name || picked?.skillId || parsed.skillId || repo;
  const name = skillNameFrom(md, file.path, fallbackName);
  const existing = listSkills().find(s => s.source === parsed.source && s.name === name);
  const skill = createInstructionSkill({
    name,
    description: describeSkill(md) || (picked ? `${picked.name} skill from skills.sh` : ''),
    body: md,
    source: parsed.source,
    sourceUrl: `https://skills.sh/${parsed.source}/${picked?.skillId || name}`,
    skillId: picked?.skillId || parsed.skillId || name,
    installs: picked?.installs || 0,
    tags: ['skills.sh'],
  });
  log('skills', 'installed from skills.sh', name, parsed.source, file.path, existing ? '(replaced)' : '');
  return { skill, picked, path: path.join(skill.dir || '', 'SKILL.md'), repoPath: file.path, replaced: Boolean(existing) };
}

/** Remove a skill by id/name. */
export function uninstallSkill(id) {
  const s = listSkills().find(x => x.id === id || x.name === id);
  if (!s) return false;
  return removeSkill(s.id);
}
