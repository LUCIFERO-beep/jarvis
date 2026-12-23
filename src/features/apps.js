import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths, log } from '../config.js';

/**
 * Feature execution helpers: open web pages, find and launch installed Windows apps,
 * drive the browser for a search, and discover an installed video editor.
 *
 * Everything here is plain Node + PowerShell Start-Process. Nothing is internet-facing
 * except the built page URLs; the browser itself is the user's default browser.
 */

const isWin = process.platform === 'win32';
const CATALOGUE_TTL = 10 * 60 * 1000;
const CATALOGUE_FILE_TTL = 6 * 60 * 60 * 1000;
let memCatalogue = null;

function runPowerShell(script, extraEnv = {}, timeout = 25000) {
  return new Promise((resolve) => {
    if (!isWin) return resolve({ ok: false, stdout: '', stderr: 'Windows only' });
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, ...extraEnv },
      timeout,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || (err && err.message) || '').slice(0, 800) });
    });
  });
}

/* --------------------------------- web ---------------------------------- */

const SITE_ALIASES = {
  yt: 'youtube', 'you tube': 'youtube', youtube: 'youtube',
  g: 'google', google: 'google', goog: 'google',
  bing: 'bing', ddg: 'duckduckgo', 'duck duck go': 'duckduckgo', duckduckgo: 'duckduckgo',
  yahoo: 'yahoo', brave: 'bravesearch', 'brave search': 'bravesearch', startpage: 'startpage',
  github: 'github', gh: 'github', gitlab: 'gitlab',
  wikipedia: 'wikipedia', wiki: 'wikipedia',
  amazon: 'amazon', flipkart: 'flipkart', ebay: 'ebay',
  spotify: 'spotify', soundcloud: 'soundcloud',
  reddit: 'reddit', twitter: 'x', x: 'x',
  instagram: 'instagram', ig: 'instagram', facebook: 'facebook', fb: 'facebook',
  linkedin: 'linkedin', whatsapp: 'whatsapp', telegram: 'telegram', gmail: 'gmail', mail: 'gmail',
  maps: 'googlemaps', 'google maps': 'googlemaps', 'google map': 'googlemaps',
  stackoverflow: 'stackoverflow', 'stack overflow': 'stackoverflow', so: 'stackoverflow',
  netflix: 'netflix', twitch: 'twitch', pinterest: 'pinterest', quora: 'quora', medium: 'medium',
  npm: 'npm', pypi: 'pypi', huggingface: 'huggingface', 'hugging face': 'huggingface',
  chatgpt: 'chatgpt', 'open ai': 'openai', openai: 'openai',
  kicad: 'kicad', 'kicad forum': 'kicadforum', jlcpcb: 'jlcpcb', digikey: 'digikey', mouser: 'mouser',
};

export const SITES = {
  youtube: { label: 'YouTube', root: 'https://www.youtube.com', search: 'https://www.youtube.com/results?search_query={q}' },
  google: { label: 'Google', root: 'https://www.google.com', search: 'https://www.google.com/search?q={q}' },
  bing: { label: 'Bing', root: 'https://www.bing.com', search: 'https://www.bing.com/search?q={q}' },
  duckduckgo: { label: 'DuckDuckGo', root: 'https://duckduckgo.com', search: 'https://duckduckgo.com/?q={q}' },
  yahoo: { label: 'Yahoo', root: 'https://search.yahoo.com', search: 'https://search.yahoo.com/search?p={q}' },
  startpage: { label: 'Startpage', root: 'https://www.startpage.com', search: 'https://www.startpage.com/sp/search?query={q}' },
  bravesearch: { label: 'Brave Search', root: 'https://search.brave.com', search: 'https://search.brave.com/search?q={q}' },
  github: { label: 'GitHub', root: 'https://github.com', search: 'https://github.com/search?q={q}' },
  gitlab: { label: 'GitLab', root: 'https://gitlab.com', search: 'https://gitlab.com/search?search={q}' },
  wikipedia: { label: 'Wikipedia', root: 'https://www.wikipedia.org', search: 'https://en.wikipedia.org/w/index.php?search={q}' },
  amazon: { label: 'Amazon', root: 'https://www.amazon.in', search: 'https://www.amazon.in/s?k={q}' },
  flipkart: { label: 'Flipkart', root: 'https://www.flipkart.com', search: 'https://www.flipkart.com/search?q={q}' },
  ebay: { label: 'eBay', root: 'https://www.ebay.com', search: 'https://www.ebay.com/sch/i.html?_nkw={q}' },
  spotify: { label: 'Spotify', root: 'https://open.spotify.com', search: 'https://open.spotify.com/search/{q}' },
  soundcloud: { label: 'SoundCloud', root: 'https://soundcloud.com', search: 'https://soundcloud.com/search?q={q}' },
  reddit: { label: 'Reddit', root: 'https://www.reddit.com', search: 'https://www.reddit.com/search/?q={q}' },
  x: { label: 'X', root: 'https://x.com', search: 'https://x.com/search?q={q}' },
  instagram: { label: 'Instagram', root: 'https://www.instagram.com' },
  facebook: { label: 'Facebook', root: 'https://www.facebook.com' },
  linkedin: { label: 'LinkedIn', root: 'https://www.linkedin.com', search: 'https://www.linkedin.com/search/results/all/?keywords={q}' },
  whatsapp: { label: 'WhatsApp', root: 'https://web.whatsapp.com' },
  telegram: { label: 'Telegram', root: 'https://web.telegram.org' },
  gmail: { label: 'Gmail', root: 'https://mail.google.com' },
  googlemaps: { label: 'Google Maps', root: 'https://www.google.com/maps', search: 'https://www.google.com/maps/search/{q}' },
  stackoverflow: { label: 'Stack Overflow', root: 'https://stackoverflow.com', search: 'https://stackoverflow.com/search?q={q}' },
  netflix: { label: 'Netflix', root: 'https://www.netflix.com' },
  twitch: { label: 'Twitch', root: 'https://www.twitch.tv', search: 'https://www.twitch.tv/search?term={q}' },
  pinterest: { label: 'Pinterest', root: 'https://www.pinterest.com', search: 'https://www.pinterest.com/search/pins/?q={q}' },
  quora: { label: 'Quora', root: 'https://www.quora.com', search: 'https://www.quora.com/search?q={q}' },
  medium: { label: 'Medium', root: 'https://medium.com', search: 'https://medium.com/search?q={q}' },
  npm: { label: 'npm', root: 'https://www.npmjs.com', search: 'https://www.npmjs.com/search?q={q}' },
  pypi: { label: 'PyPI', root: 'https://pypi.org', search: 'https://pypi.org/search/?q={q}' },
  huggingface: { label: 'Hugging Face', root: 'https://huggingface.co', search: 'https://huggingface.co/models?search={q}' },
  chatgpt: { label: 'ChatGPT', root: 'https://chatgpt.com' },
  openai: { label: 'OpenAI', root: 'https://openai.com' },
  kicad: { label: 'KiCad', root: 'https://www.kicad.org' },
  kicadforum: { label: 'KiCad Forum', root: 'https://forum.kicad.info', search: 'https://forum.kicad.info/search?q={q}' },
  jlcpcb: { label: 'JLCPCB', root: 'https://jlcpcb.com' },
  digikey: { label: 'DigiKey', root: 'https://www.digikey.in' },
  mouser: { label: 'Mouser', root: 'https://www.mouser.in' },
};

/** Normalise a site name ("YouTube", "you tube", "yt") to a SITES key, or null. */
export function resolveSite(name) {
  const raw = String(name || '').trim().toLowerCase().replace(/^the\s+/, '').replace(/[.!?,]+$/, '');
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, ' ');
  if (SITE_ALIASES[cleaned]) return SITE_ALIASES[cleaned];
  const compact = cleaned.replace(/[^a-z0-9]/g, '');
  if (SITES[compact]) return compact;
  if (SITE_ALIASES[compact]) return SITE_ALIASES[compact];
  // "youtube site", "youtube website"
  const withoutSuffix = cleaned.replace(/\s+(?:site|website|web|page|app)$/i, '').trim();
  if (SITE_ALIASES[withoutSuffix]) return SITE_ALIASES[withoutSuffix];
  if (SITES[withoutSuffix.replace(/[^a-z0-9]/g, '')]) return withoutSuffix.replace(/[^a-z0-9]/g, '');
  return null;
}

export function siteLabel(siteKey) {
  return SITES[siteKey]?.label || siteKey || 'the web';
}

/**
 * Work out which URL an "open / search" request should load.
 * { site?: 'youtube', query?: 'iron man', url?: 'https://...' } -> { url, site, label, query }
 * Throws with a plain explanation when nothing usable is given.
 */
export function buildTarget({ site, query, url, engine = 'google' } = {}) {
  const q = String(query || '').trim();
  if (url) {
    let u = String(url).trim();
    if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) {
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(u) || /^localhost(:\d+)?(\/.*)?$/i.test(u)) u = 'https://' + u;
      else throw new Error('That does not look like a web address: ' + u);
    }
    let parsed;
    try { parsed = new URL(u); } catch { throw new Error('That does not look like a web address: ' + u); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only http and https links can be opened in the browser: ' + parsed.protocol);
    return { url: parsed.toString(), site: null, label: parsed.hostname.replace(/^www\./, ''), query: q || null };
  }
  const key = resolveSite(site || engine) || (site ? null : 'google');
  if (site && !key) {
    throw new Error(`I do not have "${site}" in my site list. Give me a full URL or one of: ` + Object.values(SITES).slice(0, 18).map(s => s.label).join(', ') + '.');
  }
  const def = SITES[key];
  if (!def) throw new Error('unknown site: ' + (site || engine));
  if (q) {
    if (!def.search) throw new Error(`${def.label} does not have a search page I can open directly; give me a URL or search Google instead.`);
    return { url: def.search.replace('{q}', encodeURIComponent(q)), site: key, label: def.label, query: q };
  }
  return { url: def.root, site: key, label: def.label, query: null };
}

/** Search <site> for <query>, or Google when no site is named. */
export function buildSearch(site, query) {
  const q = String(query || '').trim();
  if (!q) throw new Error('What should I search for?');
  return buildTarget({ site: site || 'google', query: q });
}

/** Open an http(s) URL in the user's default browser. */
export async function openUrl(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false, error: 'only http/https URLs can be opened' };
  let target;
  try { target = new URL(url).toString(); } catch { return { ok: false, error: 'invalid URL' }; }
  const r = await runPowerShell('Start-Process -FilePath $env:JARVIS_OPEN_TARGET', { JARVIS_OPEN_TARGET: target }, 15000);
  if (!r.ok) return { ok: false, error: (r.stderr || 'could not start the browser').trim().slice(0, 300), url: target };
  return { ok: true, url: target };
}

/* --------------------------------- apps --------------------------------- */

const VIDEO_EDITORS = 'CapCut, DaVinci Resolve, Adobe Premiere Pro, Shotcut, OpenShot, Clipchamp, Filmora, VEGAS Pro, Kdenlive, HitFilm, Movavi, VideoPad, VSDC, Lightworks';
const VIDEO_EDITOR_RE = /\b(capcut|davinci|da\s*vinci|resolve|shotcut|openshot|clipchamp|filmora|vegas|premiere|kdenlive|hitfilm|movavi|videopad|video\s*pad|vsdc|lightworks)\b/i;

/** Explicit spoken names -> patterns that must match an installed app entry's name. */
const APP_ALIASES = [
  [/^(?:my\s+)?(?:vs\s*code|vscode|visual\s+studio\s+code|code\s+editor)$/i, /^visual studio code$/i],
  [/^(?:google\s+)?chrome$/i, /^google chrome$/i],
  [/^(?:microsoft\s+)?edge$/i, /^microsoft edge$/i],
  [/^brave(?:\s+browser)?$/i, /^brave$/i],
  [/^(?:mozilla\s+)?firefox(?:\s+browser)?$/i, /firefox/i],
  [/^(?:file\s+explorer|explorer|files|file\s+manager|my\s+files)$/i, /^file explorer$/i],
  [/^(?:notepad(?:\+\+)?|text\s+editor|note\s*pad)$/i, /^notepad/i],
  [/^terminal$/i, /^terminal$/i],
  [/^(?:windows\s+)?powershell(?:\s+ise)?$/i, /powershell/i],
  [/^(?:command\s+prompt|cmd)$/i, /command prompt/i],
  [/^(?:calculator|calc)$/i, /^calculator/i],
  [/^word(?:\s+processor)?$/i, /^word$/i],
  [/^(?:excel|spreadsheets?)$/i, /^excel$/i],
  [/^(?:powerpoint|slides?)$/i, /^powerpoint$/i],
  [/^kicad(?:\s+10(?:\.0)?)?$/i, /^kicad 10/i],
  [/^(?:pcb\s+editor|pcbnew|pcb\s+layout)$/i, /pcb editor|pcbnew/i],
  [/^(?:schematic\s+editor|eeschema|e\s+schema|schematic)$/i, /schematic editor|eeschema/i],
  [/^(?:drawing\s+sheet\s+editor|pl_editor)$/i, /drawing sheet editor/i],
];

const stripAppWords = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9+#. ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Pure app matcher (exported for tests). Returns the best matching entry or null. */
export function matchApp(query, catalogue = []) {
  const q = stripAppWords(query).replace(/^(?:the|my|a|an)\s+/, '').replace(/\s+(?:app|application|program)$/, '').trim();
  if (!q || !catalogue.length) return null;
  const list = [...catalogue].sort((a, b) => (a.kind === 'lnk' ? 0 : 1) - (b.kind === 'lnk' ? 0 : 1));
  for (const [aliasRe, nameRe] of APP_ALIASES) {
    if (aliasRe.test(q)) {
      const hits = list.filter(e => nameRe.test(e.name)).sort((a, b) => a.name.length - b.name.length);
      if (hits.length) return hits[0];
    }
  }
  const qt = q.split(' ').filter(Boolean);
  const norm = (s) => stripAppWords(s).replace(/\s+/g, ' ');
  let best = null, bestScore = 0;
  for (const e of list) {
    const n = norm(e.name);
    if (!n) continue;
    let score = 0;
    if (n === q) score = 100;
    else if (n.startsWith(q + ' ') || q.startsWith(n + ' ')) score = 85 - Math.abs(n.length - q.length) / 10;
    else if (qt.length && qt.every(t => n.split(' ').some(w => w === t || (t.length >= 3 && w.startsWith(t))))) score = 70 + qt.length;
    else {
      const nt = n.split(' ').filter(w => w.length >= 3);
      const overlap = qt.filter(t => t.length >= 3 && nt.some(w => w === t)).length;
      if (overlap && overlap >= Math.min(qt.length, 2)) score = 40 + overlap * 8 - Math.abs(n.length - q.length) / 20;
    }
    if (score > bestScore) { bestScore = score; best = { ...e, score }; }
  }
  return best && best.score >= 40 ? best : null;
}

/** Find an installed video editor; explicit name wins, otherwise any known editor. */
export function matchVideoEditor(query, catalogue = []) {
  const q = stripAppWords(query);
  const list = catalogue.filter(e => VIDEO_EDITOR_RE.test(e.name + ' ' + (e.target || '')));
  if (!list.length) return null;
  if (q) {
    const named = list.find(e => {
      const m = VIDEO_EDITOR_RE.exec(q);
      return m && (e.name + ' ' + (e.target || '')).toLowerCase().includes(m[1].replace(/\s+/g, ' '));
    });
    const direct = list.find(e => { const m = VIDEO_EDITOR_RE.exec(e.name); return m && q.includes(m[1].toLowerCase()); });
    if (named || direct) return named || direct;
  }
  return [...list].sort((a, b) => (a.kind === 'lnk' ? 0 : 1) - (b.kind === 'lnk' ? 0 : 1))[0];
}

export function videoEditorCandidates(catalogue = []) {
  return catalogue.filter(e => VIDEO_EDITOR_RE.test(e.name + ' ' + (e.target || ''))).map(e => e.name);
}

const CATALOGUE_PS = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$out = New-Object System.Collections.ArrayList
foreach ($a in Get-StartApps) {
  [void]$out.Add(@{ name = [string]$a.Name; kind = 'start'; id = [string]$a.AppID })
}
$sh = New-Object -ComObject WScript.Shell
$menus = @("$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs", "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs")
foreach ($m in $menus) {
  if (Test-Path -LiteralPath $m) {
    Get-ChildItem -LiteralPath $m -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {
      $s = $sh.CreateShortcut($_.FullName)
      [void]$out.Add(@{ name = [string]$_.BaseName; kind = 'lnk'; id = [string]$_.FullName; target = [string]$s.TargetPath; args = [string]$s.Arguments })
    }
  }
}
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
`;

/** Installed Start-menu apps + StartApps entries (lnk targets resolved). Cached. */
export async function listInstalledApps({ refresh = false } = {}) {
  const now = Date.now();
  if (!refresh && memCatalogue && now - memCatalogue.at < CATALOGUE_TTL) return memCatalogue.list;
  const file = path.join(paths.cache, 'apps.json');
  if (!refresh) {
    try {
      const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (disk && Array.isArray(disk.list) && disk.list.length && now - disk.at < CATALOGUE_FILE_TTL) {
        memCatalogue = disk;
        return disk.list;
      }
    } catch { /* no cache yet */ }
  }
  const r = await runPowerShell(CATALOGUE_PS, {}, 30000);
  let list = [];
  if (r.ok) {
    try { const parsed = JSON.parse(r.stdout.trim()); list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []; } catch (e) { log('apps', 'catalogue parse failed:', e.message); }
  } else {
    log('apps', 'catalogue scan failed:', r.stderr);
  }
  list = list.filter(e => e && e.name && e.id && !/^uninstall/i.test(e.name));
  if (list.length) {
    memCatalogue = { at: now, list };
    try { fs.writeFileSync(file, JSON.stringify(memCatalogue)); } catch { /* cache is best effort */ }
  }
  return list;
}

/** Start an app entry from the catalogue. */
export async function launchResolved(entry) {
  const env = { JARVIS_OPEN_TARGET: entry.id, JARVIS_OPEN_NAME: entry.name, JARVIS_APP_KIND: entry.kind };
  let script;
  if (entry.kind === 'lnk') {
    script = 'Start-Process -FilePath $env:JARVIS_OPEN_TARGET';
  } else {
    // StartApps AppIDs: "{KnownFolderGuid}\\relative\\path.exe" or an AUMID like "MSEdge" / "Microsoft.WindowsNotepad_...!App"
    script = `
$id = $env:JARVIS_OPEN_TARGET
if ($id -match '^\\{6D809377-6AF0-444B-8957-A3773F02200E\\}\\\\(.+)$') { Start-Process -FilePath (Join-Path $env:ProgramFiles $Matches[1]) }
elseif ($id -match '^\\{905E63B6-C1BF-494E-B29C-65B732D3D21A\\}\\\\(.+)$') { Start-Process -FilePath (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) $Matches[1]) }
elseif ($id -match '^\\{F38BF404-1D43-42F2-9305-67DE0B28FC23\\}\\\\(.+)$') { Start-Process -FilePath (Join-Path $env:WINDIR $Matches[1]) }
elseif ($id -match '^[A-Za-z]:\\\\' -or $id -match '^\\\\\\\\') { Start-Process -FilePath $id }
else { Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\\' + $id) }
`;
  }
  const r = await runPowerShell(script, env, 15000);
  if (!r.ok) return { ok: false, name: entry.name, error: (r.stderr || 'could not launch').trim().slice(0, 300) };
  return { ok: true, launched: true, name: entry.name, id: entry.id, kind: entry.kind };
}

/**
 * Open an app by spoken name. Resolves the real installed app first (so failures are
 * honest); falls back to treating a full path / .exe / known protocol as directly launchable.
 */
export async function launchApp(query) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: 'which app should I open?' };
  const catalogue = await listInstalledApps();
  // A browser name with a URL is a URL request, not an app launch.
  const app = matchApp(q, catalogue);
  if (app) return launchResolved(app);
  if (/^[a-z]:\\/i.test(q) || /\.(exe|lnk|bat|cmd|msc)$/i.test(q)) {
    const r = await runPowerShell('Start-Process -FilePath $env:JARVIS_OPEN_TARGET', { JARVIS_OPEN_TARGET: q }, 15000);
    if (r.ok) return { ok: true, launched: true, name: q, id: q, kind: 'path' };
    return { ok: false, name: q, error: (r.stderr || 'could not launch').trim().slice(0, 300) };
  }
  if (/^[a-z][a-z0-9+.-]+:/i.test(q)) {
    const r = await runPowerShell('Start-Process -FilePath $env:JARVIS_OPEN_TARGET', { JARVIS_OPEN_TARGET: q }, 15000);
    if (r.ok) return { ok: true, launched: true, name: q, id: q, kind: 'scheme' };
    return { ok: false, name: q, error: (r.stderr || 'could not launch').trim().slice(0, 300) };
  }
  return { ok: false, error: `I could not find an installed app called "${q}".`, catalogueSize: catalogue.length };
}
