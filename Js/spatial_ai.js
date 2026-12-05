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

// Approved Spatial Timings & Glass Defaults
const PANEL_SUMMON_HOLD_MS = 1350;   // 1.35s steady open palm to summon/hide
const PANEL_SUMMON_GRACE_MS = 250;   // 0.25s flicker grace window
const PANEL_SUMMON_COOLDOWN_MS = 1500; // 1.50s lockout after summon/hide
const BTN_CLICK_HOLD_MS = 750;       // 0.75s deliberate button click hold
const BTN_CLICK_GRACE_MS = 130;      // 0.13s tiny jitter grace on hovered button
const BTN_GLOBAL_COOLDOWN_MS = 850;  // 0.85s global lockout after any click
const OPACITY_PRESETS = [0.50, 0.62, 0.78];

// Update Tab 5 Visual Gesture Guide labels to match upgraded world-locked AR Panel
(function syncGuideLabels() {
  const setCard = (key, ico, title, desc) => {
    const el = document.querySelector(`.gest-card[data-gest="${key}"]`);
    if (el) el.innerHTML = `<div class="gest-ico">${ico}</div><div><b>${title}</b><div class="muted">${desc}</div></div>`;
  };
  setCard('PANEL_CLICK', '01', 'Point / Gaze Hold Click (0.75s)', 'Aim at one button and hold 0.75s (fill bar) to click cleanly—single-button lock + 0.85s cooldown.');
  setCard('PANEL_DRAG', '02', 'Titlebar Pinch-Drag (World Lock)', 'Point at top bar or tap Move, drag to glide panel in 3D space—sticks permanently where dropped.');
  setCard('PANEL_SUMMON', '06', 'Palm-Hold Summon / Hide (1.35s)', 'Hold open palm steady for 1.35s (radial ring) to place panel in front of you or hide it.');
  setCard('PINCH', 'A', 'Pinch (3D Rotate / AR Move)', 'In 3D View: pinch & move to rotate. In AR View: slides selected object across board.');
})();

// Lightweight Procedural Web Audio Glass Tick + Android Haptic Pulse (zero external files)
let audioCtx = null;
function playGlassClickFeedback() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(18);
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
    osc.frequency.setValueAtTime(920, now);
    osc.frequency.exponentialRampToValueAtTime(1420, now + 0.036);
    gain.gain.setValueAtTime(0.055, now);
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
   1. WORLD-LOCKED FROSTED GLASS AR PANEL + FLOATING BOTTOM CONTROL BAR
   ========================================================================= */
export const SpatialOS = (() => {
  const root = new THREE.Group();
  root.visible = false;
  let currentParent = anchorGroup;
  currentParent.add(root);

  const panelGroup = new THREE.Group();
  root.add(panelGroup);

  // World/Anchor-space target transform (set ONCE on placement or manual drag—never chases camera!)
  const targetPos = new THREE.Vector3(0, 0.16, -0.05);
  const targetQuat = new THREE.Quaternion();
  let targetScale = 1.0;
  let hasPlacedInSpace = false;

  const PANEL_W = 0.44;
  const PANEL_H = 0.286;
  const BAR_W = 0.37;
  const BAR_H = 0.054;
  const BAR_OFFSET_Y = -(PANEL_H * 0.5 + BAR_H * 0.5 + 0.018);

  // Main Glass Panel Canvas (compact 640x416 for sharp text + fast mobile GPU uploads)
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

  // Sleek Frosted Glass Backplate (visible when walking behind the world-locked panel!)
  const backMat = new THREE.MeshBasicMaterial({
    color: 0x0b1324,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide
  });
  const backMesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), backMat);
  backMesh.position.z = -0.0025;
  backMesh.renderOrder = 19;
  panelGroup.add(backMesh);

  // Subtle 3D Tactile Button Highlight Quad (+4mm hover pop / -3mm click depression)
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

  // Dedicated Floating Bottom Control Pill Bar (Pin/Move, Place Here, Opacity, Close)
  const barCv = document.createElement('canvas');
  barCv.width = 560;
  barCv.height = 84;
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
  barMesh.position.set(0, BAR_OFFSET_Y, 0.003);
  barMesh.renderOrder = 21;
  barMesh.userData.surface = 'bar';
  panelGroup.add(barMesh);

  const raycaster = new THREE.Raycaster();
  const ptrNdc = new THREE.Vector2();

  // Button registries (strict non-overlapping hitboxes)
  let mainButtons = [];
  let barButtons = [];
  const titlebarRect = { x: 16, y: 12, w: 452, h: 58 };

  let opacityIdx = 1; // Default 62%
  let moveMode = false; // Manual move mode toggle from bottom pill bar

  // Strict Single-Button Hover, 0.75s Hold, 0.85s Cooldown & Release Latch State
  let hoveredBtn = null;       // { ...b, surface: 'main' | 'bar' }
  let hoveringTitlebar = false;
  let holdBtnId = null;
  let holdElapsedMs = 0;
  let lastHoldTickTs = 0;
  let hoverMissSince = 0;
  let latchedBtnId = null;     // Mandatory release latch: cannot re-fire until leaving button
  let globalCooldownUntil = 0; // 0.85s global cooldown across ALL buttons
  let flashBtnId = null;
  let flashUntil = 0;

  // Cursor visual drawn directly on whichever glass surface the 3D ray hits
  const cursor = {
    visible: false,
    surface: 'main',
    x: 320, y: 208,
    tx: 320, ty: 208,
    dragging: false,
    source: 'none', // 'hand' | 'gaze'
    lastDrawTs: 0,
    dirty: true
  };

  // Direct screen touch state (also strictly protected by single-button lock + 0.85s cooldown)
  let touchDown = null;
  let touchDragPanel = false;
  let touchLastXY = { x: 0, y: 0 };

  // Reusable math objects (zero per-frame GC)
  const _camPos = new THREE.Vector3();
  const _camQuat = new THREE.Quaternion();
  const _camFwd = new THREE.Vector3();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();
  const _worldPos = new THREE.Vector3();
  const _worldQuat = new THREE.Quaternion();
  const _worldScale = new THREE.Vector3();
  const _parentWorldQ = new THREE.Quaternion();
  const _invParentQ = new THREE.Quaternion();
  const _upAxis = new THREE.Vector3();
  const _lookDir = new THREE.Vector3();
  const _xAxis = new THREE.Vector3();
  const _yAxis = new THREE.Vector3();
  const _basisMat = new THREE.Matrix4();
  const _deltaWorld = new THREE.Vector3();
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

  // Ensures panel is parented cleanly to 6-DoF ARCore `scene` or ChArUco `anchorGroup` while preserving world pose
  function syncWorldParent() {
    const desiredParent = (STATE.mode === 'xr')
      ? scene
      : (anchorGroup.visible ? anchorGroup : scene);

    if (desiredParent === currentParent) return;

    // Preserve exact world transform across parent switch so panel never jumps!
    panelGroup.updateMatrixWorld(true);
    panelGroup.getWorldPosition(_worldPos);
    panelGroup.getWorldQuaternion(_worldQuat);
    panelGroup.getWorldScale(_worldScale);

    currentParent.remove(root);
    desiredParent.add(root);
    currentParent = desiredParent;

    desiredParent.updateMatrixWorld(true);
    desiredParent.getWorldQuaternion(_parentWorldQ);
    _invParentQ.copy(_parentWorldQ).invert();

    if (hasPlacedInSpace) {
      targetPos.copy(_worldPos);
      desiredParent.worldToLocal(targetPos);
      targetQuat.copy(_invParentQ).multiply(_worldQuat).normalize();
      panelGroup.position.copy(targetPos);
      panelGroup.quaternion.copy(targetQuat);
    }
  }

  // One-Shot World-Space Placement Snapshot (parks panel cleanly in front of user, horizon-level, zero roll)
  function placeInFrontOfViewer(silent = false) {
    syncWorldParent();
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    currentParent.updateMatrixWorld(true);

    activeCam.getWorldPosition(_camPos);
    activeCam.getWorldQuaternion(_camQuat);
    _camFwd.set(0, 0, -1).applyQuaternion(_camQuat).normalize();

    const dist = STATE.mode === 'sim' ? 0.42 : 0.62;
    _worldPos.copy(_camPos).addScaledVector(_camFwd, dist);

    // Choose gravity/board-aligned Up axis so panel never tilts sideways
    if (currentParent === anchorGroup) {
      currentParent.getWorldQuaternion(_parentWorldQ);
      _upAxis.set(0, 1, 0).applyQuaternion(_parentWorldQ).normalize();
    } else {
      _parentWorldQ.identity();
      _upAxis.set(0, 1, 0);
    }

    // Gentle elevation (+2cm along up axis)
    _worldPos.addScaledVector(_upAxis, 0.02);

    // Build horizon-level look-at basis facing the viewer
    _lookDir.subVectors(_camPos, _worldPos).normalize();
    // Clamp pitch tilt so panel stays comfortably readable even when looking steeply down
    const upDot = _lookDir.dot(_upAxis);
    if (Math.abs(upDot) > 0.62) {
      _lookDir.addScaledVector(_upAxis, Math.sign(upDot) * 0.62 - upDot).normalize();
    }
    _xAxis.crossVectors(_upAxis, _lookDir);
    if (_xAxis.lengthSq() < 1e-4) _xAxis.set(1, 0, 0).applyQuaternion(_camQuat);
    _xAxis.normalize();
    _yAxis.crossVectors(_lookDir, _xAxis).normalize();
    _basisMat.makeBasis(_xAxis, _yAxis, _lookDir);
    _worldQuat.setFromRotationMatrix(_basisMat);

    // Convert world pose into currentParent's local space & freeze it there!
    _invParentQ.copy(_parentWorldQ).invert();
    targetPos.copy(_worldPos);
    currentParent.worldToLocal(targetPos);
    targetQuat.copy(_invParentQ).multiply(_worldQuat).normalize();

    if (!hasPlacedInSpace) {
      panelGroup.position.copy(targetPos);
      panelGroup.quaternion.copy(targetQuat);
    }
    hasPlacedInSpace = true;
    targetScale = clamp(targetScale, 0.72, 1.45);
    moveMode = false;
    cursor.dirty = true;
    if (!silent) toast('AR Panel locked in 3D space', 'ok');
  }

  // Glide world-locked panel smoothly in camera-aligned X/Y/Z deltas (for Move mode & Pinch-Drag)
  function nudgePanelCameraRelative(dxMeters, dyMeters, dzMeters = 0) {
    syncWorldParent();
    const activeCam = getActiveRenderCam();
    activeCam.updateMatrixWorld(true);
    currentParent.updateMatrixWorld(true);

    activeCam.getWorldQuaternion(_camQuat);
    _camRight.set(1, 0, 0).applyQuaternion(_camQuat).normalize();
    _camUp.set(0, 1, 0).applyQuaternion(_camQuat).normalize();
    _camFwd.set(0, 0, -1).applyQuaternion(_camQuat).normalize();

    _deltaWorld.set(0, 0, 0)
      .addScaledVector(_camRight, dxMeters)
      .addScaledVector(_camUp, dyMeters)
      .addScaledVector(_camFwd, dzMeters);

    currentParent.getWorldQuaternion(_parentWorldQ);
    _invParentQ.copy(_parentWorldQ).invert();
    _deltaLocal.copy(_deltaWorld).applyQuaternion(_invParentQ);

    targetPos.add(_deltaLocal);
    cursor.dirty = true;
  }

  function drawGlassButton(c, registry, b, surface, now) {
    registry.push({ ...b, surface });
    const isHov = hoveredBtn && hoveredBtn.id === b.id && hoveredBtn.surface === surface;
    const isFlashing = flashBtnId === b.id && now < flashUntil;
    const inCooldown = now < globalCooldownUntil;
    const isLatched = latchedBtnId === b.id;
    const holdProg = (isHov && holdBtnId === b.id && !inCooldown && !isLatched)
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;

    // High-contrast button pill over 62% frosted glass backdrop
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

    // Smooth Horizontal Click-Hold Fill Bar (0.75s deliberate charge)
    if (holdProg > 0.01) {
      c.save();
      roundRect(c, b.x, b.y, b.w, b.h, b.r || 14);
      c.clip();
      c.fillStyle = b.danger ? 'rgba(251, 113, 133, 0.55)' : 'rgba(34, 211, 238, 0.45)';
      c.fillRect(b.x, b.y, b.w * holdProg, b.h);
      // Bright leading edge bar at bottom of button
      c.fillStyle = '#34d399';
      c.fillRect(b.x, b.y + b.h - 5, b.w * holdProg, 5);
      c.restore();
    }

    // Crisp rim border
    c.strokeStyle = isFlashing
      ? '#a7f3d0'
      : isHov
        ? '#67e8f9'
        : (b.active ? 'rgba(52, 211, 153, 0.78)' : 'rgba(255, 255, 255, 0.22)');
    c.lineWidth = (isHov || isFlashing) ? 3 : 1.6;
    roundRect(c, b.x, b.y, b.w, b.h, b.r || 14);
    c.stroke();

    // High-contrast label (96% opacity; subtly dimmed during 0.85s global cooldown)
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
    if (!cursor.visible || !STATE.gazePinchOn) return;
    const cx = cursor.x, cy = cursor.y;
    const inCooldown = now < globalCooldownUntil;
    const holdProg = (hoveredBtn && holdBtnId === hoveredBtn.id && !inCooldown && latchedBtnId !== hoveredBtn.id)
      ? clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1)
      : 0;

    c.save();
    const accent = cursor.dragging ? '#34d399' : (inCooldown ? '#94a3b8' : (hoveredBtn ? '#67e8f9' : '#22d3ee'));

    // Soft halo
    const g = c.createRadialGradient(cx, cy, 3, cx, cy, 24);
    g.addColorStop(0, inCooldown ? 'rgba(148,163,184,0.35)' : 'rgba(34,211,238,0.50)');
    g.addColorStop(1, 'rgba(34,211,238,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(cx, cy, 24, 0, Math.PI * 2); c.fill();

    // Outer reticle ring
    c.beginPath(); c.arc(cx, cy, 14, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(255,255,255,0.65)';
    c.lineWidth = 2;
    c.stroke();

    // 0.75s Charge Progress Ring
    if (holdProg > 0.02) {
      c.beginPath();
      c.arc(cx, cy, 14, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * holdProg);
      c.strokeStyle = '#34d399';
      c.lineWidth = 4;
      c.lineCap = 'round';
      c.stroke();
    }

    // Center pinpoint dot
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

    /* ---- 1. DRAW MAIN SEMI-TRANSPARENT GLASS PANEL ---- */
    mainButtons = [];
    ctx.clearRect(0, 0, cv.width, cv.height);

    // Balanced frosted glass body (62% default)
    ctx.fillStyle = `rgba(10, 16, 28, ${glassA.toFixed(2)})`;
    roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 24);
    ctx.fill();

    // Subtle specular glass top sheen
    const sheen = ctx.createLinearGradient(0, 4, 0, 160);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.09)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheen;
    roundRect(ctx, 4, 4, cv.width - 8, 156, 24);
    ctx.fill();

    // Outer luminous border
    const movingHighlight = moveMode || cursor.dragging || hoveringTitlebar;
    ctx.strokeStyle = movingHighlight ? 'rgba(52, 211, 153, 0.92)' : 'rgba(34, 211, 238, 0.62)';
    ctx.lineWidth = movingHighlight ? 4 : 2.8;
    roundRect(ctx, 4, 4, cv.width - 8, cv.height - 8, 24);
    ctx.stroke();

    // Header / Titlebar Strip
    ctx.fillStyle = movingHighlight ? 'rgba(16, 185, 129, 0.28)' : 'rgba(15, 23, 42, 0.56)';
    roundRect(ctx, titlebarRect.x, titlebarRect.y, titlebarRect.w, titlebarRect.h, 14);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#67e8f9';
    ctx.font = '700 18px Inter, sans-serif';
    ctx.fillText(`AR Panel  •  ${PAGE_TITLES[STATE.arPanelPage]}`, 30, 31);

    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    ctx.font = '600 12.5px "JetBrains Mono", monospace';
    ctx.fillText(
      moveMode
        ? 'MOVE MODE: Drag screen to glide panel, tap Pinned to lock'
        : cursor.dragging
          ? 'MOVING PANEL IN 3D SPACE — Release to park'
          : (sel ? `${sel.name}  |  ${sel.sc.toFixed(2)}x  |  ${Math.round(sel.ry)}°` : 'World-Locked Spatial Panel'),
      30, 54
    );

    // Header Page Switchers (wide spacing)
    drawGlassButton(ctx, mainButtons, { id: 'pgPrev', label: '◀', x: 484, y: 17, w: 62, h: 48, fs: 18 }, 'main', now);
    drawGlassButton(ctx, mainButtons, { id: 'pgNext', label: '▶', x: 560, y: 17, w: 62, h: 48, fs: 18 }, 'main', now);

    // Main Page Content (Clean, Spacious Grids — Zero Clutter, Wide 16px Gutters)
    if (STATE.arPanelPage === 0) {
      // Page 1: Core Controls (3 x 2 generous grid)
      [
        { id: 'rotL', label: '↺  Rot -30°', x: 24,  y: 94,  w: 186, h: 110, fs: 19 },
        { id: 'rotR', label: '↻  Rot +30°', x: 227, y: 94,  w: 186, h: 110, fs: 19 },
        { id: 'spin', label: sel?.spin ? '⏸  Pause' : '▶  Spin', x: 430, y: 94, w: 186, h: 110, fs: 19, active: Boolean(sel?.spin) },
        { id: 'scDn', label: '−  Smaller',  x: 24,  y: 224, w: 186, h: 110, fs: 19 },
        { id: 'scUp', label: '+  Bigger',   x: 227, y: 224, w: 186, h: 110, fs: 19 },
        { id: 'exp',  label: sel?.ex > 0.5 ? 'Assemble' : 'Explode', x: 430, y: 224, w: 186, h: 110, fs: 19, active: (sel?.ex || 0) > 0.5 }
      ].forEach((b) => drawGlassButton(ctx, mainButtons, b, 'main', now));
    } else if (STATE.arPanelPage === 1) {
      // Page 2: Quick Spawn (3 x 2 generous grid)
      [
        { id: 'sp_gyro',     label: '+ Gyro-Core', x: 24,  y: 94,  w: 186, h: 110, fs: 18 },
        { id: 'sp_pavilion', label: '+ Pavilion',  x: 227, y: 94,  w: 186, h: 110, fs: 18 },
        { id: 'sp_atom',     label: '+ Atom',      x: 430, y: 94,  w: 186, h: 110, fs: 18 },
        { id: 'sp_drone',    label: '+ Drone',     x: 24,  y: 224, w: 186, h: 110, fs: 18 },
        { id: 'sp_cube',     label: '+ Glass Cube', x: 227, y: 224, w: 186, h: 110, fs: 18 },
        { id: 'sp_rocket',   label: '+ Rocket',    x: 430, y: 224, w: 186, h: 110, fs: 18, primary: true }
      ].forEach((b) => drawGlassButton(ctx, mainButtons, b, 'main', now));
    } else {
      // Page 3: Compact Spaced 3D Keyboard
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

    // Subtle Status Footer
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = inCooldown ? '#34d399' : 'rgba(203, 213, 225, 0.85)';
    ctx.font = '600 13px Inter, sans-serif';
    ctx.fillText(
      inCooldown
        ? '✓ Action Confirmed — Cooldown Active'
        : 'World-Locked  •  Hold 0.75s to Click  •  Hold Palm 1.35s to Hide',
      cv.width * 0.5, 390
    );

    if (cursor.surface === 'main') drawCursorOnCanvas(ctx, now);
    tex.needsUpdate = true;

    /* ---- 2. DRAW FLOATING BOTTOM CONTROL PILL BAR ---- */
    barButtons = [];
    barCtx.clearRect(0, 0, barCv.width, barCv.height);

    barCtx.fillStyle = `rgba(10, 16, 28, ${clamp(glassA + 0.08, 0.58, 0.88).toFixed(2)})`;
    roundRect(barCtx, 4, 4, barCv.width - 8, barCv.height - 8, 22);
    barCtx.fill();
    barCtx.strokeStyle = moveMode ? 'rgba(52, 211, 153, 0.85)' : 'rgba(255, 255, 255, 0.24)';
    barCtx.lineWidth = 2.4;
    barCtx.stroke();

    const pctLabel = `${Math.round(glassA * 100)}%`;
    [
      { id: 'bar_move',    label: moveMode ? 'Done Moving' : 'Pin / Move', x: 14,  y: 14, w: 148, h: 56, fs: 16, r: 14, active: moveMode },
      { id: 'bar_place',   label: 'Place Here',                            x: 174, y: 14, w: 138, h: 56, fs: 16, r: 14 },
      { id: 'bar_opacity', label: `Glass ${pctLabel}`,                     x: 324, y: 14, w: 120, h: 56, fs: 16, r: 14 },
      { id: 'bar_close',   label: 'Close',                                 x: 456, y: 14, w: 90,  h: 56, fs: 16, r: 14, danger: true }
    ].forEach((b) => drawGlassButton(barCtx, barButtons, b, 'bar', now));

    if (cursor.surface === 'bar') drawCursorOnCanvas(barCtx, now);
    barTex.needsUpdate = true;

    backMat.opacity = clamp(glassA * 0.72, 0.30, 0.62);

    // Sync subtle 3D tactile pop mesh to currently hovered button on main glass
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

  // Strict Single-Button Non-Overlapping Hit-Test (returns AT MOST ONE hit)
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

    // Tiny +2px forgiving edge inside wide 14–16px gutters -> zero overlapping hitboxes!
    const pad = 2;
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
    // Enforce 0.85s global post-click cooldown across ALL buttons!
    if (now < globalCooldownUntil) return false;

    globalCooldownUntil = now + BTN_GLOBAL_COOLDOWN_MS;
    latchedBtnId = b.id; // Mandatory release latch until leaving button
    flashBtnId = b.id;
    flashUntil = now + 320;
    holdElapsedMs = 0;
    holdBtnId = null;

    playGlassClickFeedback();

    const sel = getSelectedObj();
    if (b.id === 'pgPrev') setPage(STATE.arPanelPage - 1);
    else if (b.id === 'pgNext') setPage(STATE.arPanelPage + 1);
    else if (b.id === 'bar_close') { toggleARScreen(); return true; }
    else if (b.id === 'bar_place') { placeInFrontOfViewer(false); }
    else if (b.id === 'bar_move') {
      moveMode = !moveMode;
      toast(moveMode ? 'Drag screen to move AR Panel, tap Done Moving to lock' : 'AR Panel pinned in 3D space', 'ok');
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

  // Feed a 3D world ray from Hand Index Fingertip (normalized screen coords 0..1)
  function aimWithHandScreenPos(normX, normY, { dragging = false } = {}) {
    cursor.source = 'hand';
    cursor.dragging = dragging;
    const nx = normX * 2 - 1;
    const ny = 1 - normY * 2;
    const hit = hitTestRayNDC(nx, ny);
    applyAimHit(hit, performance.now());
  }

  function applyAimHit(hit, now) {
    if (!hit.hitSurface) {
      cursor.visible = false;
      hoveringTitlebar = false;
      if (hoveredBtn) {
        if (!hoverMissSince) hoverMissSince = now;
        if (now - hoverMissSince > BTN_CLICK_GRACE_MS) {
          hoveredBtn = null;
          holdBtnId = null;
          holdElapsedMs = 0;
          latchedBtnId = null; // Leaving button clears release latch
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

  function clearHandAim() {
    if (cursor.source === 'hand') {
      cursor.source = 'none';
      cursor.visible = false;
      cursor.dragging = false;
      hoveredBtn = null;
      hoveringTitlebar = false;
      holdBtnId = null;
      holdElapsedMs = 0;
      latchedBtnId = null;
      cursor.dirty = true;
    }
  }

  // Direct Touchscreen Tap & Move-Mode Drag (Single-Button Lock + 0.85s Cooldown)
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
      btnId: hit.btn?.id || null,
      surface: hit.hitSurface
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
        nudgePanelCameraRelative(dx * 0.00125, -dy * 0.00125, 0);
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
      // Must start AND end on the EXACT SAME single button ID
      if (hit.btn && hit.btn.id === startBtnId) {
        hoveredBtn = hit.btn;
        triggerButton(hit.btn);
        // Clear latch immediately on touchscreen release so user can tap again after 0.85s cooldown
        latchedBtnId = null;
      }
    }
  }
  glCanvas.addEventListener('pointerup', onTouchEnd);
  glCanvas.addEventListener('pointercancel', onTouchEnd);

  // Per-frame 0.75s Deliberate Hold Progression + Smooth Cursor + Gaze Fallback
  function updateGaze(now = performance.now()) {
    if (!STATE.arScreenOn || !root.visible) return;
    syncWorldParent();

    // If no hand is currently steering AND Hover Click is ON, allow natural head-gaze on the world-locked panel!
    if (cursor.source !== 'hand' && STATE.gazeDwellOn && STATE.gazePinchOn && !moveMode && !touchDragPanel) {
      const hit = hitTestRayNDC(0, 0);
      if (hit.hitSurface) {
        cursor.source = 'gaze';
        applyAimHit(hit, now);
      } else if (cursor.source === 'gaze') {
        cursor.source = 'none';
        cursor.visible = false;
        hoveredBtn = null;
        holdBtnId = null;
        holdElapsedMs = 0;
        latchedBtnId = null;
        cursor.dirty = true;
      }
    }

    // Smooth cursor damping
    if (cursor.visible) {
      const dist = Math.hypot(cursor.tx - cursor.x, cursor.ty - cursor.y);
      const alpha = dist > 40 ? 0.42 : 0.24;
      if (dist > 0.35) {
        cursor.x += (cursor.tx - cursor.x) * alpha;
        cursor.y += (cursor.ty - cursor.y) * alpha;
        cursor.dirty = true;
      }
    }

    // Deliberate 0.75s Click Hold Timer (applies cleanly to both Hand Aim & Head Gaze)
    const inCooldown = now < globalCooldownUntil;
    if (hoveredBtn && STATE.gazeDwellOn && !cursor.dragging && !moveMode && !inCooldown && latchedBtnId !== hoveredBtn.id) {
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
            setGestHUD(`CLICKED: ${lbl}`, 0, false);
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

    // Smooth 3D tactile pop/press Z motion (+4mm hover, -3mm click)
    currentPopZ += (targetPopZ - currentPopZ) * 0.28;
    hoverPopMesh.position.z = 0.002 + currentPopZ;
  }

  // Fallback render hook so world-locked AR Panel stays silky smooth inside WebXR ARCore's 60 FPS loop too!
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
        hasPlacedInSpace = false;
        placeInFrontOfViewer(true);
        hoveredBtn = null;
        holdBtnId = null;
        holdElapsedMs = 0;
        latchedBtnId = null;
        redraw(performance.now());
      } else {
        moveMode = false;
        clearHandAim();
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
    aimWithHandScreenPos,
    clearHandAim,
    nudgePanelCameraRelative,
    isHoveringTitlebar: () => hoveringTitlebar,
    hasHoverButton: () => Boolean(hoveredBtn),
    getHoveredButtonLabel: () => hoveredBtn?.label || '',
    getHoverHoldProgress: () => clamp(holdElapsedMs / BTN_CLICK_HOLD_MS, 0, 1),
    isInClickCooldown: () => performance.now() < globalCooldownUntil,
    isLatched: () => Boolean(latchedBtnId),
    releaseLatch() { latchedBtnId = null; },
    // Pinch-Hold accelerates deliberate click slightly ONLY while staying on the same button (still requires 0.75s hold!)
    advancePinchHold(dtMs) {
      const now = performance.now();
      if (!hoveredBtn || now < globalCooldownUntil || latchedBtnId === hoveredBtn.id) return false;
      if (holdBtnId !== hoveredBtn.id) {
        holdBtnId = hoveredBtn.id;
        holdElapsedMs = 0;
      }
      holdElapsedMs += dtMs;
      lastHoldTickTs = now;
      cursor.dirty = true;
      if (holdElapsedMs >= BTN_CLICK_HOLD_MS) {
        const lbl = hoveredBtn.label;
        if (triggerButton(hoveredBtn)) return lbl;
      }
      return false;
    },
    getPanelScale: () => targetScale,
    setPanelScale(s) { targetScale = clamp(s, 0.70, 1.50); },
    updateGaze,
    updateSmooth,
    redraw
  };
})();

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
  updateGazeDotsUI();
  updateEditHintPill();
  $('btn-ar-screen')?.classList.toggle('active', STATE.arScreenOn);
  if ($('btn-panel-arscreen')) $('btn-panel-arscreen').textContent = `AR Panels: ${STATE.arScreenOn ? 'ON' : 'OFF'}`;
  if (STATE.arScreenOn) toast('AR Panel placed in 3D space', 'ok');
}

hooks.updateGazeDotsUI = updateGazeDotsUI;
hooks.toggleARScreen = toggleARScreen;

/* =========================================================================
   2. 21-JOINT HAND SKELETON + 1.35s SUMMON CHARGE + CALM PANEL GESTURES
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
    this.HOLD_MS = 180;
    this.cand = 'NONE';
    this.candSince = 0;
    this.engaged = 'IDLE';

    this.ax = 0; this.ay = 0; this.ad = 0;
    this.sx = 0; this.sy = 0; this.sd = 0;
    this.prevSx = 0; this.prevSy = 0;
    this.startObj = null;

    // AR Panel Drag / Resize / Calm Summon States
    this.panelDragging = false;
    this.lastDragPalm = { x: 0, y: 0 };
    this.panelResizing = false;
    this.panelResizeStartDist = 0.2;
    this.panelResizeStartScale = 1.0;

    // 1.35s Summon Hold + 0.25s Flicker Grace + 1.50s Cooldown
    this.palmHoldMs = 0;
    this.palmLastSeenTs = 0;
    this.palmLastTickTs = 0;
    this.palmStartWidth = 0.12;
    this.palmDepthMoved = false;
    this.summonCooldownUntil = 0;
    this.summonRing = { active: false, nx: 0.5, ny: 0.5, prog: 0, hiding: false };

    this.swipeTrail = [];
    this.swipeCooldownUntil = 0;
    this.lastRunNow = 0;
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
      try {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, {
          baseOptions: { modelAssetPath: url, delegate: 'GPU' },
          runningMode: 'VIDEO', numHands: 2,
          minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55, minTrackingConfidence: 0.55
        });
      } catch (_) {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, {
          baseOptions: { modelAssetPath: url, delegate: 'CPU' },
          runningMode: 'VIDEO', numHands: 2,
          minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55, minTrackingConfidence: 0.55
        });
      }
      STATE.handLoading = false;
      toast('Hand AI Ready!', 'ok');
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
    this.cand = 'NONE'; this.engaged = 'IDLE'; this.startObj = null;
    this.panelDragging = false; this.panelResizing = false;
    this.palmHoldMs = 0; this.palmLastSeenTs = 0; this.palmDepthMoved = false;
    this.summonRing.active = false;
    this.swipeTrail = [];
    STATE.poseSoftLocked = false; STATE.lastHandLandmarks = [];
    handOcclGroup.visible = false;
    SpatialOS.clearHandAim();
    highlightGestureCard(null);
    setGestHUD('SHOW HAND TO CAMERA', 0, false);
  }

  d2(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  classify(lm) {
    const w = lm[0];
    const palmSize = Math.max(0.04, this.d2(w, lm[9]));
    const pinchRatio = this.d2(lm[4], lm[8]) / palmSize;
    const ext = (t, p) => this.d2(lm[t], w) > this.d2(lm[p], w) * 1.12;
    const curl = (t, p) => this.d2(lm[t], w) < this.d2(lm[p], w) * 1.06;
    const iE = ext(8, 6), mE = ext(12, 10), rE = ext(16, 14), pE = ext(20, 18);
    const tE = this.d2(lm[4], lm[17]) > this.d2(lm[3], lm[17]) * 1.05 && this.d2(lm[4], lm[5]) > palmSize * 0.42;

    const base = { ix: lm[8].x, iy: lm[8].y, px: lm[9].x, py: lm[9].y, palmSize, pinchRatio };
    if (pinchRatio < 0.43) return { ...base, g: 'PINCH', cx: (lm[4].x + lm[8].x) * 0.5, cy: (lm[4].y + lm[8].y) * 0.5 };
    if (iE && mE && rE && pE && tE) return { ...base, g: 'PALM', cx: lm[9].x, cy: lm[9].y };
    if (iE && mE && curl(16, 14) && curl(20, 18)) return { ...base, g: 'PEACE', cx: (lm[8].x + lm[12].x) * 0.5, cy: (lm[8].y + lm[12].y) * 0.5 };
    if (curl(8, 6) && curl(12, 10) && curl(16, 14) && curl(20, 18)) return { ...base, g: 'FIST', cx: lm[9].x, cy: lm[9].y };
    if (iE && curl(12, 10) && curl(16, 14)) return { ...base, g: 'POINT', cx: lm[8].x, cy: lm[8].y };
    return { ...base, g: 'NONE', cx: lm[9].x, cy: lm[9].y };
  }

  checkAirSwipe(rx, now) {
    if (now < this.swipeCooldownUntil) return 0;
    this.swipeTrail.push({ x: rx, t: now });
    while (this.swipeTrail.length && now - this.swipeTrail[0].t > 170) this.swipeTrail.shift();
    if (this.swipeTrail.length < 3) return 0;
    const first = this.swipeTrail[0], dt = (now - first.t) / 1000;
    if (dt < 0.05) return 0;
    const dx = rx - first.x;
    if (Math.abs(dx) > 0.24 && Math.abs(dx / dt) > 1.25) {
      this.swipeTrail = []; this.swipeCooldownUntil = now + 800;
      return dx > 0 ? 1 : -1;
    }
    return 0;
  }

  decayPalmHold(now) {
    if (this.palmHoldMs <= 0) {
      this.summonRing.active = false;
      return;
    }
    // 0.25s Flicker Grace Window before resetting summon hold
    if (now - this.palmLastSeenTs > PANEL_SUMMON_GRACE_MS) {
      this.palmHoldMs = 0;
      this.palmDepthMoved = false;
      this.summonRing.active = false;
    }
  }

  stepPalmSummon(palmX, palmY, now, isHiding) {
    if (now < this.summonCooldownUntil) {
      this.summonRing.active = false;
      return false;
    }
    const dtMs = this.palmLastTickTs ? clamp(now - this.palmLastTickTs, 0, 120) : 44;
    this.palmLastTickTs = now;
    this.palmLastSeenTs = now;
    this.palmHoldMs += dtMs;

    // Wait 180ms before showing summon charge ring so quick palm release never flashes UI
    if (this.palmHoldMs > 180) {
      const effectiveMs = this.palmHoldMs - 180;
      const targetMs = PANEL_SUMMON_HOLD_MS - 180;
      const prog = clamp(effectiveMs / targetMs, 0, 1);
      const remSec = Math.max(0, (PANEL_SUMMON_HOLD_MS - this.palmHoldMs) / 1000).toFixed(1);
      this.summonRing = { active: true, nx: palmX, ny: palmY, prog, hiding: isHiding };
      highlightGestureCard('PANEL_SUMMON');
      setGestHUD(
        isHiding ? `HOLD PALM TO HIDE (${remSec}s)…` : `HOLD PALM TO SUMMON (${remSec}s)…`,
        Math.round(prog * 100),
        true
      );
      if (this.palmHoldMs >= PANEL_SUMMON_HOLD_MS) {
        this.summonCooldownUntil = now + PANEL_SUMMON_COOLDOWN_MS;
        this.palmHoldMs = 0;
        this.palmDepthMoved = false;
        this.summonRing.active = false;
        toggleARScreen();
        setGestHUD(STATE.arScreenOn ? 'AR PANEL LOCKED IN SPACE' : 'AR PANEL HIDDEN', 0, false);
        return true;
      }
      return true;
    }
    return false;
  }

  // Convert normalized camera coordinates to viewport screen coordinates (accounting for object-fit: cover)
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
    const stepDtMs = this.lastRunNow ? clamp(now - this.lastRunNow, 16, 120) : 44;
    this.lastRunNow = now;
    STATE.lastHandRunTs = now;

    let ts = Math.round(now); if (ts <= this.lastTs) ts = this.lastTs + 1; this.lastTs = ts;
    let res;
    try { res = this.lm.detectForVideo(video, ts); } catch (_) { return; }
    const hands = res?.landmarks || [];
    STATE.lastHandLandmarks = hands;

    // Phase 1 Hand Occlusion spheres (AR/VR only)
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
      this.cand = 'NONE'; this.engaged = 'IDLE'; this.startObj = null;
      this.panelDragging = false; this.panelResizing = false;
      this.swipeTrail = [];
      this.decayPalmHold(now);
      STATE.poseSoftLocked = false;
      SpatialOS.clearHandAim();
      if (!this.summonRing.active) {
        highlightGestureCard(null);
        setGestHUD('SHOW HAND TO CAMERA', 0, false);
      }
      return;
    }
    STATE.lastHandSeenTs = now;

    const mir = STATE.facing === 'user';
    const h0 = this.classify(hands[0]);
    let det = h0.g, rx = h0.cx, ry = h0.cy, rd = 0, palmSize = h0.palmSize;
    let tipX = h0.ix, tipY = h0.iy, palmX = h0.px, palmY = h0.py, pinchRatio = h0.pinchRatio;

    if (hands.length >= 2) {
      const h1 = this.classify(hands[1]);
      if (h0.g === 'PINCH' && h1.g === 'PINCH') {
        det = 'TWO_HAND_PINCH';
        rx = (h0.cx + h1.cx) * 0.5; ry = (h0.cy + h1.cy) * 0.5;
        rd = Math.hypot(h0.cx - h1.cx, h0.cy - h1.cy);
        palmSize = (h0.palmSize + h1.palmSize) * 0.5;
      } else {
        const p = h0.g !== 'NONE' ? h0 : h1;
        det = p.g; rx = p.cx; ry = p.cy; palmSize = p.palmSize;
        tipX = p.ix; tipY = p.iy; palmX = p.px; palmY = p.py; pinchRatio = p.pinchRatio;
      }
    }
    if (mir) { rx = 1 - rx; tipX = 1 - tipX; palmX = 1 - palmX; }

    /* =======================================================================
       ROUTE A: WORLD-LOCKED AR PANEL OPEN -> CALM SINGLE-BUTTON INTERACTION
       ======================================================================= */
    if (STATE.arScreenOn) {
      // 1. Two-Hand Pinch Resize
      if (det === 'TWO_HAND_PINCH') {
        this.panelDragging = false;
        this.decayPalmHold(now);
        SpatialOS.clearHandAim();
        if (!this.panelResizing) {
          this.panelResizing = true;
          this.panelResizeStartDist = Math.max(0.06, rd);
          this.panelResizeStartScale = SpatialOS.getPanelScale();
        } else {
          SpatialOS.setPanelScale(this.panelResizeStartScale * (rd / this.panelResizeStartDist));
        }
        highlightGestureCard('PANEL_RESIZE');
        setGestHUD(`PANEL SCALE: ${SpatialOS.getPanelScale().toFixed(2)}x`, 0, false);
        return;
      }
      this.panelResizing = false;

      // 2. Open Palm -> Air Swipe Page OR Push/Pull Z-Depth OR 1.35s Hold to Hide
      if (det === 'PALM' && !this.panelDragging) {
        SpatialOS.clearHandAim();
        const dir = this.checkAirSwipe(palmX, now);
        if (dir !== 0) {
          this.palmHoldMs = 0;
          this.summonRing.active = false;
          SpatialOS.nextPage(dir > 0 ? 1 : -1);
          highlightGestureCard('PANEL_SWIPE');
          setGestHUD(dir > 0 ? 'AIR SWIPE ▶ NEXT PAGE' : 'AIR SWIPE ◀ PREV PAGE', 0, false);
          toast(`AR Panel: ${PAGE_TITLES[STATE.arPanelPage]}`, 'ok');
          return;
        }

        if (this.palmHoldMs === 0) {
          this.palmStartWidth = palmSize;
          this.palmDepthMoved = false;
        }
        const sizeDelta = palmSize - this.palmStartWidth;
        if (Math.abs(sizeDelta) > 0.032) {
          this.palmDepthMoved = true;
          this.palmHoldMs = 0;
          this.summonRing.active = false;
          // Push/pull panel gently in world space along camera forward vector
          SpatialOS.nudgePanelCameraRelative(0, 0, -sizeDelta * 0.22);
          this.palmStartWidth = palmSize;
          highlightGestureCard('PANEL_DEPTH');
          setGestHUD('PALM PUSH / PULL DEPTH', 0, false);
          return;
        }
        if (!this.palmDepthMoved) {
          this.stepPalmSummon(palmX, palmY, now, true);
        }
        return;
      }
      this.decayPalmHold(now);
      this.swipeTrail = [];

      // 3. World-Space 3D Ray Pointer + Deliberate 0.75s Click Hold + Titlebar Drag
      if (STATE.gazePinchOn) {
        const scrTip = this.camNormToScreenNorm(tipX, tipY);
        SpatialOS.aimWithHandScreenPos(scrTip.x, scrTip.y, { dragging: this.panelDragging });

        // Titlebar Pinch-Drag glides the world-locked panel and drops it cleanly in 3D space
        if (pinchRatio < 0.43) {
          if (!this.panelDragging && SpatialOS.isHoveringTitlebar()) {
            this.panelDragging = true;
            this.lastDragPalm = { x: palmX, y: palmY };
          }
          if (this.panelDragging) {
            const dx = (palmX - this.lastDragPalm.x) * 0.72;
            const dy = -(palmY - this.lastDragPalm.y) * 0.56;
            this.lastDragPalm = { x: palmX, y: palmY };
            SpatialOS.nudgePanelCameraRelative(dx, dy, 0);
            highlightGestureCard('PANEL_DRAG');
            setGestHUD('DRAGGING WORLD-LOCKED PANEL', 0, false);
            return;
          }
          // Pinch over a button advances the exact same deliberate 0.75s hold bar (never fires simultaneously!)
          if (SpatialOS.hasHoverButton()) {
            const clicked = SpatialOS.advancePinchHold(stepDtMs);
            if (clicked) {
              highlightGestureCard('PANEL_CLICK');
              setGestHUD(`CLICKED: ${clicked}`, 0, false);
            } else {
              const pct = Math.round(SpatialOS.getHoverHoldProgress() * 100);
              highlightGestureCard('PANEL_CLICK');
              setGestHUD(
                SpatialOS.isInClickCooldown() ? 'COOLDOWN…' : `HOLDING: ${SpatialOS.getHoveredButtonLabel()}`,
                pct,
                !SpatialOS.isInClickCooldown() && !SpatialOS.isLatched()
              );
            }
            return;
          }
        } else {
          this.panelDragging = false;
        }

        if (SpatialOS.hasHoverButton()) {
          const pct = Math.round(SpatialOS.getHoverHoldProgress() * 100);
          highlightGestureCard('PANEL_CLICK');
          setGestHUD(
            SpatialOS.isInClickCooldown()
              ? 'COOLDOWN…'
              : `HOLD 0.75s: ${SpatialOS.getHoveredButtonLabel()}`,
            pct,
            STATE.gazeDwellOn && !SpatialOS.isInClickCooldown() && !SpatialOS.isLatched()
          );
        } else if (SpatialOS.isHoveringTitlebar()) {
          highlightGestureCard('PANEL_DRAG');
          setGestHUD('TITLEBAR — PINCH & DRAG TO MOVE PANEL', 0, false);
        } else {
          highlightGestureCard(null);
          setGestHUD('POINT AT WORLD-LOCKED PANEL', 0, false);
        }
        return;
      }

      SpatialOS.clearHandAim();
      return;
    }

    /* =======================================================================
       ROUTE B: AR PANEL CLOSED -> 3D OBJECT GESTURES + 1.35s PALM-HOLD SUMMON
       ======================================================================= */
    this.panelDragging = false; this.panelResizing = false;
    SpatialOS.clearHandAim();

    if (det === 'PALM') {
      this.cand = 'PALM'; this.engaged = 'IDLE'; this.startObj = null;
      STATE.poseSoftLocked = false;
      const charging = this.stepPalmSummon(palmX, palmY, now, false);
      if (!charging) {
        highlightGestureCard('PALM');
        setGestHUD('PALM: RELEASED', 0, false);
      }
      return;
    }
    this.decayPalmHold(now);

    const sel = getSelectedObj();
    if (!sel) return;

    if (det === 'NONE' || det === 'POINT') {
      this.cand = 'NONE';
      if (this.engaged !== 'IDLE') { this.engaged = 'IDLE'; this.startObj = null; STATE.poseSoftLocked = false; }
      highlightGestureCard(null);
      setGestHUD(STATE.mode === 'sim' ? '3D HAND READY — PINCH ROTATE / 2-HAND SCALE' : 'HAND READY — HOLD GESTURE', 0, false);
      return;
    }

    if (det !== this.engaged) {
      if (det !== this.cand) { this.cand = det; this.candSince = now; }
      const el = now - this.candSince;
      if (el < this.HOLD_MS) {
        setGestHUD(`HOLDING ${det.replace(/_/g, ' ')}…`, Math.round((el / this.HOLD_MS) * 100), true);
        return;
      }
      this.engaged = det;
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
        setGestHUD(`3D ROTATE (${Math.round(sel.rx)}°, ${Math.round(sel.ry)}°)`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`3D 2-HAND ZOOM: ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.4).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`3D PEACE ZOOM: ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.px = clamp(Math.round(s0.px + dx * 220), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('FIST');
        setGestHUD(`3D MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      }
    } else {
      if (this.engaged === 'PINCH') {
        sel.px = clamp(Math.round(s0.px + dx * 240), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('PINCH');
        setGestHUD(`PINCH MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.ry = wrapDeg(s0.ry + dx * 360);
        sel.py = clamp(Math.round(s0.py - dy * 180), 0, 160);
        highlightGestureCard('FIST');
        setGestHUD(`FIST ROT ${sel.ry}° / H ${sel.py} mm`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.3).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`PEACE SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`2-HAND SCALE ${sel.sc.toFixed(2)}x`, 0, false);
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
    handEngine.reset();
    updateHandAIUI();
  } else if (STATE.mode === 'sim') {
    stopCameraStream();
  }
}

/* =========================================================================
   3. 2D OVERLAY DRAWING (MARKERS, 21-JOINT SKELETON & 1.35s SUMMON RING)
   ========================================================================= */
function drawSummonChargeRing(mapNorm) {
  const ring = handEngine.summonRing;
  if (!ring || !ring.active || ring.prog <= 0.01) return;
  const mir = STATE.facing === 'user';
  const rawX = mir ? (1 - ring.nx) : ring.nx;
  const [cx, cy] = mapNorm(rawX, ring.ny);

  ovCtx.save();
  ovCtx.beginPath();
  ovCtx.arc(cx, cy, 34, 0, Math.PI * 2);
  ovCtx.fillStyle = 'rgba(6, 10, 20, 0.55)';
  ovCtx.fill();
  ovCtx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ovCtx.lineWidth = 4;
  ovCtx.stroke();

  ovCtx.beginPath();
  ovCtx.arc(cx, cy, 34, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * ring.prog);
  ovCtx.strokeStyle = ring.hiding ? '#fb7185' : '#34d399';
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
      drawSummonChargeRing(mn);
    }
  } else if (STATE.mode === 'sim' && STATE.gesturesOn && STATE.lastHandLandmarks.length) {
    const mn = (nx, ny) => [(mir ? 1 - nx : nx) * cw, ny * ch];
    drawSkeletons(mn, 0.65);
    drawSummonChargeRing(mn);
  }
}

function drawSkeletons(mapNorm, alpha) {
  const col = (handEngine.engaged !== 'IDLE' || handEngine.panelDragging || handEngine.panelResizing) ? '#34d399' : '#22d3ee';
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
      ovCtx.beginPath(); ovCtx.arc(px, py, (i === 8 && STATE.arScreenOn) ? 7 : (i === 4 || i === 8) ? 5.5 : 4, 0, Math.PI * 2);
      ovCtx.fillStyle = (i === 8 && STATE.arScreenOn) ? '#34d399' : (i === 4 || i === 8) ? '#ffffff' : col;
      ovCtx.fill();
      ovCtx.strokeStyle = '#060a14'; ovCtx.lineWidth = 1.5; ovCtx.stroke();
    });
    ovCtx.globalAlpha = 1;
  });
}
