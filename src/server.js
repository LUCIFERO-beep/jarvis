import http from 'node:http';
import { createServer } from './api/server.js';
import { paths, Settings, log } from './config.js';
import { bus } from './core/events.js';
import { connectAll, stopAll } from './mcp/manager.js';
import { syncNow } from './cloud/sync.js';
import { pruneCache } from './storage/manager.js';
import { version } from './updater/manager.js';
import { computerAvailable } from './computer/index.js';
import { startScheduler, stopScheduler } from './features/scheduler.js';
import { ensureLocalAi } from './core/local-ai.js';
import { sessions } from './memory/store.js';

const PORT = Number(process.env.JARVIS_PORT || 7700);
const HOST = process.env.JARVIS_HOST || '127.0.0.1';

// Single RAM chat: every boot starts clean - the chat from the last run never survives a restart.
const purgedAtBoot = sessions.clear();
const handler = createServer();
const server = http.createServer((req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  handler(req, res);
});

server.listen(PORT, HOST, async () => {
  log('core', `J.A.R.V.I.S ${version} listening on http://${HOST}:${PORT}`);
  log('core', `data root: ${paths.root}`);
  log('core', `single RAM chat: cleared ${purgedAtBoot} old session(s) at boot`);
  const settings = Settings.load();
  if ((settings.providers || []).length) log('core', `${settings.providers.length} provider(s) configured`);
  else log('core', 'no providers yet - open Providers in the UI');
  // Warm the computer-use driver check (imports pyautogui/Pillow/win32/uiautomation in Python)
  // shortly after boot so the first Computer view or tool call does not wait for it.
  setTimeout(() => { computerAvailable().catch(() => {}); }, 1500);
  connectAll().then(r => { if (r.length) log('mcp', 'autoconnect', r.map(x => `${x.id}:${x.ok ? 'ok' : x.error}`).join(' ')); }).catch(() => {});
  // Local AI self-heal: keep configured local Ollama answering so chat and voice
  // never go silent when the model server was stopped or the PC rebooted.
  ensureLocalAi().then(a => { if (a.length) log('ai', 'local-ai boot check', JSON.stringify(a)); }).catch(() => {});
  setInterval(() => { ensureLocalAi().catch(() => {}); }, 60_000).unref();
  // Automation feature: run due scheduled tasks (the timer schedules itself).
  startScheduler();
  setInterval(() => { try { pruneCache(96, Settings.load().storage.cacheQuotaMb); } catch {} }, 6 * 3600e3).unref();
  setInterval(() => {
    const s = Settings.load();
    if (s.storage.syncIntervalMinutes > 0) syncNow().catch(e => log('sync', e.message));
  }, Math.max(5, Settings.load().storage.syncIntervalMinutes) * 60e3).unref();
});

bus.emit('core.ready', { version });

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log('core', 'shutting down - clearing the single RAM chat');
    try { sessions.clear(); } catch { }
    stopAll();
    stopScheduler();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}

process.on('uncaughtException', (e) => log('core', 'uncaught', e.stack || e.message));
process.on('unhandledRejection', (e) => log('core', 'unhandled', String(e)));
