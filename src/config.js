import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_ROOT = process.platform === 'win32' ? 'C:\\JARVIS_DATA' : path.join(os.homedir(), 'JARVIS_DATA');
const ROOT = process.env.JARVIS_DATA_DIR || DEFAULT_ROOT;

function ensure(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export const paths = {
  get root() { return ensure(ROOT); },
  get config() { return ensure(path.join(ROOT, 'config')); },
  get data() { return ensure(path.join(ROOT, 'data')); },
  get cache() { return ensure(path.join(ROOT, 'cache')); },
  get logs() { return ensure(path.join(ROOT, 'logs')); },
  get skills() { return ensure(path.join(ROOT, 'skills')); },
  get backups() { return ensure(path.join(ROOT, 'backups')); },
  get projects() { return ensure(path.join(ROOT, 'projects')); },
  get models() { return ensure(path.join(ROOT, 'models')); },
  get db() { return path.join(ensure(path.join(ROOT, 'data')), 'jarvis.db'); },
  get settingsFile() { return path.join(ROOT, 'config', 'settings.json'); },
  get secretsFile() { return path.join(ROOT, 'config', 'secrets.enc'); },
  get keyFile() { return path.join(ROOT, 'config', 'vault.key'); },
};

export const DEFAULT_SETTINGS = {
  version: 1,
  assistantName: 'J.A.R.V.I.S',
  userName: 'Sir',
  voice: { enabled: false, rate: 1, pitch: 1, lang: 'en-US', mode: false, wake: true, speak: true },
  permissions: {
    allowShell: true,
    allowFileWrite: true,
    confirmDestructive: true,
    allowNetwork: true,
  },
  storage: {
    cloudProvider: 'local',
    syncIntervalMinutes: 15,
    cacheQuotaMb: 512,
    keepVersions: 20,
    chatBackup: true, // auto-snapshot the single RAM chat to the cloud sync target after each reply
  },
  providers: [],
  activeProvider: null,
  activeModel: null,
  agents: [],
  theme: 'cyan',
  mode: 'safe', // 'safe' = Computer Safe, 'unrestricted' = No Restriction, 'sharingan' = Sharingan (RE)
  tier: 'standard', // every mode has two forms: 'standard' or 'awakened' (Guard/Lockdown, Kira/Awakened, Mangekyō/Eternal)
  autonomy: { maxToolSteps: 8, autoApproveReadOnly: true },
  // Task router: simple requests stay on the active fast local model; complex, multi-step
  // and computer-use requests are reasoned through the strong model below. The default
  // points at the Arcode desktop app's local Freebuff bridge (DeepSeek V4.1 Flash).
  router: {
    enabled: true,
    mode: 'auto', // 'auto' (complex only) | 'always' | 'manual' (never)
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
  },
};

export class Settings {
  static load() {
    try {
      const raw = fs.readFileSync(paths.settingsFile, 'utf8');
      const parsed = JSON.parse(raw);
      return { ...structuredClone(DEFAULT_SETTINGS), ...parsed, permissions: { ...DEFAULT_SETTINGS.permissions, ...(parsed.permissions || {}) }, storage: { ...DEFAULT_SETTINGS.storage, ...(parsed.storage || {}) } };
    } catch {
      const fresh = structuredClone(DEFAULT_SETTINGS);
      Settings.save(fresh);
      return fresh;
    }
  }
  static save(settings) {
    const tmp = paths.settingsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, paths.settingsFile);
    return settings;
  }
}

export function log(scope, ...args) {
  const line = `[${new Date().toISOString()}] [${scope}] ${args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}`;
  try { fs.appendFileSync(path.join(paths.logs, 'jarvis.log'), line + '\n'); } catch {}
  if (process.env.JARVIS_QUIET !== '1') console.log(line);
}
