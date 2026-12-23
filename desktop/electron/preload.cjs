// Bridge between the transparent overlay host and the HUD page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvisOverlay', {
  host: 'electron',
  version: process.versions.electron,
  setInteractive: (on) => ipcRenderer.send('overlay:interactive', !!on),
  cursor: () => ipcRenderer.sendSync('overlay:cursor'),
  onVoice: (cb) => ipcRenderer.on('overlay:voice', () => { if (typeof cb === 'function') cb(); }),
  // Minimise to / restore from the ITACHI-style ambient voice line.
  setMinimized: (on) => ipcRenderer.invoke('overlay:set-minimized', !!on),
  onToggleMinimize: (cb) => ipcRenderer.on('overlay:toggle-minimize', () => { if (typeof cb === 'function') cb(); }),
  onExitVoice: (cb) => ipcRenderer.on('overlay:exit-voice', () => { if (typeof cb === 'function') cb(); }),
  hide: () => ipcRenderer.send('overlay:hide'),
  show: () => ipcRenderer.send('overlay:show'),
  reportGpu: (info) => ipcRenderer.send('overlay:gpu', info),
  log: (message) => ipcRenderer.send('overlay:log', String(message))
});
