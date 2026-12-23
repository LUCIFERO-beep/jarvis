// Hidden Edge helper: recognises speech with Edge's own webkitSpeechRecognition
// (which has the online speech service behind it; Electron's Chromium does not)
// and samples microphone loudness for the HUD voice waveform.
// Polls /api/voice/helper/next for jobs from the JARVIS overlay and reports
// interim/final text back to /api/voice/helper/result, loudness to /api/voice/helper/level.
(() => {
  const SR = window.webkitSpeechRecognition || window.SpeechRecognition;
  const $lang = document.getElementById('vhLang');
  const $state = document.getElementById('vhState');
  const NAMES = { 'en-US': 'English (en-US)', 'ta-IN': 'Tamil (ta-IN)' };
  const setState = (s) => { if ($state) $state.textContent = s; };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const post = async (path, body) => {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return r.json();
  };
  if (!SR) { setState('SpeechRecognition is not available in this browser.'); return; }

  // Microphone loudness for the HUD waveform (0..1 RMS, ~11 samples a second while a job listens).
  let meter = null;
  async function meterStart(jobId) {
    if (meter) return;
    meter = { stop: false };
    const mine = meter;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (mine.stop) { stream.getTracks().forEach(t => t.stop()); return; }
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const src = ac.createMediaStreamSource(stream);
      const an = ac.createAnalyser();
      an.fftSize = 1024; an.smoothingTimeConstant = 0.2;
      src.connect(an);
      const buf = new Uint8Array(an.fftSize);
      const timer = setInterval(() => {
        if (mine.stop) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
        const rms = Math.sqrt(sum / buf.length);
        const level = Math.max(0, Math.min(1, (rms - 0.012) * 6.5));
        post('/api/voice/helper/level', { id: jobId, level: Math.round(level * 100) / 100 }).catch(() => { });
      }, 90);
      mine.cleanup = () => {
        clearInterval(timer);
        try { src.disconnect(); } catch { }
        try { ac.close(); } catch { }
        stream.getTracks().forEach(t => t.stop());
      };
    } catch (err) {
      // No meter available: recognition itself may still work (or report audio-capture).
    }
  }
  function meterStop() {
    if (!meter) return;
    meter.stop = true;
    try { if (meter.cleanup) meter.cleanup(); } catch { }
    meter = null;
  }

  function listen(job) {
    return new Promise((resolve) => {
      let done = false, lastInterim = '', timer = 0, rec = null, finalText = '', endTimer = 0, guard = 0;
      const finish = async (payload) => {
        if (done) return;
        done = true;
        clearTimeout(timer); clearTimeout(endTimer); clearInterval(guard);
        meterStop();
        try { if (rec) rec.abort(); } catch { }
        try {
          if (payload && payload.error) await post('/api/voice/helper/result', { id: job.id, error: payload.error });
          else await post('/api/voice/helper/result', payload || { id: job.id, error: 'no-speech' });
        } catch { }
        resolve();
      };
      // Close the microphone as soon as the HUD cancels the job (Talk pressed again,
      // language switched, or 20 s of silence on the server side).
      guard = setInterval(async () => {
        try {
          const r = await fetch('/api/voice/state?id=' + encodeURIComponent(job.id));
          if (r.ok) { const s = await r.json(); if (s.state === 'cancelled' || s.state === 'error' || s.state === 'done') finish({ id: job.id, error: 'aborted' }); }
        } catch { }
      }, 350);
      try {
        rec = new SR();
        rec.lang = job.lang;
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        rec.onresult = (e) => {
          // Silence timeout starts over whenever new speech is recognised.
          clearTimeout(timer);
          timer = setTimeout(() => { finish({ id: job.id, error: 'no-speech' }); }, 20000);
          let interim = '', fin = '';
          for (let i = 0; i < e.results.length; i++) {
            const r = e.results[i];
            if (r.isFinal) fin += (fin ? ' ' : '') + r[0].transcript.trim();
            else interim += (interim ? ' ' : '') + r[0].transcript;
          }
          // A final phrase may still be followed by more of the sentence: wait briefly.
          if (fin) {
            finalText = fin.trim();
            clearTimeout(endTimer);
            endTimer = setTimeout(() => finish({ id: job.id, final: finalText }), 650);
            return;
          }
          interim = interim.trim();
          if (interim && interim !== lastInterim) {
            lastInterim = interim;
            post('/api/voice/helper/result', { id: job.id, interim }).catch(() => { });
          }
        };
        rec.onerror = (e) => {
          const code = (e && e.error) || 'unknown';
          if (code === 'aborted' && done) return;
          if (finalText) finish({ id: job.id, final: finalText });
          else finish({ id: job.id, error: code });
        };
        rec.onend = () => {
          if (done) return;
          if (finalText) finish({ id: job.id, final: finalText });
          else if (lastInterim) finish({ id: job.id, final: lastInterim });
          else finish({ id: job.id, error: 'no-speech' });
        };
        timer = setTimeout(() => { finish({ id: job.id, error: 'no-speech' }); }, 20000);
        rec.start();
        meterStart(job.id);
      } catch (err) {
        finish({ id: job.id, error: 'audio-capture' });
      }
    });
  }

  async function loop() {
    for (; ;) {
      let job = null;
      try {
        job = await post('/api/voice/helper/next');
      } catch (err) {
        setState('JARVIS server not reachable — retrying…');
        await sleep(900);
        continue;
      }
      if (!job || !job.id) { await sleep(350); continue; }
      if ($lang) $lang.textContent = NAMES[job.lang] || job.lang;
      setState('Listening…');
      await listen(job);
      meterStop();
      setState('Ready — waiting for Ctrl+Alt+J');
      await sleep(250);
    }
  }
  setState('Ready — waiting for Ctrl+Alt+J');
  loop();
})();
