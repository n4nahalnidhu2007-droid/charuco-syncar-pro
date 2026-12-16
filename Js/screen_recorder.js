/* =========================================================================
   SpatialSync — Demo Studio Screen Recorder & Multi-Cam Compositor
   Zero-dependency ES Module: works on Android Chrome, iOS Safari & Desktop.
   ========================================================================= */

import { $, STATE, toast } from './state.js';

const MAX_LONG_SIDE = 1280;
const RECORD_FPS = 30;
const LAYOUTS = ['solo', 'pip', 'split', 'peer'];
const LAYOUT_LABELS = { solo: 'Solo', pip: 'PiP', split: 'Split', peer: 'Full' };

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function pickSupportedMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return { mimeType: '', ext: 'webm' };
  }
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
    { mimeType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' }
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    } catch (_) {}
  }
  return { mimeType: '', ext: 'webm' };
}

function drawCover(ctx, src, dx, dy, dw, dh, mirror = false) {
  const sw = src.videoWidth || src.width || 0;
  const sh = src.videoHeight || src.height || 0;
  if (!sw || !sh || !dw || !dh) return;

  const scale = Math.max(dw / sw, dh / sh);
  const drawW = sw * scale;
  const drawH = sh * scale;
  const ox = dx + (dw - drawW) * 0.5;
  const oy = dy + (dh - drawH) * 0.5;

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  if (mirror) {
    ctx.translate(dx + dw, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(src, dw - (ox - dx) - drawW, oy, drawW, drawH);
  } else {
    ctx.drawImage(src, ox, oy, drawW, drawH);
  }
  ctx.restore();
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

class ScreenRecorderEngine {
  constructor() {
    this.recording = false;
    this.paused = false;
    this.fullTabMode = false;

    this.micEnabled = false;
    this.watermarkEnabled = true;
    this.layout = 'solo';

    this.remoteVideo = null;
    this.remoteLabel = 'Peer AR';

    this.compCanvas = document.createElement('canvas');
    this.compCtx = this.compCanvas.getContext('2d', { alpha: false });

    this.mediaRecorder = null;
    this.chunks = [];
    this.activeStreams = [];
    this.mimeInfo = { mimeType: '', ext: 'webm' };

    this.startTs = 0;
    this.pausedAccumMs = 0;
    this.pauseStartedTs = 0;
    this.timerInterval = null;
    this.lastBlobUrl = null;

    this.barEl = null;
    this.modalEl = null;

    if (typeof window !== 'undefined') {
      window.addEventListener('spatialsync:layout', (e) => {
        const lay = e?.detail?.layout;
        if (lay && LAYOUTS.includes(lay) && lay !== this.layout) {
          this.layout = lay;
          this._syncBarUI();
        }
      });
    }
  }

  isRecording() { return this.recording; }
  isPaused() { return this.paused; }
  getLayout() { return this.layout; }
  isMicEnabled() { return this.micEnabled; }
  isWatermarkEnabled() { return this.watermarkEnabled; }

  setMicEnabled(on) {
    this.micEnabled = Boolean(on);
  }

  setWatermarkEnabled(on) {
    this.watermarkEnabled = Boolean(on);
  }

  setLayout(nextLayout, { emit = true } = {}) {
    if (!LAYOUTS.includes(nextLayout)) return;
    this.layout = nextLayout;
    this._syncBarUI();
    if (emit) {
      try {
        window.dispatchEvent(new CustomEvent('spatialsync:layout', { detail: { layout: nextLayout } }));
      } catch (_) {}
    }
  }

  cycleLayout() {
    const hasPeer = this._hasLiveRemotePeer();
    if (!hasPeer) {
      this.setLayout('solo', { emit: false });
      toast('Connect a Peer AR Cam first to use PiP / Split / Full', 'info');
      return;
    }
    const idx = (LAYOUTS.indexOf(this.layout) + 1) % LAYOUTS.length;
    const next = LAYOUTS[idx];
    this.setLayout(next, { emit: true });
    toast(`Studio Layout: ${LAYOUT_LABELS[next]}`, 'ok');
  }

  setRemotePeerSource(videoEl, label = 'Peer AR') {
    this.remoteVideo = videoEl || null;
    this.remoteLabel = label || 'Peer AR';
    if (!this.remoteVideo && this.layout !== 'solo') {
      this.layout = 'solo';
    }
    this._syncBarUI();
  }

  _hasLiveRemotePeer() {
    return Boolean(this.remoteVideo && this.remoteVideo.readyState >= 2 && this.remoteVideo.videoWidth > 0);
  }

  _getElapsedMs() {
    if (!this.recording) return 0;
    const now = performance.now();
    const extraPause = this.paused ? (now - this.pauseStartedTs) : 0;
    return Math.max(0, now - this.startTs - this.pausedAccumMs - extraPause);
  }

  _sizeCompositor() {
    const vw = Math.max(320, window.innerWidth || 1280);
    const vh = Math.max(240, window.innerHeight || 720);
    const scale = Math.min(1, MAX_LONG_SIDE / Math.max(vw, vh));
    const w = Math.max(320, Math.floor(vw * scale) & ~1);
    const h = Math.max(240, Math.floor(vh * scale) & ~1);
    if (this.compCanvas.width !== w || this.compCanvas.height !== h) {
      this.compCanvas.width = w;
      this.compCanvas.height = h;
    }
  }

  _drawLocalScene(ctx, dx, dy, dw, dh, sources = {}) {
    const mode = STATE.mode;
    const arVideo = sources.arVideo || $('ar-video');
    const stereoCanvas = sources.stereoCanvas || $('stereo-video-canvas');
    const infernoCanvas = sources.infernoCanvas || $('inferno-depth-canvas');
    const glCanvas = sources.glCanvas || $('gl-canvas');
    const ovCanvas = sources.ovCanvas || $('overlay-canvas');

    // 1. Background / Camera Feed
    ctx.fillStyle = '#07090f';
    ctx.fillRect(dx, dy, dw, dh);

    if (mode === 'vr' && stereoCanvas && stereoCanvas.width > 0) {
      drawCover(ctx, stereoCanvas, dx, dy, dw, dh, false);
    } else if (mode !== 'sim' && arVideo && arVideo.readyState >= 2 && arVideo.videoWidth > 0) {
      const mirror = STATE.facing === 'user';
      drawCover(ctx, arVideo, dx, dy, dw, dh, mirror);
    }

    // 2. AI Depth Inferno Overlay (if visible)
    if (infernoCanvas && infernoCanvas.style.display !== 'none' && infernoCanvas.width > 0) {
      ctx.save();
      ctx.globalAlpha = 0.72;
      drawCover(ctx, infernoCanvas, dx, dy, dw, dh, false);
      ctx.restore();
    }

    // 3. Three.js WebGL Canvas (center-crop drawCover prevents stretching in Split mode)
    if (glCanvas && glCanvas.width > 0 && glCanvas.height > 0) {
      drawCover(ctx, glCanvas, dx, dy, dw, dh, false);
    }

    // 4. 2D Overlay (Markers, Hand Skeleton, Palm Wheel, Teaching Callouts)
    if (ovCanvas && ovCanvas.width > 0 && ovCanvas.height > 0) {
      drawCover(ctx, ovCanvas, dx, dy, dw, dh, false);
    }
  }

  _drawBadge(ctx, text, x, y, dotColor = '#ef4444') {
    ctx.save();
    ctx.font = '600 13px Inter, sans-serif';
    const tw = ctx.measureText(text).width;
    const padX = 12;
    const w = tw + padX * 2 + (dotColor ? 14 : 0);
    const h = 28;

    ctx.fillStyle = 'rgba(10, 14, 24, 0.76)';
    drawRoundedRect(ctx, x, y, w, h, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();

    let tx = x + padX;
    if (dotColor) {
      ctx.beginPath();
      ctx.arc(x + padX + 4, y + h * 0.5, 4, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();
      tx += 14;
    }

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, tx, y + h * 0.5 + 0.5);
    ctx.restore();
  }

  captureFrame(sources = {}) {
    if (!this.recording || this.paused || this.fullTabMode) return;
    this._sizeCompositor();

    const ctx = this.compCtx;
    const w = this.compCanvas.width;
    const h = this.compCanvas.height;
    const hasPeer = this._hasLiveRemotePeer();
    const activeLayout = hasPeer ? this.layout : 'solo';

    if (activeLayout === 'solo') {
      this._drawLocalScene(ctx, 0, 0, w, h, sources);
    } else if (activeLayout === 'peer') {
      ctx.fillStyle = '#07090f';
      ctx.fillRect(0, 0, w, h);
      drawCover(ctx, this.remoteVideo, 0, 0, w, h, false);
      this._drawBadge(ctx, `📡 ${this.remoteLabel}`, 14, h - 42, '#34d399');
    } else if (activeLayout === 'split') {
      if (h > w) {
        // Portrait 50/50 Top (Host) / Bottom (Peer)
        const halfH = Math.floor(h * 0.5);
        this._drawLocalScene(ctx, 0, 0, w, halfH, sources);
        ctx.fillStyle = '#07090f';
        ctx.fillRect(0, halfH, w, h - halfH);
        drawCover(ctx, this.remoteVideo, 0, halfH, w, h - halfH, false);

        ctx.fillStyle = 'rgba(56, 189, 248, 0.8)';
        ctx.fillRect(0, halfH - 1, w, 2);

        this._drawBadge(ctx, '👑 Host View', 12, halfH - 38, '#38bdf8');
        this._drawBadge(ctx, `📡 ${this.remoteLabel}`, 12, h - 38, '#34d399');
      } else {
        // Landscape 50/50 Left (Host) / Right (Peer)
        const halfW = Math.floor(w * 0.5);
        this._drawLocalScene(ctx, 0, 0, halfW, h, sources);
        ctx.fillStyle = '#07090f';
        ctx.fillRect(halfW, 0, w - halfW, h);
        drawCover(ctx, this.remoteVideo, halfW, 0, w - halfW, h, false);

        ctx.fillStyle = 'rgba(56, 189, 248, 0.8)';
        ctx.fillRect(halfW - 1, 0, 2, h);

        this._drawBadge(ctx, '👑 Host View', 12, h - 40, '#38bdf8');
        this._drawBadge(ctx, `📡 ${this.remoteLabel}`, halfW + 12, h - 40, '#34d399');
      }
    } else if (activeLayout === 'pip') {
      this._drawLocalScene(ctx, 0, 0, w, h, sources);
      const pipW = Math.round(w * 0.28);
      const pipH = Math.round(pipW * 0.62);
      const px = w - pipW - 16;
      const py = h - pipH - 16;

      ctx.save();
      drawRoundedRect(ctx, px, py, pipW, pipH, 14);
      ctx.clip();
      drawCover(ctx, this.remoteVideo, px, py, pipW, pipH, false);
      ctx.restore();

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.lineWidth = 2.5;
      drawRoundedRect(ctx, px, py, pipW, pipH, 14);
      ctx.stroke();

      this._drawBadge(ctx, `📡 ${this.remoteLabel}`, px + 8, py + 8, '#34d399');
    }

    if (this.watermarkEnabled) {
      const modeTag = (STATE.mode || 'sim').toUpperCase();
      const elapsed = formatDuration(this._getElapsedMs());
      this._drawBadge(ctx, `SpatialSync • HCI 2.0 • ${modeTag} • ${elapsed}`, 14, 14, '#ef4444');
    }
  }

  async start(opts = {}) {
    if (this.recording) return false;
    if (typeof MediaRecorder === 'undefined') {
      toast('Screen recording is not supported in this browser', 'err');
      return false;
    }

    this.fullTabMode = Boolean(opts.fullTab);
    this.chunks = [];
    this.activeStreams = [];
    this.mimeInfo = pickSupportedMime();

    try {
      let videoStream = null;

      if (this.fullTabMode) {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
          toast('Full-Tab capture not supported on this device — using Studio Canvas', 'warn');
          this.fullTabMode = false;
        } else {
          videoStream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: RECORD_FPS },
            audio: this.micEnabled,
            preferCurrentTab: true
          });
          this.activeStreams.push(videoStream);
          const vTrack = videoStream.getVideoTracks()[0];
          if (vTrack) vTrack.onended = () => { if (this.recording) this.stop(); };
        }
      }

      if (!this.fullTabMode) {
        this._sizeCompositor();
        videoStream = this.compCanvas.captureStream(RECORD_FPS);
        this.activeStreams.push(videoStream);
      }

      const finalTracks = [...videoStream.getVideoTracks()];

      if (this.micEnabled && !this.fullTabMode) {
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          this.activeStreams.push(micStream);
          micStream.getAudioTracks().forEach((t) => finalTracks.push(t));
        } catch (_) {
          toast('Mic unavailable — recording clean video only', 'warn');
        }
      } else if (this.fullTabMode) {
        videoStream.getAudioTracks().forEach((t) => finalTracks.push(t));
      }

      const combinedStream = new MediaStream(finalTracks);
      const recOpts = this.mimeInfo.mimeType
        ? { mimeType: this.mimeInfo.mimeType, videoBitsPerSecond: 4_500_000 }
        : { videoBitsPerSecond: 4_500_000 };

      this.mediaRecorder = new MediaRecorder(combinedStream, recOpts);
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.chunks.push(e.data);
      };
      this.mediaRecorder.onstop = () => this._finalizeRecording();

      this.mediaRecorder.start(500);
      this.recording = true;
      this.paused = false;
      this.startTs = performance.now();
      this.pausedAccumMs = 0;

      this._showRecordingBar();
      this._startTimerLoop();
      this._syncExternalRecButtons();
      toast(`🔴 Recording started (${this.mimeInfo.ext.toUpperCase()})`, 'ok');
      return true;
    } catch (err) {
      this._cleanupStreams();
      this.recording = false;
      toast(`Recording cancelled: ${err?.message || 'Permission denied'}`, 'warn');
      return false;
    }
  }

  togglePause() {
    if (!this.recording || !this.mediaRecorder) return;
    if (this.paused) {
      try { this.mediaRecorder.resume(); } catch (_) {}
      this.pausedAccumMs += (performance.now() - this.pauseStartedTs);
      this.paused = false;
      toast('Recording resumed', 'info');
    } else {
      try { this.mediaRecorder.pause(); } catch (_) {}
      this.pauseStartedTs = performance.now();
      this.paused = true;
      toast('Recording paused', 'info');
    }
    this._syncBarUI();
  }

  stop() {
    if (!this.recording) return;
    this.recording = false;
    this.paused = false;
    this._stopTimerLoop();
    this._hideRecordingBar();
    this._syncExternalRecButtons();

    try {
      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.stop();
      } else {
        this._cleanupStreams();
      }
    } catch (_) {
      this._cleanupStreams();
    }
  }

  _cleanupStreams() {
    this.activeStreams.forEach((s) => {
      try { s.getTracks().forEach((t) => t.stop()); } catch (_) {}
    });
    this.activeStreams = [];
  }

  _finalizeRecording() {
    this._cleanupStreams();
    if (!this.chunks.length) {
      toast('No video frames captured', 'warn');
      return;
    }
    const type = this.mimeInfo.mimeType || 'video/webm';
    const blob = new Blob(this.chunks, { type });
    this.chunks = [];
    this._openPreviewModal(blob, this.mimeInfo.ext || 'webm');
  }

  _startTimerLoop() {
    this._stopTimerLoop();
    this.timerInterval = setInterval(() => this._syncBarUI(), 250);
  }

  _stopTimerLoop() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  _syncExternalRecButtons() {
    const btn = $('btn-studio-rec');
    if (btn) {
      btn.classList.toggle('active', this.recording);
      btn.textContent = this.recording ? '⏹ Stop' : '🔴 Rec';
    }
  }

  _showRecordingBar() {
    if (!this.barEl) {
      const el = document.createElement('div');
      el.id = 'studio-rec-bar';
      el.style.cssText = [
        'position:fixed;top:62px;left:50%;transform:translateX(-50%);z-index:950;',
        'display:flex;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;',
        'background:rgba(15,23,42,0.86);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);',
        'border:1px solid rgba(239,68,68,0.55);box-shadow:0 8px 28px rgba(0,0,0,0.45);',
        'color:#f8fafc;font:600 12px Inter,sans-serif;'
      ].join('');
      el.innerHTML = `
        <span id="rec-dot" style="width:9px;height:9px;border-radius:50%;background:#ef4444;box-shadow:0 0 8px #ef4444;"></span>
        <span id="rec-time" style="font-family:'JetBrains Mono',monospace;min-width:42px;">00:00</span>
        <button id="rec-btn-layout" type="button" style="background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.2);color:#bae6fd;border-radius:999px;padding:4px 9px;font-size:11px;cursor:pointer;">Solo</button>
        <button id="rec-btn-pause" type="button" style="background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.2);color:#f8fafc;border-radius:999px;padding:4px 9px;font-size:11px;cursor:pointer;">⏸</button>
        <button id="rec-btn-stop" type="button" style="background:#ef4444;border:none;color:#fff;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;">Stop</button>
      `;
      document.body.appendChild(el);
      this.barEl = el;

      el.querySelector('#rec-btn-layout')?.addEventListener('click', () => this.cycleLayout());
      el.querySelector('#rec-btn-pause')?.addEventListener('click', () => this.togglePause());
      el.querySelector('#rec-btn-stop')?.addEventListener('click', () => this.stop());
    }
    this.barEl.style.display = 'flex';
    this._syncBarUI();
  }

  _hideRecordingBar() {
    if (this.barEl) this.barEl.style.display = 'none';
  }

  _syncBarUI() {
    if (!this.barEl) return;
    const tEl = this.barEl.querySelector('#rec-time');
    const dotEl = this.barEl.querySelector('#rec-dot');
    const pEl = this.barEl.querySelector('#rec-btn-pause');
    const lEl = this.barEl.querySelector('#rec-btn-layout');

    if (tEl) tEl.textContent = formatDuration(this._getElapsedMs());
    if (dotEl) dotEl.style.background = this.paused ? '#fbbf24' : '#ef4444';
    if (pEl) pEl.textContent = this.paused ? '▶' : '⏸';
    if (lEl) lEl.textContent = LAYOUT_LABELS[this.layout] || 'Solo';
  }

  _openPreviewModal(blob, ext) {
    if (this.lastBlobUrl) {
      try { URL.revokeObjectURL(this.lastBlobUrl); } catch (_) {}
      this.lastBlobUrl = null;
    }
    const url = URL.createObjectURL(blob);
    this.lastBlobUrl = url;
    const filename = `SpatialSync_Demo_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
    const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);

    if (this.modalEl) this.modalEl.remove();
    const modal = document.createElement('div');
    modal.id = 'studio-rec-modal';
    modal.style.cssText = [
      'position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:16px;',
      'background:rgba(5,8,16,0.78);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);'
    ].join('');

    modal.innerHTML = `
      <div style="width:min(540px,96vw);background:rgba(15,23,42,0.94);border:1px solid rgba(56,189,248,0.35);border-radius:20px;padding:16px;color:#f8fafc;box-shadow:0 20px 50px rgba(0,0,0,0.6);font-family:Inter,sans-serif;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <div>
            <div style="font-size:15px;font-weight:700;color:#bae6fd;">🎬 Demo Video Ready</div>
            <div style="font-size:11px;color:#94a3b8;">${ext.toUpperCase()} • ${sizeMb} MB</div>
          </div>
          <button id="rec-modal-close" type="button" style="background:rgba(255,255,255,0.1);border:none;color:#f8fafc;border-radius:10px;padding:6px 10px;cursor:pointer;">✕</button>
        </div>
        <video id="rec-preview-vid" controls playsinline style="width:100%;max-height:54vh;border-radius:12px;background:#000;display:block;margin-bottom:12px;"></video>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a id="rec-btn-dl" href="${url}" download="${filename}" style="flex:1;text-align:center;text-decoration:none;background:linear-gradient(135deg,#0ea5e9,#38bdf8);color:#07090f;font-weight:700;padding:10px 14px;border-radius:12px;font-size:13px;">⬇ Download Video</a>
          <button id="rec-btn-share" type="button" style="flex:1;background:rgba(52,211,153,0.2);border:1px solid rgba(52,211,153,0.45);color:#6ee7b7;font-weight:700;padding:10px 14px;border-radius:12px;font-size:13px;cursor:pointer;">📤 Share</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    this.modalEl = modal;

    const vid = modal.querySelector('#rec-preview-vid');
    if (vid) vid.src = url;

    const close = () => {
      modal.remove();
      this.modalEl = null;
      if (this.lastBlobUrl) {
        try { URL.revokeObjectURL(this.lastBlobUrl); } catch (_) {}
        this.lastBlobUrl = null;
      }
    };

    modal.querySelector('#rec-modal-close')?.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    const shareBtn = modal.querySelector('#rec-btn-share');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        try {
          const file = new File([blob], filename, { type: blob.type || 'video/webm' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: 'SpatialSync Demo Video' });
          } else {
            toast('Use Download Video on this browser', 'info');
          }
        } catch (_) {}
      });
    }
  }
}

export const ScreenRecorder = new ScreenRecorderEngine();
