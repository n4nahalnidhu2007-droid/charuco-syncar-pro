import * as THREE from 'three';
import { $, toast, STATE, isHost, hooks } from './state.js';
import { tracker } from './charuco.js';
import {
  renderer, scene, camera, controls,
  anchorGroup, simBoardGroup, alignmentGroup, anchorDotsGroup, selectionRing,
  ovCanvas, ovCtx, stereoVidCanvas,
  stopCameraStream, startARCam, switchToSim, updateVisibilityGate, updateModeButtons
} from './scene3d.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { AIDepthEngine } from './ai_depth.js';

// Guard against Three.js r170 WebXRManager calling XRWebGLBinding.getDepthInformation()
// on a 'cpu-optimized' ARCore depth session (which causes Chrome InvalidStateError).
function installXRDepthBindingGuard() {
  if (typeof window === 'undefined' || !window.XRWebGLBinding) return;
  const proto = window.XRWebGLBinding.prototype;
  if (!proto || proto.__syncarDepthGuarded) return;
  const origGetDepth = proto.getDepthInformation;
  if (typeof origGetDepth !== 'function') return;
  proto.getDepthInformation = function guardedGetDepthInformation(...args) {
    try {
      return origGetDepth.apply(this, args);
    } catch (_) {
      return null;
    }
  };
  proto.__syncarDepthGuarded = true;
}

// Minimal WebGL2 GPU Downscale Blitter for WebXR camera-access textures (zero VBO conflict)
class XRCameraBlitter {
  constructor() {
    this.gl = null;
    this.prog = null;
    this.vao = null;
    this.fbo = null;
    this.tex = null;
    this.uCamLoc = null;
    this.w = 0;
    this.h = 0;
    this.pixels = null;
  }

  init(gl) {
    if (this.gl === gl && this.prog) return true;
    this.gl = gl;
    const vsSrc = `#version 300 es
      out vec2 vUv;
      void main() {
        vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
        vUv = p;
        gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
      }`;
    const fsSrc = `#version 300 es
      precision mediump float;
      uniform sampler2D uCamTex;
      in vec2 vUv;
      out vec4 fragColor;
      void main() {
        fragColor = texture(uCamTex, vec2(vUv.x, 1.0 - vUv.y));
      }`;

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return false;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    this.prog = prog;
    this.uCamLoc = gl.getUniformLocation(prog, 'uCamTex');
    this.vao = gl.createVertexArray();
    this.fbo = gl.createFramebuffer();
    return true;
  }

  ensureTarget(w, h) {
    if (this.w === w && this.h === h && this.tex && this.pixels) return;
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    this.w = w;
    this.h = h;
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    this.pixels = new Uint8Array(w * h * 4);
  }

  readCameraTexture(camTex, srcW, srcH) {
    const gl = renderer.getContext();
    if (!gl || !camTex || !srcW || !srcH) return null;
    if (!this.init(gl)) return null;

    // Downscale to crisp ~560px long side (fast CPU ChArUco decode + tiny GPU readback)
    const sc = Math.min(1, 560 / Math.max(srcW, srcH));
    const tw = Math.max(240, Math.round(srcW * sc));
    const th = Math.max(180, Math.round(srcH * sc));

    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevVp = gl.getParameter(gl.VIEWPORT);
    const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);

    try {
      this.ensureTarget(tw, th);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.viewport(0, 0, tw, th);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);

      gl.useProgram(this.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, camTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(this.uCamLoc, 0);

      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    } catch (_) {
      return null;
    } finally {
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]);
      if (prevScissor) gl.enable(gl.SCISSOR_TEST);
      renderer.resetState();
    }

    return { rgba: this.pixels, w: tw, h: th };
  }
}

export const WebXRStudio = (() => {
  let supported = false;
  let checked = false;
  let active = false;
  let session = null;
  let glBinding = null;
  let hitTestSource = null;
  let hitTestRequested = false;
  let hasDepthFeature = false;
  let hasLiveDepth = false;
  let hasCameraAccess = false;
  let placingMode = true;
  let placedOnce = false;
  let lastXrTime = 0;

  // ChArUco-in-ARCore SLAM anchoring state
  const camBlitter = new XRCameraBlitter();
  let scanningBoard = true;
  let boardLocked = false;
  let boardHitsCount = 0;
  let boardMarkerCount = 0;
  let lastBoardScanTs = 0;
  let flipScanY = false;
  let flipMissStreak = 0;
  let flipLocked = false;

  const _mWorldCam = new THREE.Matrix4();
  const _mCamBoard = new THREE.Matrix4();
  const _mWorldBoard = new THREE.Matrix4();
  const _wPos = new THREE.Vector3();
  const _wQuat = new THREE.Quaternion();
  const _wScale = new THREE.Vector3();
  const _upVec = new THREE.Vector3();
  const _toCam = new THREE.Vector3();
  const _gravAlign = new THREE.Quaternion();
  const _worldUp = new THREE.Vector3(0, 1, 0);

  // 3D Hit-Test Surface Reticle (manual fallback when no ChArUco board is used)
  const reticle = new THREE.Group();
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  const ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(0.055, 0.072, 36).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
  );
  const dotMesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.012, 20).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
  );
  reticle.add(ringMesh, dotMesh);
  scene.add(reticle);

  // Floating WebXR Action Bar (inside DOM Overlay)
  let xrBar = null;
  let xrStatusTxt = null;
  let btnXrBoard = null;
  let btnXrPlace = null;
  let btnXrDepthVis = null;
  let onStatusChange = () => {};

  function notify() {
    onStatusChange({
      supported, checked, active, hasDepthFeature, hasLiveDepth,
      hasCameraAccess, boardLocked, placingMode, placedOnce
    });
  }

  function ensureXRToolbar() {
    if (xrBar) return;
    xrBar = document.createElement('div');
    xrBar.id = 'xr-action-bar';
    xrBar.style.cssText = [
      'position:fixed', 'top:96px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:38', 'display:none', 'flex-wrap:wrap', 'align-items:center', 'justify-content:center',
      'gap:6px', 'padding:7px 10px', 'border-radius:16px', 'max-width:94vw',
      'background:rgba(6,10,20,0.88)', 'border:1px solid rgba(52,211,153,0.55)',
      'backdrop-filter:blur(10px)', 'box-shadow:0 12px 30px rgba(0,0,0,0.55)'
    ].join(';');

    xrBar.innerHTML = `
      <span id="xr-status-pill" class="mono" style="font-size:11px;font-weight:700;color:#6ee7b7;padding:0 4px;">⚡ ARCore SLAM</span>
      <button id="btn-xr-board" class="btn sm active" type="button">🏁 Scan Board</button>
      <button id="btn-xr-place" class="btn sm primary" type="button">📍 Manual Place</button>
      <button id="btn-xr-depthvis" class="btn sm" type="button">🔥 Depth View</button>
      <button id="btn-xr-exit" class="btn sm danger" type="button">✕ Exit XR</button>
    `;
    $('app-root')?.appendChild(xrBar);

    xrStatusTxt = $('xr-status-pill');
    btnXrBoard = $('btn-xr-board');
    btnXrPlace = $('btn-xr-place');
    btnXrDepthVis = $('btn-xr-depthvis');

    // Guard all HUD panels from firing accidental WebXR select taps
    ['top-hud', 'bottom-drawer', 'xr-action-bar'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('beforexrselect', (ev) => ev.preventDefault());
    });

    btnXrBoard?.addEventListener('click', () => rescanBoard());

    btnXrPlace?.addEventListener('click', () => {
      if (placingMode) lockPlacementNow();
      else enableReposition();
    });

    btnXrDepthVis?.addEventListener('click', () => {
      if (!hasLiveDepth) {
        toast('Hardware depth map not reported by this phone yet', 'warn');
        return;
      }
      const next = !DepthOcclusion.isXRVisualOverlay();
      DepthOcclusion.setXRVisualOverlay(next);
      btnXrDepthVis.classList.toggle('active', next);
      btnXrDepthVis.textContent = next ? '🔥 Depth: ON' : '🔥 Depth View';
    });

    $('btn-xr-exit')?.addEventListener('click', () => stop());
  }

  function updateToolbarUI() {
    if (!xrBar) return;
    xrBar.style.display = active ? 'flex' : 'none';
    if (!active) return;

    const depthLabel = hasLiveDepth ? '60 FPS Depth' : (hasDepthFeature ? 'Depth Init…' : 'SLAM');
    if (xrStatusTxt) {
      if (boardLocked && !scanningBoard) {
        xrStatusTxt.textContent = `🏁 Board Locked (${boardMarkerCount}) • ${depthLabel}`;
      } else if (boardLocked && scanningBoard) {
        xrStatusTxt.textContent = `🏁 Refining Board (${boardHitsCount}/5)…`;
      } else if (scanningBoard && hasCameraAccess) {
        xrStatusTxt.textContent = reticle.visible
          ? `🏁 Point at ChArUco Board (or tap Place)`
          : `🏁 Scanning for ChArUco Board…`;
      } else if (placingMode) {
        xrStatusTxt.textContent = reticle.visible
          ? `⚡ Surface Found — Tap Place (${depthLabel})`
          : `⚡ Move phone slowly to scan table…`;
      } else {
        xrStatusTxt.textContent = `⚡ ARCore Locked • ${depthLabel}`;
      }
    }

    if (btnXrBoard) {
      btnXrBoard.style.display = hasCameraAccess ? 'inline-flex' : 'none';
      btnXrBoard.textContent = scanningBoard ? '🏁 Scanning…' : (boardLocked ? '🔄 Re-Lock Board' : '🏁 Scan Board');
      btnXrBoard.classList.toggle('active', scanningBoard);
    }

    if (btnXrPlace) {
      btnXrPlace.textContent = placingMode ? '📍 Place Here' : '📍 Move Scene';
      btnXrPlace.className = placingMode ? 'btn sm primary' : 'btn sm emerald';
    }

    if (btnXrDepthVis) {
      btnXrDepthVis.style.display = hasDepthFeature ? 'inline-flex' : 'none';
      const visOn = DepthOcclusion.isXRVisualOverlay();
      btnXrDepthVis.classList.toggle('active', visOn);
      btnXrDepthVis.textContent = visOn ? '🔥 Depth: ON' : '🔥 Depth View';
    }
  }

  async function checkSupport() {
    if (checked) return supported;
    checked = true;
    try {
      if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
        supported = await navigator.xr.isSessionSupported('immersive-ar');
      } else {
        supported = false;
      }
    } catch (_) {
      supported = false;
    }
    notify();
    return supported;
  }

  function rescanBoard() {
    if (!active) return;
    if (!hasCameraAccess) {
      toast('Raw camera-access not granted on this Chrome build — use Manual Place', 'warn');
      return;
    }
    scanningBoard = true;
    boardLocked = false;
    boardHitsCount = 0;
    placingMode = true;
    updateToolbarUI();
    notify();
    toast('Point camera at your ChArUco board to auto-lock in ARCore!', 'info');
  }

  function lockPlacementNow() {
    if (!active) return;
    if (reticle.visible) {
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      reticle.matrix.decompose(pos, quat, scl);
      anchorGroup.position.copy(pos);
      anchorGroup.quaternion.copy(quat);
    } else {
      const xrCam = renderer.xr.getCamera();
      const fwd = new THREE.Vector3(0, 0, -0.65).applyQuaternion(xrCam.quaternion);
      anchorGroup.position.copy(xrCam.position).add(fwd);
      anchorGroup.position.y -= 0.14;
      anchorGroup.quaternion.set(0, 0, 0, 1);
    }
    anchorGroup.visible = true;
    alignmentGroup.visible = false;
    placedOnce = true;
    placingMode = false;
    scanningBoard = false;
    boardLocked = false;
    reticle.visible = false;
    updateToolbarUI();
    notify();
    toast('Scene placed in 6-DoF ARCore space!', 'ok');
  }

  function enableReposition() {
    if (!active) return;
    placingMode = true;
    scanningBoard = hasCameraAccess;
    boardLocked = false;
    boardHitsCount = 0;
    updateToolbarUI();
    notify();
    toast('Point at ChArUco board or tap Manual Place on any table', 'info');
  }

  // Scan live ARCore camera image for ChArUco board & lock it directly into ARCore 6-DoF world space!
  function tryScanCharucoInXR(view, now) {
    if (!scanningBoard || !glBinding || !view?.camera) return;
    if (typeof glBinding.getCameraImage !== 'function') return;
    if (now - lastBoardScanTs < 240) return; // ~4 Hz scan keeps ARCore at silky 60 FPS
    lastBoardScanTs = now;

    let camTex = null;
    try {
      camTex = glBinding.getCameraImage(view.camera);
    } catch (_) {
      return;
    }
    if (!camTex) return;

    const camW = view.camera.width || 640;
    const camH = view.camera.height || 480;
    const frameBuf = camBlitter.readCameraTexture(camTex, camW, camH);
    if (!frameBuf) return;

    // Extract exact metric focal lengths from ARCore's live view.projectionMatrix
    const P = view.projectionMatrix;
    let fx = 0, fy = 0;
    if (P && P.length >= 16 && P[0] > 0.1 && P[5] > 0.1) {
      const camAsp = frameBuf.w / frameBuf.h;
      const vpAsp = P[5] / P[0];
      if (Math.abs(camAsp - vpAsp) < 0.08) {
        fx = P[0] * frameBuf.w * 0.5;
        fy = P[5] * frameBuf.h * 0.5;
      } else if (camAsp > vpAsp) {
        fy = P[5] * frameBuf.h * 0.5;
        fx = fy;
      } else {
        fx = P[0] * frameBuf.w * 0.5;
        fy = fx;
      }
    }

    const res = tracker.processRGBA(frameBuf.rgba, frameBuf.w, frameBuf.h, STATE.fovDeg, {
      flipY: flipScanY,
      fxOverride: fx,
      fyOverride: fy
    });

    if (!res.pose || !res.detected.length) {
      // Auto-probe Y orientation on first misses in case OEM GPU texture origin differs
      if (!flipLocked) {
        flipMissStreak++;
        if (flipMissStreak >= 3) {
          flipScanY = !flipScanY;
          flipMissStreak = 0;
        }
      }
      return;
    }

    flipLocked = true;
    flipMissStreak = 0;
    boardMarkerCount = res.detected.length;
    STATE.markerCount = boardMarkerCount;

    // Enforce board normal facing camera (prevents upside-down PnP flip)
    const qCamBoard = res.pose.quaternion.clone();
    const pCamBoard = res.pose.position.clone();
    _upVec.set(0, 1, 0).applyQuaternion(qCamBoard).normalize();
    _toCam.copy(pCamBoard).negate().normalize();
    if (_upVec.dot(_toCam) < -0.05) {
      qCamBoard.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI));
    }

    // Transform board pose from Camera Space -> ARCore 6-DoF World Space:
    // T_world_board = T_world_cam * T_cam_board
    _mWorldCam.fromArray(view.transform.matrix);
    _mCamBoard.compose(pCamBoard, qCamBoard, _wScale.set(1, 1, 1));
    _mWorldBoard.multiplyMatrices(_mWorldCam, _mCamBoard);
    _mWorldBoard.decompose(_wPos, _wQuat, _wScale);

    // If board is lying flat on a table, snap its up-vector cleanly to ARCore's true gravity +Y
    _upVec.set(0, 1, 0).applyQuaternion(_wQuat).normalize();
    if (_upVec.y > 0.72) {
      _gravAlign.setFromUnitVectors(_upVec, _worldUp);
      _wQuat.premultiply(_gravAlign).normalize();
    }

    if (!boardLocked) {
      anchorGroup.position.copy(_wPos);
      anchorGroup.quaternion.copy(_wQuat);
      anchorGroup.visible = true;
      alignmentGroup.visible = STATE.overlayOn;
      boardLocked = true;
      placedOnce = true;
      placingMode = false;
      reticle.visible = false;
      boardHitsCount = 1;
      updateToolbarUI();
      notify();
      toast(`🏁 ChArUco Board Locked in ARCore (${boardMarkerCount} markers)!`, 'ok');
    } else {
      // Smooth temporal refinement while ignoring wild single-frame PnP outliers
      const distJump = anchorGroup.position.distanceTo(_wPos);
      if (distJump < 0.16) {
        const a = res.detected.length >= 2 ? 0.35 : 0.2;
        anchorGroup.position.lerp(_wPos, a);
        anchorGroup.quaternion.slerp(_wQuat, a);
        boardHitsCount++;
      }
      // Once settled cleanly, stop GPU readback so ARCore stays at pure 60 FPS off-board!
      if (boardHitsCount >= 5) {
        scanningBoard = false;
        alignmentGroup.visible = false;
        updateToolbarUI();
        notify();
        toast('Board anchor settled — walk freely anywhere around the table!', 'ok');
      }
    }
  }

  async function start(stepSceneObjects) {
    if (active) return true;
    const ok = await checkSupport();
    if (!ok) {
      toast('WebXR ARCore requires Android Chrome + ARCore.', 'warn');
      return false;
    }

    installXRDepthBindingGuard();
    ensureXRToolbar();
    $('boot-error-banner')?.classList.add('hidden');

    // Cleanly stop getUserMedia & AI Depth BEFORE requesting ARCore exclusive camera lock
    if (AIDepthEngine.isEnabled()) AIDepthEngine.disable();
    stopCameraStream();
    DepthOcclusion.setInfernoMode('off');
    DepthOcclusion.setXRVisualOverlay(false);
    stereoVidCanvas.style.display = 'none';
    ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);

    const domRoot = $('app-root') || document.body;
    const sessionInit = {
      optionalFeatures: ['camera-access', 'hit-test', 'depth-sensing', 'dom-overlay', 'local-floor'],
      depthSensing: {
        usagePreference: ['cpu-optimized'],
        dataFormatPreference: ['luminance-alpha', 'float32']
      },
      domOverlay: { root: domRoot }
    };

    try {
      session = await navigator.xr.requestSession('immersive-ar', sessionInit);
    } catch (err) {
      try {
        session = await navigator.xr.requestSession('immersive-ar', {
          optionalFeatures: ['camera-access', 'hit-test', 'dom-overlay', 'local-floor'],
          domOverlay: { root: domRoot }
        });
      } catch (err2) {
        toast('Could not start ARCore XR: ' + (err2?.message || err?.message || 'Permission denied'), 'err');
        return false;
      }
    }

    active = true;
    STATE.mode = 'xr';
    STATE.arLocked = true;
    STATE.poseSoftLocked = false;
    placingMode = true;
    placedOnce = false;
    hitTestSource = null;
    hitTestRequested = false;
    hasLiveDepth = false;
    hasDepthFeature = session.depthUsage === 'cpu-optimized';
    boardLocked = false;
    boardHitsCount = 0;
    boardMarkerCount = 0;
    lastBoardScanTs = 0;
    flipMissStreak = 0;

    controls.enabled = false;
    simBoardGroup.visible = false;
    alignmentGroup.visible = false;
    anchorDotsGroup.visible = false;
    anchorGroup.visible = false;
    selectionRing.visible = isHost() && STATE.objects.length > 0;

    document.body.style.background = 'transparent';
    renderer.setClearAlpha(0);
    renderer.setScissorTest(false);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local');

    if (hasDepthFeature) {
      DepthOcclusion.setEnabled(true);
    }

    session.addEventListener('select', () => {
      if (active && placingMode && !boardLocked && reticle.visible) {
        lockPlacementNow();
      }
    });

    session.addEventListener('end', () => {
      cleanupAfterSessionEnd();
    });

    try {
      await renderer.xr.setSession(session);
    } catch (err) {
      toast('WebXR renderer bind failed: ' + err.message, 'err');
      await stop();
      return false;
    }

    // Bind WebXR raw camera-access for automatic ChArUco board recognition
    glBinding = null;
    hasCameraAccess = false;
    try {
      if (typeof window.XRWebGLBinding === 'function') {
        glBinding = new window.XRWebGLBinding(session, renderer.getContext());
        hasCameraAccess = typeof glBinding.getCameraImage === 'function';
      }
    } catch (_) {
      glBinding = null;
      hasCameraAccess = false;
    }
    scanningBoard = hasCameraAccess;

    lastXrTime = performance.now();
    updateModeButtons();
    if ($('txt-engine')) $('txt-engine').textContent = 'ARCORE XR';
    if ($('scan-banner')) $('scan-banner').style.display = 'none';
    updateToolbarUI();
    notify();
    hooks.sendParticipantHeartbeat();
    hooks.updateDepthUI?.();

    let xrFrames = 0;
    let xrFpsT = performance.now();

    renderer.setAnimationLoop((time, frame) => {
      if (!active || !frame) return;
      const now = time || performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastXrTime) / 1000));
      lastXrTime = now;

      xrFrames++;
      if (now - xrFpsT >= 550) {
        STATE.liveFps = Math.round((xrFrames * 1000) / (now - xrFpsT));
        xrFrames = 0;
        xrFpsT = now;
        if ($('badge-perf')) $('badge-perf').textContent = `${STATE.liveFps} FPS`;
        if ($('badge-diag')) {
          $('badge-diag').textContent = boardLocked
            ? `Board SLAM (${boardMarkerCount})`
            : (hasLiveDepth ? 'ARCore Depth' : 'ARCore SLAM');
        }
      }

      const refSpace = renderer.xr.getReferenceSpace();
      const xrSession = renderer.xr.getSession();

      // 1. Initialize Hit-Test source once (manual fallback)
      if (!hitTestRequested && xrSession && typeof xrSession.requestHitTestSource === 'function') {
        hitTestRequested = true;
        xrSession.requestReferenceSpace('viewer').then((viewerSpace) => {
          return xrSession.requestHitTestSource({ space: viewerSpace });
        }).then((src) => {
          hitTestSource = src;
        }).catch(() => {
          hitTestSource = null;
        });
      }

      // 2. Update Hit-Test Reticle while awaiting Board or Manual Place
      if (placingMode && !boardLocked && hitTestSource && refSpace) {
        try {
          const hits = frame.getHitTestResults(hitTestSource);
          if (hits && hits.length > 0) {
            const pose = hits[0].getPose(refSpace);
            if (pose) {
              reticle.visible = true;
              reticle.matrix.fromArray(pose.transform.matrix);
              if (!scanningBoard) {
                const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
                reticle.matrix.decompose(p, q, s);
                anchorGroup.position.lerp(p, 0.35);
                anchorGroup.quaternion.slerp(q, 0.35);
                anchorGroup.visible = true;
              }
            }
          } else {
            reticle.visible = false;
          }
        } catch (_) {}
      }

      // 3. ViewerPose -> Hardware Depth + ChArUco Board Recognition
      if (refSpace) {
        try {
          const viewerPose = frame.getViewerPose(refSpace);
          if (viewerPose && viewerPose.views && viewerPose.views.length > 0) {
            const primaryView = viewerPose.views[0];

            // 3A. Stream Native 60 FPS Hardware Depth (strictly cpu-optimized)
            if (hasDepthFeature && xrSession?.depthUsage === 'cpu-optimized' && typeof frame.getDepthInformation === 'function') {
              const depthInfo = frame.getDepthInformation(primaryView);
              if (depthInfo) {
                if (!hasLiveDepth) {
                  hasLiveDepth = true;
                  DepthOcclusion.setEnabled(true);
                  updateToolbarUI();
                  notify();
                }
                DepthOcclusion.updateWebXRDepth(depthInfo, xrSession.depthDataFormat || 'luminance-alpha');
              }
            }

            // 3B. Auto-Recognize ChArUco Board via WebXR camera-access (~4 Hz until settled)
            if (scanningBoard && primaryView.camera) {
              tryScanCharucoInXR(primaryView, now);
            }
          }
        } catch (_) {}
      }

      // 4. Animate Scene Objects
      try {
        if (typeof stepSceneObjects === 'function') stepSceneObjects(dt, now);
      } catch (_) {}

      // 5. Sync Depth Pre-Pass Shader & Render
      const xrCam = renderer.xr.getCamera();
      const viewCam = (xrCam && xrCam.cameras && xrCam.cameras[0]) ? xrCam.cameras[0] : camera;
      DepthOcclusion.syncForWebXR(viewCam, camera);

      if (xrFrames % 12 === 0) updateToolbarUI();
      renderer.render(scene, camera);
    });

    toast(
      hasCameraAccess
        ? '⚡ ARCore XR Ready! Point at your ChArUco board (or tap Manual Place).'
        : '⚡ ARCore XR Active! Aim at table & tap Manual Place.',
      'ok'
    );
    return true;
  }

  function cleanupAfterSessionEnd() {
    if (!active && !session) return;
    active = false;
    session = null;
    glBinding = null;
    hitTestSource = null;
    hitTestRequested = false;
    hasLiveDepth = false;
    hasCameraAccess = false;
    scanningBoard = false;
    boardLocked = false;
    reticle.visible = false;

    renderer.setAnimationLoop(null);
    renderer.xr.enabled = false;
    document.body.style.background = '';

    DepthOcclusion.setXRVisualOverlay(false);
    DepthOcclusion.clear();
    DepthOcclusion.setEnabled(false);

    if (xrBar) xrBar.style.display = 'none';
    notify();

    if (STATE.mode === 'xr') {
      startARCam().catch(() => switchToSim());
    } else {
      updateVisibilityGate();
      updateModeButtons();
    }
    hooks.updateDepthUI?.();
    toast('Exited ARCore XR Mode', 'info');
  }

  async function stop() {
    if (session) {
      const s = session;
      try { await s.end(); } catch (_) { cleanupAfterSessionEnd(); }
    } else if (active) {
      cleanupAfterSessionEnd();
    }
  }

  async function toggle(stepSceneObjects) {
    if (active) {
      await stop();
      return false;
    }
    return await start(stepSceneObjects);
  }

  return {
    checkSupport,
    isSupported: () => supported,
    isActive: () => active,
    hasHardwareDepth: () => hasLiveDepth,
    isBoardLocked: () => boardLocked,
    start,
    stop,
    toggle,
    rescanBoard,
    lockPlacementNow,
    enableReposition,
    setStatusListener(fn) { onStatusChange = fn || (() => {}); }
  };
})();
