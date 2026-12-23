// Overlay behaviour for the Electron host: per-pixel click-through and GPU report.
// Visible HUD panels capture the mouse; transparent gaps let the desktop take the click.
(() => {
  const api = window.jarvisOverlay;
  if (!api) return;

  document.documentElement.classList.add('overlay-host');

  const HIT = [
    '.hud-panel', '.panel-flat', '.wgt', '.dock', '.topbar', '.modal', '.toast',
    '.viewhead', '.settings-card', '#hudEye', '#ambientLine',
    'button', 'a', 'input', 'textarea', 'select', 'option', 'label', 'summary',
    '[contenteditable="true"]', '[role="button"]', '[role="tab"]'
  ].join(',');

  let over = false;
  let raf = 0;
  let lastX = 0;
  let lastY = 0;

  function interactiveAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return !!(el && el.closest(HIT));
  }

  function apply(x, y) {
    const on = interactiveAt(x, y);
    if (on !== over) {
      over = on;
      api.setInteractive(on);
      document.body.classList.toggle('pointer-on', on);
    }
  }

  // The OS only forwards mouse moves once the window accepts the mouse, so poll the cursor
  // from the host while ignoring it, and hit-test against the page at that point.
  function poll() {
    try {
      const c = api.cursor();
      if (!c) return;
      if (c.x >= 0 && c.y >= 0 && c.x < innerWidth && c.y < innerHeight) apply(c.x, c.y);
      else if (over) { over = false; api.setInteractive(false); document.body.classList.remove('pointer-on'); }
    } catch { }
  }
  setInterval(poll, 28);

  window.addEventListener('mousemove', (e) => {
    lastX = e.clientX; lastY = e.clientY;
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; apply(lastX, lastY); });
  }, true);

  document.addEventListener('mousedown', (e) => {
    if (!over && interactiveAt(e.clientX, e.clientY)) {
      over = true;
      api.setInteractive(true);
    }
  }, true);

  // Report the actual WebGL adapter so logs show whether the NVIDIA GPU is in use.
  // The eye compiles its own WebGL2 context, so report again once it is up.
  let reported = false;
  function reportGpu() {
    if (reported) return;
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      if (!gl) return;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const eye = window.ItachiEye;
      reported = true;
      api.reportGpu({
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        version: gl.getParameter(gl.VERSION),
        eye: eye ? { booting: !!eye.booting, state: eye.state, deep: !!eye.deep } : null
      });
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch (err) {
      api.log('gpu probe failed: ' + err.message);
    }
  }
  setTimeout(reportGpu, 4500);
})();
