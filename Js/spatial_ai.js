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
import { palmWheel } from './palm_wheel.js';

const PAGE_TITLES = ['Controls', 'Teaching Spawn', '3D Keyboard'];

const STAGE_TEACHING_MODELS = [
  { modelId: 'motor',    name: '2-Stroke Engine', color: '#38bdf8' },
  { modelId: 'heart',    name: 'Beating Heart',   color: '#fb7185' },
  { modelId: 'building', name: 'Smart Tower',     color: '#22d3ee' }
];
let stageModelIdx = 0;

/* =========================================================================
   FORGIVING TIMINGS, 1€ CURSOR FILTER & MAGNETIC SNAP CONSTANTS
   ========================================================================= */
const NO_HAND_WATCHDOG_MS    = 350;
const GESTURE_STABILITY_MS   = 120;

const THUMBS_UP_HOLD_MS      = 1000;
const THUMBS_UP_COOLDOWN_MS  = 4000;
const HOLD_GRACE_MS          = 260;

const BTN_CLICK_HOLD_MS      = 420;
const BTN_CLICK_GRACE_MS     = 260;
const BTN_GLOBAL_COOLDOWN_MS = 260;
const BTN_REPEAT_INTERVAL_MS = 320;
const MAGNETIC_PAD_PX        = 16;

const REPEATABLE_BTNS        = new Set(['rotL', 'rotR', 'scDn', 'scUp', 'cmp_rotL', 'cmp_rotR', 'cmp_scDn', 'cmp_scUp']);
const OPACITY_PRESETS        = [0.54, 0.68, 0.82];

// Auto-routed interaction state: resolves per-frame to 'PANEL' or 'OBJECT'
let activeRoute = 'OBJECT';

class OneEuro1D {
  constructor(minCutoff = 1.6, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = 0;
  }
  reset(val = null, t = 0) {
    this.xPrev = val;
    this.dxPrev = 0;
    this.tPrev = t;
  }
  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(1e-4, dt));
  }
  filter(x, tMs) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      this.tPrev = tMs;
      return x;
    }
    const dt = clamp((tMs - this.tPrev) / 1000, 0.004, 0.12);
    this.tPrev = tMs;
    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const aX = this.alpha(cutoff, dt);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

let audioCtx = null;
function playGlassClickFeedback(pitch = 940) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(14);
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
   PALM WHEEL STAGE ACTIONS & DYNAMIC TAB 6 TOGGLE
   ========================================================================= */
function handlePalmWheelAction(sliceId) {
  if (!isHost()) return;
  if (sliceId === 'voice') {
    window.startVoiceAIFromGesture?.();
    toast('🎤 Palm Wheel: Voice AI Active', 'ok');
    return;
  }
  if (sliceId === 'explode') {
    const sel = getSelectedObj();
    if (sel) {
      sel.ex = sel.ex > 0.5 ? 0 : 1;
      syncSlidersFromSelected();
      hooks.syncRoomState();
      toast(sel.ex > 0.5 ? `💥 Exploded: ${sel.name}` : `🧩 Assembled: ${sel.name}`, 'ok');
    } else {
      toast('No 3D model selected to explode', 'warn');
    }
    return;
  }
  if (sliceId === 'panel') {
    toggleARScreen();
    return;
  }
  if (sliceId === 'model') {
    stageModelIdx = (stageModelIdx + 1) % STAGE_TEACHING_MODELS.length;
    const target = STAGE_TEACHING_MODELS[stageModelIdx];
    const existing = STATE.objects.find((o) => o.modelId === target.modelId);
    if (existing) {
      STATE.selectedId = existing.id;
      syncSlidersFromSelected();
      hooks.syncRoomState();
      toast(`⚙️ Switched to ${existing.name}`, 'ok');
    } else {
      addSceneObject({
        kind: 'preset',
        modelId: target.modelId,
        name: target.name,
        color: target.color,
        spin: false
      });
      toast(`⚙️ Loaded ${target.name}`, 'ok');
    }
  }
}

function ensurePalmWheelToggleUI() {
  const pane = $('pane-vision');
  if (!pane || $('btn-palm-wheel-toggle')) return;

  const btn = document.createElement('button');
  btn.id = 'btn-palm-wheel-toggle';
  btn.type = 'button';
  btn.className = 'btn';
  btn.style.cssText = 'width:100%;margin-top:8px;';
  const syncLabel = () => {
    btn.textContent = `🖐️ Palm Wheel: ${STATE.palmWheelOn ? 'ON' : 'OFF'}`;
    btn.classList.toggle('active', Boolean(STATE.palmWheelOn));
  };
  btn.addEventListener('click', () => {
    STATE.palmWheelOn = !STATE.palmWheelOn;
    if (!STATE.palmWheelOn) palmWheel.reset();
    syncLabel();
    toast(`Palm-Anchored Quick Wheel: ${STATE.palmWheelOn ? 'ON' : 'OFF'}`, 'info');
  });
  syncLabel();

  const anchorBtn = $('btn-panel-gestures');
  if (anchorBtn && anchorBtn.parentElement) {
    anchorBtn.parentElement.insertBefore(btn, anchorBtn.nextSibling);
  } else {
    pane.appendChild(btn);
  }
}

/* =========================================================================
   1. UPGRADED SMOKED-GLASS SPATIAL AR PANEL (GAZE + MAGNETIC + FOLLOW + COMPACT)
   ========================================================================= */
export const SpatialOS = (() => {
  const root = new THREE.Group();
  root.visible = false;

  let currentParent = anchorGroup;
  currentParent.add(root);

  const panelGroup = new THREE.Group();
  root.add(panelGroup);

  const PANEL_W = 0.28;
  const PANEL_H = 0.182;
  const COMPACT_H_RATIO = 0.38;
  const BAR_W = 0.275;
  const BAR_H = 0.038;
  const BAR_GAP = 0.011;
  const GROUND_CLEARANCE = 0.04;
  const DEFAULT_CENTER_Y = GROUND_CLEARANCE + BAR_H + BAR_GAP + PANEL_H * 0.5;

  const targetPos = new THREE.Vector3(0, DEFAULT_CENTER_Y, -0.18);
  let targetYaw = 0;
  const targetQuat = new THREE.Quaternion();
  let targetScale = 1.0;
  let placedParentType = null;

  const cv = document.createElement('canvas');
  cv.width = 640;
  cv.height = 416;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;

  const mainMat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false, depthTest: true, side: THREE.FrontSide
  });
  const mainMesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), mainMat);
  mainMesh.renderOrder = 20;
  mainMesh.userData.surface = 'main';
  panelGroup.add(mainMesh);

  const backMat = new THREE.MeshBasicMaterial({
    color: 0x16181e, transparent: true, opacity: 0.48, depthWrite: false, depthTest: true, side: THREE.BackSide
  });
  const backMesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), backMat);
  backMesh.position.z = -0.002;
  backMesh.renderOrder = 19;
  panelGroup.add(backMesh);

  const popMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8, transparent: true, opacity: 0.16, depthWrite: false, depthTest: true
  });
  const hoverPopMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.04), popMat);
  hoverPopMesh.visible = false;
  hoverPopMesh.renderOrder = 21;
  panelGroup.add(hoverPopMesh);
  let currentPopZ = 0;
  let targetPopZ = 0;

  const barCv = document.createElement('canvas');
  barCv.width = 640;
  barCv.height = 88;
  const barCtx = barCv.getContext('2d');
  const barTex = new THREE.CanvasTexture(barCv);
  barTex.colorSpace = THREE.SRGBColorSpace;

  const barMat = new THREE.MeshBasicMaterial({
    map: barTex, transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide
  });
  const barMesh = new THREE.Mesh(new THREE.PlaneGeometry(BAR_W, BAR_H), barMat);
  barMesh.renderOrder = 21;
  barMesh.userData.surface = 'bar';
  panelGroup.add(barMesh);

  const stemMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42, depthWrite: false });
  const anchorStem = new THREE.Mesh(new THREE.CylinderGeometry(0.0014, 0.0014, GROUND_CLEARANCE, 8), stemMat);
  anchorStem.renderOrder = 18;
  panelGroup.add(anchorStem);

  const footMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  const anchorFoot = new THREE.Mesh(new THREE.RingGeometry(0.008, 0.014, 28).rotateX(-Math.PI / 2), footMat);
  anchorFoot.renderOrder = 18;
  panelGroup.add(anchorFoot);

  function syncCompactGeometry() {
    const hRatio = STATE.arPanelCompact ? COMPACT_H_RATIO : 1.0;
    const activeH = PANEL_H * hRatio;
    const barOffY = -(activeH * 0.5 + BAR_H * 0.5 + BAR_GAP);
    mainMesh.scale.set(1, hRatio, 1);
    backMesh.scale.set(1, hRatio, 1);
    barMesh.position.set(0, barOffY, 0.002);
    anchorStem.position.set(0, barOffY - BAR_H * 0.5 - GROUND_CLEARANCE * 0.5, 0);
    anchorFoot.position.set(0, barOffY - BAR_H * 0.5 - GROUND_CLEARANCE + 0.0008, 0);
  }
  syncCompactGeometry();

  const raycaster = new THREE.Raycaster();
  const ptrNdc = new THREE.Vector2();
  const filterX = new OneEuro1D(1.8, 0.05, 1.0);
  const filterY = new OneEuro1D(1.8, 0.05, 1.0);

  let mainButtons = [];
  let barButtons = [];
  const titlebarRect = { x: 16, y: 12, w: 452, h: 58 };

  let opacityIdx = 1;
  let moveMode = false;

  let hoveredBtn = null;
  let hoveringTitlebar = false;
  let hoverSource = 'none';
  let holdBtnId = null;
  let holdElapsedMs = 0;
  let lastHoldTickTs = 0;
  let hoverMissSince = 0;
  let latchedBtnId = null;
  let nextRepeatAt = 0;
  let globalCooldownUntil = 0;
  let flashBtnId = null;
  let flashUntil = 0;

  const cursor = {
    visible: false, surface: 'main', x: 320, y: 208, tx: 320, ty: 208,
    dragging: false, pointingActive: false, lastValidHandTs: 0, lastDrawTs: 0, dirty: true
  };

  const activePointers = new Map();
  let touchDown = null;
  let touchDragPanel = false;
  let touchLastXY = { x: 0, y: 0 };
  let pinchResizeStartDist = 0;
  let pinchResizeStartScale = 1.0;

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
  const _panelWorldPos = new THREE.Vector3();
  const _toPanelW = new THREE.Vector3();

  let lastAnimTickTs = 0;

  function getGlassAlpha() { return OPACITY_PRESETS[opacityIdx] || 0.68; }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }

  function syncWorldParent() {
    const isXR = STATE.mode === 'xr';
    const desiredParent = isXR ? scene : anchorGroup;
    const desiredType = isXR ? 'xr' : 'anchor';
    if (desiredParent !== currentParent) {
      currentParent.remove(root);
      desiredParent.add(root);
      currentParent = desiredParent;
      if (placedParentType !== desiredType) placedParentType = null;
    }
    return desiredType;
  }

  function computeSafeViewingDistance(activeCam) {
    const vFovRad = THREE.MathUtils.degToRad(clamp(activeCam?.fov || 60, 35, 90));
    const aspect = clamp(activeCam?.aspect || (window.innerWidth / Math.max(1, window.innerHeight)), 0.42, 2.2);
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad * 0.5) * aspect);
    const distByWidth = ((PANEL_W * targetScale) / 0.62) / Math.max(0.25, 2 * Math.tan(hFovRad * 0.5));
    return clamp(distByWidth, 0.58, 0.75);
  }

  function placeInFrontOfViewer(silent = false) {
    const spaceType = syncWorldParent();
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    currentParent.updateMatrixWorld(true);

    activeCam.getWorldPosition(_camPosW);
    activeCam.getWorldQuaternion(_camQuatW);
    const safeDist = computeSafeViewingDistance(activeCam);

    if (spaceType === 'xr') {
      _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW);
      _camFwdW.y = 0;
      if (_camFwdW.lengthSq() < 1e-4) _camFwdW.set(0, 0, -1);
      _camFwdW.normalize();

      const groundY = anchorGroup.visible ? anchorGroup.position.y : (_camPosW.y - 0.30);
      targetPos.set(
        _camPosW.x + _camFwdW.x * safeDist,
        groundY + DEFAULT_CENTER_Y * targetScale,
        _camPosW.z + _camFwdW.z * safeDist
      );
      targetYaw = Math.atan2(_camPosW.x - targetPos.x, _camPosW.z - targetPos.z);
    } else {
      if (STATE.mode === 'sim') {
        const backZ = -Math.max(0.14, (STATE.boardConfig.heightM || 0.21) * 0.55);
        targetPos.set(0, DEFAULT_CENTER_Y * targetScale, backZ);
        _camLocal.copy(_camPosW);
        anchorGroup.worldToLocal(_camLocal);
        targetYaw = Math.atan2(_camLocal.x - targetPos.x, _camLocal.z - targetPos.z);
      } else if (!STATE.arLocked && !STATE.hasSmoothPose) {
        const backZ = -Math.max(0.15, (STATE.boardConfig.heightM || 0.21) * 0.58);
        targetPos.set(0, DEFAULT_CENTER_Y * targetScale, backZ);
        targetYaw = 0;
      } else {
        _camLocal.copy(_camPosW);
        anchorGroup.worldToLocal(_camLocal);

        const panelY = DEFAULT_CENTER_Y * targetScale;
        let dirX = _camLocal.x, dirZ = _camLocal.z;
        const horizCamDist = Math.hypot(dirX, dirZ);

        if (horizCamDist > 0.05) {
          dirX /= horizCamDist; dirZ /= horizCamDist;
        } else {
          anchorGroup.getWorldQuaternion(_parentWorldQ);
          _invParentQ.copy(_parentWorldQ).invert();
          _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW);
          _camFwdLocal.copy(_camFwdW).applyQuaternion(_invParentQ);
          const fl = Math.hypot(_camFwdLocal.x, _camFwdLocal.z);
          if (fl > 1e-3) { dirX = -_camFwdLocal.x / fl; dirZ = -_camFwdLocal.z / fl; }
          else { dirX = 0; dirZ = 1; }
        }

        const dy = _camLocal.y - panelY;
        const targetHoriz = Math.sqrt(Math.max(0.05, safeDist * safeDist - dy * dy));
        const offsetBehind = clamp(targetHoriz - horizCamDist, 0.12, 0.44);

        targetPos.set(-dirX * offsetBehind, panelY, -dirZ * offsetBehind);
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
    if (!silent) toast('AR Panel centered in comfortable reach', 'ok');
  }

  function updateLazyTagAlong() {
    if (!STATE.arPanelFollow || moveMode || cursor.dragging || touchDragPanel || STATE.mode === 'sim') return;
    if (STATE.mode !== 'xr' && !STATE.arLocked && !STATE.hasSmoothPose) return;

    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    panelGroup.updateMatrixWorld(true);

    activeCam.getWorldPosition(_camPosW);
    activeCam.getWorldQuaternion(_camQuatW);
    panelGroup.getWorldPosition(_panelWorldPos);

    _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW).normalize();
    _toPanelW.copy(_panelWorldPos).sub(_camPosW);
    const dist = _toPanelW.length();
    if (dist < 0.15) return;
    _toPanelW.divideScalar(dist);

    const angleRad = Math.acos(clamp(_camFwdW.dot(_toPanelW), -1, 1));
    if (angleRad > 0.384) {
      placeInFrontOfViewer(true);
    } else {
      _camLocal.copy(_camPosW);
      currentParent.worldToLocal(_camLocal);
      const fx = _camLocal.x - targetPos.x;
      const fz = _camLocal.z - targetPos.z;
      if (Math.hypot(fx, fz) > 0.08) {
        targetYaw = Math.atan2(fx, fz);
        targetQuat.setFromAxisAngle(_upY, targetYaw);
      }
    }
  }

  function movePanelInSpace(dxMeters, dyMeters, dzMeters = 0) {
    syncWorldParent();
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    currentParent.updateMatrixWorld(true);

    activeCam.getWorldQuaternion(_camQuatW);
    currentParent.getWorldQuaternion(_parentWorldQ);
    _invParentQ.copy(_parentWorldQ).invert();

    _camRightW.set(1, 0, 0).applyQuaternion(_camQuatW);
    _camFwdW.set(0, 0, -1).applyQuaternion(_camQuatW);
    _camUpW.set(0, 1, 0).applyQuaternion(_camQuatW);

    _deltaW.set(0, 0, 0)
      .addScaledVector(_camRightW, dxMeters)
      .addScaledVector(_camUpW, dyMeters)
      .addScaledVector(_camFwdW, dzMeters);

    _deltaLocal.copy(_deltaW).applyQuaternion(_invParentQ);
    targetPos.add(_deltaLocal);

    const minY = (STATE.mode === 'xr')
      ? ((anchorGroup.visible ? anchorGroup.position.y : -1.5) + (GROUND_CLEARANCE + BAR_H + BAR_GAP + PANEL_H * 0.5) * targetScale)
      : (GROUND_CLEARANCE + BAR_H + BAR_GAP + PANEL_H * 0.5) * targetScale;
    targetPos.y = Math.max(minY, targetPos.y);

    activeCam.getWorldPosition(_camPosW);
    _camLocal.copy(_camPosW);
    currentParent.worldToLocal(_camLocal);
    const fx = _camLocal.x - targetPos.x, fz = _camLocal.z - targetPos.z;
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
    hoverSource = 'none';
    holdBtnId = null;
    holdElapsedMs = 0;
    hoverMissSince = 0;
    latchedBtnId = null;
    filterX.reset();
    filterY.reset();
    if (changed) cursor.dirty = true;
  }

  function drawGlassButton(c, registry, b, surface, now) {
    registry.push({ ...b, surface });
    const isHov = hoveredBtn && hoveredBtn.id === b.id && hoveredBtn.surface === surface;
    const isFlashing = flashBtnId === b.id && now < flashUntil;
    const inCooldown = now < globalCooldownUntil;
    const isLatched = latchedBtnId === b.id && !REPEATABLE_BTNS.has(b.id);
    const holdProg = (isHov && holdBtnId === b.id && !inCooldown && !isLatched && (cursor.pointingActive || hoverSource === 'gaze'))
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;

    if (isFlashing) c.fillStyle = 'rgba(52, 211, 153, 0.94)';
    else if (b.danger) c.fillStyle = isHov ? 'rgba(244, 63, 94, 0.80)' : 'rgba(136, 19, 55, 0.62)';
    else if (b.primary || b.active) c.fillStyle = isHov ? 'rgba(56, 189, 248, 0.90)' : 'rgba(14, 165, 233, 0.68)';
    else c.fillStyle = isHov ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.09)';

    roundRect(c, b.x, b.y, b.w, b.h, b.r || 18);
    c.fill();

    if (holdProg > 0.01) {
      c.save();
      roundRect(c, b.x, b.y, b.w, b.h, b.r || 18);
      c.clip();
      c.fillStyle = b.danger ? 'rgba(251, 113, 133, 0.55)' : 'rgba(56, 189, 248, 0.45)';
      c.fillRect(b.x, b.y, b.w * holdProg, b.h);
      c.fillStyle = '#34d399';
      c.fillRect(b.x, b.y + b.h - 5, b.w * holdProg, 5);
      c.restore();
    }

    c.strokeStyle = isFlashing ? '#a7f3d0' : isHov ? 'rgba(255, 255, 255, 0.78)' : (b.active ? 'rgba(186, 230, 253, 0.55)' : 'rgba(255, 255, 255, 0.16)');
    c.lineWidth = (isHov || isFlashing) ? 2.8 : 1.4;
    roundRect(c, b.x, b.y, b.w, b.h, b.r || 18);
    c.stroke();

    c.save();
    c.globalAlpha = (inCooldown && !isFlashing) ? 0.62 : 0.98;
    c.fillStyle = isFlashing ? '#07080c' : '#f8fafc';
    c.font = `600 ${b.fs || 18}px Inter, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(b.label, b.x + b.w * 0.5, b.y + b.h * 0.5);
    c.restore();
  }

  function drawCursorOnCanvas(c, now) {
    if (!cursor.visible || (!cursor.pointingActive && hoverSource !== 'gaze')) return;
    const cx = cursor.x, cy = cursor.y;
    const inCooldown = now < globalCooldownUntil;
    const holdProg = (hoveredBtn && holdBtnId === hoveredBtn.id && !inCooldown && (latchedBtnId !== hoveredBtn.id || REPEATABLE_BTNS.has(hoveredBtn.id)))
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;

    c.save();
    const accent = inCooldown ? '#94a3b8' : (hoveredBtn ? '#34d399' : '#38bdf8');
    const g = c.createRadialGradient(cx, cy, 3, cx, cy, 24);
    g.addColorStop(0, inCooldown ? 'rgba(148,163,184,0.28)' : 'rgba(56,189,248,0.48)');
    g.addColorStop(1, 'rgba(56,189,248,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(cx, cy, 24, 0, Math.PI * 2); c.fill();

    c.beginPath(); c.arc(cx, cy, 14, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(255,255,255,0.78)'; c.lineWidth = 2; c.stroke();

    if (holdProg > 0.02) {
      c.beginPath();
      c.arc(cx, cy, 14, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * holdProg);
      c.strokeStyle = '#34d399'; c.lineWidth = 4.2; c.lineCap = 'round'; c.stroke();
    }

    c.beginPath(); c.arc(cx, cy, 5.5, 0, Math.PI * 2);
    c.fillStyle = accent; c.fill();
    c.strokeStyle = '#07080c'; c.lineWidth = 1.6; c.stroke();
    c.restore();
  }

  function redraw(now = performance.now()) {
    const glassA = getGlassAlpha();
    const sel = getSelectedObj();
    const isCompact = STATE.arPanelCompact;

    mainButtons = [];
    ctx.clearRect(0, 0, cv.width, cv.height);

    ctx.fillStyle = `rgba(22, 24, 30, ${glassA.toFixed(2)})`;
    roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 28);
    ctx.fill();

    const sheen = ctx.createLinearGradient(0, 4, 0, 150);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheen;
    roundRect(ctx, 4, 4, cv.width - 8, 146, 28);
    ctx.fill();

    const movingHi = moveMode || cursor.dragging || touchDragPanel;
    ctx.strokeStyle = movingHi ? 'rgba(52, 211, 153, 0.92)' : (activeRoute === 'PANEL' ? 'rgba(56, 189, 248, 0.62)' : 'rgba(255, 255, 255, 0.24)');
    ctx.lineWidth = movingHi ? 3.8 : 2.4;
    roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 28);
    ctx.stroke();

    if (isCompact) {
      [
        { id: 'cmp_rotL', label: '↺', x: 18,  y: 78, w: 92,  h: 260, fs: 40, r: 24 },
        { id: 'cmp_rotR', label: '↻', x: 120, y: 78, w: 92,  h: 260, fs: 40, r: 24 },
        { id: 'cmp_scDn', label: '−', x: 222, y: 78, w: 88,  h: 260, fs: 42, r: 24 },
        { id: 'cmp_scUp', label: '+', x: 320, y: 78, w: 88,  h: 260, fs: 42, r: 24 },
        { id: 'exp',      label: sel?.ex > 0.5 ? 'Join' : 'Explode', x: 418, y: 78, w: 102, h: 260, fs: 22, r: 24, active: (sel?.ex || 0) > 0.5 },
        { id: 'bar_compact', label: 'Expand', x: 530, y: 78, w: 92, h: 260, fs: 21, r: 24, primary: true }
      ].forEach((b) => drawGlassButton(ctx, mainButtons, b, 'main', now));
    } else {
      ctx.fillStyle = movingHi ? 'rgba(16, 185, 129, 0.24)' : 'rgba(10, 12, 16, 0.44)';
      roundRect(ctx, titlebarRect.x, titlebarRect.y, titlebarRect.w, titlebarRect.h, 16);
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#bae6fd';
      ctx.font = '700 17px Inter, sans-serif';
      ctx.fillText(`AUTO-ROUTE  •  ${PAGE_TITLES[STATE.arPanelPage]}`, 28, 30);

      ctx.fillStyle = 'rgba(226, 232, 240, 0.84)';
      ctx.font = '600 12.5px "JetBrains Mono", monospace';
      ctx.fillText(
        movingHi
          ? 'DRAGGING PANEL — Release to lock'
          : (sel ? `${sel.name}  |  ${sel.sc.toFixed(2)}x  |  ${Math.round(sel.ry)}°` : 'Aim / Tap / Pinch to interact'),
        28, 53
      );

      drawGlassButton(ctx, mainButtons, { id: 'pgPrev', label: '◀', x: 484, y: 17, w: 62, h: 48, fs: 18, r: 24 }, 'main', now);
      drawGlassButton(ctx, mainButtons, { id: 'pgNext', label: '▶', x: 560, y: 17, w: 62, h: 48, fs: 18, r: 24 }, 'main', now);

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
          { id: 'sp_motor',    label: '+ 2-Stroke Eng',  x: 24,  y: 92,  w: 186, h: 110, fs: 17, primary: true },
          { id: 'sp_heart',    label: '+ Beating Heart', x: 227, y: 92,  w: 186, h: 110, fs: 17, primary: true },
          { id: 'sp_building', label: '+ Smart Tower',   x: 430, y: 92,  w: 186, h: 110, fs: 17, primary: true },
          { id: 'sp_gyro',     label: '+ Gyro-Core',     x: 24,  y: 222, w: 186, h: 110, fs: 18 },
          { id: 'sp_cube',     label: '+ Glass Cube',    x: 227, y: 222, w: 186, h: 110, fs: 18 },
          { id: 'sp_rocket',   label: '+ Rocket',        x: 430, y: 222, w: 186, h: 110, fs: 18 }
        ].forEach((b) => drawGlassButton(ctx, mainButtons, b, 'main', now));
      } else {
        ctx.fillStyle = 'rgba(10, 12, 16, 0.78)';
        roundRect(ctx, 22, 86, 366, 46, 14);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1.4; ctx.stroke();
        ctx.fillStyle = '#f8fafc'; ctx.font = '600 16px "JetBrains Mono", monospace';
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText((STATE.arTypedText || 'Say or type: rocket...') + '|', 34, 109);

        drawGlassButton(ctx, mainButtons, { id: 'kb_voice', label: '🎤 Dictate', x: 396, y: 86, w: 112, h: 46, fs: 15, r: 23, active: true }, 'main', now);
        drawGlassButton(ctx, mainButtons, { id: 'kb_go',    label: 'Create',    x: 516, y: 86, w: 102, h: 46, fs: 15, r: 23, primary: true }, 'main', now);

        const rows = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
        rows.forEach((row, ri) => {
          const kw = 52, kh = 52, gap = 8;
          const rowW = row.length * (kw + gap) - gap;
          const sx = (cv.width - rowW) * 0.5, sy = 146 + ri * 60;
          for (let ci = 0; ci < row.length; ci++) {
            const ch = row[ci];
            drawGlassButton(ctx, mainButtons, { id: 'k_' + ch, key: ch, label: ch, x: sx + ci * (kw + gap), y: sy, w: kw, h: kh, fs: 18, r: 12 }, 'main', now);
          }
        });
        drawGlassButton(ctx, mainButtons, { id: 'k_SPC', label: 'SPACE', x: 98,  y: 326, w: 224, h: 44, fs: 15, r: 22 }, 'main', now);
        drawGlassButton(ctx, mainButtons, { id: 'k_DEL', label: 'DEL',   x: 336, y: 326, w: 102, h: 44, fs: 15, r: 22 }, 'main', now);
        drawGlassButton(ctx, mainButtons, { id: 'k_CLR', label: 'CLEAR', x: 452, y: 326, w: 100, h: 44, fs: 15, r: 22, danger: true }, 'main', now);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.80)';
      ctx.font = '600 12.5px Inter, sans-serif';
      ctx.fillText(
        'Aim / Tap · 🤏 Pinch = Click · 🖐️ Open Palm = Quick Wheel · 2-Finger = Resize',
        cv.width * 0.5, 390
      );
    }

    if (cursor.surface === 'main') drawCursorOnCanvas(ctx, now);
    tex.needsUpdate = true;

    barButtons = [];
    barCtx.clearRect(0, 0, barCv.width, barCv.height);

    barCtx.fillStyle = `rgba(22, 24, 30, ${clamp(glassA + 0.08, 0.62, 0.88).toFixed(2)})`;
    roundRect(barCtx, 4, 4, barCv.width - 8, barCv.height - 8, 40);
    barCtx.fill();
    barCtx.strokeStyle = movingHi ? 'rgba(52, 211, 153, 0.85)' : 'rgba(255, 255, 255, 0.22)';
    barCtx.lineWidth = 2.0;
    barCtx.stroke();

    const pctLabel = `${Math.round(glassA * 100)}%`;
    [
      { id: 'bar_follow',  label: STATE.arPanelFollow ? 'Follow: ON' : 'Pinned', x: 12,  y: 14, w: 132, h: 60, fs: 15, r: 30, active: STATE.arPanelFollow },
      { id: 'bar_compact', label: isCompact ? 'Expand' : 'Compact',              x: 154, y: 14, w: 114, h: 60, fs: 15, r: 30, active: isCompact },
      { id: 'bar_place',   label: 'Center',                                      x: 278, y: 14, w: 108, h: 60, fs: 15, r: 30 },
      { id: 'bar_opacity', label: `Glass ${pctLabel}`,                           x: 396, y: 14, w: 124, h: 60, fs: 15, r: 30 },
      { id: 'bar_close',   label: 'Close',                                       x: 530, y: 14, w: 98,  h: 60, fs: 15, r: 30, danger: true }
    ].forEach((b) => drawGlassButton(barCtx, barButtons, b, 'bar', now));

    if (cursor.surface === 'bar') drawCursorOnCanvas(barCtx, now);
    barTex.needsUpdate = true;

    backMat.opacity = clamp(glassA * 0.72, 0.30, 0.60);
    stemMat.color.setHex(movingHi ? 0x34d399 : (STATE.arPanelFollow ? 0x38bdf8 : 0xfbbf24));
    footMat.color.setHex(movingHi ? 0x34d399 : (STATE.arPanelFollow ? 0x38bdf8 : 0xfbbf24));

    if (hoveredBtn && hoveredBtn.surface === 'main') {
      const hRatio = isCompact ? COMPACT_H_RATIO : 1.0;
      const activeH = PANEL_H * hRatio;
      const bw = (hoveredBtn.w / cv.width) * PANEL_W;
      const bh = (hoveredBtn.h / cv.height) * activeH;
      const bx = ((hoveredBtn.x + hoveredBtn.w * 0.5) / cv.width - 0.5) * PANEL_W;
      const by = (0.5 - (hoveredBtn.y + hoveredBtn.h * 0.5) / cv.height) * activeH;
      hoverPopMesh.scale.set(bw / 0.1, bh / 0.04, 1);
      hoverPopMesh.position.x = bx;
      hoverPopMesh.position.y = by;
      hoverPopMesh.visible = true;
      const flashing = flashBtnId === hoveredBtn.id && now < flashUntil;
      popMat.color.setHex(flashing ? 0x34d399 : 0x38bdf8);
      popMat.opacity = flashing ? 0.30 : 0.14;
      targetPopZ = flashing ? -0.003 : 0.004;
    } else {
      hoverPopMesh.visible = false;
      targetPopZ = 0;
    }

    if ($('ar-page-badge')) $('ar-page-badge').textContent = isCompact ? 'Compact' : `Page ${STATE.arPanelPage + 1}/3`;
    cursor.dirty = false;
    cursor.lastDrawTs = now;
  }

  function hitTestRayNDC(nx, ny) {
    if (!STATE.arScreenOn || !root.visible) return { btn: null, titlebar: false, hitSurface: null, px: 0, py: 0 };
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    panelGroup.updateMatrixWorld(true);

    ptrNdc.set(nx, ny);
    raycaster.setFromCamera(ptrNdc, activeCam);
    const hits = raycaster.intersectObjects([mainMesh, barMesh], false);
    if (!hits.length || !hits[0].uv) return { btn: null, titlebar: false, hitSurface: null, px: 0, py: 0 };

    const h = hits[0];
    const surface = h.object.userData.surface;
    const isMain = surface === 'main';
    const w = isMain ? cv.width : barCv.width;
    const hPx = isMain ? cv.height : barCv.height;
    const px = h.uv.x * w;
    const py = (1 - h.uv.y) * hPx;
    const list = isMain ? mainButtons : barButtons;

    let bestBtn = null, bestDist = Infinity;
    for (const b of list) {
      if (px >= b.x - MAGNETIC_PAD_PX && px <= b.x + b.w + MAGNETIC_PAD_PX &&
          py >= b.y - MAGNETIC_PAD_PX && py <= b.y + b.h + MAGNETIC_PAD_PX) {
        const d = Math.hypot(px - (b.x + b.w * 0.5), py - (b.y + b.h * 0.5));
        if (d < bestDist) { bestDist = d; bestBtn = b; }
      }
    }
    if (bestBtn) {
      const snapX = px * 0.45 + (bestBtn.x + bestBtn.w * 0.5) * 0.55;
      const snapY = py * 0.45 + (bestBtn.y + bestBtn.h * 0.5) * 0.55;
      return { btn: bestBtn, titlebar: false, hitSurface: surface, px: snapX, py: snapY };
    }

    if (isMain && !STATE.arPanelCompact) {
      const tr = titlebarRect;
      if (px >= tr.x && px <= tr.x + tr.w && py >= tr.y && py <= tr.y + tr.h) {
        return { btn: null, titlebar: true, hitSurface: 'main', px, py };
      }
    }
    return { btn: null, titlebar: false, hitSurface: surface, px, py };
  }

  function setPage(idx) {
    STATE.arPanelPage = ((idx % 3) + 3) % 3;
    hoveredBtn = null; holdBtnId = null; holdElapsedMs = 0; latchedBtnId = null;
    redraw(performance.now());
  }

  function triggerButton(b, bypassCooldown = false) {
    if (!b || !isHost()) return false;
    const now = performance.now();
    if (!bypassCooldown && now < globalCooldownUntil) return false;

    globalCooldownUntil = now + BTN_GLOBAL_COOLDOWN_MS;
    latchedBtnId = b.id;
    nextRepeatAt = now + BTN_REPEAT_INTERVAL_MS;
    flashBtnId = b.id;
    flashUntil = now + 220;
    holdElapsedMs = 0;
    holdBtnId = null;

    playGlassClickFeedback(960);

    const sel = getSelectedObj();
    if (b.id === 'pgPrev') setPage(STATE.arPanelPage - 1);
    else if (b.id === 'pgNext') setPage(STATE.arPanelPage + 1);
    else if (b.id === 'bar_close') { toggleARScreen(); return true; }
    else if (b.id === 'bar_follow') {
      STATE.arPanelFollow = !STATE.arPanelFollow;
      toast(STATE.arPanelFollow ? 'AR Panel: Lazy Tag-Along ON' : 'AR Panel: Pinned in World Space', 'ok');
    } else if (b.id === 'bar_compact') {
      STATE.arPanelCompact = !STATE.arPanelCompact;
      syncCompactGeometry();
      hoveredBtn = null;
      toast(STATE.arPanelCompact ? 'Compact Floating Pill ON' : 'Full AR Panel Expanded', 'info');
    } else if (b.id === 'bar_place') placeInFrontOfViewer(false);
    else if (b.id === 'bar_opacity') {
      opacityIdx = (opacityIdx + 1) % OPACITY_PRESETS.length;
      toast(`Panel glass opacity: ${Math.round(getGlassAlpha() * 100)}%`, 'info');
    } else if ((b.id === 'rotL' || b.id === 'cmp_rotL') && sel) { bakeAutoSpinIfNeeded(sel); sel.ry = wrapDeg(sel.ry - 30); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if ((b.id === 'rotR' || b.id === 'cmp_rotR') && sel) { bakeAutoSpinIfNeeded(sel); sel.ry = wrapDeg(sel.ry + 30); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'spin' && sel) { sel.spin = !sel.spin; syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if ((b.id === 'scDn' || b.id === 'cmp_scDn') && sel) { sel.sc = clamp(+(sel.sc - 0.15).toFixed(2), 0.3, 2.5); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if ((b.id === 'scUp' || b.id === 'cmp_scUp') && sel) { sel.sc = clamp(+(sel.sc + 0.15).toFixed(2), 0.3, 2.5); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'exp' && sel) { sel.ex = sel.ex > 0.5 ? 0 : 1; syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'sp_motor') addSceneObject({ kind: 'preset', modelId: 'motor', name: '2-Stroke Engine', color: '#38bdf8', spin: false });
    else if (b.id === 'sp_heart') addSceneObject({ kind: 'preset', modelId: 'heart', name: 'Beating Heart', color: '#fb7185', spin: false });
    else if (b.id === 'sp_building') addSceneObject({ kind: 'preset', modelId: 'building', name: 'Smart Tower', color: '#22d3ee', spin: false });
    else if (b.id === 'sp_gyro') addSceneObject({ kind: 'preset', modelId: 'gyro', name: 'Gyro-Core', color: '#22d3ee', spin: true });
    else if (b.id === 'sp_cube') addSceneObject({ kind: 'text3d', name: 'Glass Cube', modelId: 'cube', spec: { shape: 'cube', mat: 'glass' }, color: '#22d3ee', spin: false });
    else if (b.id === 'sp_rocket') addSceneObject({ kind: 'text3d', name: 'Gold Rocket', modelId: 'rocket', spec: { shape: 'rocket', mat: 'metal' }, color: '#fbbf24', spin: false });
    else if (b.id === 'kb_voice') {
      window.startVoiceAIFromGesture?.();
      toast('🎤 Listening via Voice AI…', 'ok');
    } else if (b.id === 'k_SPC') STATE.arTypedText += ' ';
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

  function applyAimHit(hit, source, now) {
    if (!hit.hitSurface) {
      cursor.visible = false;
      hoveringTitlebar = false;
      if (hoveredBtn) {
        if (!hoverMissSince) hoverMissSince = now;
        if (now - hoverMissSince > BTN_CLICK_GRACE_MS) {
          hoveredBtn = null; holdBtnId = null; holdElapsedMs = 0; latchedBtnId = null;
          hoverSource = 'none';
          cursor.dirty = true;
        }
      } else {
        latchedBtnId = null;
        hoverSource = 'none';
      }
      return false;
    }

    hoverMissSince = 0;
    hoverSource = source;
    const switchedSurface = cursor.surface !== hit.hitSurface || !cursor.visible;
    cursor.visible = true;
    cursor.surface = hit.hitSurface;

    if (switchedSurface) {
      filterX.reset(hit.px, now);
      filterY.reset(hit.py, now);
      cursor.x = hit.px;
      cursor.y = hit.py;
      cursor.tx = hit.px;
      cursor.ty = hit.py;
    } else {
      cursor.tx = hit.px;
      cursor.ty = hit.py;
      cursor.x = filterX.filter(hit.px, now);
      cursor.y = filterY.filter(hit.py, now);
    }
    hoveringTitlebar = hit.titlebar;
    cursor.dirty = true;

    const nextId = hit.btn ? hit.btn.id : null;
    const prevId = hoveredBtn ? hoveredBtn.id : null;
    if (nextId !== prevId) {
      hoveredBtn = hit.btn; holdBtnId = nextId; holdElapsedMs = 0; lastHoldTickTs = now;
      if (latchedBtnId && latchedBtnId !== nextId) latchedBtnId = null;
      cursor.dirty = true;
    }
    return true;
  }

  function aimWithIndexPoint(normX, normY, now) {
    cursor.lastValidHandTs = now;
    cursor.pointingActive = true;
    cursor.dragging = false;
    const nx = normX * 2 - 1, ny = 1 - normY * 2;
    const hit = hitTestRayNDC(nx, ny);
    return applyAimHit(hit, 'hand', now);
  }

  function triggerHoveredNow() {
    if (!hoveredBtn) return false;
    return triggerButton(hoveredBtn);
  }

  glCanvas.addEventListener('pointerdown', (e) => {
    if (!STATE.arScreenOn || !root.visible || !isHost()) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const rect = glCanvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    const hit = hitTestRayNDC(nx, ny);

    if (activePointers.size === 2 && (hit.hitSurface || touchDown?.hitSurface)) {
      const pts = Array.from(activePointers.values());
      pinchResizeStartDist = Math.max(20, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      pinchResizeStartScale = targetScale;
      touchDragPanel = false;
      return;
    }

    touchDown = {
      id: e.pointerId, x: e.clientX, y: e.clientY,
      btnId: hit.btn?.id || null,
      hitSurface: hit.hitSurface,
      gazeBtn: (!hit.hitSurface && STATE.gazePinchOn && hoverSource === 'gaze' && hoveredBtn) ? hoveredBtn : null
    };
    touchLastXY = { x: e.clientX, y: e.clientY };

    if (moveMode || hit.titlebar) {
      touchDragPanel = true;
      try { glCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });

  glCanvas.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (activePointers.size === 2 && pinchResizeStartDist > 0 && STATE.arScreenOn) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      targetScale = clamp(pinchResizeStartScale * (dist / pinchResizeStartDist), 0.65, 1.55);
      cursor.dirty = true;
      return;
    }
    if (!touchDown || touchDown.id !== e.pointerId) return;
    if (touchDragPanel && STATE.arScreenOn) {
      const dx = e.clientX - touchLastXY.x, dy = e.clientY - touchLastXY.y;
      touchLastXY = { x: e.clientX, y: e.clientY };
      if (Math.hypot(dx, dy) > 0.5) movePanelInSpace(dx * 0.0014, -dy * 0.0012, 0);
    }
  });

  function onTouchEnd(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchResizeStartDist = 0;

    if (!touchDown || touchDown.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - touchDown.x, e.clientY - touchDown.y);
    const startBtnId = touchDown.btnId;
    const gazeBtn = touchDown.gazeBtn;
    touchDown = null;

    if (touchDragPanel) {
      touchDragPanel = false;
      try { glCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
    }

    if (moved < 16 && STATE.arScreenOn) {
      if (startBtnId) {
        const rect = glCanvas.getBoundingClientRect();
        const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        const ny = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
        const hit = hitTestRayNDC(nx, ny);
        if (hit.btn && hit.btn.id === startBtnId) {
          hoveredBtn = hit.btn;
          triggerButton(hit.btn);
          hoveredBtn = null; latchedBtnId = null;
        }
      } else if (gazeBtn && STATE.gazePinchOn) {
        triggerButton(gazeBtn);
      }
    }
  }
  glCanvas.addEventListener('pointerup', onTouchEnd);
  glCanvas.addEventListener('pointercancel', onTouchEnd);

  function syncGazeReticleVisual() {
    const prog = (hoverSource === 'gaze' && hoveredBtn && STATE.gazeDwellOn)
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;
    const active = hoverSource === 'gaze' && Boolean(hoveredBtn);
    ['gaze-center', 'gaze-left', 'gaze-right'].forEach((id) => {
      const el = $(id);
      if (!el || el.style.display === 'none') return;
      el.style.borderColor = active ? '#34d399' : 'rgba(56, 189, 248, 0.85)';
      el.style.transform = active ? `translate(-50%, -50%) scale(${(1 + prog * 0.35).toFixed(2)})` : 'translate(-50%, -50%) scale(1)';
      el.style.boxShadow = active ? '0 0 12px rgba(52, 211, 153, 0.75)' : '0 0 6px rgba(56, 189, 248, 0.45)';
    });
  }

  function updateGaze(now = performance.now()) {
    if (!STATE.arScreenOn || !root.visible) return;
    const spaceType = syncWorldParent();
    if (placedParentType !== spaceType) placeInFrontOfViewer(true);

    const handStale = !cursor.pointingActive || (now - cursor.lastValidHandTs) > NO_HAND_WATCHDOG_MS;
    if (handStale) {
      cursor.pointingActive = false;
      if (STATE.gazeDwellOn || STATE.gazePinchOn) {
        const gazeHit = hitTestRayNDC(0, 0);
        applyAimHit(gazeHit, 'gaze', now);
      } else {
        clearHoverAndCursor();
      }
    }

    syncGazeReticleVisual();

    const allowDwell = (hoverSource === 'hand') || (hoverSource === 'gaze' && STATE.gazeDwellOn);
    const inCooldown = now < globalCooldownUntil;

    if (allowDwell && hoveredBtn && !cursor.dragging && !moveMode && !touchDragPanel) {
      if (latchedBtnId === hoveredBtn.id) {
        if (REPEATABLE_BTNS.has(hoveredBtn.id) && now >= nextRepeatAt) {
          triggerButton(hoveredBtn, true);
        }
      } else if (!inCooldown) {
        if (holdBtnId !== hoveredBtn.id) {
          holdBtnId = hoveredBtn.id; holdElapsedMs = 0; lastHoldTickTs = now;
        } else {
          const dtMs = clamp(now - (lastHoldTickTs || now), 0, 80);
          lastHoldTickTs = now;
          holdElapsedMs += dtMs;
          cursor.dirty = true;
          if (holdElapsedMs >= BTN_CLICK_HOLD_MS) {
            const lbl = hoveredBtn.label;
            if (triggerButton(hoveredBtn)) {
              highlightGestureCard('PANEL_CLICK');
              setGestHUD(`✓ ${lbl}`, 0, false);
            }
          }
        }
      }
    } else if (holdElapsedMs > 0) {
      holdElapsedMs = 0; lastHoldTickTs = now; cursor.dirty = true;
    }

    const animActive = now < flashUntil || now < globalCooldownUntil;
    if ((cursor.dirty || animActive) && now - cursor.lastDrawTs >= 24) redraw(now);
  }

  function updateSmooth(dt = 0.016) {
    if (!root.visible) return;
    lastAnimTickTs = performance.now();
    syncWorldParent();
    updateLazyTagAlong();
    const k = clamp(dt * 12, 0.14, 0.30);
    panelGroup.position.lerp(targetPos, k);
    panelGroup.quaternion.slerp(targetQuat, k);
    panelGroup.scale.setScalar(panelGroup.scale.x + (targetScale - panelGroup.scale.x) * k);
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
        if (placedParentType !== spaceType) placeInFrontOfViewer(true);
        syncCompactGeometry();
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
    resetPanelTransform() { targetScale = 1.0; STATE.arPanelCompact = false; syncCompactGeometry(); placeInFrontOfViewer(false); },
    placeInFrontOfViewer,
    movePanelInSpace,
    aimWithIndexPoint,
    hitTestRayNDC,
    triggerHoveredNow,
    clearHoverAndCursor,
    setDraggingVisual(on) { if (cursor.dragging !== Boolean(on)) { cursor.dragging = Boolean(on); cursor.dirty = true; } },
    hasHoverButton: () => Boolean(hoveredBtn),
    isHoveringTitlebar: () => hoveringTitlebar,
    getHoveredButtonLabel: () => hoveredBtn?.label || '',
    getHoverHoldProgress: () => clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1),
    isInClickCooldown: () => performance.now() < globalCooldownUntil,
    isLatched: () => Boolean(latchedBtnId),
    getPanelScale: () => targetScale,
    setPanelScale(s) { targetScale = clamp(s, 0.65, 1.55); },
    markDirty() { cursor.dirty = true; },
    updateGaze,
    updateSmooth,
    redraw
  };
})();

export function updateGazeDotsUI() {
  const showGaze = STATE.arScreenOn && (STATE.gazeDwellOn || STATE.gazePinchOn);
  const isVR = STATE.mode === 'vr';
  const cEl = $('gaze-center');
  const lEl = $('gaze-left');
  const rEl = $('gaze-right');
  if (cEl) cEl.style.display = (showGaze && !isVR) ? 'block' : 'none';
  if (lEl) lEl.style.display = (showGaze && isVR) ? 'block' : 'none';
  if (rEl) rEl.style.display = (showGaze && isVR) ? 'block' : 'none';
}

export function toggleARScreen() {
  if (!isHost()) return;
  STATE.arScreenOn = !STATE.arScreenOn;
  SpatialOS.setVisible(STATE.arScreenOn);
  activeRoute = STATE.arScreenOn ? 'PANEL' : 'OBJECT';
  if (STATE.arScreenOn) {
    toast('AR Panel ON — Aim, Tap, or Pinch to control!', 'ok');
  }
  updateGazeDotsUI();
  updateEditHintPill();
  $('btn-ar-screen')?.classList.toggle('active', STATE.arScreenOn);
  if ($('btn-panel-arscreen')) $('btn-panel-arscreen').textContent = `AR Panels: ${STATE.arScreenOn ? 'ON' : 'OFF'}`;
}

hooks.updateGazeDotsUI = updateGazeDotsUI;
hooks.toggleARScreen = toggleARScreen;

/* =========================================================================
   2. ZERO-SWITCH AUTO-ROUTING HAND GESTURE ENGINE + PALM WHEEL + 👍 VOICE WAKE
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
  ensurePalmWheelToggleUI();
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

function getCanvasMapNorm() {
  const cw = ovCanvas.width || window.innerWidth;
  const ch = ovCanvas.height || window.innerHeight;
  const mir = STATE.facing === 'user';
  if (STATE.mode === 'ar') {
    const vw = STATE.lastTrackerRes.w || camVideo.videoWidth || cw;
    const vh = STATE.lastTrackerRes.h || camVideo.videoHeight || ch;
    const cs = Math.max(cw / vw, ch / vh);
    const ox = (cw - vw * cs) * 0.5;
    const oy = (ch - vh * cs) * 0.5;
    return (nx, ny) => [(mir ? 1 - nx : nx) * vw * cs + ox, ny * vh * cs + oy];
  }
  return (nx, ny) => [(mir ? 1 - nx : nx) * cw, ny * ch];
}

class HandGestureEngine {
  constructor() {
    this.lm = null;
    this.lastTs = -1;

    this.stableCand = 'IDLE';
    this.stableSince = 0;
    this.stablePose = 'IDLE';
    this.prevPose = 'IDLE';

    this.waitReleasePose = null;
    this.thumbsUpCooldownUntil = 0;

    this.holdKey = null;
    this.holdMs = 0;
    this.holdLastSeenTs = 0;
    this.holdLastTickTs = 0;
    this.chargeRing = { active: false, nx: 0.5, ny: 0.5, prog: 0, color: '#34d399', label: '' };

    this.engaged = 'IDLE';
    this.ax = 0; this.ay = 0; this.ad = 0;
    this.sx = 0; this.sy = 0; this.sd = 0;
    this.prevSx = 0; this.prevSy = 0;
    this.startObj = null;

    this.panelGrabbing = false;
    this.lastGrabPos = { x: 0, y: 0, palm: 0.12 };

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
      const opts = {
        runningMode: 'VIDEO', numHands: 2,
        minHandDetectionConfidence: 0.72, minHandPresenceConfidence: 0.72, minTrackingConfidence: 0.72
      };
      try {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, { ...opts, baseOptions: { modelAssetPath: url, delegate: 'GPU' } });
      } catch (_) {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, { ...opts, baseOptions: { modelAssetPath: url, delegate: 'CPU' } });
      }
      STATE.handLoading = false;
      toast('Hand Gestures + 🖐️ Palm Wheel Ready!', 'ok');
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
    this.prevPose = 'IDLE';
    this.engaged = 'IDLE';
    this.startObj = null;
    this.panelGrabbing = false;
    this.clearHold();
    this.swipeTrail = [];
    palmWheel.reset();
    STATE.poseSoftLocked = false;
    STATE.lastHandLandmarks = [];
    handOcclGroup.visible = false;
    SpatialOS.clearHoverAndCursor();
    SpatialOS.setDraggingVisual(false);
    highlightGestureCard(null);
    setGestHUD('SHOW HAND · 🖐️ OPEN PALM = WHEEL', 0, false);
  }

  clearHold() {
    this.holdKey = null;
    this.holdMs = 0;
    this.holdLastSeenTs = 0;
    this.chargeRing.active = false;
  }

  d2(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  isRealHand(lm) {
    if (!lm || lm.length < 21) return false;
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (let i = 0; i < 21; i++) {
      const p = lm[i];
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
    const area = (maxX - minX) * (maxY - minY);
    return this.d2(lm[0], lm[9]) >= 0.055 && area >= 0.0045;
  }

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
      tx: lm[4].x, ty: lm[4].y,
      px: lm[9].x, py: lm[9].y,
      cx: lm[9].x, cy: lm[9].y,
      palmSize, pinchRatio
    };

    if (pinchRatio < 0.44) {
      const okFanned = (mE && rE) || (mE && pE) || (rE && pE);
      return { ...base, g: okFanned ? 'OK_PINCH' : 'PINCH', cx: (lm[4].x + lm[8].x) * 0.5, cy: (lm[4].y + lm[8].y) * 0.5 };
    }
    if (iE && mE && rE && pE && tE && pinchRatio > 0.55) {
      return { ...base, g: 'OPEN_PALM' };
    }
    if (iE && mC && rC && pC && pinchRatio > 0.50) {
      return { ...base, g: 'INDEX_POINT', cx: lm[8].x, cy: lm[8].y };
    }
    if (iE && mE && rC && pC && pinchRatio > 0.50) {
      return { ...base, g: 'PEACE', cx: (lm[8].x + lm[12].x) * 0.5, cy: (lm[8].y + lm[12].y) * 0.5 };
    }
    if (iC && mC && rC && pC && pinchRatio > 0.50) {
      const thumbUp = (
        lm[4].y < lm[3].y - palmSize * 0.13 &&
        lm[4].y < lm[2].y - palmSize * 0.24 &&
        lm[4].y < lm[5].y - palmSize * 0.12 &&
        this.d2(lm[4], lm[5]) > palmSize * 0.44
      );
      if (thumbUp) {
        return { ...base, g: 'THUMBS_UP', cx: lm[4].x, cy: lm[4].y };
      }
      return { ...base, g: 'FIST' };
    }
    return { ...base, g: 'IDLE' };
  }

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
    if (this.holdKey && (now - this.holdLastSeenTs) > HOLD_GRACE_MS) this.clearHold();
  }

  checkAirSwipe(rx, now) {
    if (now < this.swipeCooldownUntil) return 0;
    this.swipeTrail.push({ x: rx, t: now });
    while (this.swipeTrail.length && now - this.swipeTrail[0].t > 180) this.swipeTrail.shift();
    if (this.swipeTrail.length < 3) return 0;
    const first = this.swipeTrail[0], dt = (now - first.t) / 1000;
    if (dt < 0.05) return 0;
    const dx = rx - first.x;
    if (Math.abs(dx) > 0.22 && Math.abs(dx / dt) > 1.15) {
      this.swipeTrail = [];
      this.swipeCooldownUntil = now + 700;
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
    return { x: clamp((nx * vw * cs + ox) / cw, 0, 1), y: clamp((ny * vh * cs + oy) / ch, 0, 1) };
  }

  run(video, now) {
    if (!this.lm || !video || video.readyState < 2 || !isHost()) return;

    const napping = (now - STATE.lastHandSeenTs) > 2000;
    const throttled = STATE.liveFps < 24;
    const interval = napping ? 330 : (throttled ? 85 : 40);
    const nextBadge = napping ? 'Nap (3 FPS)' : (throttled ? 'Throttled' : 'Active');
    if (STATE.handAiState !== nextBadge) { STATE.handAiState = nextBadge; updateHandAIUI(); }
    if (now - STATE.lastHandRunTs < interval) return;
    STATE.lastHandRunTs = now;

    let ts = Math.round(now); if (ts <= this.lastTs) ts = this.lastTs + 1; this.lastTs = ts;
    let res;
    try { res = this.lm.detectForVideo(video, ts); } catch (_) { return; }

    const rawHands = res?.landmarks || [];
    const hands = rawHands.filter((lm) => this.isRealHand(lm));
    STATE.lastHandLandmarks = hands;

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

    if (!hands.length) {
      this.stableCand = 'IDLE'; this.stablePose = 'IDLE'; this.prevPose = 'IDLE';
      this.engaged = 'IDLE'; this.startObj = null; this.panelGrabbing = false;
      this.waitReleasePose = null; this.swipeTrail = []; this.clearHold();
      palmWheel.update({ lm: null, enabled: STATE.palmWheelOn, now });
      STATE.poseSoftLocked = false;
      SpatialOS.setDraggingVisual(false);
      highlightGestureCard(null);
      setGestHUD('NO HAND · 🖐️ OPEN PALM = WHEEL', 0, false);
      return;
    }
    STATE.lastHandSeenTs = now;

    const mir = STATE.facing === 'user';
    const h0 = this.classify(hands[0]);
    const handedness0 = res?.handedness?.[0]?.[0]?.categoryName || '';
    let rawDet = h0.g, rx = h0.cx, ry = h0.cy, rd = 0, palmSize = h0.palmSize;
    let tipX = h0.ix, tipY = h0.iy, palmX = h0.px, palmY = h0.py, thumbX = h0.tx, thumbY = h0.ty;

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
        thumbX = chosen.tx; thumbY = chosen.ty;
      }
    }
    if (mir) { rx = 1 - rx; tipX = 1 - tipX; palmX = 1 - palmX; thumbX = 1 - thumbX; }

    const pose = this.updateStablePose(rawDet, now);
    const justPinched = (pose === 'PINCH' || pose === 'OK_PINCH') && (this.prevPose !== 'PINCH' && this.prevPose !== 'OK_PINCH');
    this.prevPose = pose;

    if (this.waitReleasePose) {
      if (rawDet === this.waitReleasePose || pose === this.waitReleasePose) {
        setGestHUD('RELEASE HAND TO CONTINUE', 0, false);
        return;
      }
      this.waitReleasePose = null;
    }

    // 0) PALM-ANCHORED 4-SLICE RADIAL QUICK WHEEL (HCI 2.0 STAGE HERO)
    if (STATE.palmWheelOn && !this.panelGrabbing) {
      const wheelState = palmWheel.update({
        lm: hands[0],
        handedness: handedness0,
        pose,
        justPinched,
        mirrored: mir,
        enabled: STATE.palmWheelOn,
        mapNorm: getCanvasMapNorm(),
        now,
        onTrigger: handlePalmWheelAction
      });
      if (wheelState.active) {
        this.engaged = 'IDLE'; this.startObj = null; STATE.poseSoftLocked = false;
        SpatialOS.clearHoverAndCursor();
        highlightGestureCard('PALM');
        setGestHUD(wheelState.statusText, wheelState.progress, wheelState.charging);
        return;
      }
      if (wheelState.charging) {
        highlightGestureCard('PALM');
        setGestHUD(wheelState.statusText, wheelState.progress, true);
      }
    }

    // Global 👍 Thumbs Up → Voice AI Wake
    if (pose === 'THUMBS_UP') {
      this.engaged = 'IDLE'; this.startObj = null; this.panelGrabbing = false; this.swipeTrail = [];
      STATE.poseSoftLocked = false;
      SpatialOS.setDraggingVisual(false);
      highlightGestureCard('THUMBS_UP');

      if (window.isVoiceAIActive?.()) {
        this.clearHold();
        setGestHUD('👍 AI VOICE ALREADY LISTENING', 0, false);
        return;
      }
      if (now < this.thumbsUpCooldownUntil) {
        this.clearHold();
        setGestHUD('👍 VOICE AI READY SOON…', 0, false);
        return;
      }

      const fired = this.stepTimedHold('VOICE_WAKE', THUMBS_UP_HOLD_MS, thumbX, thumbY, '#38bdf8', '👍 START AI VOICE', now);
      if (fired) {
        playGlassClickFeedback(1180);
        this.thumbsUpCooldownUntil = now + THUMBS_UP_COOLDOWN_MS;
        this.waitReleasePose = 'THUMBS_UP';
        window.startVoiceAIFromGesture?.();
        setGestHUD('👍 AI VOICE STARTED!', 0, false);
      }
      return;
    }

    this.decayHoldIfStale(now);

    // ZERO-SWITCH SPATIAL AUTO-ROUTING
    if (STATE.arScreenOn) {
      if (justPinched && STATE.gazePinchOn && SpatialOS.hasHoverButton()) {
        const lbl = SpatialOS.getHoveredButtonLabel();
        if (SpatialOS.triggerHoveredNow()) {
          activeRoute = 'PANEL';
          highlightGestureCard('PANEL_CLICK');
          setGestHUD(`🤏 CLICKED: ${lbl}`, 0, false);
          return;
        }
      }

      if (this.panelGrabbing && (pose === 'OK_PINCH' || pose === 'PINCH')) {
        activeRoute = 'PANEL';
        const dx = (palmX - this.lastGrabPos.x) * 0.85;
        const dy = -(palmY - this.lastGrabPos.y) * 0.65;
        const dPalm = palmSize - this.lastGrabPos.palm;
        const dz = Math.abs(dPalm) > 0.008 ? (-dPalm * 1.4) : 0;
        this.lastGrabPos = { x: palmX, y: palmY, palm: palmSize };
        SpatialOS.movePanelInSpace(dx, dy, dz);
        highlightGestureCard('PANEL_DRAG');
        setGestHUD('👌 MOVING PANEL — RELEASE TO PARK', 0, false);
        return;
      }
      if (this.panelGrabbing) {
        this.panelGrabbing = false;
        SpatialOS.setDraggingVisual(false);
        toast('AR Panel positioned!', 'ok');
      }

      if (pose === 'INDEX_POINT') {
        const scrTip = this.camNormToScreenNorm(tipX, tipY);
        const hitPanel = SpatialOS.aimWithIndexPoint(scrTip.x, scrTip.y, now);
        if (hitPanel) {
          activeRoute = 'PANEL';
          this.engaged = 'IDLE'; this.startObj = null; STATE.poseSoftLocked = false;
          if (SpatialOS.hasHoverButton()) {
            const pct = Math.round(SpatialOS.getHoverHoldProgress() * 100);
            highlightGestureCard('PANEL_CLICK');
            setGestHUD(`☝️ ${SpatialOS.getHoveredButtonLabel()} (Pinch or Hold)`, pct, !SpatialOS.isInClickCooldown());
          } else {
            highlightGestureCard('PANEL_CLICK');
            setGestHUD('☝️ POINT AT BUTTON', 0, false);
          }
          return;
        }
      }

      if (pose === 'OK_PINCH' && SpatialOS.isHoveringTitlebar()) {
        activeRoute = 'PANEL';
        this.panelGrabbing = true;
        this.lastGrabPos = { x: palmX, y: palmY, palm: palmSize };
        SpatialOS.setDraggingVisual(true);
        highlightGestureCard('PANEL_DRAG');
        setGestHUD('👌 MOVING PANEL', 0, false);
        return;
      }

      if (pose === 'OPEN_PALM') {
        const dir = this.checkAirSwipe(palmX, now);
        if (dir !== 0) {
          activeRoute = 'PANEL';
          SpatialOS.nextPage(dir > 0 ? 1 : -1);
          playGlassClickFeedback(1100);
          highlightGestureCard('PANEL_SWIPE');
          setGestHUD(dir > 0 ? '👋 NEXT PAGE ▶' : '👋 ◀ PREV PAGE', 0, false);
          toast(`AR Panel: ${PAGE_TITLES[STATE.arPanelPage]}`, 'ok');
          return;
        }
      } else {
        this.swipeTrail = [];
      }
    }

    // AUTO-ROUTE TO 3D OBJECT
    activeRoute = 'OBJECT';
    const sel = getSelectedObj();
    if (!sel) {
      setGestHUD('NO 3D OBJECT · 🖐️ OPEN PALM = WHEEL', 0, false);
      return;
    }

    const objGesture = (pose === 'OK_PINCH') ? 'PINCH' : pose;
    if (objGesture === 'IDLE' || objGesture === 'INDEX_POINT' || objGesture === 'OPEN_PALM') {
      if (this.engaged !== 'IDLE') { this.engaged = 'IDLE'; this.startObj = null; STATE.poseSoftLocked = false; }
      highlightGestureCard(null);
      setGestHUD(
        STATE.mode === 'sim'
          ? '🤏 ROT · ✌️ SCALE · ✊ MOVE · 🖐️ WHEEL'
          : '🤏 MOVE · ✊ ROT/H · ✌️ SCALE · 🖐️ WHEEL',
        0, false
      );
      return;
    }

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
    const stepX = this.sx - this.prevSx, stepY = this.sy - this.prevSy;
    this.prevSx = this.sx; this.prevSy = this.sy;

    const dx = this.sx - this.ax, dy = this.sy - this.ay, s0 = this.startObj;
    let chg = false;

    if (STATE.mode === 'sim') {
      if (this.engaged === 'PINCH') {
        rotateObjectCameraRelative(sel, stepX * 5.2, stepY * 4.6, 0);
        highlightGestureCard('PINCH');
        setGestHUD(`🤏 3D ROT (${Math.round(sel.rx)}°, ${Math.round(sel.ry)}°)`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`🤏↔🤏 SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.4).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`✌️ SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.px = clamp(Math.round(s0.px + dx * 220), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('FIST');
        setGestHUD(`✊ MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      }
    } else {
      if (this.engaged === 'PINCH') {
        sel.px = clamp(Math.round(s0.px + dx * 240), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('PINCH');
        setGestHUD(`🤏 MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.ry = wrapDeg(s0.ry + dx * 360);
        sel.py = clamp(Math.round(s0.py - dy * 180), 0, 160);
        highlightGestureCard('FIST');
        setGestHUD(`✊ ROT ${sel.ry}° / H ${sel.py} mm`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.3).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`✌️ SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`🤏↔🤏 SCALE ${sel.sc.toFixed(2)}x`, 0, false);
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

  window.unlockVoiceAudio?.();

  if (STATE.mode === 'sim') {
    STATE.facing = 'user';
    const ok = await ensureCameraRunning();
    if (!ok) return;
    applySimCameraPip(true);
    toast('3D Hand Edit + 🖐️ Palm Wheel ON!', 'ok');
  } else {
    const ok = await ensureCameraRunning();
    if (!ok) return;
  }

  if (await handEngine.load()) {
    STATE.gesturesOn = true;
    STATE.lastHandSeenTs = performance.now();
    activeRoute = STATE.arScreenOn ? 'PANEL' : 'OBJECT';
    handEngine.reset();
    updateHandAIUI();
  } else if (STATE.mode === 'sim') {
    stopCameraStream();
  }
}

/* =========================================================================
   3. 2D OVERLAY DRAWING (MARKERS, SKELETONS, CHARGE RINGS & PALM WHEEL)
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
  ovCtx.fillStyle = 'rgba(22, 24, 30, 0.65)';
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
  const now = performance.now();

  if (STATE.mode === 'ar') {
    const vw = STATE.lastTrackerRes.w || camVideo.videoWidth || cw;
    const vh = STATE.lastTrackerRes.h || camVideo.videoHeight || ch;
    const cs = Math.max(cw / vw, ch / vh), ox = (cw - vw * cs) * 0.5, oy = (ch - vh * cs) * 0.5;

    if (STATE.overlayOn) {
      const mp = (x, y) => [(mir ? vw - x : x) * cs + ox, y * cs + oy];
      STATE.lastTrackerRes.detected.forEach((m) => {
        ovCtx.beginPath();
        m.corners.forEach(([x, y], i) => { const [sx, sy] = mp(x, y); i ? ovCtx.lineTo(sx, sy) : ovCtx.moveTo(sx, sy); });
        ovCtx.closePath(); ovCtx.strokeStyle = '#38bdf8'; ovCtx.lineWidth = 2; ovCtx.stroke();
        const [bx, by] = mp((m.corners[0][0] + m.corners[2][0]) * 0.5, (m.corners[0][1] + m.corners[2][1]) * 0.5);
        ovCtx.fillStyle = 'rgba(22,24,30,0.84)'; ovCtx.fillRect(bx - 13, by - 8, 26, 16);
        ovCtx.fillStyle = '#bae6fd'; ovCtx.font = 'bold 10px "JetBrains Mono",monospace';
        ovCtx.textAlign = 'center'; ovCtx.textBaseline = 'middle'; ovCtx.fillText(`#${m.id}`, bx, by);
      });
    }

    if (STATE.gesturesOn && STATE.lastHandLandmarks.length) {
      const mn = (nx, ny) => [(mir ? 1 - nx : nx) * vw * cs + ox, ny * vh * cs + oy];
      drawSkeletons(mn, 0.85);
      drawChargeRing(mn);
    }
    if (STATE.gesturesOn) palmWheel.draw(ovCtx, now);
  } else if (STATE.mode === 'sim' && STATE.gesturesOn) {
    if (STATE.lastHandLandmarks.length) {
      const mn = (nx, ny) => [(mir ? 1 - nx : nx) * cw, ny * ch];
      drawSkeletons(mn, 0.65);
      drawChargeRing(mn);
    }
    palmWheel.draw(ovCtx, now);
  }
}

function drawSkeletons(mapNorm, alpha) {
  const isPanel = activeRoute === 'PANEL';
  const busy = handEngine.engaged !== 'IDLE' || handEngine.panelGrabbing;
  const thumbs = handEngine.stablePose === 'THUMBS_UP';
  const col = thumbs ? '#38bdf8' : (busy ? '#34d399' : (isPanel ? '#38bdf8' : '#22d3ee'));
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
      const isThumbTip = i === 4 && thumbs;
      ovCtx.beginPath(); ovCtx.arc(px, py, (isPointTip || isThumbTip) ? 7.5 : (i === 4 || i === 8) ? 5 : 3.8, 0, Math.PI * 2);
      ovCtx.fillStyle = (isPointTip || isThumbTip) ? '#34d399' : (i === 4 || i === 8) ? '#ffffff' : col;
      ovCtx.fill();
      ovCtx.strokeStyle = '#07080c'; ovCtx.lineWidth = 1.5; ovCtx.stroke();
    });
    ovCtx.globalAlpha = 1;
  });
}

// Auto-mount Palm Wheel toggle in Tab 6 once DOM is ready
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensurePalmWheelToggleUI);
  } else {
    ensurePalmWheelToggleUI();
  }
}
