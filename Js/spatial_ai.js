import * as THREE from 'three';
import {
  $, clamp, wrapDeg, toast,
  STATE, isHost, isARTrackingMode, getSelectedObj, highlightGestureCard, hooks
} from './state.js';
import {
  glCanvas, ovCanvas, ovCtx, camVideo, renderer, scene, camera, anchorGroup,
  handOcclGroup, handJointMeshes,
  parseText3D, addSceneObject, syncSlidersFromSelected,
  ensureCameraRunning, stopCameraStream, applySimCameraPip,
  rotateObjectCameraRelative, bakeAutoSpinIfNeeded, updateEditHintPill
} from './scene3d.js';

const PAGE_TITLES = ['Controls', 'Quick Spawn', '3D Keyboard'];

/* =========================================================================
   APPROVED TIMINGS, ZERO-PHANTOM-CLICK THRESHOLDS & GLASS DEFAULTS
   ========================================================================= */
const NO_HAND_WATCHDOG_MS    = 120;   // Hard 120ms timeout -> immediate cursor/hover wipe
const GESTURE_STABILITY_MS   = 180;   // 180ms continuous hold before any gesture starts charging
const MODE_SWITCH_LOCKOUT_MS = 1000;  // 1.0s lockout after switching OBJECT <-> PANEL hands

const SUMMON_HOLD_MS         = 1400;  // 1.40s Open Palm -> Enter PANEL HANDS / Summon Panel
const PARK_HOLD_MS           = 900;   // 0.90s Peace -> Park Panel in space & return to OBJECT HANDS
const CLOSE_HOLD_MS          = 1100;  // 1.10s Fist -> Hide Panel & return to OBJECT HANDS
const HOLD_GRACE_MS          = 220;   // Brief 1-2 frame flicker grace during intentional holds

const BTN_CLICK_HOLD_MS      = 800;   // 0.80s deliberate Index Point click dwell
const BTN_CLICK_GRACE_MS     = 110;   // Tiny hover jitter grace while still pointing
const BTN_GLOBAL_COOLDOWN_MS = 850;   // 0.85s global post-click cooldown across ALL buttons

const OPACITY_PRESETS        = [0.50, 0.62, 0.78]; // Balanced semi-transparent frosted glass

// Dual-Mode Hand Control State: 'OBJECT' | 'PANEL' (never both at once!)
let activeHandMode = 'OBJECT';

// Update Tab 5 Visual Gesture Guide to reflect Dual-Mode Hand Gestures
(function syncGuideLabels() {
  const setCard = (key, ico, title, desc) => {
    const el = document.querySelector(`.gest-card[data-gest="${key}"]`);
    if (el) el.innerHTML = `<div class="gest-ico">${ico}</div><div><b>${title}</b><div class="muted">${desc}</div></div>`;
  };
  setCard('PANEL_CLICK',  '☝️', 'Index Point Click (0.80s)', 'In PANEL mode: raise ONLY index finger to aim & hold 0.80s on one button (zero phantom clicks).');
  setCard('PANEL_DRAG',   '👌', 'OK Pinch Grab & Place', 'In PANEL mode: touch thumb+index with 3 fingers fanned to place vertical panel anywhere in space.');
  setCard('PANEL_RESIZE', '✌️', 'Peace: Park Panel (0.90s)', 'In PANEL mode: hold Peace 0.90s to keep panel parked in space & switch back to OBJECT hands.');
  setCard('PANEL_DEPTH',  '✊', 'Fist: Close Panel (1.10s)', 'In PANEL mode: hold Fist 1.10s to hide AR Panel & return to OBJECT hands.');
  setCard('PANEL_SWIPE',  '👋', 'Air Swipe Pages', 'In PANEL mode: quick horizontal flick flips Controls → Quick Spawn → 3D Keyboard.');
  setCard('PANEL_SUMMON', '🖐️', 'Open Palm → Panel (1.40s)', 'In OBJECT mode: hold Open Palm 1.40s to summon/focus AR Panel in PANEL mode.');
  setCard('PINCH',        '🤏', 'Pinch (Obj Move / 3D Rot)', 'In OBJECT mode: slides hologram on board (AR) or rotates in full 3D (3D View).');
  setCard('FIST',         '✊', 'Fist (Obj Rot & Height)', 'In OBJECT mode: drag left/right to spin Y, up/down to lift Height Y (AR).');
  setCard('PEACE',        '✌️', 'Peace / 2-Hand Scale', 'In OBJECT mode: move Peace up/down or spread 2-hand pinch to resize hologram.');
  setCard('PALM',         '🖐️', 'Brief Palm Release', 'In OBJECT mode: quick open palm (<0.35s) releases grab; hold 1.40s switches to PANEL mode.');
})();

// Lightweight Procedural Web Audio Glass Tick + Android Haptic Pulse
let audioCtx = null;
function playGlassClickFeedback(pitch = 940) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(16);
    }
  } catch (_) {}
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.45, now + 0.036);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  } catch (_) {}
}

function getActiveRenderCam() {
  if (renderer?.xr?.isPresenting) {
    const xrCam = renderer.xr.getCamera();
    return (xrCam && xrCam.cameras && xrCam.cameras.length > 0) ? xrCam.cameras[0] : xrCam;
  }
  return camera;
}

/* =========================================================================
   1. WORLD-LOCKED, STRICT 90° VERTICAL FROSTED GLASS AR PANEL
   ========================================================================= */
export const SpatialOS = (() => {
  const root = new THREE.Group();
  root.visible = false;

  // Strict Space-Lock Parenting:
  // - AR View / iOS Spatial XR / 3D View -> ALWAYS parented to `anchorGroup` (table/board world)
  // - Android ARCore XR -> ALWAYS parented to `scene` (6-DoF ARCore world)
  // NEVER falls back to camera space!
  let currentParent = anchorGroup;
  currentParent.add(root);

  const panelGroup = new THREE.Group();
  root.add(panelGroup);

  // Compact Spatial Tablet Dimensions (28 cm x 18 cm -> comfortable gap on portrait phones!)
  const PANEL_W = 0.28;
  const PANEL_H = 0.182;
  const BAR_W = 0.275;
  const BAR_H = 0.038;
  const BAR_GAP = 0.011;
  const BAR_OFFSET_Y = -(PANEL_H * 0.5 + BAR_H * 0.5 + BAR_GAP);
  const GROUND_CLEARANCE = 0.04; // Bottom of pill bar sits 4 cm above AR plane
  const DEFAULT_CENTER_Y = GROUND_CLEARANCE + BAR_H + BAR_GAP + PANEL_H * 0.5; // ~0.180 m above plane

  // Remembered permanent world/anchor coordinates (preserved across hide/re-open & mode switches!)
  const targetPos = new THREE.Vector3(0, DEFAULT_CENTER_Y, -0.18);
  let targetYaw = 0; // Yaw-only rotation around plane normal +Y -> pitch = 0°, roll = 0° ALWAYS!
  const targetQuat = new THREE.Quaternion();
  let targetScale = 1.0;
  let placedParentType = null; // 'anchor' | 'xr' | null

  // Main Glass Panel Canvas
  const cv = document.createElement('canvas');
  cv.width = 640;
  cv.height = 416;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;

  const mainMat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide
  });
  const mainMesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), mainMat);
  mainMesh.renderOrder = 20;
  mainMesh.userData.surface = 'main';
  panelGroup.add(mainMesh);

  // Subtle Frosted Glass Backplate (when walking behind your world-locked panel)
  const backMat = new THREE.MeshBasicMaterial({
    color: 0x0b1324,
    transparent: true,
    opacity: 0.46,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide
  });
  const backMesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), backMat);
  backMesh.position.z = -0.002;
  backMesh.renderOrder = 19;
  panelGroup.add(backMesh);

  // 3D Tactile Button Pop/Press Highlight (+4mm hover pop / -3mm press)
  const popMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    depthTest: true
  });
  const hoverPopMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.04), popMat);
  hoverPopMesh.visible = false;
  hoverPopMesh.renderOrder = 21;
  panelGroup.add(hoverPopMesh);
  let currentPopZ = 0;
  let targetPopZ = 0;

  // Dedicated Floating Bottom Control Pill Bar
  const barCv = document.createElement('canvas');
  barCv.width = 640;
  barCv.height = 88;
  const barCtx = barCv.getContext('2d');
  const barTex = new THREE.CanvasTexture(barCv);
  barTex.colorSpace = THREE.SRGBColorSpace;

  const barMat = new THREE.MeshBasicMaterial({
    map: barTex,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide
  });
  const barMesh = new THREE.Mesh(new THREE.PlaneGeometry(BAR_W, BAR_H), barMat);
  barMesh.position.set(0, BAR_OFFSET_Y, 0.002);
  barMesh.renderOrder = 21;
  barMesh.userData.surface = 'bar';
  panelGroup.add(barMesh);

  // Visual Grounded Anchor Stem + Soft Plane Contact Foot (reinforces strict 90° vertical plane lock!)
  const stemMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.42,
    depthWrite: false
  });
  const anchorStem = new THREE.Mesh(new THREE.CylinderGeometry(0.0014, 0.0014, GROUND_CLEARANCE, 8), stemMat);
  anchorStem.position.set(0, BAR_OFFSET_Y - BAR_H * 0.5 - GROUND_CLEARANCE * 0.5, 0);
  anchorStem.renderOrder = 18;
  panelGroup.add(anchorStem);

  const footMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const anchorFoot = new THREE.Mesh(new THREE.RingGeometry(0.008, 0.014, 28).rotateX(-Math.PI / 2), footMat);
  anchorFoot.position.set(0, BAR_OFFSET_Y - BAR_H * 0.5 - GROUND_CLEARANCE + 0.0008, 0);
  anchorFoot.renderOrder = 18;
  panelGroup.add(anchorFoot);

  const raycaster = new THREE.Raycaster();
  const ptrNdc = new THREE.Vector2();

  let mainButtons = [];
  let barButtons = [];
  const titlebarRect = { x: 16, y: 12, w: 452, h: 58 };

  let opacityIdx = 1; // 62% default
  let moveMode = false;

  // Strict Single-Button Hover, 0.80s Point Hold, 0.85s Cooldown & Release Latch
  let hoveredBtn = null;
  let hoveringTitlebar = false;
  let holdBtnId = null;
  let holdElapsedMs = 0;
  let lastHoldTickTs = 0;
  let hoverMissSince = 0;
  let latchedBtnId = null;
  let globalCooldownUntil = 0;
  let flashBtnId = null;
  let flashUntil = 0;

  // Hand-Only Laser Cursor State (HARD 120ms NO-HAND WATCHDOG — ZERO PHANTOM CLICKS!)
  const cursor = {
    visible: false,
    surface: 'main',
    x: 320, y: 208,
    tx: 320, ty: 208,
    dragging: false,
    pointingActive: false,   // TRUE strictly when holding ☝️ Index Point in PANEL HANDS mode
    lastValidHandTs: 0,      // Updated ONLY on fresh confident hand frames
    lastDrawTs: 0,
    dirty: true
  };

  // Explicit Touchscreen Interaction State
  let touchDown = null;
  let touchDragPanel = false;
  let touchLastXY = { x: 0, y: 0 };

  // Reusable Math Vectors (zero per-frame GC)
  const _upY = new THREE.Vector3(0, 1, 0);
  const _camPosW = new THREE.Vector3();
  const _camQuatW = new THREE.Quaternion();
  const _camLocal = new THREE.Vector3();
  const _camFwdW = new THREE.Vector3();
  const _camFwdLocal = new THREE.Vector3();
  const _camRightW = new THREE.Vector3();
  const _camUpW = new THREE.Vector3();
  const _parentWorldQ = new THREE.Quaternion();
  const _invParentQ = new THREE.Quaternion();
  const _deltaW = new THREE.Vector3();
  const _deltaLocal = new THREE.Vector3();

  let lastAnimTickTs = 0;

  function getGlassAlpha() {
    return OPACITY_PRESETS[opacityIdx] || 0.62;
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }

  // Strictly enforces Space-Lock Parenting: ARCore XR -> `scene`; everything else -> `anchorGroup`!
  function syncWorldParent() {
    const isXR = STATE.mode === 'xr';
    const desiredParent = isXR ? scene : anchorGroup;
    const desiredType = isXR ? 'xr' : 'anchor';

    if (desiredParent !== currentParent) {
      currentParent.remove(root);
      desiredParent.add(root);
      currentParent = desiredParent;
      // Only re-place when crossing between completely different coordinate worlds (Board <-> ARCore)
      if (placedParentType !== desiredType) {
        placedParentType = null;
      }
    }
    return desiredType;
  }

  // Computes safe FOV-aware distance so panel always spans ~58% of horizontal screen width (never glued to camera!)
  function computeSafeViewingDistance(activeCam) {
    const vFovRad = THREE.MathUtils.degToRad(clamp(activeCam?.fov || 60, 35, 90));
    const aspect = clamp(activeCam?.aspect || (window.innerWidth / Math.max(1, window.innerHeight)), 0.42, 2.2);
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad * 0.5) * aspect);
    const desiredFrac = 0.58;
    const distByWidth = ((PANEL_W * targetScale) / desiredFrac) / Math.max(0.25, 2 * Math.tan(hFovRad * 0.5));
    return clamp(distByWidth, 0.78, 1.12);
  }

  // One-Shot Strict 90° Vertical Plane Placement at a Safe Viewing Gap
  function placeInFrontOfViewer(silent = false) {
    const spaceType = syncWorldParent();
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    currentParent.updateMatrixWorld(true);

    activeCam.getWorldPosition(_camPosW);
    activeCam.getWorldQuaternion(_camQuatW);
    const safeDist = computeSafeViewingDistance(activeCam);

    if (spaceType === 'xr') {
      // Android ARCore 6-DoF World Space: place vertically (+Y gravity up) at safeDist ahead
      _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW);
      _camFwdW.y = 0;
      if (_camFwdW.lengthSq() < 1e-4) _camFwdW.set(0, 0, -1);
      _camFwdW.normalize();

      const groundY = anchorGroup.visible ? anchorGroup.position.y : (_camPosW.y - 0.34);
      targetPos.set(
        _camPosW.x + _camFwdW.x * safeDist,
        groundY + DEFAULT_CENTER_Y * targetScale,
        _camPosW.z + _camFwdW.z * safeDist
      );
      targetYaw = Math.atan2(_camPosW.x - targetPos.x, _camPosW.z - targetPos.z);
    } else {
      // ChArUco Board / Table Local Space (`anchorGroup`, where board plane is Y = 0 and normal is strictly +Y!)
      if (STATE.mode === 'sim') {
        // 3D View: stand cleanly upright on back edge of virtual ChArUco board facing viewer
        const backZ = -Math.max(0.14, (STATE.boardConfig.heightM || 0.21) * 0.58);
        targetPos.set(0, DEFAULT_CENTER_Y * targetScale, backZ);
        _camLocal.copy(_camPosW);
        anchorGroup.worldToLocal(_camLocal);
        targetYaw = Math.atan2(_camLocal.x - targetPos.x, _camLocal.z - targetPos.z);
      } else if (!STATE.arLocked && !STATE.hasSmoothPose) {
        // Board not yet locked: park cleanly upright at the back edge of the ChArUco board
        const backZ = -Math.max(0.16, (STATE.boardConfig.heightM || 0.21) * 0.62);
        targetPos.set(0, DEFAULT_CENTER_Y * targetScale, backZ);
        targetYaw = 0;
      } else {
        // Live Locked AR View / iOS Spatial XR:
        // Project camera into board's local XZ plane & offset panel behind board center to guarantee safe viewing gap!
        _camLocal.copy(_camPosW);
        anchorGroup.worldToLocal(_camLocal);

        const panelY = DEFAULT_CENTER_Y * targetScale;
        let dirX = _camLocal.x;
        let dirZ = _camLocal.z;
        const horizCamDist = Math.hypot(dirX, dirZ);

        if (horizCamDist > 0.05) {
          dirX /= horizCamDist;
          dirZ /= horizCamDist;
        } else {
          // Camera directly overhead: use camera forward projected onto board XZ plane
          anchorGroup.getWorldQuaternion(_parentWorldQ);
          _invParentQ.copy(_parentWorldQ).invert();
          _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW);
          _camFwdLocal.copy(_camFwdW).applyQuaternion(_invParentQ);
          const fl = Math.hypot(_camFwdLocal.x, _camFwdLocal.z);
          if (fl > 1e-3) { dirX = -_camFwdLocal.x / fl; dirZ = -_camFwdLocal.z / fl; }
          else { dirX = 0; dirZ = 1; }
        }

        const dy = _camLocal.y - panelY;
        const targetHoriz = Math.sqrt(Math.max(0.06, safeDist * safeDist - dy * dy));
        // Always stand behind center hologram (0.14m..0.52m) while guaranteeing comfortable gap from lens
        const offsetBehind = clamp(targetHoriz - horizCamDist, 0.14, 0.52);

        targetPos.set(
          -dirX * offsetBehind,
          panelY,
          -dirZ * offsetBehind
        );
        // Yaw-only facing camera -> strict 90° vertical to the ChArUco board plane (pitch = 0, roll = 0)!
        targetYaw = Math.atan2(_camLocal.x - targetPos.x, _camLocal.z - targetPos.z);
      }
    }

    targetQuat.setFromAxisAngle(_upY, targetYaw);
    if (placedParentType !== spaceType) {
      panelGroup.position.copy(targetPos);
      panelGroup.quaternion.copy(targetQuat);
    }
    placedParentType = spaceType;
    moveMode = false;
    cursor.dirty = true;
    if (!silent) toast('AR Panel placed vertically in 3D space', 'ok');
  }

  // Moves the panel smoothly in space (camera-relative horizontal & vertical) while staying STRICTLY 90° VERTICAL!
  function movePanelInSpace(dxMeters, dyMeters, dzMeters = 0) {
    syncWorldParent();
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    currentParent.updateMatrixWorld(true);

    activeCam.getWorldQuaternion(_camQuatW);
    currentParent.getWorldQuaternion(_parentWorldQ);
    _invParentQ.copy(_parentWorldQ).invert();

    // Project camera right & forward cleanly onto the AR plane's local XZ axes
    _camRightW.set(1, 0, 0).applyQuaternion(_camQuatW);
    _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW);
    _camUpW.set(0, 1, 0).applyQuaternion(_camQuatW);

    _deltaW.set(0, 0, 0)
      .addScaledVector(_camRightW, dxMeters)
      .addScaledVector(_camUpW, dyMeters)
      .addScaledVector(_camFwdW, dzMeters);

    _deltaLocal.copy(_deltaW).applyQuaternion(_invParentQ);
    targetPos.add(_deltaLocal);

    // Keep panel safely above the table plane (never sinks below board y = 0!)
    const minY = (STATE.mode === 'xr')
      ? ((anchorGroup.visible ? anchorGroup.position.y : -1.5) + (GROUND_CLEARANCE + BAR_H + BAR_GAP + PANEL_H * 0.5) * targetScale)
      : (GROUND_CLEARANCE + BAR_H + BAR_GAP + PANEL_H * 0.5) * targetScale;
    targetPos.y = Math.max(minY, targetPos.y);

    // Keep yaw gently facing the viewer while remaining strictly 90° vertical (pitch = 0, roll = 0)
    activeCam.getWorldPosition(_camPosW);
    _camLocal.copy(_camPosW);
    currentParent.worldToLocal(_camLocal);
    const fx = _camLocal.x - targetPos.x;
    const fz = _camLocal.z - targetPos.z;
    if (Math.hypot(fx, fz) > 0.08) {
      targetYaw = Math.atan2(fx, fz);
      targetQuat.setFromAxisAngle(_upY, targetYaw);
    }

    placedParentType = (STATE.mode === 'xr') ? 'xr' : 'anchor';
    cursor.dirty = true;
  }

  function clearHoverAndCursor() {
    const changed = cursor.visible || hoveredBtn !== null || holdElapsedMs > 0 || hoveringTitlebar;
    cursor.visible = false;
    cursor.pointingActive = false;
    cursor.dragging = false;
    hoveredBtn = null;
    hoveringTitlebar = false;
    holdBtnId = null;
    holdElapsedMs = 0;
    hoverMissSince = 0;
    latchedBtnId = null;
    if (changed) cursor.dirty = true;
  }

  function drawGlassButton(c, registry, b, surface, now) {
    registry.push({ ...b, surface });
    const isHov = hoveredBtn && hoveredBtn.id === b.id && hoveredBtn.surface === surface;
    const isFlashing = flashBtnId === b.id && now < flashUntil;
    const inCooldown = now < globalCooldownUntil;
    const isLatched = latchedBtnId === b.id;
    const holdProg = (isHov && holdBtnId === b.id && !inCooldown && !isLatched && cursor.pointingActive)
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;

    if (isFlashing) {
      c.fillStyle = 'rgba(52, 211, 153, 0.94)';
    } else if (b.danger) {
      c.fillStyle = isHov ? 'rgba(244, 63, 94, 0.88)' : 'rgba(136, 19, 55, 0.78)';
    } else if (b.primary || b.active) {
      c.fillStyle = isHov ? 'rgba(34, 211, 238, 0.92)' : 'rgba(14, 116, 144, 0.86)';
    } else {
      c.fillStyle = isHov ? 'rgba(30, 58, 84, 0.92)' : 'rgba(18, 28, 46, 0.84)';
    }

    roundRect(c, b.x, b.y, b.w, b.h, b.r || 14);
    c.fill();

    // Deliberate 0.80s Fill Bar (only when actively holding ☝️ Index Point!)
    if (holdProg > 0.01) {
      c.save();
      roundRect(c, b.x, b.y, b.w, b.h, b.r || 14);
      c.clip();
      c.fillStyle = b.danger ? 'rgba(251, 113, 133, 0.55)' : 'rgba(34, 211, 238, 0.48)';
      c.fillRect(b.x, b.y, b.w * holdProg, b.h);
      c.fillStyle = '#34d399';
      c.fillRect(b.x, b.y + b.h - 5, b.w * holdProg, 5);
      c.restore();
    }

    c.strokeStyle = isFlashing
      ? '#a7f3d0'
      : isHov
        ? '#67e8f9'
        : (b.active ? 'rgba(52, 211, 153, 0.78)' : 'rgba(255, 255, 255, 0.22)');
    c.lineWidth = (isHov || isFlashing) ? 3 : 1.6;
    roundRect(c, b.x, b.y, b.w, b.h, b.r || 14);
    c.stroke();

    c.save();
    c.globalAlpha = (inCooldown && !isFlashing) ? 0.52 : 0.98;
    c.fillStyle = isFlashing ? '#04131c' : '#f8fafc';
    c.font = `700 ${b.fs || 18}px Inter, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(b.label, b.x + b.w * 0.5, b.y + b.h * 0.5);
    c.restore();
  }

  function drawCursorOnCanvas(c, now) {
    // Cursor is ONLY visible when a real hand is actively pointing (zero phantom cursors!)
    if (!cursor.visible || !cursor.pointingActive) return;
    const cx = cursor.x, cy = cursor.y;
    const inCooldown = now < globalCooldownUntil;
    const holdProg = (hoveredBtn && holdBtnId === hoveredBtn.id && !inCooldown && latchedBtnId !== hoveredBtn.id)
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;

    c.save();
    const accent = inCooldown ? '#94a3b8' : (hoveredBtn ? '#67e8f9' : '#22d3ee');
    const g = c.createRadialGradient(cx, cy, 3, cx, cy, 24);
    g.addColorStop(0, inCooldown ? 'rgba(148,163,184,0.30)' : 'rgba(34,211,238,0.52)');
    g.addColorStop(1, 'rgba(34,211,238,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(cx, cy, 24, 0, Math.PI * 2); c.fill();

    c.beginPath(); c.arc(cx, cy, 14, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(255,255,255,0.68)';
    c.lineWidth = 2;
    c.stroke();

    if (holdProg > 0.02) {
      c.beginPath();
      c.arc(cx, cy, 14, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * holdProg);
      c.strokeStyle = '#34d399';
      c.lineWidth = 4.2;
      c.lineCap = 'round';
      c.stroke();
    }

    c.beginPath(); c.arc(cx, cy, 5.5, 0, Math.PI * 2);
    c.fillStyle = accent;
    c.fill();
    c.strokeStyle = '#04131c';
    c.lineWidth = 1.6;
    c.stroke();
    c.restore();
  }

  function redraw(now = performance.now()) {
    const glassA = getGlassAlpha();
    const inCooldown = now < globalCooldownUntil;
    const sel = getSelectedObj();
    const isPanelHands = activeHandMode === 'PANEL';

    /* ---- 1. MAIN SEMI-TRANSPARENT FROSTED GLASS PANEL ---- */
    mainButtons = [];
    ctx.clearRect(0, 0, cv.width, cv.height);

    ctx.fillStyle = `rgba(10, 16, 28, ${glassA.toFixed(2)})`;
    roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 24);
    ctx.fill();

    // Soft glass top sheen
    const sheen = ctx.createLinearGradient(0, 4, 0, 150);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.09)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheen;
    roundRect(ctx, 4, 4, cv.width - 8, 146, 24);
    ctx.fill();

    const movingHi = moveMode || cursor.dragging;
    ctx.strokeStyle = movingHi
      ? 'rgba(52, 211, 153, 0.94)'
      : (isPanelHands ? 'rgba(34, 211, 238, 0.72)' : 'rgba(148, 163, 184, 0.45)');
    ctx.lineWidth = movingHi ? 4.2 : 2.8;
    roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 24);
    ctx.stroke();

    // Header strip showing active Dual-Mode Hand state
    ctx.fillStyle = movingHi ? 'rgba(16, 185, 129, 0.28)' : 'rgba(15, 23, 42, 0.56)';
    roundRect(ctx, titlebarRect.x, titlebarRect.y, titlebarRect.w, titlebarRect.h, 14);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isPanelHands ? '#67e8f9' : '#fde68a';
    ctx.font = '700 17px Inter, sans-serif';
    ctx.fillText(
      `${isPanelHands ? 'PANEL HANDS' : 'PARKED (OBJ HANDS)'}  •  ${PAGE_TITLES[STATE.arPanelPage]}`,
      28, 30
    );

    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    ctx.font = '600 12.5px "JetBrains Mono", monospace';
    ctx.fillText(
      movingHi
        ? 'PLACING VERTICAL PANEL — Release to lock permanently'
        : (sel ? `${sel.name}  |  ${sel.sc.toFixed(2)}x  |  ${Math.round(sel.ry)}°` : 'Locked 90° Vertical in Space'),
      28, 53
    );

    drawGlassButton(ctx, mainButtons, { id: 'pgPrev', label: '◀', x: 484, y: 17, w: 62, h: 48, fs: 18 }, 'main', now);
    drawGlassButton(ctx, mainButtons, { id: 'pgNext', label: '▶', x: 560, y: 17, w: 62, h: 48, fs: 18 }, 'main', now);

    // Spacious Non-Overlapping Button Grids
    if (STATE.arPanelPage === 0) {
      [
        { id: 'rotL', label: '↺  Rot -30°', x: 24,  y: 92,  w: 186, h: 110, fs: 19 },
        { id: 'rotR', label: '↻  Rot +30°', x: 227, y: 92,  w: 186, h: 110, fs: 19 },
        { id: 'spin', label: sel?.spin ? '⏸  Pause' : '▶  Spin', x: 430, y: 92, w: 186, h: 110, fs: 19, active: Boolean(sel?.spin) },
        { id: 'scDn', label: '−  Smaller',  x: 24,  y: 222, w: 186, h: 110, fs: 19 },
        { id: 'scUp', label: '+  Bigger',   x: 227, y: 222, w: 186, h: 110, fs: 19 },
        { id: 'exp',  label: sel?.ex > 0.5 ? 'Assemble' : 'Explode', x: 430, y: 222, w: 186, h: 110, fs: 19, active: (sel?.ex || 0) > 0.5 }
      ].forEach((b) => drawGlassButton(ctx, mainButtons, b, 'main', now));
    } else if (STATE.arPanelPage === 1) {
      [
        { id: 'sp_gyro',     label: '+ Gyro-Core',  x: 24,  y: 92,  w: 186, h: 110, fs: 18 },
        { id: 'sp_pavilion', label: '+ Pavilion',   x: 227, y: 92,  w: 186, h: 110, fs: 18 },
        { id: 'sp_atom',     label: '+ Atom',       x: 430, y: 92,  w: 186, h: 110, fs: 18 },
        { id: 'sp_drone',    label: '+ Drone',      x: 24,  y: 222, w: 186, h: 110, fs: 18 },
        { id: 'sp_cube',     label: '+ Glass Cube', x: 227, y: 222, w: 186, h: 110, fs: 18 },
        { id: 'sp_rocket',   label: '+ Rocket',     x: 430, y: 222, w: 186, h: 110, fs: 18, primary: true }
      ].forEach((b) => drawGlassButton(ctx, mainButtons, b, 'main', now));
    } else {
      ctx.fillStyle = 'rgba(5, 8, 17, 0.82)';
      roundRect(ctx, 22, 86, 466, 46, 12);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#f1f5f9';
      ctx.font = '600 17px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText((STATE.arTypedText || 'Type: red sphere, rocket...') + '|', 34, 109);

      drawGlassButton(ctx, mainButtons, { id: 'kb_go', label: 'Create', x: 502, y: 86, w: 116, h: 46, fs: 16, primary: true }, 'main', now);

      const rows = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
      rows.forEach((row, ri) => {
        const kw = 52, kh = 52, gap = 8;
        const rowW = row.length * (kw + gap) - gap;
        const sx = (cv.width - rowW) * 0.5, sy = 146 + ri * 60;
        for (let ci = 0; ci < row.length; ci++) {
          const ch = row[ci];
          drawGlassButton(ctx, mainButtons, { id: 'k_' + ch, key: ch, label: ch, x: sx + ci * (kw + gap), y: sy, w: kw, h: kh, fs: 18, r: 10 }, 'main', now);
        }
      });
      drawGlassButton(ctx, mainButtons, { id: 'k_SPC', label: 'SPACE', x: 98,  y: 326, w: 224, h: 44, fs: 15, r: 10 }, 'main', now);
      drawGlassButton(ctx, mainButtons, { id: 'k_DEL', label: 'DEL',   x: 336, y: 326, w: 102, h: 44, fs: 15, r: 10 }, 'main', now);
      drawGlassButton(ctx, mainButtons, { id: 'k_CLR', label: 'CLEAR', x: 452, y: 326, w: 100, h: 44, fs: 15, r: 10, danger: true }, 'main', now);
    }

    // Built-in 1-Line Gesture Legend
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = inCooldown ? '#34d399' : 'rgba(203, 213, 225, 0.88)';
    ctx.font = '600 12.5px Inter, sans-serif';
    ctx.fillText(
      inCooldown
        ? '✓ Action Confirmed — Cooldown Active'
        : (isPanelHands
          ? '☝️ Point Click (0.8s)  ·  👌 OK Move  ·  👋 Swipe  ·  ✌️ Park→Obj  ·  ✊ Close'
          : 'Panel Parked in Space  ·  Hold 🖐️ Palm 1.4s to Control Panel Again'),
      cv.width * 0.5, 390
    );

    if (cursor.surface === 'main') drawCursorOnCanvas(ctx, now);
    tex.needsUpdate = true;

    /* ---- 2. FLOATING BOTTOM CONTROL PILL BAR ---- */
    barButtons = [];
    barCtx.clearRect(0, 0, barCv.width, barCv.height);

    barCtx.fillStyle = `rgba(10, 16, 28, ${clamp(glassA + 0.10, 0.60, 0.88).toFixed(2)})`;
    roundRect(barCtx, 4, 4, barCv.width - 8, barCv.height - 8, 22);
    barCtx.fill();
    barCtx.strokeStyle = moveMode ? 'rgba(52, 211, 153, 0.85)' : 'rgba(255, 255, 255, 0.24)';
    barCtx.lineWidth = 2.4;
    barCtx.stroke();

    const pctLabel = `${Math.round(glassA * 100)}%`;
    [
      { id: 'bar_hmode',   label: isPanelHands ? 'Hands: Panel' : 'Hands: Obj', x: 12,  y: 14, w: 146, h: 60, fs: 15, r: 13, active: isPanelHands },
      { id: 'bar_move',    label: moveMode ? 'Done Move' : 'Move',              x: 168, y: 14, w: 108, h: 60, fs: 15, r: 13, active: moveMode },
      { id: 'bar_place',   label: 'Bring Here',                                 x: 286, y: 14, w: 120, h: 60, fs: 15, r: 13 },
      { id: 'bar_opacity', label: `Glass ${pctLabel}`,                          x: 416, y: 14, w: 112, h: 60, fs: 15, r: 13 },
      { id: 'bar_close',   label: 'Close',                                      x: 538, y: 14, w: 90,  h: 60, fs: 15, r: 13, danger: true }
    ].forEach((b) => drawGlassButton(barCtx, barButtons, b, 'bar', now));

    if (cursor.surface === 'bar') drawCursorOnCanvas(barCtx, now);
    barTex.needsUpdate = true;

    backMat.opacity = clamp(glassA * 0.72, 0.30, 0.60);
    stemMat.color.setHex(movingHi ? 0x34d399 : (isPanelHands ? 0x22d3ee : 0xfbbf24));
    footMat.color.setHex(movingHi ? 0x34d399 : (isPanelHands ? 0x22d3ee : 0xfbbf24));

    if (hoveredBtn && hoveredBtn.surface === 'main') {
      const bw = (hoveredBtn.w / cv.width) * PANEL_W;
      const bh = (hoveredBtn.h / cv.height) * PANEL_H;
      const bx = ((hoveredBtn.x + hoveredBtn.w * 0.5) / cv.width - 0.5) * PANEL_W;
      const by = (0.5 - (hoveredBtn.y + hoveredBtn.h * 0.5) / cv.height) * PANEL_H;
      hoverPopMesh.scale.set(bw / 0.1, bh / 0.04, 1);
      hoverPopMesh.position.x = bx;
      hoverPopMesh.position.y = by;
      hoverPopMesh.visible = true;
      const flashing = flashBtnId === hoveredBtn.id && now < flashUntil;
      popMat.color.setHex(flashing ? 0x34d399 : 0x22d3ee);
      popMat.opacity = flashing ? 0.30 : 0.14;
      targetPopZ = flashing ? -0.003 : 0.004;
    } else {
      hoverPopMesh.visible = false;
      targetPopZ = 0;
    }

    if ($('ar-page-badge')) $('ar-page-badge').textContent = `Page ${STATE.arPanelPage + 1}/3`;
    cursor.dirty = false;
    cursor.lastDrawTs = now;
  }

  // Strict Single-Button Non-Overlapping Raycast
  function hitTestRayNDC(nx, ny) {
    if (!STATE.arScreenOn || !root.visible) return { btn: null, titlebar: false, hitSurface: null, px: 0, py: 0 };
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    panelGroup.updateMatrixWorld(true);

    ptrNdc.set(nx, ny);
    raycaster.setFromCamera(ptrNdc, activeCam);
    const hits = raycaster.intersectObjects([mainMesh, barMesh], false);
    if (!hits.length || !hits[0].uv) {
      return { btn: null, titlebar: false, hitSurface: null, px: 0, py: 0 };
    }

    const h = hits[0];
    const surface = h.object.userData.surface;
    const isMain = surface === 'main';
    const w = isMain ? cv.width : barCv.width;
    const hPx = isMain ? cv.height : barCv.height;
    const px = h.uv.x * w;
    const py = (1 - h.uv.y) * hPx;
    const list = isMain ? mainButtons : barButtons;

    const pad = 1;
    let bestBtn = null;
    let bestDist = Infinity;
    for (const b of list) {
      if (px >= b.x - pad && px <= b.x + b.w + pad && py >= b.y - pad && py <= b.y + b.h + pad) {
        const d = Math.hypot(px - (b.x + b.w * 0.5), py - (b.y + b.h * 0.5));
        if (d < bestDist) {
          bestDist = d;
          bestBtn = b;
        }
      }
    }
    if (bestBtn) return { btn: bestBtn, titlebar: false, hitSurface: surface, px, py };

    if (isMain) {
      const tr = titlebarRect;
      if (px >= tr.x && px <= tr.x + tr.w && py >= tr.y && py <= tr.y + tr.h) {
        return { btn: null, titlebar: true, hitSurface: 'main', px, py };
      }
    }

    return { btn: null, titlebar: false, hitSurface: surface, px, py };
  }

  function setPage(idx) {
    STATE.arPanelPage = ((idx % 3) + 3) % 3;
    hoveredBtn = null;
    holdBtnId = null;
    holdElapsedMs = 0;
    latchedBtnId = null;
    redraw(performance.now());
  }

  function triggerButton(b) {
    if (!b || !isHost()) return false;
    const now = performance.now();
    if (now < globalCooldownUntil) return false;

    globalCooldownUntil = now + BTN_GLOBAL_COOLDOWN_MS;
    latchedBtnId = b.id;
    flashBtnId = b.id;
    flashUntil = now + 320;
    holdElapsedMs = 0;
    holdBtnId = null;

    playGlassClickFeedback(940);

    const sel = getSelectedObj();
    if (b.id === 'pgPrev') setPage(STATE.arPanelPage - 1);
    else if (b.id === 'pgNext') setPage(STATE.arPanelPage + 1);
    else if (b.id === 'bar_close') { toggleARScreen(); return true; }
    else if (b.id === 'bar_hmode') {
      setHandControlMode(activeHandMode === 'PANEL' ? 'OBJECT' : 'PANEL', true);
    } else if (b.id === 'bar_place') {
      placeInFrontOfViewer(false);
    } else if (b.id === 'bar_move') {
      moveMode = !moveMode;
      toast(moveMode ? 'Drag screen to position vertical panel, tap Done Move to lock' : 'AR Panel locked in place', 'ok');
    } else if (b.id === 'bar_opacity') {
      opacityIdx = (opacityIdx + 1) % OPACITY_PRESETS.length;
      toast(`Panel glass opacity: ${Math.round(getGlassAlpha() * 100)}%`, 'info');
    } else if (b.id === 'rotL' && sel) { bakeAutoSpinIfNeeded(sel); sel.ry = wrapDeg(sel.ry - 30); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'rotR' && sel) { bakeAutoSpinIfNeeded(sel); sel.ry = wrapDeg(sel.ry + 30); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'spin' && sel) { sel.spin = !sel.spin; syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'scDn' && sel) { sel.sc = clamp(+(sel.sc - 0.15).toFixed(2), 0.3, 2.5); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'scUp' && sel) { sel.sc = clamp(+(sel.sc + 0.15).toFixed(2), 0.3, 2.5); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'exp' && sel) { sel.ex = sel.ex > 0.5 ? 0 : 1; syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'sp_gyro') addSceneObject({ kind: 'preset', modelId: 'gyro', name: 'Gyro-Core' });
    else if (b.id === 'sp_pavilion') addSceneObject({ kind: 'preset', modelId: 'pavilion', name: 'Pavilion' });
    else if (b.id === 'sp_atom') addSceneObject({ kind: 'preset', modelId: 'atom', name: 'Solar Atom' });
    else if (b.id === 'sp_drone') addSceneObject({ kind: 'preset', modelId: 'drone', name: 'Cyber Drone' });
    else if (b.id === 'sp_cube') addSceneObject({ kind: 'text3d', name: 'Glass Cube', modelId: 'cube', spec: { shape: 'cube', mat: 'glass' }, color: '#22d3ee', spin: false });
    else if (b.id === 'sp_rocket') addSceneObject({ kind: 'text3d', name: 'Gold Rocket', modelId: 'rocket', spec: { shape: 'rocket', mat: 'metal' }, color: '#fbbf24', spin: false });
    else if (b.id === 'k_SPC') STATE.arTypedText += ' ';
    else if (b.id === 'k_DEL') STATE.arTypedText = STATE.arTypedText.slice(0, -1);
    else if (b.id === 'k_CLR') STATE.arTypedText = '';
    else if (b.id === 'kb_go') {
      const parsed = parseText3D(STATE.arTypedText);
      if (parsed) {
        addSceneObject({ kind: 'text3d', name: parsed.label, modelId: parsed.shape, spec: parsed, color: parsed.color, sc: parsed.sc, wf: parsed.wf, spin: false });
        STATE.arTypedText = '';
      } else toast('Try: red sphere, glass cube, rocket, table', 'warn');
    } else if (b.key) {
      STATE.arTypedText = (STATE.arTypedText + b.key.toLowerCase()).slice(0, 28);
    }

    cursor.dirty = true;
    redraw(now);
    return true;
  }

  // Strictly gesture-gated aiming: ONLY called while hand holds ☝️ Index Point in PANEL HANDS mode!
  function aimWithIndexPoint(normX, normY, now) {
    cursor.lastValidHandTs = now;
    cursor.pointingActive = true;
    cursor.dragging = false;

    const nx = normX * 2 - 1;
    const ny = 1 - normY * 2;
    const hit = hitTestRayNDC(nx, ny);

    if (!hit.hitSurface) {
      cursor.visible = false;
      hoveringTitlebar = false;
      if (hoveredBtn) {
        if (!hoverMissSince) hoverMissSince = now;
        if (now - hoverMissSince > BTN_CLICK_GRACE_MS) {
          hoveredBtn = null;
          holdBtnId = null;
          holdElapsedMs = 0;
          latchedBtnId = null;
          cursor.dirty = true;
        }
      } else {
        latchedBtnId = null;
      }
      return;
    }

    hoverMissSince = 0;
    const switchedSurface = cursor.surface !== hit.hitSurface || !cursor.visible;
    cursor.visible = true;
    cursor.surface = hit.hitSurface;
    cursor.tx = hit.px;
    cursor.ty = hit.py;
    if (switchedSurface) {
      cursor.x = hit.px;
      cursor.y = hit.py;
    }
    hoveringTitlebar = hit.titlebar;

    const nextId = hit.btn ? hit.btn.id : null;
    const prevId = hoveredBtn ? hoveredBtn.id : null;
    if (nextId !== prevId) {
      hoveredBtn = hit.btn;
      holdBtnId = nextId;
      holdElapsedMs = 0;
      lastHoldTickTs = now;
      if (latchedBtnId && latchedBtnId !== nextId) latchedBtnId = null;
      cursor.dirty = true;
    }
  }

  // Explicit Touchscreen Tap & Move-Mode Drag (still works cleanly anytime panel is visible)
  glCanvas.addEventListener('pointerdown', (e) => {
    if (!STATE.arScreenOn || !root.visible || !isHost()) return;
    const rect = glCanvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    const hit = hitTestRayNDC(nx, ny);

    touchDown = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      btnId: hit.btn?.id || null
    };
    touchLastXY = { x: e.clientX, y: e.clientY };

    if (moveMode || hit.titlebar) {
      touchDragPanel = true;
      try { glCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });

  glCanvas.addEventListener('pointermove', (e) => {
    if (!touchDown || touchDown.id !== e.pointerId) return;
    if (touchDragPanel && STATE.arScreenOn) {
      const dx = e.clientX - touchLastXY.x;
      const dy = e.clientY - touchLastXY.y;
      touchLastXY = { x: e.clientX, y: e.clientY };
      if (Math.hypot(dx, dy) > 0.5) {
        movePanelInSpace(dx * 0.0014, -dy * 0.0012, 0);
      }
    }
  });

  function onTouchEnd(e) {
    if (!touchDown || touchDown.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - touchDown.x, e.clientY - touchDown.y);
    const startBtnId = touchDown.btnId;
    touchDown = null;
    if (touchDragPanel) {
      touchDragPanel = false;
      try { glCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
    }

    if (moved < 14 && startBtnId && STATE.arScreenOn) {
      const rect = glCanvas.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const ny = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      const hit = hitTestRayNDC(nx, ny);
      if (hit.btn && hit.btn.id === startBtnId) {
        hoveredBtn = hit.btn;
        triggerButton(hit.btn);
        hoveredBtn = null;
        latchedBtnId = null;
      }
    }
  }
  glCanvas.addEventListener('pointerup', onTouchEnd);
  glCanvas.addEventListener('pointercancel', onTouchEnd);

  // Per-Frame Watchdog + 0.80s Point-Hold Click Progression (ZERO Passive Gaze Auto-Clicking!)
  function updateGaze(now = performance.now()) {
    if (!STATE.arScreenOn || !root.visible) return;
    const spaceType = syncWorldParent();
    if (placedParentType !== spaceType) {
      placeInFrontOfViewer(true);
    }

    // HARD 120ms NO-HAND WATCHDOG:
    // If no fresh ☝️ Index Point frame arrived in the last 120ms, WIPE cursor, hover & timer immediately!
    if (!cursor.pointingActive || activeHandMode !== 'PANEL' || (now - cursor.lastValidHandTs) > NO_HAND_WATCHDOG_MS) {
      clearHoverAndCursor();
    }

    if (cursor.visible && cursor.pointingActive) {
      const dist = Math.hypot(cursor.tx - cursor.x, cursor.ty - cursor.y);
      const alpha = dist > 40 ? 0.44 : 0.25;
      if (dist > 0.35) {
        cursor.x += (cursor.tx - cursor.x) * alpha;
        cursor.y += (cursor.ty - cursor.y) * alpha;
        cursor.dirty = true;
      }
    }

    // Strict 0.80s Hold Timer (ONLY runs while ☝️ Index Point is actively held on a button!)
    const inCooldown = now < globalCooldownUntil;
    if (cursor.pointingActive && hoveredBtn && !cursor.dragging && !moveMode && !inCooldown && latchedBtnId !== hoveredBtn.id) {
      if (holdBtnId !== hoveredBtn.id) {
        holdBtnId = hoveredBtn.id;
        holdElapsedMs = 0;
        lastHoldTickTs = now;
      } else {
        const dtMs = clamp(now - (lastHoldTickTs || now), 0, 80);
        lastHoldTickTs = now;
        holdElapsedMs += dtMs;
        cursor.dirty = true;
        if (holdElapsedMs >= BTN_CLICK_HOLD_MS) {
          const lbl = hoveredBtn.label;
          if (triggerButton(hoveredBtn)) {
            highlightGestureCard('PANEL_CLICK');
            setGestHUD(`[PANEL] ✓ CLICKED: ${lbl}`, 0, false);
          }
        }
      }
    } else if (holdElapsedMs > 0) {
      holdElapsedMs = 0;
      lastHoldTickTs = now;
      cursor.dirty = true;
    }

    const animActive = now < flashUntil || now < globalCooldownUntil;
    if ((cursor.dirty || animActive) && now - cursor.lastDrawTs >= 28) {
      redraw(now);
    }
  }

  function updateSmooth(dt = 0.016) {
    if (!root.visible) return;
    lastAnimTickTs = performance.now();
    syncWorldParent();
    const k = clamp(dt * 12, 0.14, 0.30);
    panelGroup.position.lerp(targetPos, k);
    panelGroup.quaternion.slerp(targetQuat, k);
    const nextS = panelGroup.scale.x + (targetScale - panelGroup.scale.x) * k;
    panelGroup.scale.setScalar(nextS);

    currentPopZ += (targetPopZ - currentPopZ) * 0.28;
    hoverPopMesh.position.z = 0.002 + currentPopZ;
  }

  mainMesh.onBeforeRender = () => {
    const now = performance.now();
    if (now - lastAnimTickTs > 24) {
      updateGaze(now);
      updateSmooth(0.016);
    }
  };

  return {
    setVisible(on) {
      root.visible = Boolean(on);
      if (on) {
        const spaceType = syncWorldParent();
        // Keep the EXACT spot where the user placed it! Only auto-place on first open in this world.
        if (placedParentType !== spaceType) {
          placeInFrontOfViewer(true);
        }
        clearHoverAndCursor();
        redraw(performance.now());
      } else {
        moveMode = false;
        clearHoverAndCursor();
      }
    },
    setPage,
    nextPage(dir = 1) { setPage(STATE.arPanelPage + dir); },
    toggleKeyboard() { setPage(STATE.arPanelPage === 2 ? 0 : 2); },
    resetPanelTransform() {
      targetScale = 1.0;
      placeInFrontOfViewer(false);
    },
    placeInFrontOfViewer,
    movePanelInSpace,
    aimWithIndexPoint,
    clearHoverAndCursor,
    setDraggingVisual(on) {
      if (cursor.dragging !== Boolean(on)) {
        cursor.dragging = Boolean(on);
        cursor.dirty = true;
      }
    },
    hasHoverButton: () => Boolean(hoveredBtn),
    getHoveredButtonLabel: () => hoveredBtn?.label || '',
    getHoverHoldProgress: () => clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1),
    isInClickCooldown: () => performance.now() < globalCooldownUntil,
    isLatched: () => Boolean(latchedBtnId),
    getPanelScale: () => targetScale,
    setPanelScale(s) { targetScale = clamp(s, 0.72, 1.45); },
    markDirty() { cursor.dirty = true; },
    updateGaze,
    updateSmooth,
    redraw
  };
})();

function setHandControlMode(nextMode, showToast = false) {
  activeHandMode = nextMode === 'PANEL' ? 'PANEL' : 'OBJECT';
  SpatialOS.clearHoverAndCursor();
  SpatialOS.markDirty();
  if (STATE.arScreenOn) SpatialOS.redraw(performance.now());
  if (showToast) {
    toast(
      activeHandMode === 'PANEL'
        ? '🪟 PANEL HANDS active (3D objects locked safely)'
        : '🧊 OBJECT HANDS active (AR Panel parked in space)',
      'ok'
    );
  }
}

export function updateGazeDotsUI() {
  ['gaze-center', 'gaze-left', 'gaze-right'].forEach((id) => {
    const el = $(id);
    if (el) el.style.display = 'none';
  });
}

export function toggleARScreen() {
  if (!isHost()) return;
  STATE.arScreenOn = !STATE.arScreenOn;
  SpatialOS.setVisible(STATE.arScreenOn);
  if (STATE.arScreenOn) {
    setHandControlMode('PANEL', false);
    toast('AR Panel placed vertically — stays where you keep it', 'ok');
  } else {
    setHandControlMode('OBJECT', false);
  }
  updateGazeDotsUI();
  updateEditHintPill();
  $('btn-ar-screen')?.classList.toggle('active', STATE.arScreenOn);
  if ($('btn-panel-arscreen')) $('btn-panel-arscreen').textContent = `AR Panels: ${STATE.arScreenOn ? 'ON' : 'OFF'}`;
}

hooks.updateGazeDotsUI = updateGazeDotsUI;
hooks.toggleARScreen = toggleARScreen;

/* =========================================================================
   2. ORDERED DUAL-MODE HAND GESTURE ENGINE (OBJECT HANDS <-> PANEL HANDS)
   ========================================================================= */
const HAND_CONNS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]
];

export function setGestHUD(txt, pct, showProg) {
  if ($('gest-txt')) $('gest-txt').textContent = txt;
  if ($('gest-prog-wrap')) $('gest-prog-wrap').style.display = showProg ? 'block' : 'none';
  if ($('gest-prog')) $('gest-prog').style.width = `${pct}%`;
}

export function updateHandAIUI() {
  const b = $('hand-ai-badge');
  if (b) {
    b.textContent = STATE.handLoading ? 'Loading…' : (STATE.gesturesOn ? STATE.handAiState : 'Off');
    b.className = STATE.gesturesOn ? (STATE.handAiState.includes('Nap') ? 'badge warn' : 'badge ok') : 'badge';
  }
  $('btn-gestures')?.classList.toggle('active', STATE.gesturesOn);
  if ($('gest-hud')) $('gest-hud').style.display = (STATE.gesturesOn && (STATE.mode === 'ar' || STATE.mode === 'sim')) ? 'flex' : 'none';
  if ($('btn-panel-gestures')) $('btn-panel-gestures').textContent = STATE.handLoading ? 'Loading AI…' : (STATE.gesturesOn ? 'Disable Hand Gestures' : 'Enable Hand Gestures');
  updateEditHintPill();
}

class HandGestureEngine {
  constructor() {
    this.lm = null;
    this.lastTs = -1;

    // 180ms Pose Stability Buffer (Hysteresis — stops transition flicker!)
    this.stableCand = 'IDLE';
    this.stableSince = 0;
    this.stablePose = 'IDLE';

    // Mode-switch 1.0s lockout + release latch
    this.modeLockoutUntil = 0;
    this.waitReleasePose = null;

    // Timed Hold Charge State (Open Palm 1.40s / Peace 0.90s / Fist 1.10s)
    this.holdKey = null;
    this.holdMs = 0;
    this.holdLastSeenTs = 0;
    this.holdLastTickTs = 0;
    this.chargeRing = { active: false, nx: 0.5, ny: 0.5, prog: 0, color: '#34d399', label: '' };

    // 3D Object Manipulation Baselines (OBJECT HANDS mode)
    this.engaged = 'IDLE';
    this.ax = 0; this.ay = 0; this.ad = 0;
    this.sx = 0; this.sy = 0; this.sd = 0;
    this.prevSx = 0; this.prevSy = 0;
    this.startObj = null;

    // AR Panel OK-Pinch Grab & Place State (PANEL HANDS mode)
    this.panelGrabbing = false;
    this.lastGrabPos = { x: 0, y: 0, palm: 0.12 };

    // Air Swipe History (PANEL HANDS mode)
    this.swipeTrail = [];
    this.swipeCooldownUntil = 0;
  }

  async load() {
    if (this.lm) return true;
    STATE.handLoading = true;
    updateHandAIUI();
    toast('Loading MediaPipe Hand AI…', 'info');
    try {
      const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const fs = await vision.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
      const url = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
      // Strict 0.72 confidence kills false hand ghosts on ChArUco squares & wood tables!
      const opts = {
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.72,
        minHandPresenceConfidence: 0.72,
        minTrackingConfidence: 0.72
      };
      try {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, {
          ...opts,
          baseOptions: { modelAssetPath: url, delegate: 'GPU' }
        });
      } catch (_) {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, {
          ...opts,
          baseOptions: { modelAssetPath: url, delegate: 'CPU' }
        });
      }
      STATE.handLoading = false;
      toast('Ordered Dual-Mode Hand Gestures Ready!', 'ok');
      return true;
    } catch (_) {
      STATE.handLoading = false;
      STATE.gesturesOn = false;
      updateHandAIUI();
      toast('Hand AI failed to load', 'err');
      return false;
    }
  }

  reset() {
    this.stableCand = 'IDLE';
    this.stablePose = 'IDLE';
    this.engaged = 'IDLE';
    this.startObj = null;
    this.panelGrabbing = false;
    this.clearHold();
    this.swipeTrail = [];
    STATE.poseSoftLocked = false;
    STATE.lastHandLandmarks = [];
    handOcclGroup.visible = false;
    SpatialOS.clearHoverAndCursor();
    SpatialOS.setDraggingVisual(false);
    highlightGestureCard(null);
    setGestHUD(activeHandMode === 'PANEL' ? '[PANEL] NO HAND' : '[OBJECT] SHOW HAND', 0, false);
  }

  clearHold() {
    this.holdKey = null;
    this.holdMs = 0;
    this.holdLastSeenTs = 0;
    this.chargeRing.active = false;
  }

  d2(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  // Strict Minimum Hand-Size Filter (blocks tiny ChArUco marker false positives)
  isRealHand(lm) {
    if (!lm || lm.length < 21) return false;
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (let i = 0; i < 21; i++) {
      const p = lm[i];
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const area = (maxX - minX) * (maxY - minY);
    const palmSpan = this.d2(lm[0], lm[9]);
    return palmSpan >= 0.055 && area >= 0.0045;
  }

  // Mutually Exclusive Finger Bitmask Classifier
  classify(lm) {
    const w = lm[0];
    const palmSize = Math.max(0.05, this.d2(w, lm[9]));
    const pinchRatio = this.d2(lm[4], lm[8]) / palmSize;

    const ext = (tip, pip, mcp) => (
      this.d2(lm[tip], w) > this.d2(lm[pip], w) * 1.13 &&
      this.d2(lm[tip], w) > this.d2(lm[mcp], w) * 1.24
    );
    const curl = (tip, pip) => this.d2(lm[tip], w) < this.d2(lm[pip], w) * 1.05;

    const iE = ext(8, 6, 5), mE = ext(12, 10, 9), rE = ext(16, 14, 13), pE = ext(20, 18, 17);
    const iC = curl(8, 6), mC = curl(12, 10), rC = curl(16, 14), pC = curl(20, 18);
    const tE = this.d2(lm[4], lm[17]) > this.d2(lm[3], lm[17]) * 1.06 && this.d2(lm[4], lm[5]) > palmSize * 0.42;

    const base = {
      ix: lm[8].x, iy: lm[8].y,
      px: lm[9].x, py: lm[9].y,
      cx: lm[9].x, cy: lm[9].y,
      palmSize, pinchRatio
    };

    // 1. OK Pinch (thumb+index circle + middle/ring fanned out) vs Regular Pinch
    if (pinchRatio < 0.42) {
      const okFanned = (mE && rE) || (mE && pE) || (rE && pE);
      return {
        ...base,
        g: okFanned ? 'OK_PINCH' : 'PINCH',
        cx: (lm[4].x + lm[8].x) * 0.5,
        cy: (lm[4].y + lm[8].y) * 0.5
      };
    }
    // 2. Open Palm: all 5 fingers clearly open
    if (iE && mE && rE && pE && tE && pinchRatio > 0.55) {
      return { ...base, g: 'OPEN_PALM' };
    }
    // 3. Index Point: ONLY index finger straight up, middle+ring+pinky curled, not pinching
    if (iE && mC && rC && pC && pinchRatio > 0.52) {
      return { ...base, g: 'INDEX_POINT', cx: lm[8].x, cy: lm[8].y };
    }
    // 4. Peace (V-Sign): index + middle straight up, ring + pinky curled
    if (iE && mE && rC && pC && pinchRatio > 0.50) {
      return { ...base, g: 'PEACE', cx: (lm[8].x + lm[12].x) * 0.5, cy: (lm[8].y + lm[12].y) * 0.5 };
    }
    // 5. Closed Fist: all 4 fingers tightly curled
    if (iC && mC && rC && pC) {
      return { ...base, g: 'FIST' };
    }
    return { ...base, g: 'IDLE' };
  }

  // 180ms Pose Stability Filter (stops brief mid-transition finger shapes from misfiring)
  updateStablePose(rawPose, now) {
    if (rawPose === this.stablePose) {
      this.stableCand = rawPose;
      return this.stablePose;
    }
    if (rawPose !== this.stableCand) {
      this.stableCand = rawPose;
      this.stableSince = now;
      return this.stablePose;
    }
    if (now - this.stableSince >= GESTURE_STABILITY_MS) {
      this.stablePose = rawPose;
    }
    return this.stablePose;
  }

  stepTimedHold(key, targetMs, nx, ny, color, label, now) {
    if (this.holdKey !== key) {
      this.holdKey = key;
      this.holdMs = 0;
      this.holdLastTickTs = now;
    }
    const dtMs = clamp(now - (this.holdLastTickTs || now), 0, 120);
    this.holdLastTickTs = now;
    this.holdLastSeenTs = now;
    this.holdMs += dtMs;

    const prog = clamp(this.holdMs / targetMs, 0, 1);
    const rem = Math.max(0, (targetMs - this.holdMs) / 1000).toFixed(1);
    this.chargeRing = { active: true, nx, ny, prog, color, label };
    setGestHUD(`${label} (${rem}s)…`, Math.round(prog * 100), true);

    if (this.holdMs >= targetMs) {
      this.clearHold();
      return true;
    }
    return false;
  }

  decayHoldIfStale(now) {
    if (this.holdKey && (now - this.holdLastSeenTs) > HOLD_GRACE_MS) {
      this.clearHold();
    }
  }

  checkAirSwipe(rx, now) {
    if (now < this.swipeCooldownUntil) return 0;
    this.swipeTrail.push({ x: rx, t: now });
    while (this.swipeTrail.length && now - this.swipeTrail[0].t > 175) this.swipeTrail.shift();
    if (this.swipeTrail.length < 3) return 0;
    const first = this.swipeTrail[0], dt = (now - first.t) / 1000;
    if (dt < 0.05) return 0;
    const dx = rx - first.x;
    if (Math.abs(dx) > 0.24 && Math.abs(dx / dt) > 1.25) {
      this.swipeTrail = [];
      this.swipeCooldownUntil = now + 800;
      return dx > 0 ? 1 : -1;
    }
    return 0;
  }

  camNormToScreenNorm(nx, ny) {
    if (STATE.mode !== 'ar') return { x: nx, y: ny };
    const cw = ovCanvas.width || window.innerWidth;
    const ch = ovCanvas.height || window.innerHeight;
    const vw = STATE.lastTrackerRes.w || camVideo.videoWidth || cw;
    const vh = STATE.lastTrackerRes.h || camVideo.videoHeight || ch;
    const cs = Math.max(cw / vw, ch / vh);
    const ox = (cw - vw * cs) * 0.5;
    const oy = (ch - vh * cs) * 0.5;
    return {
      x: clamp((nx * vw * cs + ox) / cw, 0, 1),
      y: clamp((ny * vh * cs + oy) / ch, 0, 1)
    };
  }

  run(video, now) {
    if (!this.lm || !video || video.readyState < 2 || !isHost()) return;

    const napping = (now - STATE.lastHandSeenTs) > 2000;
    const throttled = STATE.liveFps < 24;
    const interval = napping ? 330 : (throttled ? 85 : 44);
    const nextBadge = napping ? 'Nap (3 FPS)' : (throttled ? 'Throttled' : 'Active');
    if (STATE.handAiState !== nextBadge) { STATE.handAiState = nextBadge; updateHandAIUI(); }
    if (now - STATE.lastHandRunTs < interval) return;
    STATE.lastHandRunTs = now;

    let ts = Math.round(now); if (ts <= this.lastTs) ts = this.lastTs + 1; this.lastTs = ts;
    let res;
    try { res = this.lm.detectForVideo(video, ts); } catch (_) { return; }

    // Filter out tiny/noisy false detections on ChArUco squares & background
    const rawHands = res?.landmarks || [];
    const hands = rawHands.filter((lm) => this.isRealHand(lm));
    STATE.lastHandLandmarks = hands;

    // Phase 1 Hand Occlusion Spheres
    if (STATE.handOcclOn && isARTrackingMode() && hands.length) {
      handOcclGroup.visible = true;
      const lm0 = hands[0], mir = STATE.facing === 'user', depth = 0.42;
      const vH = 2 * depth * Math.tan((camera.fov * Math.PI) / 360), vW = vH * camera.aspect;
      for (let i = 0; i < 21; i++) {
        const nx = mir ? 1 - lm0[i].x : lm0[i].x;
        handJointMeshes[i].position.set((nx - 0.5) * vW, (0.5 - lm0[i].y) * vH, -depth - (lm0[i].z || 0) * 0.25);
        handJointMeshes[i].visible = true;
      }
    } else {
      handOcclGroup.visible = false;
    }

    // HARD ZERO-HAND RESET (Zero Phantom Clicks!)
    if (!hands.length) {
      this.stableCand = 'IDLE';
      this.stablePose = 'IDLE';
      this.engaged = 'IDLE';
      this.startObj = null;
      this.panelGrabbing = false;
      this.waitReleasePose = null;
      this.swipeTrail = [];
      this.clearHold();
      STATE.poseSoftLocked = false;
      SpatialOS.clearHoverAndCursor();
      SpatialOS.setDraggingVisual(false);
      highlightGestureCard(null);
      setGestHUD(activeHandMode === 'PANEL' ? '[PANEL] NO HAND' : '[OBJECT] NO HAND', 0, false);
      return;
    }
    STATE.lastHandSeenTs = now;

    // Auto-sync safety: if AR Panel is closed, hand mode must ALWAYS be OBJECT
    if (!STATE.arScreenOn && activeHandMode === 'PANEL') {
      setHandControlMode('OBJECT', false);
    }

    const mir = STATE.facing === 'user';
    const h0 = this.classify(hands[0]);
    let rawDet = h0.g, rx = h0.cx, ry = h0.cy, rd = 0, palmSize = h0.palmSize;
    let tipX = h0.ix, tipY = h0.iy, palmX = h0.px, palmY = h0.py;

    if (hands.length >= 2) {
      const h1 = this.classify(hands[1]);
      const p0 = h0.g === 'PINCH' || h0.g === 'OK_PINCH';
      const p1 = h1.g === 'PINCH' || h1.g === 'OK_PINCH';
      if (p0 && p1) {
        rawDet = 'TWO_HAND_PINCH';
        rx = (h0.cx + h1.cx) * 0.5; ry = (h0.cy + h1.cy) * 0.5;
        rd = Math.hypot(h0.cx - h1.cx, h0.cy - h1.cy);
        palmSize = (h0.palmSize + h1.palmSize) * 0.5;
      } else {
        const chosen = h0.g !== 'IDLE' ? h0 : h1;
        rawDet = chosen.g; rx = chosen.cx; ry = chosen.cy; palmSize = chosen.palmSize;
        tipX = chosen.ix; tipY = chosen.iy; palmX = chosen.px; palmY = chosen.py;
      }
    }
    if (mir) { rx = 1 - rx; tipX = 1 - tipX; palmX = 1 - palmX; }

    // 180ms Pose Stability Filter
    const pose = this.updateStablePose(rawDet, now);

    // 1.0s Mode-Switch Lockout + Release Latch
    if (now < this.modeLockoutUntil) {
      SpatialOS.clearHoverAndCursor();
      SpatialOS.setDraggingVisual(false);
      this.panelGrabbing = false;
      this.engaged = 'IDLE';
      this.clearHold();
      setGestHUD(activeHandMode === 'PANEL' ? '[PANEL] READY…' : '[OBJECT] READY…', 0, false);
      return;
    }
    if (this.waitReleasePose) {
      if (rawDet === this.waitReleasePose || pose === this.waitReleasePose) {
        SpatialOS.clearHoverAndCursor();
        setGestHUD('RELEASE HAND TO CONTINUE', 0, false);
        return;
      }
      this.waitReleasePose = null;
    }

    /* =======================================================================
       MODE B: 🪟 PANEL HANDS (3D OBJECTS COMPLETELY LOCKED OUT!)
       ======================================================================= */
    if (activeHandMode === 'PANEL' && STATE.arScreenOn) {
      this.engaged = 'IDLE';
      this.startObj = null;
      STATE.poseSoftLocked = false;

      // 1. ☝️ INDEX POINT -> Laser Cursor + Deliberate 0.80s Single-Button Click
      if (pose === 'INDEX_POINT') {
        this.panelGrabbing = false;
        this.swipeTrail = [];
        this.clearHold();
        SpatialOS.setDraggingVisual(false);

        const scrTip = this.camNormToScreenNorm(tipX, tipY);
        SpatialOS.aimWithIndexPoint(scrTip.x, scrTip.y, now);

        if (SpatialOS.hasHoverButton()) {
          const pct = Math.round(SpatialOS.getHoverHoldProgress() * 100);
          highlightGestureCard('PANEL_CLICK');
          setGestHUD(
            SpatialOS.isInClickCooldown()
              ? '[PANEL] COOLDOWN…'
              : `[PANEL] ☝️ CLICKING: ${SpatialOS.getHoveredButtonLabel()}`,
            pct,
            !SpatialOS.isInClickCooldown() && !SpatialOS.isLatched()
          );
        } else {
          highlightGestureCard('PANEL_CLICK');
          setGestHUD('[PANEL] ☝️ POINT AT BUTTON', 0, false);
        }
        return;
      }

      // Immediately hide laser cursor whenever hand is NOT in ☝️ Index Point!
      SpatialOS.clearHoverAndCursor();

      // 2. 👌 OK PINCH -> Grab & Place Vertical Panel Anywhere in 3D Space (Sticks on Release!)
      if (pose === 'OK_PINCH') {
        this.swipeTrail = [];
        this.clearHold();
        if (!this.panelGrabbing) {
          this.panelGrabbing = true;
          this.lastGrabPos = { x: palmX, y: palmY, palm: palmSize };
          SpatialOS.setDraggingVisual(true);
        } else {
          const dx = (palmX - this.lastGrabPos.x) * 0.85;
          const dy = -(palmY - this.lastGrabPos.y) * 0.65;
          const dPalm = palmSize - this.lastGrabPos.palm;
          const dz = Math.abs(dPalm) > 0.008 ? (-dPalm * 1.4) : 0;
          this.lastGrabPos = { x: palmX, y: palmY, palm: palmSize };
          SpatialOS.movePanelInSpace(dx, dy, dz);
        }
        highlightGestureCard('PANEL_DRAG');
        setGestHUD('[PANEL] 👌 MOVING PANEL — RELEASE TO PARK', 0, false);
        return;
      }
      if (this.panelGrabbing) {
        this.panelGrabbing = false;
        SpatialOS.setDraggingVisual(false);
        toast('AR Panel parked at new spot!', 'ok');
      }

      // 3. 👋 AIR SWIPE (Open Palm horizontal flick) -> Switch Panel Page
      if (pose === 'OPEN_PALM') {
        this.clearHold();
        const dir = this.checkAirSwipe(palmX, now);
        if (dir !== 0) {
          SpatialOS.nextPage(dir > 0 ? 1 : -1);
          playGlassClickFeedback(1100);
          highlightGestureCard('PANEL_SWIPE');
          setGestHUD(dir > 0 ? '[PANEL] 👋 NEXT PAGE ▶' : '[PANEL] 👋 ◀ PREV PAGE', 0, false);
          toast(`AR Panel: ${PAGE_TITLES[STATE.arPanelPage]}`, 'ok');
          return;
        }
        highlightGestureCard('PANEL_SWIPE');
        setGestHUD('[PANEL] 👋 SWIPE TO FLIP PAGE', 0, false);
        return;
      }
      this.swipeTrail = [];

      // 4. ✌️ PEACE (Hold 0.90s) -> Park Panel in Space & Switch to 🧊 OBJECT HANDS!
      if (pose === 'PEACE') {
        highlightGestureCard('PANEL_RESIZE');
        const fired = this.stepTimedHold('PARK', PARK_HOLD_MS, palmX, palmY, '#fbbf24', '[PANEL] ✌️ PARK → OBJECT HANDS', now);
        if (fired) {
          playGlassClickFeedback(760);
          setHandControlMode('OBJECT', true);
          this.modeLockoutUntil = now + MODE_SWITCH_LOCKOUT_MS;
          this.waitReleasePose = 'PEACE';
        }
        return;
      }

      // 5. ✊ CLOSED FIST (Hold 1.10s) -> Hide/Close AR Panel & Switch to 🧊 OBJECT HANDS!
      if (pose === 'FIST') {
        highlightGestureCard('PANEL_DEPTH');
        const fired = this.stepTimedHold('CLOSE', CLOSE_HOLD_MS, palmX, palmY, '#fb7185', '[PANEL] ✊ CLOSE AR PANEL', now);
        if (fired) {
          playGlassClickFeedback(580);
          toggleARScreen();
          this.modeLockoutUntil = now + MODE_SWITCH_LOCKOUT_MS;
          this.waitReleasePose = 'FIST';
        }
        return;
      }

      this.decayHoldIfStale(now);
      if (!this.chargeRing.active) {
        highlightGestureCard(null);
        setGestHUD('[PANEL] ☝️ CLICK · 👌 MOVE · ✌️ PARK · ✊ CLOSE', 0, false);
      }
      return;
    }

    /* =======================================================================
       MODE A: 🧊 OBJECT HANDS (AR PANEL BUTTONS COMPLETELY LOCKED OUT!)
       ======================================================================= */
    this.panelGrabbing = false;
    this.swipeTrail = [];
    SpatialOS.clearHoverAndCursor();
    SpatialOS.setDraggingVisual(false);

    // 🖐️ OPEN PALM -> Brief (<0.35s) releases grab; Sustained (1.40s) enters 🪟 PANEL HANDS!
    if (pose === 'OPEN_PALM') {
      this.engaged = 'IDLE';
      this.startObj = null;
      STATE.poseSoftLocked = false;

      if (this.holdKey !== 'SUMMON') {
        this.holdKey = 'SUMMON';
        this.holdMs = 0;
        this.holdLastTickTs = now;
      }
      const dtMs = clamp(now - (this.holdLastTickTs || now), 0, 120);
      this.holdLastTickTs = now;
      this.holdLastSeenTs = now;
      this.holdMs += dtMs;

      if (this.holdMs > 320) {
        const eff = this.holdMs - 320;
        const need = SUMMON_HOLD_MS - 320;
        const prog = clamp(eff / need, 0, 1);
        const rem = Math.max(0, (SUMMON_HOLD_MS - this.holdMs) / 1000).toFixed(1);
        const lbl = STATE.arScreenOn ? '[OBJECT] 🖐️ FOCUS PANEL HANDS' : '[OBJECT] 🖐️ SUMMON AR PANEL';
        this.chargeRing = { active: true, nx: palmX, ny: palmY, prog, color: '#34d399', label: lbl };
        highlightGestureCard('PANEL_SUMMON');
        setGestHUD(`${lbl} (${rem}s)…`, Math.round(prog * 100), true);

        if (this.holdMs >= SUMMON_HOLD_MS) {
          this.clearHold();
          playGlassClickFeedback(1050);
          if (!STATE.arScreenOn) {
            toggleARScreen(); // Automatically enters PANEL HANDS at remembered or safe upright spot
          } else {
            setHandControlMode('PANEL', true);
          }
          this.modeLockoutUntil = now + MODE_SWITCH_LOCKOUT_MS;
          this.waitReleasePose = 'OPEN_PALM';
        }
      } else {
        this.chargeRing.active = false;
        highlightGestureCard('PALM');
        setGestHUD('[OBJECT] 🖐️ RELEASED', 0, false);
      }
      return;
    }
    this.decayHoldIfStale(now);

    const sel = getSelectedObj();
    if (!sel) {
      setGestHUD('[OBJECT] NO 3D OBJECT SELECTED', 0, false);
      return;
    }

    // Map OK_PINCH identically to PINCH in OBJECT mode for smooth ergonomic grabbing
    const objGesture = (pose === 'OK_PINCH') ? 'PINCH' : pose;

    if (objGesture === 'IDLE' || objGesture === 'INDEX_POINT') {
      if (this.engaged !== 'IDLE') {
        this.engaged = 'IDLE';
        this.startObj = null;
        STATE.poseSoftLocked = false;
      }
      highlightGestureCard(null);
      setGestHUD(
        STATE.mode === 'sim'
          ? '[OBJECT] 🤏 ROT · ✌️ SCALE · ✊ MOVE · 🖐️ PANEL'
          : '[OBJECT] 🤏 MOVE · ✊ ROT/H · ✌️ SCALE · 🖐️ PANEL',
        0, false
      );
      return;
    }

    // Engage Object Gesture (already passed 180ms stability filter!)
    if (objGesture !== this.engaged) {
      this.engaged = objGesture;
      this.ax = rx; this.ay = ry; this.ad = Math.max(0.05, rd);
      this.sx = rx; this.sy = ry; this.sd = this.ad;
      this.prevSx = rx; this.prevSy = ry;
      if (STATE.mode === 'sim') bakeAutoSpinIfNeeded(sel);
      this.startObj = { ...sel };
      STATE.poseSoftLocked = isARTrackingMode() && STATE.hasSmoothPose;
    }

    this.sx += (rx - this.sx) * 0.36;
    this.sy += (ry - this.sy) * 0.36;
    if (rd > 0) this.sd += (rd - this.sd) * 0.36;
    const stepX = this.sx - this.prevSx;
    const stepY = this.sy - this.prevSy;
    this.prevSx = this.sx;
    this.prevSy = this.sy;

    const dx = this.sx - this.ax, dy = this.sy - this.ay, s0 = this.startObj;
    let chg = false;

    if (STATE.mode === 'sim') {
      if (this.engaged === 'PINCH') {
        rotateObjectCameraRelative(sel, stepX * 5.2, stepY * 4.6, 0);
        highlightGestureCard('PINCH');
        setGestHUD(`[OBJECT] 🤏 3D ROT (${Math.round(sel.rx)}°, ${Math.round(sel.ry)}°)`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`[OBJECT] 🤏↔🤏 SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.4).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`[OBJECT] ✌️ SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.px = clamp(Math.round(s0.px + dx * 220), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('FIST');
        setGestHUD(`[OBJECT] ✊ MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      }
    } else {
      if (this.engaged === 'PINCH') {
        sel.px = clamp(Math.round(s0.px + dx * 240), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('PINCH');
        setGestHUD(`[OBJECT] 🤏 MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.ry = wrapDeg(s0.ry + dx * 360);
        sel.py = clamp(Math.round(s0.py - dy * 180), 0, 160);
        highlightGestureCard('FIST');
        setGestHUD(`[OBJECT] ✊ ROT ${sel.ry}° / H ${sel.py} mm`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.3).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`[OBJECT] ✌️ SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`[OBJECT] 🤏↔🤏 SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      }
    }

    if (chg) { syncSlidersFromSelected(); hooks.syncRoomState(); }
  }
}

export const handEngine = new HandGestureEngine();

export async function toggleGestures() {
  if (!isHost() || STATE.handLoading) return;
  if (STATE.gesturesOn) {
    STATE.gesturesOn = false;
    handEngine.reset();
    if (STATE.mode === 'sim') {
      stopCameraStream();
      ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
    }
    updateHandAIUI();
    return;
  }

  if (STATE.mode === 'sim') {
    STATE.facing = 'user';
    const ok = await ensureCameraRunning();
    if (!ok) return;
    applySimCameraPip(true);
    toast('3D Hand Edit ON (Front Cam — Flip for Rear)', 'ok');
  } else {
    const ok = await ensureCameraRunning();
    if (!ok) return;
  }

  if (await handEngine.load()) {
    STATE.gesturesOn = true;
    STATE.lastHandSeenTs = performance.now();
    activeHandMode = STATE.arScreenOn ? 'PANEL' : 'OBJECT';
    handEngine.reset();
    updateHandAIUI();
  } else if (STATE.mode === 'sim') {
    stopCameraStream();
  }
}

/* =========================================================================
   3. 2D OVERLAY DRAWING (MARKERS, 21-JOINT SKELETON & RADIAL CHARGE RINGS)
   ========================================================================= */
function drawChargeRing(mapNorm) {
  const ring = handEngine.chargeRing;
  if (!ring || !ring.active || ring.prog <= 0.01) return;
  const mir = STATE.facing === 'user';
  const rawX = mir ? (1 - ring.nx) : ring.nx;
  const [cx, cy] = mapNorm(rawX, ring.ny);

  ovCtx.save();
  ovCtx.beginPath();
  ovCtx.arc(cx, cy, 34, 0, Math.PI * 2);
  ovCtx.fillStyle = 'rgba(6, 10, 20, 0.58)';
  ovCtx.fill();
  ovCtx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ovCtx.lineWidth = 4;
  ovCtx.stroke();

  ovCtx.beginPath();
  ovCtx.arc(cx, cy, 34, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * ring.prog);
  ovCtx.strokeStyle = ring.color || '#34d399';
  ovCtx.lineWidth = 5;
  ovCtx.lineCap = 'round';
  ovCtx.stroke();

  ovCtx.fillStyle = '#f8fafc';
  ovCtx.font = '700 11px "JetBrains Mono", monospace';
  ovCtx.textAlign = 'center';
  ovCtx.textBaseline = 'middle';
  ovCtx.fillText(`${Math.round(ring.prog * 100)}%`, cx, cy);
  ovCtx.restore();
}

export function drawOverlay2D() {
  ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
  if (STATE.mode === 'vr') return;

  const cw = ovCanvas.width, ch = ovCanvas.height;
  const mir = STATE.facing === 'user';

  if (STATE.mode === 'ar') {
    const vw = STATE.lastTrackerRes.w || camVideo.videoWidth || cw;
    const vh = STATE.lastTrackerRes.h || camVideo.videoHeight || ch;
    const cs = Math.max(cw / vw, ch / vh), ox = (cw - vw * cs) * 0.5, oy = (ch - vh * cs) * 0.5;

    if (STATE.overlayOn) {
      const mp = (x, y) => [(mir ? vw - x : x) * cs + ox, y * cs + oy];
      STATE.lastTrackerRes.detected.forEach((m) => {
        ovCtx.beginPath();
        m.corners.forEach(([x, y], i) => { const [sx, sy] = mp(x, y); i ? ovCtx.lineTo(sx, sy) : ovCtx.moveTo(sx, sy); });
        ovCtx.closePath(); ovCtx.strokeStyle = '#22d3ee'; ovCtx.lineWidth = 2; ovCtx.stroke();
        const [bx, by] = mp((m.corners[0][0] + m.corners[2][0]) * 0.5, (m.corners[0][1] + m.corners[2][1]) * 0.5);
        ovCtx.fillStyle = 'rgba(11,18,33,0.86)'; ovCtx.fillRect(bx - 13, by - 8, 26, 16);
        ovCtx.fillStyle = '#67e8f9'; ovCtx.font = 'bold 10px "JetBrains Mono",monospace';
        ovCtx.textAlign = 'center'; ovCtx.textBaseline = 'middle'; ovCtx.fillText(`#${m.id}`, bx, by);
      });
    }

    if (STATE.gesturesOn && STATE.lastHandLandmarks.length) {
      const mn = (nx, ny) => [(mir ? 1 - nx : nx) * vw * cs + ox, ny * vh * cs + oy];
      drawSkeletons(mn, 0.85);
      drawChargeRing(mn);
    }
  } else if (STATE.mode === 'sim' && STATE.gesturesOn && STATE.lastHandLandmarks.length) {
    const mn = (nx, ny) => [(mir ? 1 - nx : nx) * cw, ny * ch];
    drawSkeletons(mn, 0.65);
    drawChargeRing(mn);
  }
}

function drawSkeletons(mapNorm, alpha) {
  const isPanel = activeHandMode === 'PANEL';
  const busy = handEngine.engaged !== 'IDLE' || handEngine.panelGrabbing;
  const col = busy ? '#34d399' : (isPanel ? '#38bdf8' : '#22d3ee');
  const pointing = isPanel && handEngine.stablePose === 'INDEX_POINT';

  STATE.lastHandLandmarks.forEach((lm) => {
    ovCtx.strokeStyle = col; ovCtx.lineWidth = 2.4; ovCtx.globalAlpha = alpha;
    ovCtx.beginPath();
    HAND_CONNS.forEach(([a, b]) => {
      const [ax, ay] = mapNorm(lm[a].x, lm[a].y), [bx, by] = mapNorm(lm[b].x, lm[b].y);
      ovCtx.moveTo(ax, ay); ovCtx.lineTo(bx, by);
    });
    ovCtx.stroke(); ovCtx.globalAlpha = Math.min(1, alpha + 0.15);
    [0, 4, 8, 12, 16, 20].forEach((i) => {
      const [px, py] = mapNorm(lm[i].x, lm[i].y);
      const isPointTip = i === 8 && pointing;
      ovCtx.beginPath(); ovCtx.arc(px, py, isPointTip ? 7.5 : (i === 4 || i === 8) ? 5 : 3.8, 0, Math.PI * 2);
      ovCtx.fillStyle = isPointTip ? '#34d399' : (i === 4 || i === 8) ? '#ffffff' : col;
      ovCtx.fill();
      ovCtx.strokeStyle = '#060a14'; ovCtx.lineWidth = 1.5; ovCtx.stroke();
    });
    ovCtx.globalAlpha = 1;
  });
}
