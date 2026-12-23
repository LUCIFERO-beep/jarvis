// J.A.R.V.I.S transparent desktop overlay (Electron host).
// Draws the HUD over the real desktop like ITACHI's Spatial overlay: everything the page
// does not paint stays transparent, and empty areas pass clicks through to the desktop.
const { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const APP_URL = 'http://127.0.0.1:7700/';
const HEALTH_URL = APP_URL + 'api/health';
const DATA_DIR = process.env.JARVIS_DATA_DIR || 'C:\\JARVIS_DATA';
const LOG_DIR = path.join(ROOT, 'logs');
const SERVER_LOG = path.join(LOG_DIR, 'desktop-server.log');
const OVERLAY_LOG = path.join(LOG_DIR, 'overlay.log');

function log(line) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(OVERLAY_LOG, new Date().toISOString() + ' ' + line + '\n');
  } catch { }
}

// The overlay keeps its own Chromium profile so single-instance and storage are stable.
app.setPath('userData', path.join(process.env.LOCALAPPDATA || path.join(ROOT, '.data'), 'JARVIS', 'ElectronApp'));
app.setAppUserModelId('com.jarvis.desktop');

// Prefer the discrete NVIDIA GPU. The Windows per-app preference is also written by JARVIS.exe
// (HKCU\Software\Microsoft\DirectX\UserGpuPreferences); these switches cover the rest.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('use-angle', 'd3d11');
app.commandLine.appendSwitch('force_high_performance_gpu');
// Voice mode speaks replies through the OS speech voices (Windows SAPI) without a click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null;
  let interactive = false;
  let serverProc = null;
  let helperProc = null;
  let quitting = false;
  // Minimised (ITACHI ambient-line) state: the window shrinks to a small always-on-top strip
  // at the top-centre of the primary display and the page paints only the voice line.
  let minimized = false;

  // Full-screen cockpit rect, or the small ambient strip (DIP = page CSS pixels).
  function ambientRect() {
    const d = screen.getPrimaryDisplay();
    const wa = d.workArea || d.bounds;
    const width = Math.max(240, Math.min(300, Math.round(wa.width * 0.15)));
    const height = 58;
    return {
      x: Math.round(wa.x + (wa.width - width) / 2),
      y: Math.round(wa.y + 5),
      width, height
    };
  }
  function applyBounds() {
    if (!win || win.isDestroyed()) return;
    const b = minimized ? ambientRect() : screen.getPrimaryDisplay().bounds;
    win.setBounds(b);
    log('bounds: ' + (minimized ? 'minimized ' : 'full ') + JSON.stringify(b));
  }

  app.on('before-quit', () => { quitting = true; log('before-quit'); });

  // Speech recognition helper: Electron's Chromium has no speech service keys ("network"
  // error), while Edge ships with a working one for English and Tamil. A hidden, off-screen
  // Edge app page polls /api/voice/helper/next and reports recognised text.
  function findEdge() {
    return [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ].find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  }

  function killVoiceHelper() {
    if (helperProc && helperProc.pid) {
      try { spawnSync('taskkill', ['/PID', String(helperProc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 4000 }); } catch { }
    }
    helperProc = null;
  }

  function startVoiceHelper() {
    const edge = findEdge();
    if (!edge) { log('voice helper: Edge not found; voice input will use the browser engine'); return; }
    const profile = path.join(process.env.LOCALAPPDATA || path.join(ROOT, '.data'), 'JARVIS', 'EdgeVoice');
    try { fs.mkdirSync(profile, { recursive: true }); } catch { }
    // Remove a stale helper left by an earlier session (same dedicated profile).
    try {
      spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -match 'JARVIS\\\\EdgeVoice' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
      ], { stdio: 'ignore', windowsHide: true, timeout: 6000 });
    } catch { }
    const args = [
      '--app=' + APP_URL + 'voice-helper.html',
      '--user-data-dir=' + profile,
      '--window-size=420,260',
      '--window-position=-32000,-32000',
      '--use-fake-ui-for-media-stream',
      '--no-first-run', '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=msEdgeSidebarV2,CalculateNativeWinOcclusion',
      '--mute-audio'
    ];
    try {
      helperProc = spawn(edge, args, { stdio: 'ignore', detached: false });
      helperProc.on('error', (err) => log('voice helper spawn failed: ' + err.message));
      log('voice helper started pid=' + helperProc.pid);
      // The helper only needs to exist to own the speech engine; hide its window as soon
      // as it appears so it never keeps focus or shows up on screen. Recognition keeps
      // running while hidden (timers are unthrottled by the switches above).
      const hide = `Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class JH {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  public static int Hide(string part) {
    int n = 0;
    EnumWindows((h, l) => { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); if (sb.ToString().IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0) { ShowWindow(h, 0); n++; } return true; }, IntPtr.Zero);
    return n;
  }
}
"@
for ($i = 0; $i -lt 150; $i++) { if ([JH]::Hide('J.A.R.V.I.S speech helper') -gt 0) { break }; Start-Sleep -Milliseconds 80 }`;
      setTimeout(() => {
        try { spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hide], { stdio: 'ignore', windowsHide: true }); } catch { }
      }, 1200);
    } catch (err) {
      log('voice helper failed: ' + err.message);
    }
  }

  function healthy() {
    return new Promise((resolve) => {
      const req = http.get(HEALTH_URL, { timeout: 700 }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
    });
  }

  function findNode() {
    const names = ['node.exe', 'node'];
    for (const dir of (process.env.PATH || '').split(';')) {
      if (!dir) continue;
      for (const name of names) {
        const candidate = path.join(dir, name);
        try { if (fs.statSync(candidate).isFile()) return candidate; } catch { }
      }
    }
    return 'node';
  }

  async function ensureServer() {
    if (await healthy()) return true;
    try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch { }
    let out = 'ignore';
    try { out = fs.openSync(SERVER_LOG, 'a'); } catch { }
    const node = findNode();
    log('starting server: ' + node + ' src/server.js');
    serverProc = spawn(node, ['src/server.js'], {
      cwd: ROOT,
      env: { ...process.env, JARVIS_DATA_DIR: DATA_DIR, JARVIS_QUIET: '1' },
      windowsHide: true,
      stdio: ['ignore', out, out]
    });
    serverProc.on('error', (err) => log('server spawn failed: ' + err.message));
    for (let i = 0; i < 80; i++) {
      if (await healthy()) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  }

  function setInteractive(on) {
    if (!win || win.isDestroyed() || on === interactive) return;
    interactive = on;
    if (on) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
    log('mouse capture: ' + (on ? 'on (HUD)' : 'off (desktop)'));
  }

  function createWindow() {
    const b = screen.getPrimaryDisplay().bounds;
    win = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height,
      title: 'J.A.R.V.I.S',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        spellcheck: false
      }
    });
    Menu.setApplicationMenu(null);
    win.removeMenu();

    win.webContents.setWindowOpenHandler(({ url }) => {
      try { shell.openExternal(url); } catch { }
      return { action: 'deny' };
    });

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      // Like ITACHI's overlay the cockpit sits above normal windows; empty paint areas still
      // pass clicks and wheel input through to whatever is underneath.
      win.setAlwaysOnTop(true, 'screen-saver');
      win.show();
      setInteractive(false);
      win.setIgnoreMouseEvents(true, { forward: true });
      interactive = false;
    });

    win.on('close', (event) => {
      // Alt+F4 or a close request only hides the cockpit; the host keeps running so
      // Ctrl+Alt+Shift+H / Ctrl+Alt+J / the launcher can bring it back without restarting the helper.
      if (quitting) return;
      event.preventDefault();
      win.hide();
      log('close requested: hidden');
    });
    win.on('closed', () => { win = null; log('window closed'); });
    win.loadURL(APP_URL + '?overlay=1');

    screen.on('display-metrics-changed', applyBounds);
    screen.on('display-added', applyBounds);
    screen.on('display-removed', applyBounds);
  }

  async function dumpGpu() {
    try {
      const info = await app.getGPUInfo('complete');
      const features = app.getGPUFeatureStatus();
      const out = { electron: process.versions.electron, chrome: process.versions.chrome, gpu: info, features };
      fs.mkdirSync(LOG_DIR, { recursive: true });
      fs.writeFileSync(path.join(LOG_DIR, 'gpu-info.json'), JSON.stringify(out, null, 2));
      const devices = (info.gpuDevice || []).map((d) => d.deviceString || d.deviceId).join(' | ');
      log('gpu devices: ' + (devices || 'unknown') + '; features: ' + JSON.stringify(features));
    } catch (err) {
      log('gpu info failed: ' + err.message);
    }
  }

  ipcMain.on('overlay:interactive', (event, on) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) return;
    setInteractive(!!on);
  });
  // Hit-testing needs the cursor even while the window ignores the mouse: hand the page
  // the cursor position in window CSS pixels so it can elementFromPoint() it itself.
  ipcMain.on('overlay:cursor', (event) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) { event.returnValue = null; return; }
    try {
      const p = screen.getCursorScreenPoint();
      const b = win.getContentBounds();
      const d = screen.getDisplayNearestPoint(p);
      event.returnValue = { x: p.x - b.x, y: p.y - b.y, w: b.width, h: b.height, scale: d.scaleFactor };
    } catch { event.returnValue = null; }
  });
  ipcMain.on('overlay:gpu', (event, info) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) return;
    log('webgl renderer: ' + JSON.stringify(info));
    try {
      const file = path.join(LOG_DIR, 'gpu-webgl.json');
      fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...info }, null, 2));
    } catch { }
  });
  ipcMain.on('overlay:log', (event, message) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) return;
    log('page: ' + String(message).slice(0, 500));
  });
  // Minimise to / restore from the ITACHI-style ambient line (invoked by the page buttons,
  // the hide button and the global hotkey relayed through the page).
  ipcMain.handle('overlay:set-minimized', (event, on) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) return false;
    minimized = !!on;
    interactive = false;
    win.setIgnoreMouseEvents(true, { forward: true });
    applyBounds();
    return minimized;
  });
  // Reveal the overlay again (permission prompt while hidden/minimized).
  ipcMain.on('overlay:show', (event) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) return;
    showOverlay();
    log('shown by page request');
  });
  // Hide the overlay completely (Ctrl+Alt+Shift+X, or Alt+F4 on the window).
  ipcMain.on('overlay:hide', (event) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id) return;
    win.hide();
    log('hidden by page request');
  });

  function showOverlay() {
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    win.setAlwaysOnTop(true, 'screen-saver');
    applyBounds();
    win.focus();
    interactive = false;
    win.setIgnoreMouseEvents(true, { forward: true });
  }

  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    showOverlay();
  });

  app.whenReady().then(async () => {
    const ok = await ensureServer();
    if (!ok) {
      dialog.showErrorBox('J.A.R.V.I.S', 'The local server did not start. See logs\\desktop-server.log.');
      app.quit();
      return;
    }
    createWindow();
    startVoiceHelper();
    const reg = (accel, fn) => {
      let ok = false;
      try { ok = globalShortcut.register(accel, fn); } catch (err) { log('hotkey ' + accel + ' threw: ' + err.message); }
      log('hotkey ' + accel + (ok ? ' registered' : ' FAILED to register (taken by another app?)'));
    };
    // Ctrl+Alt+H/X/V are the ITACHI app's global hotkeys (also installed here), so JARVIS
    // uses its own Ctrl+Alt+Shift combos; Ctrl+Alt+J is an extra talk alias.
    // ITACHI parity: the cockpit hotkey collapses the HUD to the small ambient line at the
    // top edge and brings it back; it no longer makes the assistant disappear entirely.
    reg('Control+Alt+Shift+H', () => {
      if (!win || win.isDestroyed()) return;
      log('hotkey: Ctrl+Alt+Shift+H');
      if (!win.isVisible()) showOverlay();
      win.webContents.send('overlay:toggle-minimize');
    });
    reg('Control+Alt+Shift+X', () => {
      log('hotkey: Ctrl+Alt+Shift+X');
      if (win && !win.isDestroyed()) win.hide();
    });
    reg('Control+Alt+Shift+E', () => {
      log('hotkey: Ctrl+Alt+Shift+E');
      if (!win || win.isDestroyed()) return;
      if (!win.isVisible()) showOverlay();
      win.webContents.send('overlay:exit-voice');
    });
    const talk = (name) => () => {
      if (!win || win.isDestroyed()) return;
      log('hotkey: ' + name);
      if (!win.isVisible()) showOverlay();
      win.webContents.send('overlay:voice');
    };
    reg('Control+Alt+Shift+V', talk('Ctrl+Alt+Shift+V'));
    reg('Control+Alt+J', talk('Ctrl+Alt+J'));
    setTimeout(dumpGpu, 2500);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    killVoiceHelper();
    if (serverProc && !serverProc.killed) {
      // The server is shared with browser use; leave it running like the Edge launcher does.
    }
  });
  process.on('uncaughtException', (err) => log('uncaught: ' + (err && err.stack || err)));
}
