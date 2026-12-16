import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import {
  $, clamp, wrapDeg, uidGen, toast, escapeHtml,
  MAX_OBJECTS, MAX_SPATIAL_PINS, STATE, isHost, canUseVR, isARTrackingMode,
  getSelectedObj, getWorkspaceBounds, hooks
} from './state.js';
import { masterBoardCanvas } from './charuco.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { buildCADMesh, buildScultaMesh, exportObjectToSTL, exportScultaCAD } from './cad_builder.js';
import { isTeachingModelId, buildTeachingModel } from './teaching_models.js';


export const glCanvas = $('gl-canvas');
export const ovCanvas = $('overlay-canvas');
export const ovCtx = ovCanvas.getContext('2d');
export const stereoVidCanvas = $('stereo-video-canvas');
export const stereoVidCtx = stereoVidCanvas.getContext('2d');
export const camVideo = $('cam-video') || $('ar-video');

function setBtnLbl(el, text) {
  if (!el) return;
  const lbl = el.querySelector('.lbl');
  if (lbl) lbl.textContent = text;
  else el.textContent = text;
}

if (camVideo) {
  camVideo.setAttribute('playsinline', '');
  camVideo.setAttribute('webkit-playsinline', '');
  camVideo.muted = true;
}

export function isIOSDevice() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

const MAX_PIXEL_RATIO = 1.5;

export const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

export const scene = new THREE.Scene();
export const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 25);
camera.position.set(0, 0.32, 0.44);
scene.add(camera);

// Procedural Studio PBR Environment Reflections (zero external HDRI downloads)
try {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 0.72;
  pmrem.dispose();
} catch (_) {}

DepthOcclusion.init(scene);

export const stereoCam = new THREE.StereoCamera();
stereoCam.eyeSep = STATE.ipdMm * 0.001;

export const controls = new OrbitControls(camera, glCanvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0, 0.04, 0);

scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x0f172a, 0.92));
const rimLight = new THREE.DirectionalLight(0x22d3ee, 0.48);
rimLight.position.set(-1.4, 1.1, -1.4);
scene.add(rimLight);

export const anchorGroup = new THREE.Group();
scene.add(anchorGroup);

const shadowKeyLight = new THREE.DirectionalLight(0xffffff, 1.32);
shadowKeyLight.position.set(0.28, 0.68, 0.32);
shadowKeyLight.castShadow = true;
shadowKeyLight.shadow.mapSize.width = 1024;
shadowKeyLight.shadow.mapSize.height = 1024;
shadowKeyLight.shadow.camera.near = 0.08;
shadowKeyLight.shadow.camera.far = 1.85;
shadowKeyLight.shadow.bias = -0.00045;
shadowKeyLight.shadow.normalBias = 0.004;
shadowKeyLight.shadow.radius = 3.2;
const shadowTarget = new THREE.Object3D();
shadowTarget.position.set(0, 0, 0);
anchorGroup.add(shadowTarget);
shadowKeyLight.target = shadowTarget;
anchorGroup.add(shadowKeyLight);

const arShadowMat = new THREE.ShadowMaterial({ opacity: 0.36, depthWrite: false });
const arShadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), arShadowMat);
arShadowCatcher.rotation.x = -Math.PI / 2;
arShadowCatcher.position.y = 0.0004;
arShadowCatcher.receiveShadow = true;
arShadowCatcher.renderOrder = -2;
arShadowCatcher.visible = false;
anchorGroup.add(arShadowCatcher);

export const simBoardGroup = new THREE.Group();
anchorGroup.add(simBoardGroup);
export const alignmentGroup = new THREE.Group();
anchorGroup.add(alignmentGroup);
export const anchorDotsGroup = new THREE.Group();
anchorGroup.add(anchorDotsGroup);

// 4m × 4m Room Coordinate Grid (anchored to ChArUco Y=0 plane)
export const roomGridGroup = new THREE.Group();
roomGridGroup.visible = false;
anchorGroup.add(roomGridGroup);

(function buildRoomCoordinateGrid() {
  const noRay = () => {};
  const grid = new THREE.GridHelper(4.0, 20, 0x38bdf8, 0x1e3a5f);
  grid.position.y = 0.0008;
  grid.material.transparent = true;
  grid.material.opacity = 0.42;
  grid.raycast = noRay;
  roomGridGroup.add(grid);

  const ringMat1 = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false });
  const ring1m = new THREE.Mesh(new THREE.RingGeometry(0.992, 1.006, 64).rotateX(-Math.PI / 2), ringMat1);
  ring1m.position.y = 0.001;
  ring1m.raycast = noRay;
  roomGridGroup.add(ring1m);

  const ringMat2 = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false });
  const ring2m = new THREE.Mesh(new THREE.RingGeometry(1.992, 2.008, 72).rotateX(-Math.PI / 2), ringMat2);
  ring2m.position.y = 0.001;
  ring2m.raycast = noRay;
  roomGridGroup.add(ring2m);
})();

// 3D Spatial Pins Group (named luminous landmarks)
export const spatialPinsGroup = new THREE.Group();
anchorGroup.add(spatialPinsGroup);

export const selectionRing = new THREE.Mesh(
  new THREE.RingGeometry(0.036, 0.042, 40),
  new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
);
selectionRing.rotation.x = -Math.PI / 2;
selectionRing.position.y = 0.0012;
anchorGroup.add(selectionRing);

const editHintPill = document.createElement('div');
editHintPill.id = 'sim-edit-hint';
editHintPill.style.cssText = [
  'display:none', 'pointer-events:none', 'padding:5px 13px', 'border-radius:999px',
  'font-size:11px', 'font-weight:600', 'color:#e0f2fe',
  'background:rgba(22,24,30,0.78)', 'border:1px solid rgba(255,255,255,0.16)',
  'box-shadow:0 10px 26px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.20)',
  'backdrop-filter:blur(20px) saturate(160%)', 'text-align:center'
].join(';');
$('top-hud')?.appendChild(editHintPill);

export const handOcclGroup = new THREE.Group();
handOcclGroup.visible = false;
camera.add(handOcclGroup);
export const handJointMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, colorWrite: false, depthWrite: true });
const handJointGeo = new THREE.SphereGeometry(0.011, 10, 10);
export const handJointMeshes = Array.from({ length: 21 }, () => {
  const m = new THREE.Mesh(handJointGeo, handJointMat);
  m.renderOrder = -10;
  m.visible = false;
  handOcclGroup.add(m);
  return m;
});

/* =========================================================================
   3D SPATIAL PINS & WORKSPACE SCOPE (BOARD vs. ROOM 4m)
   ========================================================================= */
const pinRuntimes = new Map();
let pinListEl = null;

function makePinLabelSprite(name, px, pz, colorHex = '#38bdf8') {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 72;
  const c = cv.getContext('2d');
  c.clearRect(0, 0, 256, 72);

  c.fillStyle = 'rgba(18, 22, 30, 0.88)';
  c.beginPath();
  c.roundRect(6, 6, 244, 60, 22);
  c.fill();
  c.strokeStyle = colorHex;
  c.lineWidth = 3;
  c.stroke();

  c.fillStyle = '#f8fafc';
  c.font = '700 21px Inter, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(String(name || 'Pin').slice(0, 16), 128, 28);

  const coordTxt = `${Math.round(px / 10)}cm, ${Math.round(pz / 10)}cm`;
  c.fillStyle = '#94a3b8';
  c.font = '600 13px "JetBrains Mono", monospace';
  c.fillText(coordTxt, 128, 50);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(0.076, 0.021, 1);
  sp.position.y = 0.058;
  sp.raycast = () => {};
  return sp;
}

export function reconcileSpatialPins() {
  const ids = new Set((STATE.spatialPins || []).map((p) => p.id));
  for (const [id, grp] of pinRuntimes.entries()) {
    if (!ids.has(id)) {
      spatialPinsGroup.remove(grp);
      dispose3D(grp);
      pinRuntimes.delete(id);
    }
  }
  for (const p of (STATE.spatialPins || [])) {
    const sig = `${p.name}|${p.color}|${Math.round(p.px / 10)}|${Math.round(p.pz / 10)}`;
    let grp = pinRuntimes.get(p.id);
    if (!grp || grp.userData.sig !== sig) {
      if (grp) {
        spatialPinsGroup.remove(grp);
        dispose3D(grp);
      }
      grp = new THREE.Group();
      grp.userData.sig = sig;
      const col = new THREE.Color(p.color || '#38bdf8');
      const noRay = () => {};

      const stem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0014, 0.0014, 0.038, 8),
        new THREE.MeshBasicMaterial({ color: col })
      );
      stem.position.y = 0.019;
      stem.raycast = noRay;

      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.0058, 14, 12),
        new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.55, roughness: 0.22 })
      );
      head.position.y = 0.04;
      head.raycast = noRay;

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.006, 0.010, 24).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
      );
      ring.position.y = 0.0014;
      ring.raycast = noRay;

      grp.add(stem, head, ring, makePinLabelSprite(p.name, p.px || 0, p.pz || 0, p.color || '#38bdf8'));
      spatialPinsGroup.add(grp);
      pinRuntimes.set(p.id, grp);
    }
    grp.position.set((p.px || 0) * 0.001, (p.py || 0) * 0.001, (p.pz || 0) * 0.001);
  }
  renderPinListUI();
}

export function findSpatialPin(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !STATE.spatialPins.length) return null;
  return STATE.spatialPins.find((p) => (p.name || '').toLowerCase() === q)
    || STATE.spatialPins.find((p) => (p.name || '').toLowerCase().includes(q) || q.includes((p.name || '').toLowerCase()))
    || null;
}

export function addSpatialPin({ name = '', px = 0, py = 0, pz = 0, color = '#38bdf8' } = {}, silent = false) {
  if (!isHost() && !silent) return null;
  if (STATE.spatialPins.length >= MAX_SPATIAL_PINS) {
    toast(`Max ${MAX_SPATIAL_PINS} spatial pins reached`, 'warn');
    return null;
  }
  const b = getWorkspaceBounds();
  const pin = {
    id: uidGen('pin'),
    name: (String(name || '').trim() || `Pin ${STATE.spatialPins.length + 1}`).slice(0, 18),
    px: clamp(Math.round(px), b.minX, b.maxX),
    py: clamp(Math.round(py), b.minY, b.maxY),
    pz: clamp(Math.round(pz), b.minZ, b.maxZ),
    color
  };
  STATE.spatialPins.push(pin);
  reconcileSpatialPins();
  if (!silent) {
    hooks.syncRoomState();
    toast(`Dropped 3D Pin: ${pin.name}`, 'ok');
  }
  return pin;
}

export function deleteSpatialPin(id) {
  if (!isHost()) return;
  const idx = STATE.spatialPins.findIndex((p) => p.id === id);
  if (idx === -1) return;
  STATE.spatialPins.splice(idx, 1);
  reconcileSpatialPins();
  hooks.syncRoomState();
}

export function clearSpatialPins(silent = false) {
  if (!isHost() && !silent) return;
  STATE.spatialPins = [];
  reconcileSpatialPins();
  if (!silent) {
    hooks.syncRoomState();
    toast('Cleared all spatial pins', 'info');
  }
}

export function updateRoomScopeUI() {
  const isRoom = STATE.workspaceScope === 'room';
  $('btn-scope-board')?.classList.toggle('active', !isRoom);
  $('btn-scope-room')?.classList.toggle('active', isRoom);
  const bGrid = $('btn-room-grid');
  if (bGrid) {
    bGrid.textContent = STATE.roomGridOn ? 'Room Grid: ON' : 'Room Grid: OFF';
    bGrid.classList.toggle('active', STATE.roomGridOn);
  }
  const bPin = $('btn-pin-drop');
  if (bPin) {
    bPin.textContent = STATE.pinDropMode ? 'Tap Floor/Board…' : '+ Drop Pin';
    bPin.classList.toggle('active', STATE.pinDropMode);
    bPin.classList.toggle('primary', STATE.pinDropMode);
  }
  if ($('badge-workspace-scope')) {
    $('badge-workspace-scope').textContent = isRoom ? 'Room (4m)' : 'Board';
    $('badge-workspace-scope').className = isRoom ? 'badge cyan' : 'badge';
  }
}

export function setWorkspaceScope(scope, silent = false) {
  const next = scope === 'room' ? 'room' : 'board';
  STATE.workspaceScope = next;
  if (next === 'room' && !STATE.roomGridOn) {
    STATE.roomGridOn = true;
  }
  syncSlidersFromSelected();
  updateVisibilityGate();
  updateRoomScopeUI();
  if (!silent) {
    hooks.syncRoomState();
    toast(next === 'room' ? 'Room Scale Unlocked (±3m X/Z, 2m Y)' : 'Board Workbench Bounds Active', 'ok');
  }
}

export function setRoomGridVisible(on, silent = false) {
  STATE.roomGridOn = Boolean(on);
  updateVisibilityGate();
  updateRoomScopeUI();
  if (!silent) hooks.syncRoomState();
}

export function setPinDropMode(on) {
  if (!isHost()) return;
  STATE.pinDropMode = Boolean(on);
  updateRoomScopeUI();
  if (STATE.pinDropMode) toast('Tap anywhere on the board or floor grid to drop a 3D Pin', 'info');
}

function renderPinListUI() {
  if (!pinListEl) pinListEl = $('pin-list');
  if (!pinListEl) return;
  if ($('pin-count')) $('pin-count').textContent = `${STATE.spatialPins.length} / ${MAX_SPATIAL_PINS}`;
  if (!STATE.spatialPins.length) {
    pinListEl.innerHTML = '<div class="muted">No 3D spatial pins yet.</div>';
    return;
  }
  pinListEl.innerHTML = STATE.spatialPins.map((p) => `
    <div class="obj-item">
      <span class="obj-name">
        <span class="dot" style="color:${p.color};box-shadow:0 0 8px ${p.color};"></span>
        <b>${escapeHtml(p.name)}</b>
        <span class="mono muted" style="font-size:10px;">(${Math.round(p.px / 10)}, ${Math.round(p.pz / 10)} cm)</span>
      </span>
      <button class="btn sm danger host-only" data-del-pin="${p.id}" style="padding:3px 7px;font-size:10px;">✕</button>
    </div>
  `).join('');
  pinListEl.querySelectorAll('[data-del-pin]').forEach((b) => {
    b.addEventListener('click', () => deleteSpatialPin(b.dataset.delPin));
  });
}

/* =========================================================================
   20-STEP CROSS-DEVICE UNDO & RESET ALL SCENE CONTROLS
   ========================================================================= */
const MAX_UNDO_STEPS = 20;
const undoStack = [];
let arTouchMode = 'spin';
let arTouchBar = null;
let btnArSpin = null;
let btnArMove = null;
let btnArUndo = null;
let btnObjUndo = null;
let btnExportStep = null;

function cloneObjectsForUndo() {
  return STATE.objects.map((o) => ({
    ...o,
    spec: o.spec ? { ...o.spec } : null
  }));
}

export function pushUndoSnapshot() {
  if (!isHost()) return;
  undoStack.push({
    objects: cloneObjectsForUndo(),
    selectedId: STATE.selectedId
  });
  if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
  updateUndoButtonsUI();
}

export function undoSceneAction() {
  if (!isHost()) return;
  if (!undoStack.length) {
    toast('Nothing to undo', 'info');
    return;
  }
  const snap = undoStack.pop();
  STATE.objects = snap.objects;
  STATE.selectedId = snap.selectedId || STATE.objects[0]?.id || null;
  reconcileSceneObjects();
  renderObjList();
  syncSlidersFromSelected();
  hooks.syncRoomState();
  updateUndoButtonsUI();
  toast('Undid last scene change', 'ok');
}

export function resetAllSceneObjects() {
  if (!isHost() || !STATE.objects.length) return;
  pushUndoSnapshot();
  STATE.objects.forEach((o, idx) => {
    const ang = idx * 2.4;
    const rad = idx === 0 ? 0 : Math.min(84, 34 + idx * 8);
    o.px = Math.round(Math.cos(ang) * rad);
    o.py = 0;
    o.pz = Math.round(Math.sin(ang) * rad * 0.65);
    o.rx = 0;
    o.ry = 0;
    o.rz = 0;
    o.sc = 1.0;
    o.ex = 0;
    o.vis = true;
  });
  reconcileSceneObjects();
  renderObjList();
  syncSlidersFromSelected();
  hooks.syncRoomState();
  toast('All objects tidied & reset (Undoable)', 'ok');
}

function updateUndoButtonsUI() {
  const hasUndo = undoStack.length > 0;
  [btnArUndo, btnObjUndo].forEach((b) => {
    if (!b) return;
    b.disabled = !hasUndo;
    b.style.opacity = hasUndo ? '1' : '0.45';
  });
}

function upgradeTeachingPresetButtons() {
  const btns = document.querySelectorAll('.preset-add');
  if (!btns.length) return;
  const specs = [
    { preset: 'motor',    label: '+ 2-Stroke Engine' },
    { preset: 'heart',    label: '+ Beating Heart' },
    { preset: 'building', label: '+ Smart Tower' },
    { preset: 'gyro',     label: '+ Gyro-Core' }
  ];
  btns.forEach((btn, i) => {
    const item = specs[i];
    if (!item) return;
    btn.dataset.preset = item.preset;
    btn.textContent = item.label;
    if (i < 3) btn.classList.add('cyan');
  });
}

function mountRoomPinsCard() {
  const pane = $('pane-objects');
  if (!pane || $('card-room-pins')) return;
  const card = document.createElement('div');
  card.id = 'card-room-pins';
  card.className = 'card host-only';
  card.innerHTML = `
    <div class="card-t">
      <span>Room Workspace &amp; 3D Pins</span>
      <span id="badge-workspace-scope" class="badge">Board</span>
    </div>
    <div class="row">
      <button id="btn-scope-board" class="btn sm active" type="button">Board</button>
      <button id="btn-scope-room" class="btn sm" type="button">Room (4m)</button>
      <button id="btn-room-grid" class="btn sm" style="flex:1;" type="button">Room Grid: OFF</button>
    </div>
    <div class="row">
      <input id="inp-pin-name" class="inp" style="flex:1;min-width:105px;" placeholder="Pin name (e.g. Desk, Shelf)..." />
      <button id="btn-pin-drop" class="btn sm" type="button">+ Drop Pin</button>
      <button id="btn-pin-here" class="btn sm emerald" type="button">+ At Obj</button>
      <button id="btn-pin-clear" class="btn sm danger" type="button">Clear</button>
    </div>
    <div class="row" style="justify-content:space-between;font-size:10.5px;color:var(--muted);">
      <span>Named 3D Landmarks</span>
      <span id="pin-count" class="mono">0 / ${MAX_SPATIAL_PINS}</span>
    </div>
    <div id="pin-list" class="obj-list" style="max-height:112px;"></div>
  `;
  pane.appendChild(card);

  $('btn-scope-board')?.addEventListener('click', () => setWorkspaceScope('board'));
  $('btn-scope-room')?.addEventListener('click', () => setWorkspaceScope('room'));
  $('btn-room-grid')?.addEventListener('click', () => setRoomGridVisible(!STATE.roomGridOn));
  $('btn-pin-drop')?.addEventListener('click', () => setPinDropMode(!STATE.pinDropMode));
  $('btn-pin-here')?.addEventListener('click', () => {
    const sel = getSelectedObj();
    const name = ($('inp-pin-name')?.value || '').trim();
    if ($('inp-pin-name')) $('inp-pin-name').value = '';
    addSpatialPin({ name, px: sel?.px || 0, py: 0, pz: sel?.pz || 0, color: '#34d399' });
  });
  $('btn-pin-clear')?.addEventListener('click', () => clearSpatialPins());

  updateRoomScopeUI();
  renderPinListUI();
}

function mountUpgrade4TouchUI() {
  upgradeTeachingPresetButtons();

  const resetSelBtn = $('btn-obj-reset');
  if (resetSelBtn && resetSelBtn.parentElement && !$('btn-obj-undo')) {
    const grp = document.createElement('div');
    grp.className = 'row';
    grp.style.gap = '5px';

    btnObjUndo = document.createElement('button');
    btnObjUndo.id = 'btn-obj-undo';
    btnObjUndo.type = 'button';
    btnObjUndo.className = 'btn sm';
    btnObjUndo.textContent = 'Undo';
    btnObjUndo.addEventListener('click', undoSceneAction);

    const btnResetAll = document.createElement('button');
    btnResetAll.id = 'btn-obj-reset-all';
    btnResetAll.type = 'button';
    btnResetAll.className = 'btn sm';
    btnResetAll.textContent = 'Reset All';
    btnResetAll.addEventListener('click', resetAllSceneObjects);

    resetSelBtn.parentElement.replaceChild(grp, resetSelBtn);
    grp.appendChild(btnObjUndo);
    grp.appendChild(resetSelBtn);
    grp.appendChild(btnResetAll);

    const btnExportSTL = document.createElement('button');
    btnExportSTL.id = 'btn-obj-stl';
    btnExportSTL.type = 'button';
    btnExportSTL.className = 'btn sm emerald';
    btnExportSTL.textContent = 'Export STL';
    btnExportSTL.addEventListener('click', exportSelectedObjectSTL);
    grp.appendChild(btnExportSTL);

    btnExportStep = document.createElement('button');
    btnExportStep.id = 'btn-obj-step';
    btnExportStep.type = 'button';
    btnExportStep.className = 'btn sm indigo';
    btnExportStep.textContent = 'Export STEP';
    btnExportStep.style.display = 'none';
    btnExportStep.addEventListener('click', () => exportSelectedObjectCAD('step'));
    grp.appendChild(btnExportStep);

    resetSelBtn.addEventListener('click', () => pushUndoSnapshot(), { capture: true });
  }

  $('sel-controls')?.addEventListener('pointerdown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.closest('.swatch') || e.target.closest('button'))) {
      pushUndoSnapshot();
    }
  }, { capture: true });

  const bottomDrawer = $('bottom-drawer');
  if (bottomDrawer && !$('ar-touch-bar')) {
    bottomDrawer.style.flexDirection = 'column';
    bottomDrawer.style.alignItems = 'center';
    bottomDrawer.style.gap = '6px';

    arTouchBar = document.createElement('div');
    arTouchBar.id = 'ar-touch-bar';
    arTouchBar.className = 'host-only';
    arTouchBar.style.cssText = [
      'display:none', 'pointer-events:auto', 'align-items:center', 'gap:6px',
      'padding:5px 9px', 'border-radius:999px',
      'background:rgba(22,24,30,0.78)', 'border:1px solid rgba(255,255,255,0.16)',
      'backdrop-filter:blur(24px) saturate(165%)',
      'box-shadow:0 16px 36px rgba(0,0,0,0.52), inset 0 1px 0 rgba(255,255,255,0.22)'
    ].join(';');

    arTouchBar.innerHTML = `
      <span class="mono" style="font-size:10px;font-weight:700;color:rgba(226,232,240,0.62);padding:0 4px;">TOUCH</span>
      <button id="btn-ar-touch-spin" class="btn sm active" type="button" style="border-radius:999px;padding:4px 10px;">Spin</button>
      <button id="btn-ar-touch-move" class="btn sm" type="button" style="border-radius:999px;padding:4px 10px;">Move</button>
      <span style="width:1px;height:14px;background:rgba(255,255,255,0.16);"></span>
      <button id="btn-ar-touch-undo" class="btn sm" type="button" style="border-radius:999px;padding:4px 10px;">Undo</button>
      <span style="font-size:10px;color:#bae6fd;padding:0 4px;white-space:nowrap;">Tap Obj • Pinch Scale</span>
    `;

    bottomDrawer.insertBefore(arTouchBar, bottomDrawer.firstChild);

    btnArSpin = $('btn-ar-touch-spin');
    btnArMove = $('btn-ar-touch-move');
    btnArUndo = $('btn-ar-touch-undo');

    const setMode = (m) => {
      arTouchMode = m;
      btnArSpin?.classList.toggle('active', m === 'spin');
      btnArMove?.classList.toggle('active', m === 'move');
    };
    btnArSpin?.addEventListener('click', () => setMode('spin'));
    btnArMove?.addEventListener('click', () => setMode('move'));
    btnArUndo?.addEventListener('click', undoSceneAction);
  }

  mountRoomPinsCard();
  updateUndoButtonsUI();
}
mountUpgrade4TouchUI();

export async function exportSelectedObjectSTL() {
  const sel = getSelectedObj();
  if (!sel) { toast('Select a 3D object first', 'warn'); return false; }
  const rt = objectRuntimes.get(sel.id);
  return await exportObjectToSTL(rt?.pivot, sel.name);
}

export async function exportSelectedObjectCAD(format = 'step') {
  const sel = getSelectedObj();
  if (!sel) { toast('Select a 3D object first', 'warn'); return false; }
  if (sel.kind === 'sculta' && sel.spec?.script) {
    return await exportScultaCAD(sel.spec.script, format, sel.name);
  }
  if (format === 'stl') return await exportSelectedObjectSTL();
  toast('STEP / 3MF export is available for Sculta B-rep CAD parts (exporting STL instead)', 'info');
  return await exportSelectedObjectSTL();
}

const TEX_PROPS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'bumpMap'];

export function dispose3D(grp) {
  if (!grp) return;
  grp.traverse((ch) => {
    if (ch.geometry) ch.geometry.dispose();
    if (ch.material) {
      const mats = Array.isArray(ch.material) ? ch.material : [ch.material];
      for (const m of mats) {
        if (!m) continue;
        for (const prop of TEX_PROPS) {
          if (m[prop] && typeof m[prop].dispose === 'function') m[prop].dispose();
        }
        m.dispose();
      }
    }
  });
}

function enableShadowsOnGroup(root) {
  if (!root) return;
  root.traverse((ch) => {
    if (ch.isMesh) {
      ch.castShadow = true;
      ch.receiveShadow = true;
    }
  });
}

export function rebuildBoardVisuals() {
  while (simBoardGroup.children.length) dispose3D(simBoardGroup.children.pop());
  while (alignmentGroup.children.length) dispose3D(alignmentGroup.children.pop());
  const { widthM: W, heightM: H } = STATE.boardConfig;
  const hw = W * 0.5, hh = H * 0.5;

  const shadowSpan = clamp(Math.max(W, H) * 0.85, 0.30, 0.75);
  shadowKeyLight.shadow.camera.left = -shadowSpan;
  shadowKeyLight.shadow.camera.right = shadowSpan;
  shadowKeyLight.shadow.camera.top = shadowSpan;
  shadowKeyLight.shadow.camera.bottom = -shadowSpan;
  shadowKeyLight.shadow.camera.updateProjectionMatrix();

  const catcherScale = clamp(Math.max(W, H) * 2.5, 0.9, 2.2);
  arShadowCatcher.scale.set(catcherScale, catcherScale, 1);

  alignmentGroup.add(new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-hw, 0.0006, -hh), new THREE.Vector3(hw, 0.0006, -hh),
      new THREE.Vector3(hw, 0.0006, hh), new THREE.Vector3(-hw, 0.0006, hh), new THREE.Vector3(-hw, 0.0006, -hh)
    ]),
    new THREE.LineBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.88 })
  ));
  const ax = new THREE.AxesHelper(clamp(W * 0.22, 0.05, 0.12));
  ax.position.y = 0.001;
  alignmentGroup.add(ax);

  const tex = new THREE.CanvasTexture(masterBoardCanvas);
  tex.anisotropy = 8; tex.colorSpace = THREE.SRGBColorSpace;
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82, metalness: 0.02 }));
  plane.rotation.x = -Math.PI / 2;
  plane.receiveShadow = true;
  simBoardGroup.add(plane);

  const back = new THREE.Mesh(new THREE.BoxGeometry(W + 0.008, 0.005, H + 0.008), new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.2 }));
  back.position.y = -0.003;
  back.receiveShadow = true;
  simBoardGroup.add(back);

  const grid = new THREE.GridHelper(Math.max(1.2, Math.max(W, H) * 2.5), 24, 0x1e3a5f, 0x0f172a);
  grid.position.y = -0.006; simBoardGroup.add(grid);
  updateVisibilityGate();
}

/* =========================================================================
   3D OBJECTS (TEACHING MODELS, PRESETS, TEXT-TO-3D, SCULTA B-REP, CSG, MESH)
   ========================================================================= */
const COLOR_WORDS = {
  red: '#ef4444', blue: '#3b82f6', green: '#10b981', yellow: '#eab308', orange: '#f97316',
  purple: '#a855f7', pink: '#ec4899', cyan: '#22d3ee', gold: '#fbbf24', silver: '#cbd5e1',
  white: '#f8fafc', black: '#1e293b', gray: '#64748b', brown: '#92400e', indigo: '#6366f1'
};
const SHAPE_WORDS = {
  sphere: 'sphere', ball: 'sphere', orb: 'sphere', cube: 'cube', box: 'cube',
  cylinder: 'cylinder', cone: 'cone', torus: 'torus', ring: 'torus', pyramid: 'pyramid',
  crystal: 'icosahedron', table: 'table', chair: 'chair', house: 'house',
  tree: 'tree', rocket: 'rocket', snowman: 'snowman'
};

export function parseText3D(raw) {
  const words = (raw || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/);
  let shape = null, color = '#22d3ee', mat = 'matte', sc = 1.0, wf = false;
  for (const w of words) {
    if (!shape && SHAPE_WORDS[w]) shape = SHAPE_WORDS[w];
    if (COLOR_WORDS[w]) color = COLOR_WORDS[w];
    if (['metal', 'metallic', 'chrome', 'gold'].includes(w)) mat = 'metal';
    else if (['glass', 'clear', 'ice'].includes(w)) mat = 'glass';
    else if (['glow', 'neon'].includes(w)) mat = 'glow';
    if (w === 'wireframe') wf = true;
    if (['small', 'tiny', 'mini'].includes(w)) sc = 0.65;
    if (['big', 'large', 'huge'].includes(w)) sc = 1.45;
  }
  return shape ? { shape, color, mat, sc, wf, label: raw.trim().slice(0, 24) } : null;
}

function buildPresetOrTextMesh(o) {
  if (o.kind === 'preset' && isTeachingModelId(o.modelId)) {
    const built = buildTeachingModel(o.modelId, { color: o.color, wf: o.wf });
    enableShadowsOnGroup(built.root);
    return built;
  }

  const acc = new THREE.Color(o.color || '#22d3ee'), wf = Boolean(o.wf);
  const metal = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.18, metalness: 0.92, envMapIntensity: 1.35, wireframe: wf });
  const dark  = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.36, metalness: 0.72, envMapIntensity: 1.1, wireframe: wf });
  const am    = new THREE.MeshStandardMaterial({ color: acc, emissive: acc, emissiveIntensity: 0.24, roughness: 0.20, metalness: 0.58, envMapIntensity: 1.25, wireframe: wf });
  const glow  = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: acc, emissiveIntensity: 0.85, roughness: 0.12, wireframe: wf });
  const glass = new THREE.MeshStandardMaterial({ color: acc, transparent: true, opacity: 0.36, roughness: 0.05, metalness: 0.15, envMapIntensity: 1.5, wireframe: wf });
  const root = new THREE.Group(), anim = [], exp = [];
  const add = (geo, mat, x, y, z, ev = [0, 0.02, 0]) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.rest = m.position.clone(); m.userData.exp = new THREE.Vector3(...ev);
    exp.push(m); root.add(m); return m;
  };

  if (o.kind === 'text3d') {
    const sp = o.spec || { shape: 'cube', mat: 'matte' };
    const mainM = sp.mat === 'glass' ? glass : sp.mat === 'glow' ? glow : sp.mat === 'metal'
      ? new THREE.MeshStandardMaterial({ color: acc, roughness: 0.16, metalness: 0.94, envMapIntensity: 1.4, wireframe: wf })
      : new THREE.MeshStandardMaterial({ color: acc, roughness: 0.42, metalness: 0.20, envMapIntensity: 1.0, wireframe: wf });
    const s = sp.shape;
    if (s === 'sphere') add(new THREE.SphereGeometry(0.032, 24, 18), mainM, 0, 0.032, 0);
    else if (s === 'cube') add(new THREE.BoxGeometry(0.052, 0.052, 0.052), mainM, 0, 0.026, 0);
    else if (s === 'cylinder') add(new THREE.CylinderGeometry(0.024, 0.024, 0.064, 24), mainM, 0, 0.032, 0);
    else if (s === 'cone') add(new THREE.ConeGeometry(0.03, 0.066, 24), mainM, 0, 0.033, 0);
    else if (s === 'pyramid') add(new THREE.ConeGeometry(0.036, 0.058, 4), mainM, 0, 0.029, 0);
    else if (s === 'torus') { const t = add(new THREE.TorusGeometry(0.026, 0.009, 14, 36), mainM, 0, 0.034, 0); anim.push({ m: t, sx: 0.8, sy: 1.1, sz: 0 }); }
    else if (s === 'icosahedron') { const ic = add(new THREE.IcosahedronGeometry(0.032, 0), mainM, 0, 0.034, 0); anim.push({ m: ic, sx: 0.5, sy: 1.0, sz: 0 }); }
    else if (s === 'table') {
      add(new THREE.BoxGeometry(0.088, 0.007, 0.058), mainM, 0, 0.044, 0, [0, 0.035, 0]);
      [[-0.036, -0.022], [0.036, -0.022], [-0.036, 0.022], [0.036, 0.022]].forEach(([lx, lz]) => add(new THREE.BoxGeometry(0.006, 0.042, 0.006), dark, lx, 0.021, lz, [lx * 0.5, -0.005, lz * 0.5]));
    } else if (s === 'chair') {
      add(new THREE.BoxGeometry(0.044, 0.006, 0.044), mainM, 0, 0.03, 0);
      add(new THREE.BoxGeometry(0.044, 0.042, 0.006), mainM, 0, 0.054, -0.019, [0, 0.04, -0.02]);
      [[-0.018, -0.018], [0.018, -0.018], [-0.018, 0.018], [0.018, 0.018]].forEach(([lx, lz]) => add(new THREE.BoxGeometry(0.005, 0.028, 0.005), dark, lx, 0.014, lz));
    } else if (s === 'house') {
      add(new THREE.BoxGeometry(0.064, 0.042, 0.054), mainM, 0, 0.021, 0, [0, 0, 0]);
      const rf = add(new THREE.ConeGeometry(0.052, 0.034, 4), dark, 0, 0.059, 0, [0, 0.045, 0]); rf.rotation.y = Math.PI / 4;
    } else if (s === 'tree') {
      add(new THREE.CylinderGeometry(0.007, 0.01, 0.028, 12), dark, 0, 0.014, 0, [0, -0.008, 0]);
      add(new THREE.ConeGeometry(0.032, 0.036, 16), mainM, 0, 0.042, 0, [0, 0.015, 0]);
      add(new THREE.ConeGeometry(0.024, 0.032, 16), mainM, 0, 0.064, 0, [0, 0.038, 0]);
    } else if (s === 'rocket') {
      add(new THREE.CylinderGeometry(0.015, 0.017, 0.062, 18), mainM, 0, 0.038, 0, [0, 0.015, 0]);
      add(new THREE.ConeGeometry(0.015, 0.026, 18), dark, 0, 0.082, 0, [0, 0.055, 0]);
    } else {
      add(new THREE.SphereGeometry(0.024, 18, 14), mainM, 0, 0.024, 0);
      add(new THREE.SphereGeometry(0.016, 18, 14), mainM, 0, 0.054, 0, [0, 0.024, 0]);
      add(new THREE.SphereGeometry(0.011, 16, 12), mainM, 0, 0.076, 0, [0, 0.048, 0]);
    }
    enableShadowsOnGroup(root);
    return { root, anim, exp };
  }

  if (o.modelId === 'pavilion') {
    add(new THREE.BoxGeometry(0.105, 0.007, 0.078), dark, 0, 0.0035, 0, [0, -0.012, 0]);
    [[-0.036, -0.022], [0.036, -0.022], [-0.036, 0.022], [0.036, 0.022]].forEach(([px, pz]) => add(new THREE.BoxGeometry(0.006, 0.044, 0.006), metal, px, 0.029, pz, [px * 0.7, 0.02, pz * 0.7]));
    add(new THREE.BoxGeometry(0.062, 0.038, 0.038), glass, 0, 0.028, 0, [0, 0.025, 0]);
    const mn = add(new THREE.OctahedronGeometry(0.013, 0), glow, 0, 0.029, 0, [0, 0.05, 0]); anim.push({ m: mn, sx: 0, sy: 1.25, sz: 0 });
    add(new THREE.BoxGeometry(0.112, 0.006, 0.082), am, 0.006, 0.054, 0, [0, 0.052, 0]);
  } else if (o.modelId === 'atom') {
    const br = add(new THREE.TorusGeometry(0.038, 0.003, 10, 32), dark, 0, 0.003, 0, [0, -0.012, 0]); br.rotation.x = Math.PI / 2;
    add(new THREE.CylinderGeometry(0.0035, 0.008, 0.048, 12), metal, 0, 0.026, 0, [0, -0.004, 0]);
    add(new THREE.SphereGeometry(0.015, 20, 20), glow, 0, 0.064, 0, [0, 0.022, 0]);
    [{ r: 0.033, tx: 0.45, tz: 0.2, s: 2.1 }, { r: 0.044, tx: -0.6, tz: 0.48, s: -1.6 }, { r: 0.054, tx: 0.8, tz: -0.5, s: 1.2 }].forEach((ob, i) => {
      const piv = new THREE.Group(); piv.position.y = 0.064; piv.rotation.set(ob.tx, 0, ob.tz);
      const tr = new THREE.Mesh(new THREE.TorusGeometry(ob.r, 0.0012, 8, 36), am); tr.rotation.x = Math.PI / 2; piv.add(tr);
      const el = new THREE.Mesh(new THREE.SphereGeometry(0.0052, 12, 12), glow); el.position.set(ob.r, 0, 0); piv.add(el);
      piv.userData.rest = piv.position.clone(); piv.userData.exp = new THREE.Vector3(0, 0.014 * (i + 1), 0);
      exp.push(piv); root.add(piv); anim.push({ m: piv, sx: 0, sy: ob.s, sz: 0 });
    });
  } else if (o.modelId === 'drone') {
    add(new THREE.CylinderGeometry(0.048, 0.052, 0.004, 24), dark, 0, 0.002, 0, [0, -0.012, 0]);
    add(new THREE.BoxGeometry(0.034, 0.011, 0.042), dark, 0, 0.048, 0, [0, 0.015, 0]);
    add(new THREE.SphereGeometry(0.014, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), am, 0, 0.053, -0.002, [0, 0.038, 0]);
    [[-0.032, -0.03], [0.032, -0.03], [-0.032, 0.03], [0.032, 0.03]].forEach(([ax, az]) => {
      const ag = new THREE.Group(); ag.position.set(ax, 0.048, az);
      const duct = new THREE.Mesh(new THREE.TorusGeometry(0.015, 0.002, 8, 22), am); duct.rotation.x = Math.PI / 2; ag.add(duct);
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.001, 0.0032), glow); blade.position.y = 0.002; ag.add(blade);
      ag.userData.rest = ag.position.clone(); ag.userData.exp = new THREE.Vector3(ax * 0.75, 0.02, az * 0.75);
      exp.push(ag); root.add(ag); anim.push({ m: blade, sx: 0, sy: 18, sz: 0 });
    });
  } else {
    add(new THREE.CylinderGeometry(0.040, 0.048, 0.009, 24), dark, 0, 0.0045, 0, [0, -0.014, 0]);
    add(new THREE.CylinderGeometry(0.010, 0.018, 0.022, 16), metal, 0, 0.02, 0, [0, -0.004, 0]);
    const r1 = add(new THREE.TorusGeometry(0.04, 0.0034, 12, 36), metal, 0, 0.068, 0, [0.028, 0.022, 0]); anim.push({ m: r1, sx: 0.85, sy: 0.55, sz: 0 });
    const r2 = add(new THREE.TorusGeometry(0.029, 0.0028, 12, 32), am, 0, 0.068, 0, [-0.026, 0.018, 0]); r2.rotation.x = Math.PI / 2; anim.push({ m: r2, sx: -0.65, sy: 1.35, sz: 0.35 });
    const c = add(new THREE.IcosahedronGeometry(0.012, 0), glow, 0, 0.068, 0, [0, 0.056, 0]); anim.push({ m: c, sx: -1, sy: 1.8, sz: 0 });
  }
  enableShadowsOnGroup(root);
  return { root, anim, exp };
}

const gltfLoader = new GLTFLoader(), objLoader = new OBJLoader(), stlLoader = new STLLoader();
export const localBlobCache = new Map();
export const objectRuntimes = new Map();

async function loadCustomMesh(o) {
  const ext = (o.fileExt || 'glb').toLowerCase();
  let buf = null;
  if (o.kind === 'custom_url' && o.url) {
    const res = await fetch(o.url); if (!res.ok) throw new Error('HTTP ' + res.status);
    buf = await res.arrayBuffer();
  } else if (o.fileData) {
    const s = atob(o.fileData), arr = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
    buf = arr.buffer;
  } else if (localBlobCache.has(o.id)) {
    buf = localBlobCache.get(o.id);
  } else throw new Error('Local-only file');

  let raw = null;
  if (ext === 'glb' || ext === 'gltf') raw = await new Promise((res, rej) => gltfLoader.parse(buf, '', (g) => res(g.scene || g.scenes[0]), rej));
  else if (ext === 'obj') {
    raw = objLoader.parse(new TextDecoder().decode(buf));
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(o.color), roughness: 0.36, metalness: 0.32, envMapIntensity: 1.2, wireframe: o.wf });
    raw.traverse((ch) => { if (ch.isMesh) ch.material = mat; });
  } else if (ext === 'stl') {
    const g = stlLoader.parse(buf); g.computeVertexNormals();
    raw = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: new THREE.Color(o.color), roughness: 0.32, metalness: 0.45, envMapIntensity: 1.2, wireframe: o.wf }));
  }
  const wrap = new THREE.Group(); wrap.add(raw); wrap.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(raw), sz = new THREE.Vector3(), ct = new THREE.Vector3();
  box.getSize(sz); box.getCenter(ct);
  const sc = 0.065 / Math.max(sz.x, sz.y, sz.z, 1e-5);
  raw.scale.multiplyScalar(sc);
  raw.position.set(-ct.x * sc, -box.min.y * sc, -ct.z * sc);
  enableShadowsOnGroup(wrap);
  return { root: wrap, anim: [], exp: [] };
}

const objSig = (o) => `${o.kind}|${o.modelId}|${o.color}|${o.wf}|${o.url || ''}|${o.fileExt || ''}|${o.spec ? JSON.stringify(o.spec) : ''}`;

export async function reconcileSceneObjects() {
  const ids = new Set(STATE.objects.map((o) => o.id));
  for (const [id, rt] of objectRuntimes.entries()) {
    if (!ids.has(id)) { anchorGroup.remove(rt.pivot); dispose3D(rt.root); objectRuntimes.delete(id); }
  }
  for (const o of STATE.objects) {
    const sig = objSig(o);
    let rt = objectRuntimes.get(o.id);
    if (!rt) {
      const pivot = new THREE.Group();
      pivot.userData.sceneObjId = o.id;
      anchorGroup.add(pivot);
      rt = { pivot, root: null, anim: [], exp: [], teaching: null, spin: 0, sig: '', disp: { px: o.px, py: o.py, pz: o.pz, rx: o.rx, ry: o.ry, rz: o.rz, sc: o.sc, ex: o.ex } };
      objectRuntimes.set(o.id, rt);
    }
    rt.pivot.userData.sceneObjId = o.id;
    rt.pivot.visible = o.vis !== false;
    if (rt.sig !== sig) {
      rt.sig = sig;
      if (rt.root) { rt.pivot.remove(rt.root); dispose3D(rt.root); rt.root = null; }
      rt.teaching = null;
      try {
        const built = (o.kind === 'preset' || o.kind === 'text3d')
          ? buildPresetOrTextMesh(o)
          : (o.kind === 'sculta'
              ? await buildScultaMesh(o.spec, { color: o.color, wf: o.wf })
              : (o.kind === 'cad' ? await buildCADMesh(o.spec, { color: o.color, wf: o.wf }) : await loadCustomMesh(o)));

        if (objectRuntimes.get(o.id) === rt && rt.sig === sig) {
          rt.root = built.root; rt.anim = built.anim; rt.exp = built.exp;
          rt.teaching = built.teaching || null;
          rt.pivot.add(rt.root);
        } else dispose3D(built.root);
      } catch (_) {
        const fb = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.04), new THREE.MeshStandardMaterial({ color: 0xf59e0b, wireframe: true }));
        fb.position.y = 0.02; rt.root = fb; rt.pivot.add(fb);
      }
    }
  }
}

export function addSceneObject(overrides = {}, silent = false) {
  if (!isHost() && !silent) return;
  if (STATE.objects.length >= MAX_OBJECTS) { toast(`Max ${MAX_OBJECTS} objects reached`, 'warn'); return; }
  if (!silent) pushUndoSnapshot();
  const idx = STATE.objects.length;
  const ang = idx * 2.4, rad = idx === 0 ? 0 : Math.min(84, 34 + idx * 8);
  const obj = {
    id: uidGen('obj'), kind: 'preset', name: '2-Stroke Engine', modelId: 'motor',
    spec: null, url: null, fileExt: null, fileData: null, localOnly: false, vis: true,
    px: Math.round(Math.cos(ang) * rad), py: 0, pz: Math.round(Math.sin(ang) * rad * 0.65),
    rx: 0, ry: 0, rz: 0, sc: 1.0, color: '#38bdf8', spin: false, wf: false, ex: 0,
    ...overrides
  };
  STATE.objects.push(obj);
  STATE.selectedId = obj.id;
  reconcileSceneObjects();
  renderObjList();
  syncSlidersFromSelected();
  if (!silent) { hooks.syncRoomState(); toast(`Added ${obj.name}`, 'ok'); }
}

function getObjectKindMeta(o) {
  if (o.kind === 'preset' && isTeachingModelId(o.modelId)) return { label: 'Teaching', cls: 'cyan' };
  if (o.kind === 'sculta') return { label: 'B-Rep', cls: 'cyan' };
  if (o.kind === 'cad') return { label: 'CAD', cls: 'ok' };
  if (o.kind === 'text3d') return { label: 'Shape', cls: '' };
  if (o.kind === 'custom_file' || o.kind === 'custom_url') return { label: (o.fileExt || 'Mesh').toUpperCase(), cls: 'warn' };
  return { label: 'Preset', cls: '' };
}

export function renderObjList() {
  if ($('obj-count')) $('obj-count').textContent = `${STATE.objects.length} / ${MAX_OBJECTS}`;
  const box = $('obj-list');
  if (!box) return;
  if (!STATE.objects.length) { box.innerHTML = '<div class="muted">No objects on board.</div>'; return; }
  box.innerHTML = STATE.objects.map((o) => {
    const meta = getObjectKindMeta(o);
    return `
      <div class="obj-item ${o.id === STATE.selectedId ? 'sel' : ''}" data-sel="${o.id}">
        <span class="obj-name">
          <span class="dot" style="color:${o.color};box-shadow:0 0 8px ${o.color};"></span>
          <b>${escapeHtml(o.name)}</b>
          <span class="badge ${meta.cls}" style="font-size:9px;padding:2px 6px;">${meta.label}</span>
        </span>
        <div class="row" style="gap:4px;flex-shrink:0;">
          <button class="btn sm" data-act="vis" data-id="${o.id}" style="padding:4px 8px;font-size:10.5px;">${o.vis === false ? 'Hidden' : 'Show'}</button>
          <button class="btn sm danger" data-act="del" data-id="${o.id}" style="padding:4px 8px;font-size:10.5px;">✕</button>
        </div>
      </div>`;
  }).join('');
  box.querySelectorAll('[data-sel]').forEach((row) => row.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    STATE.selectedId = row.dataset.sel; renderObjList(); syncSlidersFromSelected(); hooks.syncRoomState();
  }));
  box.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation(); if (!isHost()) return;
    const idx = STATE.objects.findIndex((x) => x.id === btn.dataset.id);
    if (idx === -1) return;
    pushUndoSnapshot();
    if (btn.dataset.act === 'vis') STATE.objects[idx].vis = STATE.objects[idx].vis === false;
    else if (btn.dataset.act === 'del') {
      localBlobCache.delete(btn.dataset.id);
      STATE.objects.splice(idx, 1);
      if (STATE.selectedId === btn.dataset.id) STATE.selectedId = STATE.objects[0]?.id || null;
    }
    reconcileSceneObjects(); renderObjList(); syncSlidersFromSelected(); hooks.syncRoomState();
  }));
}

export function syncSlidersFromSelected() {
  const b = getWorkspaceBounds();
  if ($('sl-px')) { $('sl-px').min = b.minX; $('sl-px').max = b.maxX; }
  if ($('sl-py')) { $('sl-py').min = b.minY; $('sl-py').max = b.maxY; }
  if ($('sl-pz')) { $('sl-pz').min = b.minZ; $('sl-pz').max = b.maxZ; }

  const sel = getSelectedObj();
  hooks.onSelectionSynced?.(sel);
  if (btnExportStep) {
    btnExportStep.style.display = (sel && sel.kind === 'sculta') ? 'inline-flex' : 'none';
  }
  if (!sel) return;
  const setS = (k, val, txt) => { if ($('sl-' + k)) $('sl-' + k).value = val; if ($('val-' + k)) $('val-' + k).textContent = txt; };
  setS('px', sel.px, `${Math.round(sel.px)} mm`);
  setS('py', sel.py, `${Math.round(sel.py)} mm`);
  setS('pz', sel.pz, `${Math.round(sel.pz)} mm`);
  setS('rx', sel.rx, `${Math.round(sel.rx)}°`);
  setS('ry', sel.ry, `${Math.round(sel.ry)}°`);
  setS('rz', sel.rz, `${Math.round(sel.rz)}°`);
  setS('sc', sel.sc, `${Number(sel.sc).toFixed(2)}x`);
  $('btn-spin')?.classList.toggle('active', Boolean(sel.spin));
  $('btn-wire')?.classList.toggle('active', Boolean(sel.wf));
  $('btn-explode')?.classList.toggle('active', sel.ex > 0.5);
  document.querySelectorAll('#color-swatches .swatch').forEach((sw) => {
    sw.classList.toggle('active', sw.dataset.col.toLowerCase() === (sel.color || '').toLowerCase());
  });
}

/* =========================================================================
   ZERO-LAG LAZY-LOADED APPLE AR QUICK LOOK (.USDZ) FOR IPHONE / IPAD
   ========================================================================= */
let quickLookBusy = false;

export async function launchAppleQuickLookUSDZ() {
  if (quickLookBusy) return;
  const visibleRts = STATE.objects
    .filter((o) => o.vis !== false)
    .map((o) => objectRuntimes.get(o.id))
    .filter((rt) => rt && rt.pivot && rt.root);

  if (!visibleRts.length) {
    toast('No visible 3D objects to open in Quick Look', 'warn');
    return;
  }

  quickLookBusy = true;
  toast('Preparing Apple AR Quick Look (.usdz)…', 'info');
  try {
    const { USDZExporter } = await import('three/addons/exporters/USDZExporter.js');
    const exporter = new USDZExporter();

    const exportGroup = new THREE.Group();
    for (const rt of visibleRts) {
      rt.pivot.updateMatrixWorld(true);
      const clonePivot = rt.pivot.clone(true);
      exportGroup.add(clonePivot);
    }

    let usdzBytes = null;
    if (typeof exporter.parseAsync === 'function') {
      usdzBytes = await exporter.parseAsync(exportGroup);
    } else {
      usdzBytes = await exporter.parse(exportGroup);
    }

    const blob = new Blob([usdzBytes], { type: 'model/vnd.usdz+zip' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.setAttribute('rel', 'ar');
    a.setAttribute('href', url);
    a.setAttribute('download', 'SpatialSync_Scene.usdz');
    const img = document.createElement('img');
    img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    img.alt = '';
    img.style.display = 'none';
    a.appendChild(img);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast(isIOSDevice() ? 'Opening Apple AR Quick Look (Solo ARKit)…' : 'Exported .usdz file (Open on iPhone for Quick Look)', 'ok');
  } catch (err) {
    console.error('USDZ export error:', err);
    toast('AR Quick Look export failed: ' + (err?.message || 'Unsupported mesh'), 'err');
  } finally {
    quickLookBusy = false;
  }
}

/* =========================================================================
   CAMERA-RELATIVE 3D ROTATION, BOARD/ROOM SLIDING & TAP RAYCAST SELECTION
   ========================================================================= */
const _tmpQ = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _tmpEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _camWorldQ = new THREE.Quaternion();
const _camWorldPos = new THREE.Vector3();
const _anchorWorldPos = new THREE.Vector3();
const _invAnchorQ = new THREE.Quaternion();
const _pickRay = new THREE.Raycaster();
const _pickNdc = new THREE.Vector2();
const _boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _anchorUpW = new THREE.Vector3();
const _hitWorld = new THREE.Vector3();
const _hitLocal = new THREE.Vector3();

function getActiveRenderCamera() {
  if (renderer.xr.isPresenting) {
    const xrCam = renderer.xr.getCamera();
    return (xrCam && xrCam.cameras && xrCam.cameras.length > 0) ? xrCam.cameras[0] : xrCam;
  }
  return camera;
}

export function bakeAutoSpinIfNeeded(sel) {
  if (!sel || !sel.spin) return;
  sel.spin = false;
  const rt = objectRuntimes.get(sel.id);
  if (rt && rt.spin) {
    sel.ry = wrapDeg((sel.ry || 0) + (rt.spin * 180) / Math.PI);
    rt.disp.ry = sel.ry;
    rt.spin = 0;
  }
  syncSlidersFromSelected();
}

export function rotateObjectCameraRelative(sel, dYawRad, dPitchRad, dRollRad = 0) {
  if (!sel) return;
  bakeAutoSpinIfNeeded(sel);
  const activeCam = getActiveRenderCamera();
  activeCam.updateMatrixWorld();
  activeCam.getWorldQuaternion(_camWorldQ);

  _camRight.set(1, 0, 0).applyQuaternion(_camWorldQ).normalize();
  _camUp.set(0, 1, 0).applyQuaternion(_camWorldQ).normalize();
  _camFwd.set(0, 0, -1).applyQuaternion(_camWorldQ).normalize();

  _tmpEuler.set(
    THREE.MathUtils.degToRad(sel.rx || 0),
    THREE.MathUtils.degToRad(sel.ry || 0),
    THREE.MathUtils.degToRad(sel.rz || 0),
    'XYZ'
  );
  _tmpQ.setFromEuler(_tmpEuler);

  if (Math.abs(dYawRad) > 1e-6) {
    _qYaw.setFromAxisAngle(_camUp, dYawRad);
    _tmpQ.premultiply(_qYaw);
  }
  if (Math.abs(dPitchRad) > 1e-6) {
    _qPitch.setFromAxisAngle(_camRight, dPitchRad);
    _tmpQ.premultiply(_qPitch);
  }
  if (Math.abs(dRollRad) > 1e-6) {
    _qRoll.setFromAxisAngle(_camFwd, dRollRad);
    _tmpQ.premultiply(_qRoll);
  }
  _tmpQ.normalize();
  _tmpEuler.setFromQuaternion(_tmpQ, 'XYZ');
  sel.rx = wrapDeg(THREE.MathUtils.radToDeg(_tmpEuler.x));
  sel.ry = wrapDeg(THREE.MathUtils.radToDeg(_tmpEuler.y));
  sel.rz = wrapDeg(THREE.MathUtils.radToDeg(_tmpEuler.z));
}

export function moveObjectCameraRelativeXZ(sel, dxPx, dyPx) {
  if (!sel) return;
  const activeCam = getActiveRenderCamera();
  activeCam.updateMatrixWorld(true);
  anchorGroup.updateMatrixWorld(true);

  activeCam.getWorldQuaternion(_camWorldQ);
  activeCam.getWorldPosition(_camWorldPos);
  anchorGroup.getWorldPosition(_anchorWorldPos);
  anchorGroup.getWorldQuaternion(_invAnchorQ).invert();

  _camRight.set(1, 0, 0).applyQuaternion(_camWorldQ).applyQuaternion(_invAnchorQ);
  _camRight.y = 0;
  if (_camRight.lengthSq() < 1e-4) _camRight.set(1, 0, 0);
  _camRight.normalize();

  _camFwd.set(0, 0, -1).applyQuaternion(_camWorldQ).applyQuaternion(_invAnchorQ);
  _camFwd.y = 0;
  if (_camFwd.lengthSq() < 0.04) {
    _camFwd.set(0, 1, 0).applyQuaternion(_camWorldQ).applyQuaternion(_invAnchorQ);
    _camFwd.y = 0;
  }
  if (_camFwd.lengthSq() < 1e-4) _camFwd.set(0, 0, -1);
  _camFwd.normalize();

  const distM = _camWorldPos.distanceTo(_anchorWorldPos);
  const mmPerPx = clamp(distM * 1.15, 0.38, STATE.workspaceScope === 'room' ? 3.5 : 1.35);
  const b = getWorkspaceBounds();

  sel.px = clamp(Math.round((sel.px || 0) + (_camRight.x * dxPx - _camFwd.x * dyPx) * mmPerPx), b.minX, b.maxX);
  sel.pz = clamp(Math.round((sel.pz || 0) + (_camRight.z * dxPx - _camFwd.z * dyPx) * mmPerPx), b.minZ, b.maxZ);
}

function tryDropPinAtClientXY(clientX, clientY) {
  if (!isHost() || !anchorGroup.visible) return false;
  const activeCam = getActiveRenderCamera();
  activeCam.updateMatrixWorld(true);
  anchorGroup.updateMatrixWorld(true);

  const rect = glCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  _pickNdc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  _pickRay.setFromCamera(_pickNdc, activeCam);

  anchorGroup.getWorldPosition(_anchorWorldPos);
  anchorGroup.getWorldQuaternion(_camWorldQ);
  _anchorUpW.set(0, 1, 0).applyQuaternion(_camWorldQ).normalize();
  _boardPlane.setFromNormalAndCoplanarPoint(_anchorUpW, _anchorWorldPos);

  if (!_pickRay.ray.intersectPlane(_boardPlane, _hitWorld)) return false;
  _hitLocal.copy(_hitWorld);
  anchorGroup.worldToLocal(_hitLocal);

  const name = ($('inp-pin-name')?.value || '').trim();
  if ($('inp-pin-name')) $('inp-pin-name').value = '';
  addSpatialPin({ name, px: _hitLocal.x * 1000, py: 0, pz: _hitLocal.z * 1000, color: '#38bdf8' });
  setPinDropMode(false);
  return true;
}

function trySelectObjectAtClientXY(clientX, clientY) {
  if (!isHost() || !anchorGroup.visible || !STATE.objects.length) return false;
  const activeCam = getActiveRenderCamera();
  activeCam.updateMatrixWorld(true);
  anchorGroup.updateMatrixWorld(true);

  const rect = glCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  _pickNdc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  _pickRay.setFromCamera(_pickNdc, activeCam);

  const pivots = [];
  for (const o of STATE.objects) {
    if (o.vis === false) continue;
    const rt = objectRuntimes.get(o.id);
    if (rt && rt.pivot && rt.root) pivots.push(rt.pivot);
  }
  if (!pivots.length) return false;

  const hits = _pickRay.intersectObjects(pivots, true);
  if (!hits.length) return false;

  let node = hits[0].object;
  let foundId = null;
  while (node) {
    if (node.userData && node.userData.sceneObjId) {
      foundId = node.userData.sceneObjId;
      break;
    }
    node = node.parent;
  }
  if (!foundId) return false;

  const targetObj = STATE.objects.find((o) => o.id === foundId);
  if (!targetObj) return false;

  STATE.selectedId = foundId;
  renderObjList();
  syncSlidersFromSelected();
  hooks.syncRoomState();
  toast(`Selected: ${targetObj.name}`, 'ok');
  return true;
}

/* =========================================================================
   CAMERA, 3D VIEW, AR VIEW, IOS SPATIAL XR & ZERO-BUTTON VR MODE
   ========================================================================= */
let camStream = null;
const vrState = { lastTapTs: 0, lastTapX: 0, lastTapY: 0, hintTimer: null };

let iosSpatialActive = false;
let imuListenerAttached = false;
let imuHasFullQuat = false;
const imuCamQuat = new THREE.Quaternion();
const _zee = new THREE.Vector3(0, 0, 1);
const _imuEuler = new THREE.Euler();
const _imuQ0 = new THREE.Quaternion();
const _imuQ1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));

let hasGyroAnchor = false;
let gyroHolding = false;
const gyroAnchorWorldPos = new THREE.Vector3();
const gyroAnchorWorldQuat = new THREE.Quaternion();
const _invCurImuQ = new THREE.Quaternion();
const _holdPos = new THREE.Vector3();
const _holdQuat = new THREE.Quaternion();

export const isIOSSpatialActive = () => iosSpatialActive;
export const getIOSGyroHoldStatus = () => ({ active: iosSpatialActive, hasGyroAnchor, gyroHolding, imuHasFullQuat });

export function resetIOSGyroHold() {
  hasGyroAnchor = false;
  gyroHolding = false;
  STATE.arLocked = false;
  STATE.hasSmoothPose = false;
  resetPoseStabilizer();
  updateVisibilityGate();
  toast('Point camera at your ChArUco board to re-lock!', 'info');
}

export function recordIOSGyroAnchor(camSpacePos, camSpaceQuat) {
  gyroHolding = false;
  if (!imuHasFullQuat) return;
  gyroAnchorWorldPos.copy(camSpacePos).applyQuaternion(imuCamQuat);
  gyroAnchorWorldQuat.copy(imuCamQuat).multiply(camSpaceQuat).normalize();
  hasGyroAnchor = true;
}

export function applyIOSGyroHold() {
  if (!iosSpatialActive || !hasGyroAnchor || !imuHasFullQuat) {
    gyroHolding = false;
    return false;
  }
  _invCurImuQ.copy(imuCamQuat).invert();
  _holdPos.copy(gyroAnchorWorldPos).applyQuaternion(_invCurImuQ);
  _holdQuat.copy(_invCurImuQ).multiply(gyroAnchorWorldQuat).normalize();
  STATE.smoothPos.lerp(_holdPos, 0.45);
  STATE.smoothQuat.slerp(_holdQuat, 0.45);
  STATE.hasSmoothPose = true;
  gyroHolding = true;
  return true;
}

export async function startIOSSpatialXR() {
  if (STATE.imuSupported) {
    try {
      if (typeof DeviceOrientationEvent?.requestPermission === 'function') {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm === 'granted') attachIMUListener(true);
      } else {
        attachIMUListener(true);
      }
    } catch (_) {}
  }

  const ok = await startARCam();
  if (!ok) return false;

  iosSpatialActive = true;
  hasGyroAnchor = false;
  gyroHolding = false;
  updateModeButtons();
  hooks.updateDepthUI?.();
  hooks.sendParticipantHeartbeat();
  toast(
    isIOSDevice()
      ? 'iOS Spatial XR Active — point at ChArUco board to lock with Gyro hold.'
      : 'Spatial XR Active — point at ChArUco board to lock with Gyro hold.',
    'ok'
  );
  return true;
}

export function stopIOSSpatialXR() {
  if (!iosSpatialActive) return;
  iosSpatialActive = false;
  hasGyroAnchor = false;
  gyroHolding = false;
  updateModeButtons();
  hooks.updateDepthUI?.();
  hooks.sendParticipantHeartbeat();
}

export function applySimCameraPip(on) {
  if (on && STATE.mode === 'sim') {
    camVideo.style.position = 'fixed';
    camVideo.style.top = '96px';
    camVideo.style.right = '10px';
    camVideo.style.left = 'auto';
    camVideo.style.bottom = 'auto';
    camVideo.style.width = '108px';
    camVideo.style.height = '144px';
    camVideo.style.borderRadius = '16px';
    camVideo.style.border = '1px solid rgba(255, 255, 255, 0.24)';
    camVideo.style.boxShadow = '0 14px 32px rgba(0, 0, 0, 0.55)';
    camVideo.style.zIndex = '22';
    camVideo.style.transform = STATE.facing === 'user' ? 'scaleX(-1)' : 'none';
    camVideo.style.display = 'block';
  } else {
    camVideo.style.position = '';
    camVideo.style.top = '';
    camVideo.style.right = '';
    camVideo.style.left = '';
    camVideo.style.bottom = '';
    camVideo.style.width = '';
    camVideo.style.height = '';
    camVideo.style.borderRadius = '';
    camVideo.style.border = '';
    camVideo.style.boxShadow = '';
    camVideo.style.zIndex = '';
    if (STATE.mode === 'sim') camVideo.style.display = 'none';
  }
}

export function stopCameraStream() {
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  camVideo.srcObject = null;
  applySimCameraPip(false);
  camVideo.style.display = 'none';
}

function isDirectAREditActive() {
  if (!isHost() || STATE.arScreenOn || !anchorGroup.visible) return false;
  if (STATE.mode === 'ar') return true;
  if (STATE.mode === 'xr' && !STATE.xrPlacing) return true;
  return false;
}

export function updateEditHintPill() {
  if (arTouchBar) {
    arTouchBar.style.display = isDirectAREditActive() ? 'inline-flex' : 'none';
  }

  if (STATE.mode !== 'sim' || !isHost()) {
    editHintPill.style.display = 'none';
    return;
  }
  if (STATE.gesturesOn) {
    editHintPill.textContent = '3D Hand Edit: Pinch Rotate • 2-Hand / Peace Scale • Fist Move • Palm Release';
    editHintPill.style.display = 'block';
  } else if (STATE.simDragMode === 'edit') {
    editHintPill.textContent = 'Edit Mode: Tap Select • 1-Finger 3D Rotate • 2-Finger Pinch Scale & Slide';
    editHintPill.style.display = 'block';
  } else {
    editHintPill.style.display = 'none';
  }
}

export function updateModeButtons() {
  $('btn-mode-sim')?.classList.toggle('active', STATE.mode === 'sim');
  $('btn-mode-ar')?.classList.toggle('active', STATE.mode === 'ar' && !iosSpatialActive);
  $('btn-mode-vr')?.classList.toggle('active', STATE.mode === 'vr');
  $('sim-drag-seg')?.classList.toggle('hidden', STATE.mode !== 'sim' || !isHost());
  $('btn-sim-orbit')?.classList.toggle('active', STATE.simDragMode === 'orbit');
  $('btn-sim-edit')?.classList.toggle('active', STATE.simDragMode === 'edit');
  arShadowCatcher.visible = STATE.mode !== 'sim';
  if ($('txt-engine')) {
    if (STATE.mode === 'sim') $('txt-engine').textContent = '3D VIEW';
    else if (STATE.mode === 'vr') $('txt-engine').textContent = 'VR MODE';
    else if (STATE.mode === 'xr') $('txt-engine').textContent = 'ARCORE XR';
    else if (iosSpatialActive) {
      $('txt-engine').textContent = gyroHolding ? 'GYRO HOLD' : (STATE.arLocked ? 'SPATIAL LOCKED' : 'SPATIAL SCAN');
    } else {
      $('txt-engine').textContent = STATE.arLocked ? 'AR LOCKED' : 'AR SEARCH';
    }
  }
  hooks.onSelectionSynced?.(getSelectedObj());
  updateEditHintPill();
}

export function updateVisibilityGate() {
  const ban = $('scan-banner');
  if ($('badge-pose-lock')) $('badge-pose-lock').classList.toggle('hidden', !(STATE.mode === 'ar' && STATE.poseSoftLocked));
  if (STATE.mode === 'sim') {
    simBoardGroup.visible = true;
    arShadowCatcher.visible = false;
    anchorGroup.visible = true;
    if (ban) ban.style.display = 'none';
  } else {
    simBoardGroup.visible = false;
    arShadowCatcher.visible = true;
    const locked = STATE.arLocked || (STATE.poseSoftLocked && STATE.hasSmoothPose) || (iosSpatialActive && gyroHolding);
    anchorGroup.visible = locked;
    if (ban) ban.style.display = (STATE.mode === 'ar' && !locked && !iosSpatialActive) ? 'block' : 'none';
  }
  alignmentGroup.visible = STATE.overlayOn && STATE.mode !== 'vr';
  anchorDotsGroup.visible = STATE.overlayOn && STATE.mode !== 'vr' && anchorGroup.visible;
  roomGridGroup.visible = Boolean(STATE.roomGridOn && anchorGroup.visible && STATE.mode !== 'vr');
  spatialPinsGroup.visible = Boolean(anchorGroup.visible && STATE.mode !== 'vr');
  selectionRing.visible = STATE.overlayOn && STATE.mode !== 'vr' && isHost() && STATE.objects.length > 0;
  updateEditHintPill();
}

export function drawCoverStereoEye(ctx, vid, dx, dy, dw, dh, mirror) {
  const vw = vid.videoWidth, vh = vid.videoHeight;
  if (!vw || !vh || !dw || !dh) return;
  const vAsp = vw / vh, eAsp = dw / dh;
  let sx = 0, sy = 0, sw = vw, sh = vh;
  if (vAsp > eAsp) { sw = vh * eAsp; sx = (vw - sw) * 0.5; }
  else { sh = vw / eAsp; sy = (vh - sh) * 0.5; }
  ctx.save();
  if (mirror) { ctx.translate(dx + dw, dy); ctx.scale(-1, 1); ctx.drawImage(vid, sx, sy, sw, sh, 0, 0, dw, dh); }
  else { ctx.drawImage(vid, sx, sy, sw, sh, dx, dy, dw, dh); }
  ctx.restore();
}

export async function ensureCameraRunning() {
  if (camStream && camVideo.readyState >= 2) return true;
  stopCameraStream();
  try {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: STATE.facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
    } catch (_) {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: STATE.facing } },
        audio: false
      });
    }
    camVideo.setAttribute('playsinline', '');
    camVideo.setAttribute('webkit-playsinline', '');
    camVideo.muted = true;
    camVideo.srcObject = camStream;
    await camVideo.play();
    return true;
  } catch (err) {
    toast('Camera unavailable: ' + err.message, 'err');
    return false;
  }
}

export async function startARCam() {
  clearTimeout(vrState.hintTimer);
  if ($('vr-exit-hint')) $('vr-exit-hint').style.display = 'none';
  if ($('vr-divider')) $('vr-divider').style.display = 'none';
  if ($('top-hud')) $('top-hud').style.display = 'flex';
  if ($('bottom-drawer')) $('bottom-drawer').style.display = 'flex';
  stereoVidCanvas.style.display = 'none';
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  applySimCameraPip(false);

  const ok = await ensureCameraRunning();
  if (!ok) { switchToSim(); return false; }
  STATE.mode = 'ar';
  STATE.arLocked = false; STATE.hasSmoothPose = false; STATE.poseSoftLocked = false;
  resetPoseStabilizer();
  controls.enabled = false;
  camera.position.set(0, 0, 0); camera.quaternion.identity();
  updateCameraProjection();
  camVideo.style.transform = STATE.facing === 'user' ? 'scaleX(-1)' : 'none';
  camVideo.style.display = 'block';
  updateVisibilityGate(); updateModeButtons(); hooks.updateGazeDotsUI(); hooks.sendParticipantHeartbeat();
  hooks.updateDepthUI?.();
  return true;
}

export async function startVRMode() {
  if (!canUseVR()) { toast('VR Mode is available for Phone Viewers & Host', 'warn'); return; }
  iosSpatialActive = false;
  applySimCameraPip(false);
  const ok = await ensureCameraRunning();
  if (!ok) { switchToSim(); return; }

  DepthOcclusion.setInfernoMode('off');

  STATE.mode = 'vr';
  resetPoseStabilizer();
  controls.enabled = false;
  camera.position.set(0, 0, 0); camera.quaternion.identity();
  updateCameraProjection();

  camVideo.style.display = 'none';
  stereoVidCanvas.style.display = 'block';
  if ($('top-hud')) $('top-hud').style.display = 'none';
  if ($('bottom-drawer')) $('bottom-drawer').style.display = 'none';
  if ($('vr-divider')) $('vr-divider').style.display = 'block';
  ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);

  const hint = $('vr-exit-hint');
  if (hint) {
    clearTimeout(vrState.hintTimer);
    hint.style.display = 'block'; hint.style.opacity = '1';
    vrState.hintTimer = setTimeout(() => {
      hint.style.opacity = '0';
      setTimeout(() => { if (STATE.mode === 'vr') hint.style.display = 'none'; }, 460);
    }, 2200);
  }

  updateVisibilityGate(); updateModeButtons(); hooks.updateGazeDotsUI(); hooks.sendParticipantHeartbeat();
  hooks.updateDepthUI?.();
}

export function exitVRModeToAR() {
  if (STATE.mode !== 'vr') return;
  clearTimeout(vrState.hintTimer);
  if ($('vr-exit-hint')) $('vr-exit-hint').style.display = 'none';
  if ($('vr-divider')) $('vr-divider').style.display = 'none';
  if ($('top-hud')) $('top-hud').style.display = 'flex';
  if ($('bottom-drawer')) $('bottom-drawer').style.display = 'flex';
  stereoVidCanvas.style.display = 'none';
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);

  STATE.mode = 'ar';
  camVideo.style.transform = STATE.facing === 'user' ? 'scaleX(-1)' : 'none';
  camVideo.style.display = 'block';
  updateVisibilityGate(); updateModeButtons(); hooks.updateGazeDotsUI(); hooks.sendParticipantHeartbeat();
  hooks.updateDepthUI?.();
  toast('Exited VR Mode', 'ok');
}

export function switchToSim() {
  clearTimeout(vrState.hintTimer);
  if ($('vr-exit-hint')) $('vr-exit-hint').style.display = 'none';
  if ($('vr-divider')) $('vr-divider').style.display = 'none';
  if ($('top-hud')) $('top-hud').style.display = 'flex';
  if ($('bottom-drawer')) $('bottom-drawer').style.display = 'flex';
  stereoVidCanvas.style.display = 'none';
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);

  iosSpatialActive = false;
  hasGyroAnchor = false;
  gyroHolding = false;
  resetPoseStabilizer();
  DepthOcclusion.setInfernoMode('off');

  STATE.mode = 'sim'; STATE.poseSoftLocked = false;
  if (STATE.gesturesOn && isHost() && camStream) {
    applySimCameraPip(true);
  } else {
    stopCameraStream();
    STATE.lastHandLandmarks = [];
  }

  controls.enabled = (STATE.simDragMode === 'orbit' || !isHost());
  camera.position.set(0, 0.32, 0.44); controls.target.set(0, 0.04, 0);
  anchorGroup.position.set(0, 0, 0); anchorGroup.quaternion.identity();
  updateCameraProjection(); updateVisibilityGate(); updateModeButtons(); hooks.updateGazeDotsUI(); hooks.sendParticipantHeartbeat();
  hooks.updateDepthUI?.();
}

export function setSimOrbit() { STATE.simDragMode = 'orbit'; controls.enabled = true; updateModeButtons(); }
export function setSimEdit() { if (!isHost()) return; STATE.simDragMode = 'edit'; controls.enabled = false; updateModeButtons(); }
export async function flipCam() {
  STATE.facing = STATE.facing === 'environment' ? 'user' : 'environment';
  if (isARTrackingMode()) {
    const keepIOS = iosSpatialActive;
    stopCameraStream();
    if (STATE.mode === 'vr') await startVRMode();
    else {
      await startARCam();
      if (keepIOS) { iosSpatialActive = true; updateModeButtons(); hooks.updateDepthUI?.(); }
    }
  } else if (STATE.mode === 'sim' && STATE.gesturesOn) {
    stopCameraStream();
    if (await ensureCameraRunning()) applySimCameraPip(true);
  }
}
export function toggleOverlay() {
  STATE.overlayOn = !STATE.overlayOn;
  const btn = $('btn-overlay');
  if (btn) {
    setBtnLbl(btn, `Overlay: ${STATE.overlayOn ? 'ON' : 'OFF'}`);
    btn.classList.toggle('active', STATE.overlayOn);
  }
  updateVisibilityGate();
  if (!STATE.overlayOn) ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
}

window.addEventListener('pointerdown', (e) => {
  if (STATE.mode !== 'vr') return;
  const now = performance.now();
  const dt = now - vrState.lastTapTs;
  const dist = Math.hypot(e.clientX - vrState.lastTapX, e.clientY - vrState.lastTapY);
  if (dt > 40 && dt < 360 && dist < 75) { vrState.lastTapTs = 0; exitVRModeToAR(); }
  else { vrState.lastTapTs = now; vrState.lastTapX = e.clientX; vrState.lastTapY = e.clientY; }
}, { passive: true });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && STATE.mode === 'vr') exitVRModeToAR(); });

/* =========================================================================
   UNIFIED MULTI-TOUCH EDITOR (3D VIEW + AR VIEW + IOS SPATIAL XR + ARCORE XR)
   ========================================================================= */
const activePointers = new Map();
let tapStart = null;
let gestureUndoSaved = false;
let pinchStartDist = 0;
let pinchStartScale = 1;
let lastTwoAngle = 0;
let lastTwoMid = { x: 0, y: 0 };

function getTwoPointerMetrics() {
  const pts = Array.from(activePointers.values());
  const a = pts[0], b = pts[1];
  return {
    dist: Math.max(10, Math.hypot(b.x - a.x, b.y - a.y)),
    ang: Math.atan2(b.y - a.y, b.x - a.x),
    mx: (a.x + b.x) * 0.5,
    my: (a.y + b.y) * 0.5
  };
}

function isSimEditActive() {
  return STATE.mode === 'sim' && STATE.simDragMode === 'edit' && isHost() && !STATE.arScreenOn;
}

function ensureGestureUndoSaved() {
  if (!gestureUndoSaved) {
    pushUndoSnapshot();
    gestureUndoSaved = true;
  }
}

glCanvas.addEventListener('pointerdown', (e) => {
  if (!isHost() || STATE.mode === 'vr' || STATE.arScreenOn) return;

  if (activePointers.size === 0) {
    tapStart = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    gestureUndoSaved = false;
  } else {
    tapStart = null;
  }

  const simEdit = isSimEditActive();
  const arEdit = isDirectAREditActive();
  if (!simEdit && !arEdit) return;

  try { glCanvas.setPointerCapture(e.pointerId); } catch (_) {}
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  const sel = getSelectedObj();
  if (activePointers.size === 2 && sel) {
    const m = getTwoPointerMetrics();
    pinchStartDist = m.dist;
    pinchStartScale = sel.sc || 1.0;
    lastTwoAngle = m.ang;
    lastTwoMid = { x: m.mx, y: m.my };
  }
});

glCanvas.addEventListener('pointermove', (e) => {
  if (tapStart && tapStart.id === e.pointerId) {
    if (Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) > 9) {
      tapStart.moved = true;
    }
  }

  if (!activePointers.has(e.pointerId)) return;
  const simEdit = isSimEditActive();
  const arEdit = isDirectAREditActive();
  if (!simEdit && !arEdit) {
    activePointers.clear();
    return;
  }

  const prev = activePointers.get(e.pointerId);
  const dx = e.clientX - prev.x;
  const dy = e.clientY - prev.y;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size === 1 && tapStart && !tapStart.moved) return;

  const sel = getSelectedObj();
  if (!sel) return;

  if (activePointers.size === 1) {
    ensureGestureUndoSaved();
    if (simEdit) {
      if (e.shiftKey || e.buttons === 2) {
        moveObjectCameraRelativeXZ(sel, dx, dy);
      } else {
        rotateObjectCameraRelative(sel, dx * 0.011, dy * 0.011, 0);
      }
    } else if (arEdit) {
      if (arTouchMode === 'move' || e.shiftKey || e.buttons === 2) {
        moveObjectCameraRelativeXZ(sel, dx, dy);
      } else {
        bakeAutoSpinIfNeeded(sel);
        sel.ry = wrapDeg((sel.ry || 0) + dx * 0.75);
      }
    }
    syncSlidersFromSelected();
    hooks.syncRoomState();
  } else if (activePointers.size >= 2) {
    ensureGestureUndoSaved();
    const m = getTwoPointerMetrics();
    if (pinchStartDist > 0) {
      sel.sc = clamp(+(pinchStartScale * (m.dist / pinchStartDist)).toFixed(2), 0.3, 2.5);
    }
    let dAng = m.ang - lastTwoAngle;
    if (dAng > Math.PI) dAng -= Math.PI * 2;
    if (dAng < -Math.PI) dAng += Math.PI * 2;
    lastTwoAngle = m.ang;
    if (Math.abs(dAng) > 0.004 && Math.abs(dAng) < 0.6) {
      if (simEdit) {
        rotateObjectCameraRelative(sel, 0, 0, -dAng);
      } else {
        bakeAutoSpinIfNeeded(sel);
        sel.ry = wrapDeg((sel.ry || 0) - THREE.MathUtils.radToDeg(dAng));
      }
    }
    const mdx = m.mx - lastTwoMid.x;
    const mdy = m.my - lastTwoMid.y;
    lastTwoMid = { x: m.mx, y: m.my };
    if (Math.hypot(mdx, mdy) > 0.5) {
      moveObjectCameraRelativeXZ(sel, mdx, mdy);
    }
    syncSlidersFromSelected();
    hooks.syncRoomState();
  }
});

function releaseEditPointer(e) {
  if (tapStart && tapStart.id === e.pointerId) {
    const isQuickTap = !tapStart.moved && (performance.now() - tapStart.t < 320);
    const tx = e.clientX, ty = e.clientY;
    tapStart = null;
    if (isQuickTap && !(STATE.mode === 'xr' && STATE.xrPlacing)) {
      if (STATE.pinDropMode) tryDropPinAtClientXY(tx, ty);
      else trySelectObjectAtClientXY(tx, ty);
    }
  }

  if (!activePointers.has(e.pointerId)) return;
  activePointers.delete(e.pointerId);
  try { glCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
  if (activePointers.size < 2) pinchStartDist = 0;
  if (activePointers.size === 0) gestureUndoSaved = false;
}
glCanvas.addEventListener('pointerup', releaseEditPointer);
glCanvas.addEventListener('pointercancel', releaseEditPointer);

glCanvas.addEventListener('wheel', (e) => {
  if ((isSimEditActive() || isDirectAREditActive()) && isHost()) {
    e.preventDefault();
    const sel = getSelectedObj(); if (!sel) return;
    sel.sc = clamp(+(sel.sc - e.deltaY * 0.001).toFixed(2), 0.3, 2.5);
    syncSlidersFromSelected(); hooks.syncRoomState();
  }
}, { passive: false });

export function updateCameraProjection() {
  const sw = window.innerWidth, sh = window.innerHeight;
  camera.aspect = sw / sh;
  if (isARTrackingMode() && STATE.lastTrackerRes.w > 0 && STATE.lastTrackerRes.h > 0) {
    const vw = STATE.lastTrackerRes.w, vh = STATE.lastTrackerRes.h;
    const fVid = (vh * 0.5) / Math.tan((STATE.fovDeg * Math.PI) / 360);
    const fScr = fVid * Math.max(sw / vw, sh / vh);
    camera.fov = (2 * Math.atan((sh * 0.5) / fScr) * 180) / Math.PI;
  } else {
    camera.fov = STATE.fovDeg;
  }
  camera.updateProjectionMatrix();
}

export function onResize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  ovCanvas.width = window.innerWidth; ovCanvas.height = window.innerHeight;
  updateCameraProjection();
}
window.addEventListener('resize', onResize);

/* =========================================================================
   LAYERS 2, 3 & 4: 1€ ADAPTIVE VELOCITY FILTER + DEADZONE + CONFIDENCE
   ========================================================================= */
function oneEuroAlpha(cutoffHz, dtSec) {
  const tau = 1.0 / (2.0 * Math.PI * Math.max(0.05, cutoffHz));
  return 1.0 / (1.0 + tau / Math.max(0.004, dtSec));
}

class OneEuroScalar {
  constructor(minCutoff, beta, dCutoff = 1.5) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = 0;
    this.dx = 0;
    this.ready = false;
  }
  reset(val = 0) {
    this.x = val;
    this.dx = 0;
    this.ready = true;
  }
  clear() {
    this.ready = false;
    this.dx = 0;
  }
  filter(val, dtSec, confWeight = 1.0) {
    if (!this.ready) {
      this.reset(val);
      return val;
    }
    const rawDx = (val - this.x) / dtSec;
    const aD = oneEuroAlpha(this.dCutoff, dtSec);
    this.dx += (rawDx - this.dx) * aD;

    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    const a = clamp(oneEuroAlpha(cutoff, dtSec) * confWeight, 0.02, 0.85);
    this.x += (val - this.x) * a;
    return this.x;
  }
}

const poseStabilizer = {
  fx: new OneEuroScalar(0.80, 9.5, 1.5),
  fy: new OneEuroScalar(0.80, 9.5, 1.5),
  fz: new OneEuroScalar(0.42, 6.2, 1.2),
  qFiltered: new THREE.Quaternion(),
  qVel: 0,
  qReady: false,
  lastTs: 0,
  lastBoardTs: 0,
  tmpFilteredPos: new THREE.Vector3(),
  tmpUp: new THREE.Vector3(),
  tmpToCam: new THREE.Vector3(),
  tmpAlign: new THREE.Quaternion(),
  tmpIdQ: new THREE.Quaternion(),
  flipX180: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
};

export function resetPoseStabilizer() {
  poseStabilizer.fx.clear();
  poseStabilizer.fy.clear();
  poseStabilizer.fz.clear();
  poseStabilizer.qReady = false;
  poseStabilizer.qVel = 0;
  poseStabilizer.lastTs = 0;
}

/* =========================================================================
   IMU GRAVITY LOCK, 3-DOF GYRO QUATERNION & 360° SCANNER
   ========================================================================= */
function handleOrientation(e) {
  if (e.beta === null || e.gamma === null) return;
  const b = (e.beta * Math.PI) / 180, g = (e.gamma * Math.PI) / 180;
  let gx = -Math.sin(g) * Math.cos(b), gy = Math.sin(b), gz = Math.cos(g) * Math.cos(b);
  const ang = window.screen?.orientation?.angle || window.orientation || 0;
  if (ang === 90) [gx, gy] = [-gy, gx];
  else if (ang === -90 || ang === 270) [gx, gy] = [gy, -gx];
  else if (ang === 180) { gx = -gx; gy = -gy; }
  STATE.imuUpCam.set(gx, gy, -gz).normalize();
  STATE.imuHasReading = true;

  if (e.alpha !== null) {
    const a = (e.alpha * Math.PI) / 180;
    const orient = (ang * Math.PI) / 180;
    _imuEuler.set(b, a, -g, 'YXZ');
    imuCamQuat.setFromEuler(_imuEuler);
    imuCamQuat.multiply(_imuQ1);
    imuCamQuat.multiply(_imuQ0.setFromAxisAngle(_zee, -orient));
    imuHasFullQuat = true;
  }
}

function attachIMUListener(enableGravityFlag = false) {
  if (!imuListenerAttached) {
    window.addEventListener('deviceorientation', handleOrientation, { passive: true });
    imuListenerAttached = true;
  }
  if (enableGravityFlag) {
    STATE.gravityOn = true;
    const btn = $('btn-gravity');
    if (btn) { setBtnLbl(btn, 'Gravity: ON'); btn.classList.add('active'); }
    if ($('btn-panel-gravity')) $('btn-panel-gravity').textContent = 'Gravity Lock: ON';
  }
}

export async function toggleGravity() {
  if (STATE.gravityOn) {
    if (!iosSpatialActive && imuListenerAttached) {
      window.removeEventListener('deviceorientation', handleOrientation);
      imuListenerAttached = false;
      imuHasFullQuat = false;
    }
    STATE.gravityOn = false; STATE.imuHasReading = false;
  } else {
    if (!STATE.imuSupported) { toast('IMU sensor not available on this device', 'warn'); return; }
    try {
      if (typeof DeviceOrientationEvent?.requestPermission === 'function') {
        if ((await DeviceOrientationEvent.requestPermission()) !== 'granted') return;
      }
      attachIMUListener(true);
      toast('IMU Gravity Z-Axis Lock ON', 'ok');
    } catch (_) { toast('Could not enable Gravity Lock', 'warn'); }
  }
  const btn = $('btn-gravity');
  if (btn) {
    setBtnLbl(btn, `Gravity: ${STATE.gravityOn ? 'ON' : 'OFF'}`);
    btn.classList.toggle('active', STATE.gravityOn);
  }
  if ($('btn-panel-gravity')) $('btn-panel-gravity').textContent = `Gravity Lock: ${STATE.gravityOn ? 'ON' : 'OFF'}`;
}

export function applyPoseFusion(rawPos, rawQuat) {
  const now = performance.now();
  const q = rawQuat.clone();

  const up = poseStabilizer.tmpUp.set(0, 1, 0).applyQuaternion(q).normalize();
  const toCam = poseStabilizer.tmpToCam.copy(rawPos).negate().normalize();
  if (up.dot(toCam) < -0.05) {
    q.multiply(poseStabilizer.flipX180);
    up.set(0, 1, 0).applyQuaternion(q).normalize();
  }

  if (STATE.gravityOn && STATE.imuHasReading && up.dot(STATE.imuUpCam) > 0.25) {
    poseStabilizer.tmpAlign.setFromUnitVectors(up, STATE.imuUpCam);
    q.premultiply(poseStabilizer.tmpIdQ.identity().slerp(poseStabilizer.tmpAlign, 0.32)).normalize();
  }

  const boardChanged = poseStabilizer.lastBoardTs !== (STATE.boardConfig.updatedAt || 0);
  if (boardChanged) {
    resetPoseStabilizer();
    poseStabilizer.lastBoardTs = STATE.boardConfig.updatedAt || 0;
  }

  const gapMs = poseStabilizer.lastTs > 0 ? (now - poseStabilizer.lastTs) : 9999;
  const canSmoothResume = !boardChanged && poseStabilizer.qReady && gapMs < 950 && STATE.smoothPos.distanceTo(rawPos) < 0.28;

  if (!STATE.hasSmoothPose && !canSmoothResume) {
    poseStabilizer.fx.reset(rawPos.x);
    poseStabilizer.fy.reset(rawPos.y);
    poseStabilizer.fz.reset(rawPos.z);
    poseStabilizer.qFiltered.copy(q);
    poseStabilizer.qVel = 0;
    poseStabilizer.qReady = true;
    poseStabilizer.lastTs = now;
    STATE.smoothPos.copy(rawPos);
    STATE.smoothQuat.copy(q);
    STATE.hasSmoothPose = true;
    return;
  }

  const dtSec = clamp(gapMs / 1000, 0.008, 0.12);
  poseStabilizer.lastTs = now;

  const mCnt = Math.max(1, STATE.markerCount || 1);
  let conf = mCnt >= 6 ? 1.0 : mCnt >= 3 ? 0.86 : mCnt === 2 ? 0.62 : 0.36;

  const jumpM = STATE.smoothPos.distanceTo(rawPos);
  const dotQ = clamp(Math.abs(STATE.smoothQuat.dot(q)), 0, 1);
  const jumpDeg = THREE.MathUtils.radToDeg(2 * Math.acos(dotQ));

  if (mCnt <= 2 && (jumpM > 0.12 || jumpDeg > 18)) {
    conf *= 0.24;
  } else if (jumpM > 0.22) {
    conf *= 0.45;
  }

  const fx = poseStabilizer.fx.filter(rawPos.x, dtSec, conf);
  const fy = poseStabilizer.fy.filter(rawPos.y, dtSec, conf);
  const fz = poseStabilizer.fz.filter(rawPos.z, dtSec, conf);
  poseStabilizer.tmpFilteredPos.set(fx, fy, fz);

  const qDot = clamp(Math.abs(poseStabilizer.qFiltered.dot(q)), 0, 1);
  const angRad = 2 * Math.acos(qDot);
  const rawOmega = angRad / dtSec;
  const aVel = oneEuroAlpha(1.4, dtSec);
  poseStabilizer.qVel += (rawOmega - poseStabilizer.qVel) * aVel;
  const rotCutoff = 0.50 + 4.2 * poseStabilizer.qVel;
  const aRot = clamp(oneEuroAlpha(rotCutoff, dtSec) * conf, 0.025, 0.80);
  poseStabilizer.qFiltered.slerp(q, aRot).normalize();

  const posDelta = STATE.smoothPos.distanceTo(poseStabilizer.tmpFilteredPos);
  let posBlend = 1.0;
  if (posDelta < 0.0012) {
    const r = posDelta / 0.0012;
    posBlend = 0.04 + 0.14 * r * r;
  } else if (posDelta < 0.0036) {
    const r = (posDelta - 0.0012) / 0.0024;
    posBlend = 0.18 + 0.82 * r;
  }

  const sDot = clamp(Math.abs(STATE.smoothQuat.dot(poseStabilizer.qFiltered)), 0, 1);
  const rotDeltaDeg = THREE.MathUtils.radToDeg(2 * Math.acos(sDot));
  let rotBlend = 1.0;
  if (rotDeltaDeg < 0.45) {
    const r = rotDeltaDeg / 0.45;
    rotBlend = 0.04 + 0.14 * r * r;
  } else if (rotDeltaDeg < 1.35) {
    const r = (rotDeltaDeg - 0.45) / 0.90;
    rotBlend = 0.18 + 0.82 * r;
  }

  STATE.smoothPos.lerp(poseStabilizer.tmpFilteredPos, posBlend);
  STATE.smoothQuat.slerp(poseStabilizer.qFiltered, rotBlend).normalize();
  STATE.hasSmoothPose = true;
}

export function rebuildAnchorDots() {
  while (anchorDotsGroup.children.length) dispose3D(anchorDotsGroup.children.pop());
  if (!STATE.scanMap.anchors.length) return;
  const g = new THREE.SphereGeometry(0.0034, 8, 8);
  const m = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 });
  STATE.scanMap.anchors.forEach((a) => {
    const sp = new THREE.Mesh(g, m); sp.position.set(a.x * 0.001, a.y * 0.001, a.z * 0.001);
    anchorDotsGroup.add(sp);
  });
}

export function renderRadarSVG() {
  const svg = $('scan-radar'); if (!svg) return;
  const cx = 90, cy = 90, rO = 78, rI = 36;
  let html = '';
  for (let i = 0; i < 8; i++) {
    const a0 = ((i * 45 - 88) * Math.PI) / 180, a1 = (((i + 1) * 45 - 92) * Math.PI) / 180;
    const x1 = cx + rO * Math.cos(a0), y1 = cy + rO * Math.sin(a0), x2 = cx + rO * Math.cos(a1), y2 = cy + rO * Math.sin(a1);
    const x3 = cx + rI * Math.cos(a1), y3 = cy + rI * Math.sin(a1), x4 = cx + rI * Math.cos(a0), y4 = cy + rI * Math.sin(a0);
    const cap = STATE.scanMap.sectors[i], cur = i === STATE.currentSectorIdx;
    const fill = cap ? (cur ? 'rgba(52,211,153,0.75)' : 'rgba(56,189,248,0.5)') : (cur ? 'rgba(251,191,36,0.35)' : 'rgba(30,33,40,0.8)');
    html += `<path d="M${x1},${y1} A${rO},${rO} 0 0,1 ${x2},${y2} L${x3},${y3} A${rI},${rI} 0 0,0 ${x4},${y4} Z" fill="${fill}" stroke="${cur ? '#fbbf24' : 'rgba(255,255,255,0.16)'}" stroke-width="${cur ? 2 : 1}"/>`;
  }
  const nr = ((STATE.currentAzimuthDeg - 90) * Math.PI) / 180;
  html += `<circle cx="${cx}" cy="${cy}" r="${rI - 4}" fill="#14161c"/>`;
  html += `<line x1="${cx + rI * Math.cos(nr)}" y1="${cy + rI * Math.sin(nr)}" x2="${cx + (rO + 4) * Math.cos(nr)}" y2="${cy + (rO + 4) * Math.sin(nr)}" stroke="#f43f5e" stroke-width="2.5"/>`;
  svg.innerHTML = html;
  if ($('scan-sec-cnt')) $('scan-sec-cnt').textContent = `${STATE.scanMap.sectors.filter(Boolean).length}/8`;
  if ($('scan-anc-cnt')) $('scan-anc-cnt').textContent = `${STATE.scanMap.anchors.length}`;
}

export function captureScanSector() {
  const idx = STATE.currentSectorIdx;
  if (!isHost() || STATE.scanMap.sectors[idx]) return;
  const base = ((idx * 45 + 22.5) * Math.PI) / 180;
  const pts = [];
  for (let i = 0; i < 18; i++) {
    const ang = base + ((i / 18) - 0.5) * 0.72, rad = 125 + ((i * 23) % 70);
    pts.push({ x: Math.round(Math.sin(ang) * rad), y: Math.round(8 + ((i * 17) % 52)), z: Math.round(Math.cos(ang) * rad), s: idx });
  }
  STATE.scanMap.sectors[idx] = true;
  STATE.scanMap.anchors = STATE.scanMap.anchors.concat(pts).slice(0, 160);
  STATE.scanMap.updatedAt = Date.now();
  rebuildAnchorDots(); renderRadarSVG();
  if (STATE.scanMap.sectors.filter(Boolean).length === 8) {
    STATE.scanActive = false;
    if ($('btn-scan-toggle')) $('btn-scan-toggle').textContent = 'Rescan 360°';
    toast('360° Scan Complete (8/8)!', 'ok');
    hooks.syncRoomState();
  }
}

hooks.rebuildBoardVisuals = rebuildBoardVisuals;
hooks.updateVisibilityGate = updateVisibilityGate;
hooks.updateModeButtons = updateModeButtons;
