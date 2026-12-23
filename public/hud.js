/* J.A.R.V.I.S HUD visuals — aperture iris and isometric core-load field (ITACHI app style).
   Real data only: the iris speeds up while streaming/listening; the core field plots live per-core load. */
'use strict';
(() => {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const dpr = () => Math.min(window.devicePixelRatio || 1, 2);
  let busyTarget = 0, busy = 0;
  let raf = 0;

  /* ------------------------------- aperture iris ------------------------------ */
  /* #hudEye is owned by eye.js (WebGL2 port of ITACHI's Aperture/Oculus). The old 2d iris is retired. */
  const eyeEl = null;
  const ex = null;
  let eyeW = 0, eyeH = 0;
  function fitEye() {
    if (!eyeEl) return;
    const r = eyeEl.getBoundingClientRect();
    eyeW = Math.max(40, Math.round(r.width)); eyeH = Math.max(40, Math.round(r.height));
    eyeEl.width = Math.round(eyeW * dpr()); eyeEl.height = Math.round(eyeH * dpr());
  }
  function drawEye(t) {
    if (!ex) return;
    const w = eyeW, h = eyeH;
    ex.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    ex.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.47;
    const spin = t * (0.06 + busy * 1.15);
    const glow = 0.55 + busy * 0.45;

    // outer thin ring + tick marks
    ex.save();
    ex.strokeStyle = `rgba(120,215,255,${0.55 + busy * 0.3})`;
    ex.lineWidth = 1;
    ex.beginPath(); ex.arc(cx, cy, R, 0, Math.PI * 2); ex.stroke();
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * Math.PI * 2 + spin * 0.15;
      const long = i % 6 === 0;
      const r1 = R * (long ? 0.93 : 0.96), r2 = R * 1.015;
      ex.globalAlpha = long ? 0.85 : 0.35;
      ex.beginPath();
      ex.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ex.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ex.stroke();
    }
    ex.restore();

    // rotating bright arcs at several radii
    const arcs = [
      { r: 0.90, s: 1, len: 0.9, off: 0.2, wdt: 2.2, col: '#8fe4ff' },
      { r: 0.84, s: -1.4, len: 0.55, off: 2.1, wdt: 1.4, col: '#5fd8ff' },
      { r: 0.78, s: 2.1, len: 1.3, off: 4.0, wdt: 1.2, col: '#bff0ff' },
      { r: 0.70, s: -0.8, len: 2.2, off: 1.0, wdt: 1, col: '#58c7f2' },
      { r: 0.62, s: 3.0, len: 0.4, off: 3.2, wdt: 2, col: '#9fe6ff' },
    ];
    ex.save();
    ex.shadowColor = 'rgba(80,200,255,.9)';
    for (const a of arcs) {
      ex.globalAlpha = 0.35 + 0.5 * glow;
      ex.strokeStyle = a.col; ex.lineWidth = a.wdt;
      ex.shadowBlur = 6 + busy * 10;
      const st = a.off + spin * a.s * 0.55;
      ex.beginPath(); ex.arc(cx, cy, R * a.r, st, st + a.len); ex.stroke();
      ex.beginPath(); ex.arc(cx, cy, R * a.r, st + Math.PI, st + Math.PI + a.len * 0.55); ex.stroke();
    }
    ex.restore();

    // rotating dashed ring
    ex.save();
    ex.strokeStyle = 'rgba(110,205,250,.55)'; ex.lineWidth = 1;
    ex.setLineDash([2, 7]); ex.lineDashOffset = -spin * 40;
    ex.beginPath(); ex.arc(cx, cy, R * 0.54, 0, Math.PI * 2); ex.stroke();
    ex.restore();

    // iris body
    const grad = ex.createRadialGradient(cx, cy, R * 0.12, cx, cy, R * 0.62);
    grad.addColorStop(0, '#071a2e');
    grad.addColorStop(0.55, '#0b2b47');
    grad.addColorStop(0.86, '#071c33');
    grad.addColorStop(1, 'rgba(6,20,38,0)');
    ex.fillStyle = grad;
    ex.beginPath(); ex.arc(cx, cy, R * 0.62, 0, Math.PI * 2); ex.fill();

    // iris radial fibres
    ex.save();
    ex.translate(cx, cy); ex.rotate(-spin * 0.35);
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const r1 = R * 0.28, r2 = R * (0.42 + 0.12 * (0.5 + 0.5 * Math.sin(i * 1.7)));
      ex.globalAlpha = 0.16 + 0.12 * Math.sin(i * 2.3 + t * 0.6);
      ex.strokeStyle = '#8fe4ff'; ex.lineWidth = 0.8;
      ex.beginPath();
      ex.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ex.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ex.stroke();
    }
    ex.restore();

    // inner lens rings
    ex.save();
    ex.strokeStyle = `rgba(160,235,255,${0.5 + busy * 0.4})`;
    ex.lineWidth = 1.2;
    ex.beginPath(); ex.arc(cx, cy, R * 0.30, 0, Math.PI * 2); ex.stroke();
    ex.strokeStyle = 'rgba(95,216,255,.75)'; ex.lineWidth = 2;
    ex.beginPath(); ex.arc(cx, cy, R * 0.22, spin * 1.3, spin * 1.3 + Math.PI * 0.9); ex.stroke();
    ex.beginPath(); ex.arc(cx, cy, R * 0.22, spin * 1.3 + Math.PI, spin * 1.3 + Math.PI * 1.5); ex.stroke();
    ex.restore();

    // pupil
    const pup = ex.createRadialGradient(cx, cy, 0, cx, cy, R * 0.19);
    pup.addColorStop(0, '#020810'); pup.addColorStop(0.75, '#05121f'); pup.addColorStop(1, '#0a2438');
    ex.fillStyle = pup;
    ex.beginPath(); ex.arc(cx, cy, R * 0.19, 0, Math.PI * 2); ex.fill();
    ex.strokeStyle = `rgba(130,225,255,${0.55 + busy * 0.4})`; ex.lineWidth = 1;
    ex.beginPath(); ex.arc(cx, cy, R * 0.19, 0, Math.PI * 2); ex.stroke();
    // highlight glint
    ex.fillStyle = `rgba(220,248,255,${0.5 + busy * 0.3})`;
    ex.beginPath(); ex.arc(cx - R * 0.085, cy - R * 0.095, R * 0.045, 0, Math.PI * 2); ex.fill();
    ex.fillStyle = 'rgba(20,80,130,.8)';
    ex.beginPath(); ex.arc(cx + R * 0.075, cy + R * 0.07, R * 0.03, 0, Math.PI * 2); ex.fill();

    // corner brackets like the app's framing
    ex.strokeStyle = 'rgba(110,205,250,.5)'; ex.lineWidth = 1.5;
    const b = R * 1.06, t1 = R * 0.14;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const px = cx + sx * b, py = cy + sy * b;
      ex.beginPath(); ex.moveTo(px - sx * t1, py); ex.lineTo(px, py); ex.lineTo(px, py - sy * t1); ex.stroke();
    }
  }

  /* --------------------------- isometric core-load field --------------------- */
  const coreEl = document.getElementById('coresCanvas');
  const cxs = coreEl ? coreEl.getContext('2d') : null;
  let cw = 0, ch = 0;
  const history = []; // arrays of per-core loads, newest last
  const MAX_HISTORY = 11;
  function fitCores() {
    if (!coreEl) return;
    const r = coreEl.getBoundingClientRect();
    cw = Math.max(60, Math.round(r.width)); ch = Math.max(60, Math.round(r.height));
    coreEl.width = Math.round(cw * dpr()); coreEl.height = Math.round(ch * dpr());
  }
  function isoBar(ctx, px, py, half, height, alpha) {
    if (height < 1) height = 1;
    const hh = half * 0.5;
    const topY = py - height;
    // left face
    ctx.globalAlpha = alpha;
    let g = ctx.createLinearGradient(px - half, topY, px - half, py + hh);
    g.addColorStop(0, 'rgba(170,230,255,.95)'); g.addColorStop(0.5, 'rgba(70,160,230,.85)'); g.addColorStop(1, 'rgba(18,60,110,.75)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(px - half, topY);
    ctx.lineTo(px, topY + hh);
    ctx.lineTo(px, py + hh);
    ctx.lineTo(px - half, py);
    ctx.closePath(); ctx.fill();
    // right face
    g = ctx.createLinearGradient(px, topY, px + half, py + hh);
    g.addColorStop(0, 'rgba(95,190,250,.9)'); g.addColorStop(0.5, 'rgba(40,110,185,.82)'); g.addColorStop(1, 'rgba(10,40,80,.7)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(px + half, topY);
    ctx.lineTo(px, topY + hh);
    ctx.lineTo(px, py + hh);
    ctx.lineTo(px + half, py);
    ctx.closePath(); ctx.fill();
    // top diamond
    ctx.fillStyle = 'rgba(225,247,255,.95)';
    ctx.beginPath();
    ctx.moveTo(px, topY - hh);
    ctx.lineTo(px + half, topY);
    ctx.lineTo(px, topY + hh);
    ctx.lineTo(px - half, topY);
    ctx.closePath(); ctx.fill();
    ctx.globalAlpha = 1;
  }
  function drawCores() {
    if (!cxs) return;
    const w = cw, h = ch;
    cxs.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    cxs.clearRect(0, 0, w, h);
    const cur = history[history.length - 1];
    const n = cur ? cur.length : 16;
    const grid = n <= 16 ? 4 : Math.ceil(Math.sqrt(n));
    const half = Math.max(4, Math.min(w * 0.046, 10));
    const span = Math.min(w / (grid + 2.3), h * 0.9 / (grid + 1.6));
    const sx = span, sy = span * 0.52;
    // base origin so the cluster sits centred horizontally and low enough for tall bars
    const originX = w * 0.5 + 2, originY = h * 0.2;
    const maxH = h * 0.68;
    const proj = (gx, gy) => ({ x: originX + (gx - gy) * sx * 0.74 + (grid - 1) * 0, y: originY + (gx + gy - 1) * sy * 0.58 });

    // floor grid (diamond lattice)
    cxs.save();
    cxs.strokeStyle = 'rgba(95,190,250,.16)'; cxs.lineWidth = 1;
    const t = -0.45, b = grid - 0.55;
    cxs.beginPath();
    for (let i = 0; i < grid; i++) {
      const gy = i, gx = i;
      cxs.moveTo(...Object.values(proj(t, gy)));
      cxs.lineTo(...Object.values(proj(b, gy)));
      cxs.moveTo(...Object.values(proj(gx, t)));
      cxs.lineTo(...Object.values(proj(gx, b)));
    }
    cxs.stroke();
    cxs.restore();

    // bars: older history first, receding up-left, fading
    cxs.save();
    cxs.shadowColor = 'rgba(90,205,255,.85)';
    for (let k = Math.max(0, history.length - MAX_HISTORY); k < history.length; k++) {
      const loads = history[k];
      const age = history.length - 1 - k;
      const fade = age === 0 ? 1 : Math.max(0.1, 0.45 - age * 0.036);
      const shift = age * 2.0;
      for (let i = 0; i < loads.length && i < grid * grid; i++) {
        const gx = i % grid, gy = Math.floor(i / grid);
        const pt = proj(gx, gy);
        const hgt = Math.max(1.5, (loads[i] / 100) * maxH);
        cxs.shadowBlur = age === 0 ? 10 : 4;
        isoBar(cxs, pt.x - shift, pt.y - shift * 0.5, half * (age === 0 ? 1 : 0.92), hgt, fade);
      }
    }
    cxs.restore();
  }
  function pushSystem(sys) {
    const arr = sys && sys.cpu && Array.isArray(sys.cpu.coresUsage) ? sys.cpu.coresUsage : null;
    if (arr && arr.length) {
      history.push(arr.map(v => Math.max(0, Math.min(100, Number(v) || 0))));
      if (history.length > MAX_HISTORY) history.shift();
      drawCores();
    }
    updateHomePanels(sys);
    renderStorageCyls(sys);
    renderConnections();
  }

  /* ------------------------------- home panels ------------------------------- */
  const SEGS = 20;
  function segbar(el, pct) {
    if (!el) return;
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const lit = Math.round((p / 100) * SEGS);
    if (!el.dataset.segs) {
      el.innerHTML = Array.from({ length: SEGS }, () => '<i></i>').join('');
      el.dataset.segs = '1';
    }
    const kids = el.children;
    for (let i = 0; i < kids.length; i++) kids[i].className = i < lit ? 'on' : '';
  }
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtBytes = (b) => {
    if (b == null) return '—';
    const gb = b / 1073741824;
    return gb >= 100 ? Math.round(gb) + ' GB' : gb.toFixed(1) + ' GB';
  };
  function fmtRate(k) { return k == null ? '— KB/s' : (k >= 1024 ? (k / 1024).toFixed(1) + ' MB/s' : k + ' KB/s'); }
  function updateHomePanels(sys) {
    if (!sys) return;
    const cpu = sys.cpu || {}, mem = sys.mem || {}, gpu = sys.gpu, disks = sys.disks || [];
    const cDisk = disks.find(d => /^C:/i.test(d.drive)) || disks[0];
    segbar($('#stCpuBar'), cpu.usagePct); const sc = $('#stCpuVal'); if (sc) sc.textContent = Math.round(cpu.usagePct || 0) + '%';
    segbar($('#stMemBar'), mem.usedPct); const sm = $('#stMemVal'); if (sm) sm.textContent = Math.round(mem.usedPct || 0) + '%';
    const gPct = gpu ? gpu.util : 0;
    segbar($('#stGpuBar'), gPct);
    const sg = $('#stGpuVal'); if (sg) sg.textContent = gpu ? `${gpu.util}% · ${gpu.tempC != null ? gpu.tempC + '°C' : 'n/a'}` : 'n/a';
    const dPct = cDisk ? Math.round((1 - cDisk.free / cDisk.total) * 100) : 0;
    segbar($('#stDiskBar'), dPct);
    const sd = $('#stDiskVal'); if (sd) sd.textContent = cDisk ? fmtBytes(cDisk.free) + ' free' : '—';
    const sdLbl = $('#stDiskLabel span'); if (sdLbl) sdLbl.textContent = 'Drive ' + (cDisk ? cDisk.drive.replace(':', '') : 'C');
    const dn = $('#stDown'), up = $('#stUp');
    if (dn) dn.textContent = sys.net ? fmtRate(sys.net.downKbps) : '—';
    if (up) up.textContent = sys.net ? fmtRate(sys.net.upKbps) : '—';
    const cm = $('#coreMeta'); if (cm) cm.textContent = `${cpu.cores || '—'} threads`;
    const bp = $('#pillBatt');
    if (bp) {
      const span = bp.querySelector('span');
      if (sys.battery) {
        span.textContent = `Battery ${sys.battery.chargePct}%${sys.battery.charging ? ' ⚡' : ''}`;
        bp.classList.toggle('low', sys.battery.chargePct <= 20 && !sys.battery.charging);
      } else span.textContent = 'Battery n/a';
    }
  }

  /* --------------------------------- storage --------------------------------- */
  function renderStorageCyls(sys) {
    const box = $('#storageCyls');
    if (!box || !sys) return;
    const disks = sys.disks || [];
    if (!disks.length) { box.innerHTML = '<div class="muted">No disks reported.</div>'; return; }
    const totalFree = disks.reduce((a, d) => a + d.free, 0);
    const meta = $('#storeMeta'); if (meta) meta.textContent = fmtBytes(totalFree) + ' free';
    const top = disks.slice(0, 4);
    box.innerHTML = top.map(d => {
      const usedPct = Math.max(0, Math.min(100, Math.round((1 - d.free / d.total) * 100)));
      const cells = 12;
      const lit = Math.max(1, Math.round((usedPct / 100) * cells));
      const cellsHtml = Array.from({ length: cells }, (_, i) => `<i class="${i < lit ? 'on' : ''}"></i>`).join('');
      return `<div class="cyl">
        <div class="cyl-tube">${cellsHtml}</div>
        <div class="cyl-name">${esc((d.drive || '').replace(':', ''))}</div>
        <div class="cyl-free">${esc(fmtBytes(d.free))}</div>
      </div>`;
    }).join('');
  }

  /* ------------------------------- connections ------------------------------- */
  const CONN_ICONS = {
    provider: '<path d="M12 3l7 4v10l-7 4-7-4V7z"/><path d="M12 12l7-4M12 12v9M12 12L5 8"/>',
    agents: '<circle cx="12" cy="8" r="3.2"/><path d="M5 20c.8-3.6 3.6-5.4 7-5.4s6.2 1.8 7 5.4"/>',
    skills: '<path d="M12 3l2.2 5.4L20 10l-5.2 2.2L13 18l-2.2-5.3L5 10l5.4-1.6z"/>',
    mcp: '<circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="12" cy="18" r="2.4"/><path d="M8.2 6h7.6M7 8.2l4 7.8M17 8.2l-4 7.8"/>',
    memory: '<ellipse cx="12" cy="6" rx="6.4" ry="2.8"/><path d="M5.6 6v6c0 1.6 2.9 2.8 6.4 2.8s6.4-1.2 6.4-2.8V6M5.6 12v6c0 1.6 2.9 2.8 6.4 2.8s6.4-1.2 6.4-2.8v-6"/>',
    sessions: '<path d="M4 5h16v11H9l-5 4z"/>',
    voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21"/>',
  };
  function renderConnections() {
    const box = $('#connGrid');
    if (!box) return;
    const s = state.settings || {};
    const provs = s.providers || [];
    const active = provs.find(p => p.id === s.activeProvider) || provs[0];
    const mcpLive = state.mcp.filter(m => m.live).length;
    const items = [
      ['provider', 'Provider', active ? `${active.label}` : 'Not set up', !!active],
      ['agents', 'Agents', `${state.agents.length} ready`, state.agents.length > 0],
      ['skills', 'Skills', state.skills.length ? `${state.skills.length} installed` : 'None yet', state.skills.length > 0],
      ['mcp', 'MCP', mcpLive ? `${mcpLive} live / ${state.mcp.length}` : (state.mcp.length ? 'Configured, offline' : 'Not set up'), mcpLive > 0],
      ['memory', 'Memory', state.memories != null ? `${state.memories} notes` : 'Local store ready', true],
      ['sessions', 'Chat memory', state.sessions.length ? '1 live · clears on shutdown' : 'RAM only · starts on first message', true],
    ];
    const ready = items.filter(i => i[3]).length;
    const meta = $('#connMeta'); if (meta) meta.textContent = `${ready} of ${items.length} ready`;
    box.innerHTML = items.map(([key, label, status, ok]) => `<div class="conn" title="${esc(status)}">
        <span class="conn-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${CONN_ICONS[key]}</svg></span>
        <span class="conn-t"><b>${esc(label)}</b><small class="${ok ? 'ok' : ''}">${esc(status)}</small></span>
      </div>`).join('');
  }

  /* --------------------------------- animation ------------------------------- */
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    busy += (busyTarget - busy) * Math.min(1, dt * 4);
    const t = now / 1000;
    if (eyeEl && eyeEl.offsetParent !== null) drawEye(reduce ? 3.2 : t);
    if (!reduce) raf = requestAnimationFrame(frame);
    else raf = 0;
  }
  function ensureLoop() {
    if (reduce) { if (eyeEl) drawEye(3.2); return; }
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }
  window.addEventListener('resize', () => { fitEye(); fitCores(); drawCores(); if (eyeEl) drawEye(performance.now() / 1000); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ensureLoop(); });

  window.JarvisHud = {
    pushSystem,
    refreshConnections: renderConnections,
    setBusy(on, kind) { busyTarget = on ? (kind === 'listen' ? 0.7 : 1) : (!on ? 0 : busyTarget); ensureLoop(); },
  };

  function init() {
    fitEye(); fitCores();
    // seed core field with zeros so the grid is visible before the first poll
    if (!history.length) { history.push(new Array(16).fill(0)); }
    drawCores();
    if (eyeEl) drawEye(reduce ? 3.2 : performance.now() / 1000);
    ensureLoop();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
