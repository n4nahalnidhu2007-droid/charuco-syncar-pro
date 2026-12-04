import * as THREE from 'three';
import { clamp, toast, STATE } from './state.js';
import { DepthOcclusion } from './depth_occlusion.js';

// Mobile-tuned ViT patch size multiple of 14 (14 * 16 = 224)
const CAPTURE_LONG_SIDE = 224;

const _tmpV = new THREE.Vector3();
const _tmpProj = new THREE.Vector3();

export const AIDepthEngine = (() => {
  let worker = null;
  let ready = false;
  let loading = false;
  let enabled = false;
  let inFlight = false;
  let backend = 'Off';
  let lastSendTs = 0;
  let lastInferMs = 0;
  let frameSeq = 0;

  // Offscreen frame grabber
  const grabCv = document.createElement('canvas');
  const grabCtx = grabCv.getContext('2d', { willReadFrequently: true });

  // Latest raw disparity map from Depth Anything V2 (higher value = closer)
  let lastDisp = null;
  let lastNorm = null;
  let lastW = 0;
  let lastH = 0;
  let metersBuf = null;

  // Metric calibration: invZ (1 / meters) = calA * disp + calB
  let calA = 0.0;
  let calB = 0.0;
  let calibratedWithBoard = false;
  let manualScaleMult = 1.0;

  // Status callback for UI pills
  let onStatusChange = () => {};

  function notifyStatus(text, badgeClass = 'badge') {
    onStatusChange({ text, badgeClass, enabled, loading, ready, backend, lastInferMs, calibratedWithBoard });
  }

  function ensureWorker() {
    if (worker) return;
    // Resolves cleanly inside Js/ regardless of folder casing
    worker = new Worker(new URL('./depth_worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => handleWorkerMsg(e.data);
    worker.onerror = (err) => {
      loading = false;
      inFlight = false;
      enabled = false;
      notifyStatus('Worker Error', 'badge warn');
      toast('AI Depth worker failed: ' + (err.message || 'Check network'), 'err');
    };
  }

  function handleWorkerMsg(msg) {
    if (!msg) return;
    if (msg.type === 'status') {
      notifyStatus(msg.text, 'badge warn');
    } else if (msg.type === 'progress') {
      notifyStatus(`Downloading ${msg.pct}%`, 'badge warn');
    } else if (msg.type === 'ready') {
      loading = false;
      ready = true;
      backend = msg.backend || 'AI';
      DepthOcclusion.setEnabled(enabled);
      notifyStatus(`Active (${backend})`, 'badge ok');
      toast(`Depth Anything V2 ready (${backend})!`, 'ok');
    } else if (msg.type === 'error') {
      loading = false;
      ready = false;
      enabled = false;
      inFlight = false;
      DepthOcclusion.setEnabled(false);
      notifyStatus('Load Failed', 'badge warn');
      toast('Depth Anything failed to load: ' + msg.message, 'err');
    } else if (msg.type === 'infer_error') {
      inFlight = false;
    } else if (msg.type === 'result') {
      inFlight = false;
      lastInferMs = msg.ms || 0;
      lastW = msg.width;
      lastH = msg.height;
      lastDisp = new Float32Array(msg.dispBuffer);
      lastNorm = new Uint8Array(msg.normBuffer);
      if (enabled) {
        pushMetricDepthFrame();
        const calTag = calibratedWithBoard ? 'Metric' : 'Auto';
        notifyStatus(`${backend} • ${lastInferMs}ms • ${calTag}`, 'badge ok');
      }
    }
  }

  // Calibrate relative AI disparity into exact meters using the locked ChArUco board!
  function calibrateFromCharuco(anchorGroup, camera, camVideo) {
    if (!lastDisp || !lastW || !lastH || !STATE.arLocked || !anchorGroup || !camera) return;

    const vw = camVideo?.videoWidth || lastW;
    const vh = camVideo?.videoHeight || lastH;
    const sw = window.innerWidth, sh = window.innerHeight;
    const vAsp = vw / Math.max(1, vh);
    const sAsp = sw / Math.max(1, sh);
    let sx = 1, sy = 1, ox = 0, oy = 0;
    if (sAsp > vAsp) { sy = vAsp / sAsp; oy = (1 - sy) * 0.5; }
    else { sx = sAsp / vAsp; ox = (1 - sx) * 0.5; }
    const mir = STATE.facing === 'user';

    const hw = STATE.boardConfig.widthM * 0.45;
    const hh = STATE.boardConfig.heightM * 0.45;
    const samplesD = [];
    const samplesInvZ = [];

    anchorGroup.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);

    // Sample 5x5 grid across the physical ChArUco board plane
    for (let ry = -2; ry <= 2; ry++) {
      for (let rx = -2; rx <= 2; rx++) {
        _tmpV.set((rx / 2) * hw, 0, (ry / 2) * hh);
        _tmpV.applyMatrix4(anchorGroup.matrixWorld);
        // Camera is at origin looking down -Z in AR/VR mode
        const zReal = -_tmpV.z;
        if (zReal < 0.08 || zReal > 4.5) continue;

        _tmpProj.copy(_tmpV).project(camera);
        if (_tmpProj.x < -0.96 || _tmpProj.x > 0.96 || _tmpProj.y < -0.96 || _tmpProj.y > 0.96) continue;

        // Convert screen UV -> camera video UV
        const su = _tmpProj.x * 0.5 + 0.5;
        const sv = _tmpProj.y * 0.5 + 0.5;
        let cu = su * sx + ox;
        const cv = sv * sy + oy;
        if (mir) cu = 1 - cu;
        const px = clamp(Math.round(cu * (lastW - 1)), 0, lastW - 1);
        const py = clamp(Math.round((1 - cv) * (lastH - 1)), 0, lastH - 1);

        const dVal = lastDisp[py * lastW + px];
        if (Number.isFinite(dVal) && dVal > 1e-4) {
          samplesD.push(dVal);
          samplesInvZ.push(1.0 / zReal);
        }
      }
    }

    if (samplesD.length < 4) return;

    // Fit invZ = a * d + b via OLS; fall back to single-point scale if camera looks flat straight-down
    let meanD = 0, meanY = 0;
    for (let i = 0; i < samplesD.length; i++) { meanD += samplesD[i]; meanY += samplesInvZ[i]; }
    meanD /= samplesD.length;
    meanY /= samplesD.length;

    let varD = 0, covDY = 0;
    for (let i = 0; i < samplesD.length; i++) {
      const dd = samplesD[i] - meanD;
      varD += dd * dd;
      covDY += dd * (samplesInvZ[i] - meanY);
    }

    let nextA = meanY / Math.max(1e-4, meanD);
    let nextB = 0;
    if (varD > 1e-3 && covDY / varD > 0) {
      const slope = covDY / varD;
      const intercept = meanY - slope * meanD;
      // Sanity check slope so noisy flat angles never invert depth
      if (slope > 0 && intercept > -2.5 && intercept < 2.5) {
        nextA = slope;
        nextB = intercept;
      }
    }

    if (!calibratedWithBoard) {
      calA = nextA;
      calB = nextB;
      calibratedWithBoard = true;
    } else {
      calA += (nextA - calA) * 0.22;
      calB += (nextB - calB) * 0.22;
    }
  }

  function pushMetricDepthFrame() {
    if (!lastDisp || !lastW || !lastH) return;
    const len = lastW * lastH;
    if (!metersBuf || metersBuf.length !== len) metersBuf = new Float32Array(len);

    if (calibratedWithBoard && calA > 1e-6) {
      for (let i = 0; i < len; i++) {
        const invZ = (calA * lastDisp[i] + calB) / manualScaleMult;
        metersBuf[i] = invZ > 0.14 ? clamp(1.0 / invZ, 0.06, 7.5) : 7.9;
      }
    } else {
      // Sensible tabletop indoor prior before ChArUco board is seen (0.30m near .. 2.80m far)
      for (let i = 0; i < len; i++) {
        const t = lastNorm[i] / 255; // 1 = closest, 0 = farthest
        const invZ = (0.35 + t * 2.95) / manualScaleMult;
        metersBuf[i] = clamp(1.0 / invZ, 0.08, 7.5);
      }
    }

    DepthOcclusion.updateDepthFrame(metersBuf, lastNorm, lastW, lastH, 'ai');
  }

  async function toggle() {
    if (loading) return enabled;
    if (enabled) {
      enabled = false;
      DepthOcclusion.setEnabled(false);
      DepthOcclusion.setInfernoMode('off');
      notifyStatus('Off', 'badge');
      toast('AI Depth Occlusion OFF', 'info');
      return false;
    }

    enabled = true;
    ensureWorker();
    if (!ready) {
      loading = true;
      notifyStatus('Starting AI Depth…', 'badge warn');
      toast('Loading Depth Anything V2 (~27MB, cached once)…', 'info');
      worker.postMessage({ type: 'init' });
    } else {
      DepthOcclusion.setEnabled(true);
      notifyStatus(`Active (${backend})`, 'badge ok');
      toast(`AI Depth Occlusion ON (${backend})`, 'ok');
    }
    return true;
  }

  function disable() {
    enabled = false;
    inFlight = false;
    DepthOcclusion.setEnabled(false);
    notifyStatus('Off', 'badge');
  }

  function tick(camVideo, anchorGroup, camera, now) {
    if (!enabled || !ready || !camVideo || camVideo.readyState < 2 || !camVideo.videoWidth) return;

    // Continuously refine ChArUco metric calibration whenever board is locked
    if (lastDisp && STATE.arLocked) {
      calibrateFromCharuco(anchorGroup, camera, camVideo);
      pushMetricDepthFrame();
    }

    if (inFlight) return;

    // Smart Thermal Governor: 6-7 FPS on WebGPU, ~3.5 FPS on WASM, slower if FPS dips
    const baseMs = backend.includes('WebGPU') ? 145 : 270;
    const minInterval = STATE.liveFps < 22 ? Math.max(420, baseMs * 1.6) : baseMs;
    if (now - lastSendTs < minInterval) return;

    // Resize to exact multiple of 14 (ViT patch size) preserving camera aspect ratio
    const vw = camVideo.videoWidth, vh = camVideo.videoHeight;
    let cw, ch;
    if (vw >= vh) {
      cw = CAPTURE_LONG_SIDE;
      ch = Math.max(98, Math.round((vh / vw) * CAPTURE_LONG_SIDE / 14) * 14);
    } else {
      ch = CAPTURE_LONG_SIDE;
      cw = Math.max(98, Math.round((vw / vh) * CAPTURE_LONG_SIDE / 14) * 14);
    }

    if (grabCv.width !== cw || grabCv.height !== ch) {
      grabCv.width = cw;
      grabCv.height = ch;
    }
    grabCtx.drawImage(camVideo, 0, 0, cw, ch);
    const imgData = grabCtx.getImageData(0, 0, cw, ch);

    inFlight = true;
    lastSendTs = now;
    frameSeq++;
    worker.postMessage(
      { type: 'infer', id: frameSeq, width: cw, height: ch, buffer: imgData.data.buffer },
      [imgData.data.buffer]
    );
  }

  return {
    toggle,
    disable,
    tick,
    isEnabled: () => enabled,
    isReady: () => ready,
    isLoading: () => loading,
    setStatusListener(fn) { onStatusChange = fn || (() => {}); },
    setManualScale(mult) {
      manualScaleMult = clamp(Number(mult) || 1.0, 0.5, 2.0);
      if (enabled && lastDisp) pushMetricDepthFrame();
    },
    getManualScale: () => manualScaleMult,
    resetCalibration() {
      calibratedWithBoard = false;
      manualScaleMult = 1.0;
      toast('Depth calibration reset — point at ChArUco board', 'ok');
    }
  };
})();
