/* =========================================================================
   SpatialSync — WebRTC Multi-Cam Peer Director & 6-DoF Frustum Engine
   Uses existing Firestore room for signaling + Google public STUN.
   ========================================================================= */

import * as THREE from 'three';
import { $, STATE, toast } from './state.js';

const STREAM_W = 480;
const STREAM_H = 270;
const STREAM_FPS = 20;
const STREAM_INTERVAL_MS = Math.round(1000 / STREAM_FPS);

const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

function drawCover(ctx, src, dw, dh, mirror = false) {
  const sw = src.videoWidth || src.width || 0;
  const sh = src.videoHeight || src.height || 0;
  if (!sw || !sh) return;
  const scale = Math.max(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  const ox = (dw - w) * 0.5;
  const oy = (dh - h) * 0.5;

  ctx.save();
  if (mirror) {
    ctx.translate(dw, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(src, dw - ox - w, oy, w, h);
  } else {
    ctx.drawImage(src, ox, oy, w, h);
  }
  ctx.restore();
}

function createFrustumMesh(colorHex = 0x38bdf8) {
  const g = new THREE.Group();

  // Wireframe camera pyramid
  const coneGeo = new THREE.ConeGeometry(0.045, 0.08, 4, 1, true);
  coneGeo.rotateX(Math.PI * 0.5);
  coneGeo.rotateZ(Math.PI * 0.25);
  coneGeo.translate(0, 0, -0.04);

  const wireMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    wireframe: true,
    transparent: true,
    opacity: 0.85
  });
  const pyramid = new THREE.Mesh(coneGeo, wireMat);
  g.add(pyramid);

  // Glowing lens dot
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.011, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0x34d399 })
  );
  g.add(dot);

  return g;
}

class PeerCamDirector {
  constructor() {
    this.fbDb = null;
    this.fbFns = null;
    this.appId = 'spatialsync';
    this.anchorGroup = null;
    this.onRemoteStream = null;
    this.onLayoutRequest = null;

    // Broadcast (Viewer -> Host)
    this.sharing = false;
    this.shareCanvas = document.createElement('canvas');
    this.shareCanvas.width = STREAM_W;
    this.shareCanvas.height = STREAM_H;
    this.shareCtx = this.shareCanvas.getContext('2d', { alpha: false });
    this.lastShareDrawTs = 0;

    // Watch (Host <- Viewer)
    this.watching = false;
    this.remotePeerName = 'Peer AR';
    this.remoteVideoEl = null;
    this.monitorCardEl = null;

    // WebRTC state
    this.pc = null;
    this.localStream = null;
    this.unsubSignal = null;
    this.addedIceCount = 0;
    this.remoteDescSet = false;

    // 6-DoF Peer Frustums
    this.frustumsRoot = new THREE.Group();
    this.frustumsRoot.name = 'PeerFrustumsRoot';
    this.frustumMap = new Map();
  }

  init({ fbDb, fbFns, appId, anchorGroup, onRemoteStream, onLayoutRequest } = {}) {
    if (fbDb) this.fbDb = fbDb;
    if (fbFns) this.fbFns = fbFns;
    if (appId) this.appId = appId;
    if (onRemoteStream) this.onRemoteStream = onRemoteStream;
    if (onLayoutRequest) this.onLayoutRequest = onLayoutRequest;

    if (anchorGroup && this.anchorGroup !== anchorGroup) {
      this.anchorGroup = anchorGroup;
      this.anchorGroup.add(this.frustumsRoot);
    }
  }

  isSharing() { return this.sharing; }
  isWatching() { return this.watching; }

  _getSignalDocRef() {
    if (!this.fbDb || !this.fbFns || !STATE.roomCode) return null;
    return this.fbFns.doc(
      this.fbDb,
      'artifacts',
      this.appId,
      'public',
      'data',
      'rtc_signals',
      `${STATE.roomCode}_cam`
    );
  }

  /**
   * Called at the end of animate() ONLY when Viewer is actively sharing AR View.
   */
  captureBroadcastFrame(sources = {}) {
    if (!this.sharing) return;
    const now = performance.now();
    if (now - this.lastShareDrawTs < STREAM_INTERVAL_MS) return;
    this.lastShareDrawTs = now;

    const ctx = this.shareCtx;
    const arVideo = sources.arVideo || $('ar-video');
    const glCanvas = sources.glCanvas || $('gl-canvas');
    const ovCanvas = sources.ovCanvas || $('overlay-canvas');

    ctx.fillStyle = '#07090f';
    ctx.fillRect(0, 0, STREAM_W, STREAM_H);

    if (STATE.mode !== 'sim' && arVideo && arVideo.readyState >= 2 && arVideo.videoWidth > 0) {
      drawCover(ctx, arVideo, STREAM_W, STREAM_H, STATE.facing === 'user');
    }
    if (glCanvas && glCanvas.width > 0 && glCanvas.height > 0) {
      ctx.drawImage(glCanvas, 0, 0, STREAM_W, STREAM_H);
    }
    if (ovCanvas && ovCanvas.width > 0 && ovCanvas.height > 0) {
      ctx.drawImage(ovCanvas, 0, 0, STREAM_W, STREAM_H);
    }
  }

  async startSharingARView() {
    if (this.sharing) return true;
    const sigRef = this._getSignalDocRef();
    if (!sigRef) {
      toast('Join a Sync Room first to share your AR View', 'warn');
      return false;
    }

    this.stopAll();
    this.sharing = true;
    this.addedIceCount = 0;
    this.remoteDescSet = false;

    try {
      this.localStream = this.shareCanvas.captureStream(STREAM_FPS);
      this.pc = new RTCPeerConnection(RTC_CONFIG);

      this.localStream.getTracks().forEach((track) => {
        this.pc.addTrack(track, this.localStream);
      });

      const localCandidates = [];
      let flushTimer = null;

      this.pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        localCandidates.push(e.candidate.toJSON());
        if (!flushTimer) {
          flushTimer = setTimeout(async () => {
            flushTimer = null;
            if (!this.sharing) return;
            try {
              await this.fbFns.setDoc(sigRef, { offerCandidates: localCandidates, updatedAt: Date.now() }, { merge: true });
            } catch (_) {}
          }, 250);
        }
      };

      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);

      await this.fbFns.setDoc(sigRef, {
        roomCode: STATE.roomCode,
        fromId: STATE.deviceId,
        fromName: STATE.deviceName || 'Viewer AR',
        offer: { type: offer.type, sdp: offer.sdp },
        offerCandidates: [],
        answer: null,
        answerCandidates: [],
        updatedAt: Date.now()
      });

      this.unsubSignal = this.fbFns.onSnapshot(sigRef, async (snap) => {
        if (!this.sharing || !snap.exists() || !this.pc) return;
        const data = snap.data();

        if (data.answer && !this.remoteDescSet) {
          this.remoteDescSet = true;
          try {
            await this.pc.setRemoteDescription(new RTCSessionDescription(data.answer));
            toast('📡 Host connected to your AR View!', 'ok');
          } catch (_) {}
        }

        if (this.remoteDescSet && Array.isArray(data.answerCandidates)) {
          while (this.addedIceCount < data.answerCandidates.length) {
            const c = data.answerCandidates[this.addedIceCount++];
            try { await this.pc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
          }
        }
      });

      toast('📡 Sharing AR View — Host can now watch live!', 'ok');
      return true;
    } catch (err) {
      this.stopAll();
      toast(`Failed to share AR View: ${err?.message || 'WebRTC error'}`, 'err');
      return false;
    }
  }

  async watchPeerCam() {
    if (this.watching) return true;
    const sigRef = this._getSignalDocRef();
    if (!sigRef) {
      toast('Create or join a Sync Room first', 'warn');
      return false;
    }

    this.stopAll();
    this.watching = true;
    this.addedIceCount = 0;
    this.remoteDescSet = false;

    try {
      this.pc = new RTCPeerConnection(RTC_CONFIG);

      this.pc.ontrack = (e) => {
        const stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
        this._attachRemoteStream(stream, this.remotePeerName);
      };

      this.pc.onconnectionstatechange = () => {
        if (!this.pc) return;
        if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'disconnected') {
          toast('Peer cam disconnected (firewall or peer stopped)', 'warn');
        }
      };

      const answerCandidates = [];
      let flushTimer = null;

      this.pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        answerCandidates.push(e.candidate.toJSON());
        if (!flushTimer) {
          flushTimer = setTimeout(async () => {
            flushTimer = null;
            if (!this.watching) return;
            try {
              await this.fbFns.setDoc(sigRef, { answerCandidates, updatedAt: Date.now() }, { merge: true });
            } catch (_) {}
          }, 250);
        }
      };

      this.unsubSignal = this.fbFns.onSnapshot(sigRef, async (snap) => {
        if (!this.watching || !snap.exists() || !this.pc) return;
        const data = snap.data();
        if (!data.offer || data.fromId === STATE.deviceId) return;

        this.remotePeerName = data.fromName || 'Peer AR';

        if (!this.remoteDescSet) {
          this.remoteDescSet = true;
          try {
            await this.pc.setRemoteDescription(new RTCSessionDescription(data.offer));
            const answer = await this.pc.createAnswer();
            await this.pc.setLocalDescription(answer);
            await this.fbFns.setDoc(sigRef, {
              answer: { type: answer.type, sdp: answer.sdp },
              updatedAt: Date.now()
            }, { merge: true });
          } catch (_) {}
        }

        if (this.remoteDescSet && Array.isArray(data.offerCandidates)) {
          while (this.addedIceCount < data.offerCandidates.length) {
            const c = data.offerCandidates[this.addedIceCount++];
            try { await this.pc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
          }
        }
      });

      toast('📡 Waiting for Viewer to tap "Share AR View"…', 'info');
      return true;
    } catch (err) {
      this.stopAll();
      toast(`Peer Cam error: ${err?.message || 'WebRTC failed'}`, 'err');
      return false;
    }
  }

  _attachRemoteStream(stream, label) {
    if (!this.monitorCardEl) {
      const card = document.createElement('div');
      card.id = 'peer-cam-monitor';
      card.style.cssText = [
        'position:fixed;right:14px;bottom:86px;z-index:880;width:210px;',
        'background:rgba(15,23,42,0.88);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);',
        'border:1px solid rgba(56,189,248,0.45);border-radius:14px;overflow:hidden;',
        'box-shadow:0 12px 32px rgba(0,0,0,0.5);color:#f8fafc;font-family:Inter,sans-serif;'
      ].join('');

      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 8px;background:rgba(2,6,23,0.65);font-size:11px;font-weight:700;">
          <span id="peer-cam-title" style="color:#6ee7b7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">📡 ${label}</span>
          <button id="peer-cam-close" type="button" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:12px;">✕</button>
        </div>
        <video id="peer-cam-video" autoplay playsinline muted style="width:100%;height:118px;object-fit:cover;display:block;background:#000;"></video>
        <div style="display:flex;gap:4px;padding:5px;background:rgba(2,6,23,0.55);">
          <button data-lay="pip" type="button" style="flex:1;background:rgba(56,189,248,0.22);border:1px solid rgba(56,189,248,0.4);color:#bae6fd;border-radius:6px;padding:3px;font-size:10px;font-weight:700;cursor:pointer;">PiP</button>
          <button data-lay="split" type="button" style="flex:1;background:rgba(56,189,248,0.22);border:1px solid rgba(56,189,248,0.4);color:#bae6fd;border-radius:6px;padding:3px;font-size:10px;font-weight:700;cursor:pointer;">Split</button>
          <button data-lay="peer" type="button" style="flex:1;background:rgba(56,189,248,0.22);border:1px solid rgba(56,189,248,0.4);color:#bae6fd;border-radius:6px;padding:3px;font-size:10px;font-weight:700;cursor:pointer;">Full</button>
        </div>
      `;
      document.body.appendChild(card);
      this.monitorCardEl = card;
      this.remoteVideoEl = card.querySelector('#peer-cam-video');

      card.querySelector('#peer-cam-close')?.addEventListener('click', () => this.stopAll());
      card.querySelectorAll('button[data-lay]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.onLayoutRequest?.(btn.dataset.lay);
        });
      });
    }

    const titleEl = this.monitorCardEl.querySelector('#peer-cam-title');
    if (titleEl) titleEl.textContent = `📡 ${label}`;
    this.monitorCardEl.style.display = 'block';

    if (this.remoteVideoEl) {
      this.remoteVideoEl.srcObject = stream;
      this.remoteVideoEl.play().catch(() => {});
      this.onRemoteStream?.(this.remoteVideoEl, label);
    }
    toast(`📡 Live Peer Cam Connected: ${label}`, 'ok');
  }

  stopAll() {
    this.sharing = false;
    this.watching = false;
    this.remoteDescSet = false;
    this.addedIceCount = 0;

    if (this.unsubSignal) {
      try { this.unsubSignal(); } catch (_) {}
      this.unsubSignal = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch (_) {}
      this.pc = null;
    }
    if (this.localStream) {
      try { this.localStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      this.localStream = null;
    }
    if (this.remoteVideoEl) {
      this.remoteVideoEl.srcObject = null;
    }
    if (this.monitorCardEl) {
      this.monitorCardEl.style.display = 'none';
    }
    this.onRemoteStream?.(null, '');
  }

  /* =======================================================================
     6-DoF PEER CAMERA FRUSTUMS (ZERO-BANDWIDTH BACKUP)
     ======================================================================= */
  updatePeerFrustums(participants = []) {
    if (!this.anchorGroup) return;
    const seen = new Set();

    participants.forEach((p) => {
      if (!p || p.deviceId === STATE.deviceId || !p.pose || !Array.isArray(p.pose.p) || !Array.isArray(p.pose.q)) {
        return;
      }
      seen.add(p.deviceId);
      let mesh = this.frustumMap.get(p.deviceId);
      if (!mesh) {
        mesh = createFrustumMesh(0x38bdf8);
        this.frustumsRoot.add(mesh);
        this.frustumMap.set(p.deviceId, mesh);
      }
      mesh.position.set(p.pose.p[0], p.pose.p[1], p.pose.p[2]);
      mesh.quaternion.set(p.pose.q[0], p.pose.q[1], p.pose.q[2], p.pose.q[3]);
      mesh.visible = true;
    });

    for (const [id, mesh] of this.frustumMap.entries()) {
      if (!seen.has(id)) {
        this.frustumsRoot.remove(mesh);
        this.frustumMap.delete(id);
      }
    }
  }
}

export const PeerCam = new PeerCamDirector();
