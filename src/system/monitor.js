import os from 'node:os';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { paths } from '../config.js';

const cache = new Map();
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

let lastCores = null;
let lastNet = null;

const ps = (cmd) => new Promise((resolve) => {
  execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true, timeout: 6000 }, (e, out) => resolve(e ? null : out.trim()));
});

/** Laptop battery and network throughput. Resolves null values when unavailable. */
async function powerAndNet() {
  if (process.platform !== 'win32') return { battery: null, net: null };
  const raw = await ps("$b=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; $rx=0; $tx=0; try { $rx=[double](Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Measure-Object ReceivedBytes -Sum).Sum; $tx=[double](Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Measure-Object SentBytes -Sum).Sum } catch {}; @{ charge = if ($b) { [int]$b.EstimatedChargeRemaining } else { $null }; plug = if ($b) { $b.BatteryStatus -ne 1 } else { $null }; rx = $rx; tx = $tx } | ConvertTo-Json -Compress");
  if (!raw) return { battery: null, net: null };
  let o; try { o = JSON.parse(raw); } catch { return { battery: null, net: null }; }
  const battery = o.charge != null ? { chargePct: Number(o.charge), charging: !!o.plug } : null;
  let net = null;
  const now = Date.now();
  if (o.rx != null && o.tx != null) {
    if (lastNet && now > lastNet.at) {
      const dt = (now - lastNet.at) / 1000;
      net = { downKbps: Math.max(0, Math.round((o.rx - lastNet.rx) / 1024 / dt)), upKbps: Math.max(0, Math.round((o.tx - lastNet.tx) / 1024 / dt)) };
    }
    lastNet = { at: now, rx: o.rx, tx: o.tx };
  }
  return { battery, net };
}

export async function systemSnapshot() {
  return cached('sys', 2000, async () => {
    const mem = { total: os.totalmem(), free: os.freemem(), used: os.totalmem() - os.freemem() };
    let disks = [];
    let gpu = null;
    if (process.platform === 'win32') {
      const raw = await ps("Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress");
      try {
        const arr = raw ? JSON.parse(raw) : [];
        disks = (Array.isArray(arr) ? arr : [arr]).filter(Boolean).map(d => ({ drive: d.DeviceID, total: Number(d.Size), free: Number(d.FreeSpace) }));
      } catch {}
      const nv = await new Promise((resolve) => {
        execFile('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (e, out) => resolve(e ? null : out.trim()));
      });
      if (nv) {
        const [name, total, used, util, temp] = nv.split(',').map(s => s.trim());
        gpu = { name, vramTotalMb: +total, vramUsedMb: +used, util: +util, tempC: +temp };
      }
    } else {
      try { const s = fs.statfsSync(paths.root); disks = [{ drive: '/', total: s.blocks * s.bsize, free: s.bavail * s.bsize }]; } catch {}
    }
    const load = os.loadavg();
    const cpu = os.cpus();
    const now = cpu.map(c => ({ idle: c.times.idle, total: c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle }));
    let coresUsage = null;
    if (lastCores && lastCores.length === now.length) {
      coresUsage = now.map((c, i) => {
        const p = lastCores[i];
        const dt = c.total - p.total;
        return dt > 0 ? Math.round(Math.max(0, Math.min(1, 1 - (c.idle - p.idle) / dt)) * 100) : 0;
      });
    }
    lastCores = now;
    const total = now.reduce((a, c) => a + c.total, 0);
    const idle = now.reduce((a, c) => a + c.idle, 0);
    const usagePct = coresUsage
      ? Math.round(coresUsage.reduce((a, b) => a + b, 0) / coresUsage.length)
      : (total ? Math.round((1 - idle / total) * 100) : 0);
    const extra = await cached('sys-extra', 2500, powerAndNet);
    return {
      at: Date.now(),
      host: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      uptimeSec: os.uptime(),
      cpu: { model: cpu[0]?.model, cores: cpu.length, load1: load[0], usagePct, coresUsage },
      mem: { ...mem, usedPct: Math.round((mem.used / mem.total) * 100) },
      disks,
      gpu,
      battery: extra?.battery || null,
      net: extra?.net || null,
      node: process.version,
      pid: process.pid,
      rssMb: Math.round(process.memoryUsage().rss / 1e6),
    };
  });
}

export async function topProcesses(limit = 12) {
  if (process.platform !== 'win32') return [];
  const raw = await ps(`Get-Process | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First ${limit} Id,ProcessName,@{n='memMb';e={[math]::Round($_.WorkingSet64/1MB,0)}} | ConvertTo-Json -Compress`);
  try {
    const arr = JSON.parse(raw || '[]');
    return (Array.isArray(arr) ? arr : [arr]).map(p => ({ id: p.Id, name: p.ProcessName, memMb: p.memMb }));
  } catch { return []; }
}

export async function killProcess(id) {
  if (process.platform !== 'win32') return { ok: false, error: 'windows only' };
  const out = await ps(`Stop-Process -Id ${Number(id)} -Force; 'done'`);
  return { ok: out === 'done' };
}
