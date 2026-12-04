import * as THREE from 'three';
import { $, toast, STATE, isHost, hooks } from './state.js';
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

export const WebXRStudio = (() => {
  let supported = false;
  let checked = false;
  let active = false;
  let session = null;
  let hitTestSource = null;
  let hitTestRequested = false;
  let hasDepthFeature = false;
  let hasLiveDepth = false;
  let placingMode = true;
  let placedOnce = false;
  let lastXrTime = 0;

  // 3D Hit-Test Surface Reticle (shows where your scene will anchor in real world)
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

  // Floating WebXR Action Pill (rendered inside DOM Overlay on top of ARCore camera)
  let xrBar = null;
  let xrStatusTxt = null;
  let btnXrPlace = null;
  let btnXrDepthVis = null;
  let onStatusChange = () => {};

  function notify() {
    onStatusChange({ supported, checked, active, hasDepthFeature, hasLiveDepth, placingMode, placedOnce });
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
      <button id="btn-xr-place" class="btn sm primary" type="button">📍 Place Here</button>
      <button id="btn-xr-depthvis" class="btn sm" type="button">🔥 Depth View</button>
      <button id="btn-xr-exit" class="btn sm danger" type="button">✕ Exit XR</button>
    `;
    $('app-root')?.appendChild(xrBar);

    xrStatusTxt = $('xr-status-pill');
    btnXrPlace = $('btn-xr-place');
    btnXrDepthVis = $('btn-xr-depthvis');

    // Prevent DOM buttons/drawers from firing accidental WebXR world-tap placement
    ['top-hud', 'bottom-drawer', 'xr-action-bar'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('beforexrselect', (ev) => ev.preventDefault());
    });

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

    const depthLabel = hasLiveDepth ? '60 FPS Depth' : (hasDepthFeature ? 'Depth Init…' : 'SLAM Only');
    if (xrStatusTxt) {
      xrStatusTxt.textContent = placingMode
        ? (reticle.visible ? `⚡ Surface Found — Tap Place (${depthLabel})` : `⚡ Move phone slowly to scan table/floor…`)
        : `⚡ ARCore Locked • ${depthLabel}`;
    }
    if (btnXrPlace) {
      btnXrPlace.textContent = placingMode ? '📍 Place Scene' : '📍 Move Scene';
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
      // Fallback: place 0.65m straight in front of viewer if no surface hit yet
      const xrCam = renderer.xr.getCamera();
      const fwd = new THREE.Vector3(0, 0, -0.65).applyQuaternion(xrCam.quaternion);
      anchorGroup.position.copy(xrCam.position).add(fwd);
      anchorGroup.position.y -= 0.14;
      anchorGroup.quaternion.set(0, 0, 0, 1);
    }
    anchorGroup.visible = true;
    placedOnce = true;
    placingMode = false;
    reticle.visible = false;
    updateToolbarUI();
    notify();
    toast('Scene anchored in 6-DoF ARCore space! Walk freely off-board.', 'ok');
  }

  function enableReposition() {
    if (!active) return;
    placingMode = true;
    updateToolbarUI();
    notify();
    toast('Aim at any table or floor & tap Place Scene', 'info');
  }

  async function start(stepSceneObjects) {
    if (active) return true;
    const ok = await checkSupport();
    if (!ok) {
      toast('WebXR ARCore requires Android Chrome + ARCore. Use 🧠 AI Depth on this device!', 'warn');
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
      optionalFeatures: ['hit-test', 'depth-sensing', 'dom-overlay', 'local-floor'],
      depthSensing: {
        usagePreference: ['cpu-optimized'],
        dataFormatPreference: ['luminance-alpha', 'float32']
      },
      domOverlay: { root: domRoot }
    };

    try {
      session = await navigator.xr.requestSession('immersive-ar', sessionInit);
    } catch (err) {
      // Retry without depthSensing descriptor on older ARCore devices that reject depth config
      try {
        session = await navigator.xr.requestSession('immersive-ar', {
          optionalFeatures: ['hit-test', 'dom-overlay', 'local-floor'],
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

    controls.enabled = false;
    simBoardGroup.visible = false;
    alignmentGroup.visible = false;
    anchorDotsGroup.visible = false;
    anchorGroup.visible = false;
    selectionRing.visible = isHost() && STATE.objects.length > 0;

    // Transparent WebGL backdrop so ARCore live passthrough shows cleanly
    document.body.style.background = 'transparent';
    renderer.setClearAlpha(0);
    renderer.setScissorTest(false);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local');

    if (hasDepthFeature) {
      DepthOcclusion.setEnabled(true);
    }

    // World tap places scene cleanly when in placingMode
    session.addEventListener('select', () => {
      if (active && placingMode && reticle.visible) {
        lockPlacementNow();
      }
    });

    // Guaranteed clean recovery on Exit button OR Android hardware Back button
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
        if ($('badge-diag')) $('badge-diag').textContent = hasLiveDepth ? 'ARCore Depth' : 'ARCore SLAM';
      }

      const refSpace = renderer.xr.getReferenceSpace();
      const xrSession = renderer.xr.getSession();

      // 1. Initialize Hit-Test source once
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

      // 2. Update Hit-Test Surface Reticle while placing
      if (placingMode && hitTestSource && refSpace) {
        try {
          const hits = frame.getHitTestResults(hitTestSource);
          if (hits && hits.length > 0) {
            const pose = hits[0].getPose(refSpace);
            if (pose) {
              reticle.visible = true;
              reticle.matrix.fromArray(pose.transform.matrix);
              const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
              reticle.matrix.decompose(p, q, s);
              anchorGroup.position.lerp(p, 0.35);
              anchorGroup.quaternion.slerp(q, 0.35);
              anchorGroup.visible = true;
            }
          } else {
            reticle.visible = false;
          }
        } catch (_) {}
      }

      // 3. Stream Native 60 FPS Hardware Depth Map into Universal Occlusion Shader (strictly cpu-optimized)
      if (hasDepthFeature && xrSession?.depthUsage === 'cpu-optimized' && refSpace && typeof frame.getDepthInformation === 'function') {
        try {
          const viewerPose = frame.getViewerPose(refSpace);
          if (viewerPose && viewerPose.views && viewerPose.views.length > 0) {
            const depthInfo = frame.getDepthInformation(viewerPose.views[0]);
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
        } catch (_) {}
      }

      // 4. Animate Scene Objects (Auto-Spin, Explode, Room Sync, Selection Ring)
      try {
        if (typeof stepSceneObjects === 'function') stepSceneObjects(dt, now);
      } catch (_) {}

      // 5. Sync Depth Pre-Pass Shader to Active XR Camera & Render
      const xrCam = renderer.xr.getCamera();
      const viewCam = (xrCam && xrCam.cameras && xrCam.cameras[0]) ? xrCam.cameras[0] : camera;
      DepthOcclusion.syncForWebXR(viewCam, camera);

      if (xrFrames % 12 === 0) updateToolbarUI();
      renderer.render(scene, camera);
    });

    toast(
      hasDepthFeature
        ? '⚡ ARCore XR + Hardware Depth Active! Aim at table & tap Place.'
        : '⚡ ARCore 6-DoF SLAM Active! Aim at table & tap Place.',
      'ok'
    );
    return true;
  }

  function cleanupAfterSessionEnd() {
    if (!active && !session) return;
    active = false;
    session = null;
    hitTestSource = null;
    hitTestRequested = false;
    hasLiveDepth = false;
    reticle.visible = false;

    renderer.setAnimationLoop(null);
    renderer.xr.enabled = false;
    document.body.style.background = '';

    DepthOcclusion.setXRVisualOverlay(false);
    DepthOcclusion.clear();
    DepthOcclusion.setEnabled(false);

    if (xrBar) xrBar.style.display = 'none';
    notify();

    // Restore standard AR View cleanly (or 3D View if user left via room exit)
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
    start,
    stop,
    toggle,
    lockPlacementNow,
    enableReposition,
    setStatusListener(fn) { onStatusChange = fn || (() => {}); }
  };
})();
