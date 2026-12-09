import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import {
  $, clamp, wrapDeg, uidGen, toast, escapeHtml,
  MAX_OBJECTS, STATE, isHost, canUseVR, isARTrackingMode, getSelectedObj, hooks
} from './state.js';
import { masterBoardCanvas } from './charuco.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { buildCADMesh, exportObjectToSTL } from './cad_builder.js';


export const glCanvas = $('gl-canvas');
export const ovCanvas = $('overlay-canvas');
export const ovCtx = ovCanvas.getContext('2d');
export const stereoVidCanvas = $('stereo-video-canvas');
export const stereoVidCtx = stereoVidCanvas.getContext('2d');
export const camVideo = $('ar-video');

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

export const selectionRing = new THREE.Mesh(
  new THREE.RingGeometry(0.036, 0.042, 40),
  new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
);
selectionRing.rotation.x = -Math.PI / 2;
selectionRing.position.y = 0.0012;
anchorGroup.add(selectionRing);

const editHintPill = document.createElement('div');
editHintPill.id = 'sim-edit-hint';
editHintPill.style.cssText = [
  'display:none', 'pointer-events:none', 'padding:5px 12px', 'border-radius:999px',
  'font-size:11px', 'font-weight:600', 'color:#cffafe',
  'background:rgba(6,10,20,0.84)', 'border:1px solid rgba(34,211,238,0.45)',
  'backdrop-filter:blur(8px)', 'text-align:center'
].join(';');
$('top-hud')?.appendChild(editHintPill);

export const handOcclGroup = new THREE.Group();
handOcclGroup.visible = false;
camera.add(handOcclGroup);
export const handJointMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, colorWrite: false, depthWrite: true });
const handJointGeo = new THREE.SphereGeometry(0.011, 10, 10);
export const handJointMeshes = Array.from({ length: 21 }, () => {
  const m = new THREE.Mesh(handJointGeo, handJointMat);
  m.renderOrder = -10;
  m.visible = false;
  handOcclGroup.add(m);
  return m;
});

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

function mountUpgrade4TouchUI() {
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
      'display:none', 'pointer-events:auto', 'align-items:center', 'gap:5px',
      'padding:4px 7px', 'border-radius:999px',
      'background:rgba(9,14,26,0.88)', 'border:1px solid rgba(34,211,238,0.42)',
      'backdrop-filter:blur(16px)', 'box-shadow:0 10px 26px rgba(0,0,0,0.5)'
    ].join(';');

    arTouchBar.innerHTML = `
      <span class="mono" style="font-size:10px;font-weight:700;color:#94a3b8;padding:0 4px;">TOUCH</span>
      <button id="btn-ar-touch-spin" class="btn sm active" type="button" style="border-radius:999px;padding:4px 10px;">Spin</button>
      <button id="btn-ar-touch-move" class="btn sm" type="button" style="border-radius:999px;padding:4px 10px;">Move</button>
      <span style="width:1px;height:14px;background:rgba(255,255,255,0.14);"></span>
      <button id="btn-ar-touch-undo" class="btn sm" type="button" style="border-radius:999px;padding:4px 10px;">Undo</button>
      <span style="font-size:10px;color:#67e8f9;padding:0 4px;white-space:nowrap;">Tap Obj • Pinch Scale</span>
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

  updateUndoButtonsUI();
}
mountUpgrade4TouchUI();

export async function exportSelectedObjectSTL() {
  const sel = getSelectedObj();
  if (!sel) { toast('Select a 3D object first', 'warn'); return false; }
  const rt = objectRuntimes.get(sel.id);
  return await exportObjectToSTL(rt?.pivot, sel.name);
}

export function dispose3D(grp) {
  if (!grp) return;
  grp.traverse((ch) => {
    if (ch.geometry) ch.geometry.dispose();
    if (ch.material) (Array.isArray(ch.material) ? ch.material : [ch.material]).forEach((m) => m.dispose());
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
   3D OBJECTS (PRESETS, TEXT-TO-3D, GLB/OBJ/STL & RECONCILIATION)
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
      add(new THREE.ConeGeometry(
