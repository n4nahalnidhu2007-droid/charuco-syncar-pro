import {
  $, bind, clamp, uidGen, toast, copyText, escapeHtml, detectFriendlyDeviceName,
  COLORS, DEV_LABELS, DEV_ICONS, MODE_NAMES, MAX_OBJECTS, MAX_SYNC_BYTES,
  STATE, isHost, canUseVR, isARTrackingMode, getSelectedObj, hooks
} from './state.js';
import {
  masterBoardCanvas, generateCharucoSVG, refreshFullscreenSVG,
  printExactBoard, tracker, applyBoardConfig
} from './charuco.js';
import {
  stereoVidCanvas, stereoVidCtx, camVideo, renderer, scene, camera, stereoCam, controls,
  anchorGroup, selectionRing, handJointMat,
  isIOSDevice, isIOSSpatialActive, startIOSSpatialXR, stopIOSSpatialXR,
  resetIOSGyroHold, recordIOSGyroAnchor, applyIOSGyroHold, getIOSGyroHoldStatus,
  launchAppleQuickLookUSDZ,
  parseText3D, localBlobCache, objectRuntimes,
  reconcileSceneObjects, addSceneObject, renderObjList, syncSlidersFromSelected,
  updateModeButtons, updateVisibilityGate, drawCoverStereoEye,
  startARCam, startVRMode, switchToSim, setSimOrbit, setSimEdit, flipCam, toggleOverlay,
  updateCameraProjection, onResize,
  toggleGravity, applyPoseFusion, rebuildAnchorDots, renderRadarSVG, captureScanSector
} from './scene3d.js';
import {
  SpatialOS, updateGazeDotsUI, toggleARScreen,
  handEngine, updateHandAIUI, toggleGestures, drawOverlay2D
} from './spatial_ai.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { AIDepthEngine } from './ai_depth.js';
import { WebXRStudio } from './webxr.js';

MODE_NAMES.xr = 'ARCore XR';
MODE_NAMES.ios_xr = 'Spatial XR';

/* =========================================================================
   1. PER-DEVICE ROOM IDENTITY, JOINED ROSTER & FIREBASE / LOCAL SYNC
   ========================================================================= */
let fbDb = null, fbFns = null, fbUnsubRoom = null, fbUnsubPeers = null, syncTimer = null, hbTimer = null;
let knownPeers = new Map(), peersReady = false;
let localBus = null;
const localRooms = new Map();

try {
  if (typeof BroadcastChannel !== 'undefined') {
    localBus = new BroadcastChannel('charuco_syncar_pro_v2');
    localBus.onmessage = (ev) => handleLocalBus(ev.data);
  }
} catch (_) {}

const getAppId = () => typeof __app_id !== 'undefined' ? __app_id : 'charuco-syncar-pro';
const roomDocRef = (code) => fbFns.doc(fbDb, 'artifacts', getAppId(), 'public', 'data', 'rooms', code);
const peersColRef = () => fbFns.collection(fbDb, 'artifacts', getAppId(), 'public', 'data', 'room_participants');
const peerDocRef = (code, devId) => fbFns.doc(fbDb, 'artifacts', getAppId(), 'public', 'data', 'room_participants', `${code}_${devId}`);

async function ensureFirebase() {
  if (fbDb && STATE.userId) return true;
  if (typeof __firebase_config === 'undefined' || !__firebase_config) return false;
  try {
    const [appM, authM, fsM] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js')
    ]);
    const cfg = typeof __firebase_config === 'string' ? JSON.parse(__firebase_config) : __firebase_config;
    const app = appM.initializeApp(cfg), auth = authM.getAuth(app);
    if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) await authM.signInWithCustomToken(auth, __initial_auth_token);
    else await authM.signInAnonymously(auth);
    if (!auth.currentUser) return false;
    STATE.userId = auth.currentUser.uid;
    fbDb = fsM.getFirestore(app); fbFns = fsM;
    if ($('sync-status')) { $('sync-status').textContent = 'Cloud Connected'; $('sync-status').className = 'badge ok'; }
    return true;
  } catch (_) {
    toast('Cloud unavailable — using local sync', 'warn');
    return false;
  }
}

function readDeviceName() {
  const raw = ($('inp-lobby-name')?.value || '').trim();
  STATE.deviceName = raw || detectFriendlyDeviceName();
  if ($('inp-lobby-name')) $('inp-lobby-name').value = STATE.deviceName;
  return STATE.deviceName;
}

function renderParticipants(list) {
  const sorted = [...list].sort((a, b) => (a.role === 'host' ? -1 : b.role === 'host' ? 1 : (a.deviceName || '').localeCompare(b.deviceName || '')));
  STATE.participants = sorted;
  const next = new Map();
  sorted.forEach((p) => next.set(p.deviceId, p));
  if (peersReady) {
    next.forEach((p, id) => { if (id !== STATE.deviceId && !knownPeers.has(id)) toast(`${DEV_ICONS[p.deviceType] || '📱'} ${p.deviceName || 'Device'} joined`, 'ok'); });
    knownPeers.forEach((p, id) => { if (id !== STATE.deviceId && !next.has(id)) toast(`${p.deviceName || 'Device'} left`, 'warn'); });
  } else peersReady = true;
  knownPeers = next;

  const cnt = Math.max(1, sorted.length);
  if ($('dev-count')) $('dev-count').textContent = `${cnt} online`;
  if ($('badge-peers')) $('badge-peers').textContent = `👥 ${cnt}`;
  const box = $('dev-list');
  if (!box) return;
  box.innerHTML = sorted.length ? sorted.map((p) => {
    const me = p.deviceId === STATE.deviceId, h = p.role === 'host';
    const ic = h ? '👑' : (DEV_ICONS[p.deviceType] || '📱');
    return `<div class="obj-item ${me ? 'sel' : ''}">
      <span class="obj-name">${ic} <b>${escapeHtml(p.deviceName || 'Device')}</b>${me ? ' <span style="color:var(--hi)">(You)</span>' : ''}</span>
      <div class="row">
        <span class="badge ${h ? 'cyan' : 'ok'}">${h ? 'HOST' : 'VIEWER'} • ${escapeHtml(DEV_LABELS[p.deviceType] || 'Device')}</span>
        <span class="badge">${escapeHtml(MODE_NAMES[p.mode] || '3D View')}</span>
      </div>
    </div>`;
  }).join('') : '<div class="muted">Waiting for devices…</div>';
}

function applyRoleAndDeviceUI() {
  const viewer = !isHost();
  document.body.classList.toggle('role-viewer', viewer);
  document.body.classList.toggle('no-vr', !canUseVR());
  if ($('room-code-disp')) $('room-code-disp').textContent = STATE.roomCode || 'LOCAL';
  if ($('room-role-disp')) { $('room-role-disp').textContent = viewer ? 'VIEWER' : 'HOST'; $('room-role-disp').className = viewer ? 'badge ok' : 'badge cyan'; }
  const devTxt = viewer ? (DEV_LABELS[STATE.viewerDevice] || 'Device') : 'All Features';
  if ($('room-dev-disp')) $('room-dev-disp').textContent = `${STATE.deviceName} (${devTxt})`;
  if ($('badge-room')) $('badge-room').textContent = `${STATE.roomCode} • ${viewer ? STATE.deviceName : 'Host'}`;

  if (viewer) {
    STATE.gesturesOn = false; STATE.arScreenOn = false; STATE.simDragMode = 'orbit';
    SpatialOS.setVisible(false);
    controls.enabled = (STATE.mode === 'sim');
    window.selectDrawerTab('board');
  } else {
    window.selectDrawerTab('objects');
  }
  updateVisibilityGate(); updateModeButtons(); updateGazeDotsUI(); updateDepthUI();
}

async function sendParticipantHeartbeat() {
  if (!STATE.roomCode) return;
  const reportedMode = isIOSSpatialActive() ? 'ios_xr' : STATE.mode;
  const entry = {
    roomCode: STATE.roomCode, deviceId: STATE.deviceId, deviceName: STATE.deviceName,
    deviceType: isHost() ? 'host' : STATE.viewerDevice, role: STATE.role, mode: reportedMode, lastSeen: Date.now()
  };
  if (fbDb && STATE.userId) {
    try { await fbFns.setDoc(peerDocRef(STATE.roomCode, STATE.deviceId), entry); } catch (_) {}
  } else {
    const room = localRooms.get(STATE.roomCode) || { peers: new Map() };
    room.peers.set(entry.deviceId, entry);
    localRooms.set(STATE.roomCode, room);
    renderParticipants(Array.from(room.peers.values()));
    if (localBus) localBus.postMessage({ type: 'peer_hb', entry });
  }
}

function startHeartbeat() {
  clearInterval(hbTimer);
  sendParticipantHeartbeat();
  hbTimer = setInterval(() => {
    sendParticipantHeartbeat();
    if (!fbDb && STATE.roomCode) {
      const room = localRooms.get(STATE.roomCode);
      if (room) {
        const now = Date.now();
        room.peers.forEach((p, id) => { if (id !== STATE.deviceId && now - (p.lastSeen || 0) > 25000) room.peers.delete(id); });
        renderParticipants(Array.from(room.peers.values()));
      }
    }
  }, 8000);
}

function handleLocalBus(msg) {
  if (!msg || !STATE.roomCode) return;
  if (msg.type === 'peer_hb' && msg.entry?.roomCode === STATE.roomCode) {
    const room = localRooms.get(STATE.roomCode) || { peers: new Map() };
    room.peers.set(msg.entry.deviceId, msg.entry);
    localRooms.set(STATE.roomCode, room);
    renderParticipants(Array.from(room.peers.values()));
    if (isHost()) localBus.postMessage({ type: 'room_sync', roomCode: STATE.roomCode, boardConfig: STATE.boardConfig, objects: serializableObjects(), scanMap: STATE.scanMap });
  } else if (msg.type === 'peer_leave' && msg.roomCode === STATE.roomCode) {
    const room = localRooms.get(STATE.roomCode);
    if (room) { room.peers.delete(msg.deviceId); renderParticipants(Array.from(room.peers.values())); }
  } else if (msg.type === 'room_sync' && msg.roomCode === STATE.roomCode && !isHost()) {
    applyRemoteRoomData(msg);
  }
}

function boardConfigDiffers(remoteCfg, localCfg) {
  if (!remoteCfg || !localCfg) return true;
  return (
    Math.abs((Number(remoteCfg.sheetW_mm) || 297) - (Number(localCfg.sheetW_mm) || 297)) > 0.05 ||
    Math.abs((Number(remoteCfg.sheetH_mm) || 210) - (Number(localCfg.sheetH_mm) || 210)) > 0.05 ||
    Math.abs((Number(remoteCfg.squareMM) || 40) - (Number(localCfg.squareMM) || 40)) > 0.05 ||
    Math.abs((Number(remoteCfg.markerMM) || 30) - (Number(localCfg.markerMM) || 30)) > 0.05
  );
}

// Host is always the single source of truth for board dimensions (immune to device clock skew!)
function applyRemoteRoomData(d) {
  if (d.boardConfig && boardConfigDiffers(d.boardConfig, STATE.boardConfig)) {
    applyBoardConfig(d.boardConfig, { broadcast: false });
    toast(`Board synced: ${(STATE.boardConfig.sheetW_mm / 10).toFixed(1)}×${(STATE.boardConfig.sheetH_mm / 10).toFixed(1)} cm (${STATE.boardConfig.markerCount} markers)`, 'ok');
  }
  if (d.scanMap) {
    const sm = typeof d.scanMap === 'string' ? JSON.parse(d.scanMap) : d.scanMap;
    if (sm && sm.updatedAt !== STATE.scanMap.updatedAt) { STATE.scanMap = sm; rebuildAnchorDots(); }
  }
  if (d.objects) {
    const arr = typeof d.objects === 'string' ? JSON.parse(d.objects) : d.objects;
    if (Array.isArray(arr)) { STATE.objects = arr.slice(0, MAX_OBJECTS); reconcileSceneObjects(); }
  }
}

const serializableObjects = () => STATE.objects.map((o) => ({ ...o, fileData: o.localOnly ? null : o.fileData }));

function syncRoomState() {
  if (!isHost() || !STATE.roomCode) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const payload = {
      hostDeviceId: STATE.deviceId, hostName: STATE.deviceName,
      boardConfig: STATE.boardConfig, objects: JSON.stringify(serializableObjects()),
      scanMap: JSON.stringify(STATE.scanMap), updatedAt: Date.now()
    };
    if (fbDb && STATE.userId) fbFns.setDoc(roomDocRef(STATE.roomCode), payload, { merge: true }).catch(() => {});
    else if (localBus) localBus.postMessage({ type: 'room_sync', roomCode: STATE.roomCode, boardConfig: STATE.boardConfig, objects: serializableObjects(), scanMap: STATE.scanMap });
  }, 65);
}

function subscribeRoom(code) {
  if (fbUnsubRoom) fbUnsubRoom();
  if (fbUnsubPeers) fbUnsubPeers();
  fbUnsubRoom = fbFns.onSnapshot(roomDocRef(code), (snap) => {
    if (!snap.exists() || isHost()) return;
    try { applyRemoteRoomData(snap.data()); } catch (_) {}
  }, (err) => toast('Room sync error: ' + err.message, 'err'));

  fbUnsubPeers = fbFns.onSnapshot(peersColRef(), (qSnap) => {
    const now = Date.now(), active = [];
    qSnap.forEach((docSnap) => {
      const p = docSnap.data();
      if (p && p.roomCode === STATE.roomCode && now - (p.lastSeen || 0) < 35000) active.push(p);
    });
    renderParticipants(active);
  }, (err) => toast('Devices sync error: ' + err.message, 'err'));
}

async function createHostRoom() {
  readDeviceName();
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  STATE.role = 'host'; STATE.roomCode = code;
  knownPeers.clear(); peersReady = false;

  if (await ensureFirebase()) {
    try {
      await fbFns.setDoc(roomDocRef(code), {
        hostDeviceId: STATE.deviceId, hostName: STATE.deviceName,
        boardConfig: STATE.boardConfig, objects: JSON.stringify(serializableObjects()),
        scanMap: JSON.stringify(STATE.scanMap), updatedAt: Date.now()
      });
      subscribeRoom(code);
      toast(`Host Room ${code} created!`, 'ok');
    } catch (err) { toast('Cloud room error: ' + err.message, 'err'); return; }
  } else {
    if ($('sync-status')) { $('sync-status').textContent = 'Local Multi-Tab'; $('sync-status').className = 'badge warn'; }
    localRooms.set(code, { peers: new Map() });
    toast(`Host Room ${code} ready (Local Mode)`, 'ok');
  }
  startHeartbeat();
  STATE.inLobby = false;
  $('entry-lobby').style.display = 'none';
  applyRoleAndDeviceUI();
}

async function joinViewerRoom() {
  readDeviceName();
  const code = ($('inp-lobby-code')?.value || '').trim().toUpperCase();
  if (code.length < 4) { toast('Enter a valid 6-character Room Code', 'warn'); return; }
  STATE.viewerDevice = window.SELECTED_VIEWER_DEVICE || 'phone';
  knownPeers.clear(); peersReady = false;

  if (await ensureFirebase()) {
    try {
      const snap = await fbFns.getDoc(roomDocRef(code));
      if (!snap.exists()) { toast(`Room "${code}" not found`, 'err'); return; }
      const d = snap.data();
      STATE.roomCode = code;
      STATE.role = (d.hostDeviceId && d.hostDeviceId === STATE.deviceId) ? 'host' : 'viewer';
      // Immediately apply Host's board dimensions & 3D objects before camera starts!
      if (!isHost()) {
        try { applyRemoteRoomData(d); } catch (_) {}
      }
      subscribeRoom(code);
      toast(isHost() ? `Rejoined ${code} as Host` : `Joined ${code} as Viewer (${DEV_LABELS[STATE.viewerDevice]})`, 'ok');
    } catch (err) { toast('Join failed: ' + err.message, 'err'); return; }
  } else {
    STATE.roomCode = code; STATE.role = 'viewer';
    if ($('sync-status')) { $('sync-status').textContent = 'Local Multi-Tab'; $('sync-status').className = 'badge warn'; }
    localRooms.set(code, { peers: new Map() });
    toast(`Joined ${code} as Viewer (${DEV_LABELS[STATE.viewerDevice]})`, 'ok');
  }
  startHeartbeat();
  STATE.inLobby = false;
  $('entry-lobby').style.display = 'none';
  applyRoleAndDeviceUI();
}

function cleanupPresence() {
  clearInterval(hbTimer);
  if (STATE.roomCode) {
    if (fbDb && STATE.userId) fbFns.deleteDoc(peerDocRef(STATE.roomCode, STATE.deviceId)).catch(() => {});
    else if (localBus) localBus.postMessage({ type: 'peer_leave', roomCode: STATE.roomCode, deviceId: STATE.deviceId });
  }
}

async function leaveRoomToLobby() {
  if (WebXRStudio.isActive()) {
    STATE.mode = 'sim';
    await WebXRStudio.stop();
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  cleanupPresence();
  if (fbUnsubRoom) { fbUnsubRoom(); fbUnsubRoom = null; }
  if (fbUnsubPeers) { fbUnsubPeers(); fbUnsubPeers = null; }
  if (STATE.mode !== 'sim') switchToSim();
  STATE.roomCode = null; STATE.inLobby = true;
  knownPeers.clear(); peersReady = false;
  $('entry-lobby').style.display = 'flex';
  toast('Returned to Room Lobby', 'warn');
}
window.addEventListener('pagehide', cleanupPresence);

hooks.syncRoomState = syncRoomState;
hooks.sendParticipantHeartbeat = sendParticipantHeartbeat;

/* =========================================================================
   2. UNIFIED SPATIAL XR (ANDROID ARCORE XR + IPHONE SPATIAL XR & QUICK LOOK)
   ========================================================================= */
const INFERNO_LABELS = { off: '🔥 Inferno: OFF', pip: '🔥 Inferno: PiP', split: '🔥 Inferno: Split', overlay: '🔥 Inferno: Overlay' };

let btnModeXR = null;
let btnTopDepth = null;
let btnTopInferno = null;
let badgeDepthStatus = null;
let badgeXRStatus = null;
let btnPanelDepth = null;
let btnPanelXR = null;

// Floating iOS / Universal Spatial XR Toolbar (visible to BOTH Host & iPhone Viewers!)
let iosBar = null;
let iosStatusTxt = null;
let btnIosDepth = null;

function ensureIOSSpatialBar() {
  if (iosBar) return;
  iosBar = document.createElement('div');
  iosBar.id = 'ios-spatial-bar';
  iosBar.style.cssText = [
    'position:fixed', 'top:96px', 'left:50%', 'transform:translateX(-50%)',
    'z-index:38', 'display:none', 'flex-wrap:wrap', 'align-items:center', 'justify-content:center',
    'gap:6px', 'padding:7px 10px', 'border-radius:16px', 'max-width:94vw',
    'background:rgba(6,10,20,0.88)', 'border:1px solid rgba(34,211,238,0.55)',
    'backdrop-filter:blur(10px)', 'box-shadow:0 12px 30px rgba(0,0,0,0.55)'
  ].join(';');

  const qlBtnHtml = isIOSDevice()
    ? '<button id="btn-ios-quicklook" class="btn sm indigo" type="button">🍎 AR Quick Look</button>'
    : '';

  iosBar.innerHTML = `
    <span id="ios-xr-pill" class="mono" style="font-size:11px;font-weight:700;color:#67e8f9;padding:0 4px;">⚡ Spatial XR</span>
    <button id="btn-ios-depth" class="btn sm" type="button">🧠 AI Depth</button>
    ${qlBtnHtml}
    <button id="btn-ios-rescan" class="btn sm" type="button">🔄 Re-Scan</button>
    <button id="btn-ios-exit" class="btn sm danger" type="button">✕ Exit</button>
  `;
  $('app-root')?.appendChild(iosBar);

  iosStatusTxt = $('ios-xr-pill');
  btnIosDepth = $('btn-ios-depth');

  btnIosDepth?.addEventListener('click', toggleAIDepth);
  $('btn-ios-quicklook')?.addEventListener('click', launchAppleQuickLookUSDZ);
  $('btn-ios-rescan')?.addEventListener('click', resetIOSGyroHold);
  $('btn-ios-exit')?.addEventListener('click', () => {
    stopIOSSpatialXR();
    toast('Exited Spatial XR Mode', 'info');
  });
}

function updateIOSSpatialBarUI() {
  if (!iosBar) return;
  const st = getIOSGyroHoldStatus();
  const show = st.active && STATE.mode === 'ar';
  iosBar.style.display = show ? 'flex' : 'none';
  if (!show) return;

  if (iosStatusTxt) {
    if (st.gyroHolding) {
      iosStatusTxt.textContent = '🌀 Gyro Hold (Off-Board)';
      iosStatusTxt.style.color = '#fde68a';
    } else if (STATE.arLocked) {
      iosStatusTxt.textContent = st.imuHasFullQuat
        ? `🏁 Board + Gyro Locked (${STATE.markerCount})`
        : `🏁 Board Locked (${STATE.markerCount})`;
      iosStatusTxt.style.color = '#6ee7b7';
    } else {
      iosStatusTxt.textContent = '🏁 Point at ChArUco Board…';
      iosStatusTxt.style.color = '#67e8f9';
    }
  }
  if (btnIosDepth) {
    const aiOn = AIDepthEngine.isEnabled();
    btnIosDepth.classList.toggle('active', aiOn);
    btnIosDepth.textContent = AIDepthEngine.isLoading() ? '🧠 Loading…' : (aiOn ? '🧠 Depth: ON' : '🧠 AI Depth');
  }
}

async function safeSwitchToSim() {
  if (WebXRStudio.isActive()) {
    STATE.mode = 'sim';
    await WebXRStudio.stop();
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  switchToSim();
}

async function safeStartARCam() {
  if (WebXRStudio.isActive()) {
    STATE.mode = 'ar';
    await WebXRStudio.stop();
    return;
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  await startARCam();
}

async function safeStartVRMode() {
  if (WebXRStudio.isActive()) {
    STATE.mode = 'vr';
    await WebXRStudio.stop();
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  await startVRMode();
}

// Smart Cross-Platform Spatial XR Toggle: Android -> WebXR ARCore | iPhone -> iOS Spatial XR!
async function toggleSpatialXRMode() {
  if (WebXRStudio.isActive()) {
    await WebXRStudio.stop();
    updateDepthUI();
    return;
  }
  if (isIOSSpatialActive()) {
    stopIOSSpatialXR();
    updateDepthUI();
    toast('Exited Spatial XR Mode', 'info');
    return;
  }

  const xrOk = await WebXRStudio.checkSupport();
  if (xrOk) {
    await WebXRStudio.start(stepSceneObjects);
  } else {
    ensureIOSSpatialBar();
    await startIOSSpatialXR();
  }
  updateDepthUI();
}

function mountHybridDepthUI() {
  ensureIOSSpatialBar();

  const modeSeg = $('btn-mode-ar')?.parentElement;
  if (modeSeg && !$('btn-mode-xr')) {
    btnModeXR = document.createElement('button');
    btnModeXR.id = 'btn-mode-xr';
    btnModeXR.textContent = '⚡ Spatial XR';
    btnModeXR.title = 'Android: 60 FPS ARCore SLAM + Depth | iPhone: ChArUco + Gyro Hold + Quick Look';
    btnModeXR.addEventListener('click', toggleSpatialXRMode);
    modeSeg.appendChild(btnModeXR);
  }

  const rightHud = $('btn-overlay')?.parentElement;
  if (rightHud && !$('btn-ai-depth')) {
    btnTopDepth = document.createElement('button');
    btnTopDepth.id = 'btn-ai-depth';
    btnTopDepth.className = 'btn sm';
    btnTopDepth.textContent = '🧠 AI Depth';
    btnTopDepth.title = 'Real-World Occlusion via Depth Anything V2';
    btnTopDepth.addEventListener('click', toggleAIDepth);
    rightHud.appendChild(btnTopDepth);

    btnTopInferno = document.createElement('button');
    btnTopInferno.id = 'btn-inferno-view';
    btnTopInferno.className = 'btn sm hidden';
    btnTopInferno.textContent = '🔥 Inferno: OFF';
    btnTopInferno.title = 'Cycle Inferno Depth View (Off -> PiP -> Split -> Overlay)';
    btnTopInferno.addEventListener('click', cycleInfernoView);
    rightHud.appendChild(btnTopInferno);
  }

  const paneSpatial = $('pane-spatial');
  if (paneSpatial && !$('card-ai-depth')) {
    const card = document.createElement('div');
    card.id = 'card-ai-depth';
    card.className = 'card';
    card.innerHTML = `
      <div class="card-t">
        <span>⚡ Path 3 Hybrid Spatial XR &amp; Depth Engine</span>
        <span id="badge-xr-status" class="badge">Checking…</span>
      </div>
      <div class="row">
        <button id="btn-panel-xr" class="btn emerald sm" style="flex:1;">⚡ Launch Spatial XR</button>
        <button id="btn-panel-quicklook" class="btn indigo sm" title="Open in Apple native ARKit Quick Look (.usdz)">🍎 Quick Look (.usdz)</button>
      </div>
      <div style="height:1px;background:rgba(148,163,184,0.16);margin:2px 0;"></div>
      <div class="card-t">
        <span>🧠 Tier 2: Depth Anything V2 AI (Android, iPhone &amp; VR)</span>
        <span id="badge-ai-depth" class="badge">Off</span>
      </div>
      <div class="row">
        <button id="btn-panel-aidepth" class="btn primary sm" style="flex:1;">Enable AI Depth (~27MB)</button>
        <button id="btn-depth-recal" class="btn sm">🎯 Recalibrate</button>
      </div>
      <div class="row">
        <span class="muted" style="min-width:74px;">🔥 Inferno:</span>
        <button class="btn sm inf-mode active" data-inf="off">Off</button>
        <button class="btn sm inf-mode" data-inf="pip">PiP</button>
        <button class="btn sm inf-mode" data-inf="split">Split</button>
        <button class="btn sm inf-mode" data-inf="overlay">Overlay</button>
      </div>
      <div class="grid-2">
        <label class="sl-row">
          <span>Bias</span>
          <input id="sl-depth-bias" type="range" min="-4" max="8" step="0.5" value="2.2" />
          <span id="val-depth-bias" class="sl-val">+2.2 cm</span>
        </label>
        <label class="sl-row">
          <span>Scale</span>
          <input id="sl-depth-scale" type="range" min="0.6" max="1.6" step="0.05" value="1.0" />
          <span id="val-depth-scale" class="sl-val">1.00x</span>
        </label>
      </div>
      <div class="muted">
        <b>Android:</b> 60 FPS ARCore SLAM + ChArUco Board Auto-Lock + Hardware Depth. <b>iPhone:</b> ChArUco + 3-DoF Gyro Hold + AI Depth + optional <b>🍎 Apple Quick Look</b>.
      </div>
    `;
    paneSpatial.insertBefore(card, paneSpatial.firstChild);

    badgeXRStatus = $('badge-xr-status');
    btnPanelXR = $('btn-panel-xr');
    badgeDepthStatus = $('badge-ai-depth');
    btnPanelDepth = $('btn-panel-aidepth');

    bind('btn-panel-xr', 'click', toggleSpatialXRMode);
    bind('btn-panel-quicklook', 'click', launchAppleQuickLookUSDZ);
    bind('btn-panel-aidepth', 'click', toggleAIDepth);
    bind('btn-depth-recal', 'click', () => AIDepthEngine.resetCalibration());

    card.querySelectorAll('.inf-mode').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.inf || 'off';
        if (mode !== 'off' && !AIDepthEngine.isEnabled()) {
          await toggleAIDepth();
          if (!AIDepthEngine.isEnabled()) return;
        }
        DepthOcclusion.setInfernoMode(mode);
        updateDepthUI();
      });
    });

    bind('sl-depth-bias', 'input', (e) => {
      const v = parseFloat(e.target.value);
      DepthOcclusion.setBiasCm(v);
      if ($('val-depth-bias')) $('val-depth-bias').textContent = `${v >= 0 ? '+' : ''}${v.toFixed(1)} cm`;
    });

    bind('sl-depth-scale', 'input', (e) => {
      const v = parseFloat(e.target.value);
      AIDepthEngine.setManualScale(v);
      if ($('val-depth-scale')) $('val-depth-scale').textContent = `${v.toFixed(2)}x`;
    });
  }

  WebXRStudio.setStatusListener((st) => {
    if (badgeXRStatus) {
      if (st.active) {
        badgeXRStatus.textContent = st.boardLocked ? 'ARCore Board SLAM' : (st.hasLiveDepth ? 'ARCore Depth Active' : 'ARCore SLAM Active');
        badgeXRStatus.className = 'badge ok';
      } else if (isIOSSpatialActive()) {
        badgeXRStatus.textContent = 'iOS Spatial XR Active';
        badgeXRStatus.className = 'badge ok';
      } else if (st.supported) {
        badgeXRStatus.textContent = 'ARCore Ready';
        badgeXRStatus.className = 'badge cyan';
      } else if (st.checked) {
        badgeXRStatus.textContent = isIOSDevice() ? 'iOS Spatial Ready' : 'Spatial Gyro Ready';
        badgeXRStatus.className = 'badge cyan';
      }
    }
    if (btnPanelXR) {
      const anySpatial = st.active || isIOSSpatialActive();
      btnPanelXR.textContent = anySpatial
        ? '✕ Exit Spatial XR Mode'
        : (st.supported ? '⚡ Launch ARCore XR (60 FPS SLAM + Board)' : (isIOSDevice() ? '⚡ Launch iOS Spatial XR (Board + Gyro)' : '⚡ Launch Spatial XR (Board + Gyro)'));
    }
    updateDepthUI();
  });

  AIDepthEngine.setStatusListener((st) => {
    if (badgeDepthStatus) {
      badgeDepthStatus.textContent = st.text;
      badgeDepthStatus.className = st.badgeClass;
    }
    if (btnTopDepth) {
      btnTopDepth.textContent = st.loading ? `🧠 ${st.text}` : (st.enabled ? '🧠 AI Depth: ON' : '🧠 AI Depth');
      btnTopDepth.classList.toggle('active', st.enabled || st.loading);
    }
    if (btnPanelDepth) {
      btnPanelDepth.textContent = st.loading ? st.text : (st.enabled ? 'Disable AI Depth' : 'Enable AI Depth (~27MB)');
    }
    updateDepthUI();
  });

  WebXRStudio.checkSupport();
}

function updateDepthUI() {
  const xrOn = WebXRStudio.isActive();
  const iosOn = isIOSSpatialActive();
  const aiOn = AIDepthEngine.isEnabled();
  const inf = DepthOcclusion.getInfernoMode();

  if (btnTopDepth) btnTopDepth.classList.toggle('hidden', xrOn);
  if (btnTopInferno) {
    btnTopInferno.classList.toggle('hidden', xrOn || !aiOn || STATE.mode !== 'ar');
    btnTopInferno.textContent = INFERNO_LABELS[inf] || '🔥 Inferno';
    btnTopInferno.classList.toggle('active', inf !== 'off');
  }
  if (btnModeXR) {
    btnModeXR.classList.toggle('active', xrOn || iosOn);
    btnModeXR.style.opacity = '1';
  }
  if (badgeXRStatus && iosOn && !xrOn) {
    badgeXRStatus.textContent = 'iOS Spatial XR Active';
    badgeXRStatus.className = 'badge ok';
  }
  if (btnPanelXR && !xrOn) {
    btnPanelXR.textContent = iosOn
      ? '✕ Exit Spatial XR Mode'
      : (WebXRStudio.isSupported() ? '⚡ Launch ARCore XR (60 FPS SLAM + Board)' : (isIOSDevice() ? '⚡ Launch iOS Spatial XR (Board + Gyro)' : '⚡ Launch Spatial XR (Board + Gyro)'));
  }
  document.querySelectorAll('.inf-mode').forEach((b) => {
    b.classList.toggle('active', b.dataset.inf === inf);
  });
  updateIOSSpatialBarUI();
}

async function toggleAIDepth() {
  if (AIDepthEngine.isLoading()) return;
  if (WebXRStudio.isActive()) {
    toast('ARCore Hardware Depth is already active in XR Mode!', 'info');
    return;
  }
  if (!AIDepthEngine.isEnabled() && !isARTrackingMode()) {
    await startARCam();
    if (!isARTrackingMode()) return;
  }
  await AIDepthEngine.toggle();
  updateDepthUI();
}

function cycleInfernoView() {
  if (!AIDepthEngine.isEnabled()) return;
  const next = DepthOcclusion.cycleInfernoMode();
  updateDepthUI();
  toast(INFERNO_LABELS[next] || 'Inferno updated', 'ok');
}

hooks.updateDepthUI = updateDepthUI;

/* =========================================================================
   3. UI BINDINGS & STAGE 1 ACTION BRIDGE
   ========================================================================= */
Object.assign(window.AR_ACTIONS, {
  createHostRoom, joinViewerRoom,
  switchToSim: safeSwitchToSim,
  startARCam: safeStartARCam,
  startVRMode: safeStartVRMode,
  setSimOrbit, setSimEdit, flipCam, toggleOverlay, toggleGravity, toggleGestures, toggleARScreen
});

const swBox = $('color-swatches');
if (swBox) {
  swBox.innerHTML = COLORS.map((c) => `<button type="button" class="swatch" data-col="${c}" style="background:${c}"></button>`).join('');
  swBox.querySelectorAll('.swatch').forEach((s) => s.addEventListener('click', () => {
    const sel = getSelectedObj(); if (!isHost() || !sel) return;
    sel.color = s.dataset.col; reconcileSceneObjects(); renderObjList(); syncSlidersFromSelected(); syncRoomState();
  }));
}

document.querySelectorAll('.preset-add').forEach((b) => b.addEventListener('click', () => {
  const names = { gyro: 'Gyro-Core', pavilion: 'Pavilion', atom: 'Solar Atom', drone: 'Cyber Drone' };
  addSceneObject({ kind: 'preset', modelId: b.dataset.preset, name: names[b.dataset.preset] || 'Model' });
}));
bind('btn-text3d', 'click', () => {
  const inp = $('inp-text3d'), p = parseText3D(inp.value);
  if (!p) { toast('Try: red sphere, glass cube, gold pyramid, table, rocket', 'warn'); return; }
  addSceneObject({ kind: 'text3d', name: p.label, modelId: p.shape, spec: p, color: p.color, sc: p.sc, wf: p.wf, spin: false });
  inp.value = '';
});
bind('inp-text3d', 'keydown', (e) => { if (e.key === 'Enter') $('btn-text3d')?.click(); });

bind('inp-file3d', 'change', async (e) => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f || !isHost()) return;
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  if (!['glb', 'gltf', 'obj', 'stl'].includes(ext)) { toast('Use .glb, .gltf, .obj, or .stl', 'warn'); return; }
  try {
    const buf = await f.arrayBuffer();
    const localOnly = buf.byteLength > MAX_SYNC_BYTES;
    let fileData = null;
    if (!localOnly) {
      const bytes = new Uint8Array(buf); let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      fileData = btoa(bin);
    }
    const id = uidGen('mod');
    if (localOnly) localBlobCache.set(id, buf);
    addSceneObject({ id, kind: 'custom_file', name: f.name.slice(0, 22), modelId: ext, fileExt: ext, fileData, localOnly, spin: false });
  } catch (_) { toast('Failed to load 3D file', 'err'); }
});

bind('btn-url3d', 'click', () => {
  const inp = $('inp-url3d'), url = (inp.value || '').trim();
  if (!/^https?:\/\//i.test(url)) { toast('Enter a valid https:// 3D URL', 'warn'); return; }
  const clean = url.split('?')[0], ext = (clean.split('.').pop() || 'glb').toLowerCase();
  if (!['glb', 'gltf', 'obj', 'stl'].includes(ext)) { toast('URL must end in .glb, .gltf, .obj, or .stl', 'warn'); return; }
  addSceneObject({ kind: 'custom_url', name: (clean.split('/').pop() || 'URL Model').slice(0, 22), modelId: ext, url, fileExt: ext, spin: false });
  inp.value = '';
});

['px', 'py', 'pz', 'rx', 'ry', 'rz', 'sc'].forEach((k) => {
  bind('sl-' + k, 'input', (e) => {
    const sel = getSelectedObj(); if (!isHost() || !sel) return;
    sel[k] = parseFloat(e.target.value);
    syncSlidersFromSelected(); syncRoomState();
  });
});
bind('sl-fov', 'input', (e) => { STATE.fovDeg = parseInt(e.target.value, 10); $('val-fov').textContent = `${STATE.fovDeg}°`; updateCameraProjection(); });
bind('btn-spin', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; s.spin = !s.spin; syncSlidersFromSelected(); syncRoomState(); });
bind('btn-wire', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; s.wf = !s.wf; reconcileSceneObjects(); syncSlidersFromSelected(); syncRoomState(); });
bind('btn-explode', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; s.ex = s.ex > 0.5 ? 0 : 1; syncSlidersFromSelected(); syncRoomState(); });
bind('btn-obj-reset', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; Object.assign(s, { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, sc: 1, ex: 0 }); syncSlidersFromSelected(); syncRoomState(); });

document.querySelectorAll('.board-preset').forEach((b) => b.addEventListener('click', () => {
  if (!isHost()) return;
  if (applyBoardConfig({ sheetW_mm: parseFloat(b.dataset.w) * 10, sheetH_mm: parseFloat(b.dataset.h) * 10 })) toast(`Board set to ${b.textContent}`, 'ok');
}));
bind('btn-apply-board', 'click', () => {
  if (!isHost()) return;
  const w = parseFloat($('inp-bw').value), h = parseFloat($('inp-bh').value);
  if (applyBoardConfig({ sheetW_mm: w * 10, sheetH_mm: h * 10 })) toast(`Board updated (${STATE.boardConfig.cols}×${STATE.boardConfig.rows})`, 'ok');
});
bind('btn-print-board', 'click', printExactBoard);
bind('btn-fs-board', 'click', () => {
  refreshFullscreenSVG();
  const m = $('fullscreen-board-modal'); m.style.display = 'flex';
  m.requestFullscreen?.().catch(() => {});
});
bind('btn-close-fs', 'click', () => {
  $('fullscreen-board-modal').style.display = 'none';
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
});
bind('btn-dl-svg', 'click', () => {
  const blob = new Blob([generateCharucoSVG(STATE.boardConfig, true)], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = `ChArUco_${STATE.boardConfig.sheetW_mm.toFixed(0)}x${STATE.boardConfig.sheetH_mm.toFixed(0)}mm.svg`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Downloaded Vector SVG', 'ok');
});
bind('btn-dl-png', 'click', () => {
  const a = document.createElement('a');
  a.href = masterBoardCanvas.toDataURL('image/png');
  a.download = `ChArUco_${STATE.boardConfig.sheetW_mm.toFixed(0)}x${STATE.boardConfig.sheetH_mm.toFixed(0)}mm.png`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  toast('Downloaded PNG', 'ok');
});

bind('btn-scan-toggle', 'click', () => { STATE.scanActive = !STATE.scanActive; $('btn-scan-toggle').textContent = STATE.scanActive ? 'Pause Scan' : 'Start 360° Scan'; });
bind('btn-scan-reset', 'click', () => { STATE.scanActive = false; STATE.scanMap = { sectors: Array(8).fill(false), anchors: [], updatedAt: Date.now() }; rebuildAnchorDots(); renderRadarSVG(); syncRoomState(); });
bind('btn-map-sync', 'click', () => { syncRoomState(); toast('360° Map synced to room', 'ok'); });
bind('btn-panel-gravity', 'click', toggleGravity);

bind('btn-copy-code', 'click', () => { if (STATE.roomCode) copyText(STATE.roomCode, 'Room Code'); });
bind('btn-copy-link', 'click', () => {
  if (!STATE.roomCode) return;
  const u = new URL(window.location.href); u.searchParams.set('room', STATE.roomCode);
  copyText(u.toString(), 'Invite Link');
});
bind('btn-room-leave', 'click', leaveRoomToLobby);
bind('sl-vr-ipd', 'input', (e) => {
  STATE.ipdMm = Number(e.target.value);
  stereoCam.eyeSep = STATE.ipdMm * 0.001;
  if ($('val-vr-ipd')) $('val-vr-ipd').textContent = `${STATE.ipdMm} mm`;
});

bind('btn-panel-gestures', 'click', toggleGestures);
bind('btn-hand-occl', 'click', () => {
  STATE.handOcclOn = !STATE.handOcclOn;
  $('btn-hand-occl').textContent = `Occlusion: ${STATE.handOcclOn ? 'ON' : 'OFF'}`;
  $('btn-hand-occl').classList.toggle('active', STATE.handOcclOn);
});
bind('btn-hand-dbg', 'click', () => {
  STATE.handDebug = !STATE.handDebug;
  handJointMat.colorWrite = STATE.handDebug;
  $('btn-hand-dbg').textContent = `Debug Spheres: ${STATE.handDebug ? 'ON' : 'OFF'}`;
  $('btn-hand-dbg').classList.toggle('active', STATE.handDebug);
});
bind('btn-panel-arscreen', 'click', toggleARScreen);
bind('btn-ar-closer', 'click', () => { if (!STATE.arScreenOn) toggleARScreen(); SpatialOS.resetPanelTransform(); });
bind('btn-ar-kb', 'click', () => { if (!STATE.arScreenOn) toggleARScreen(); SpatialOS.toggleKeyboard(); });
bind('btn-gaze-pinch', 'click', () => {
  STATE.gazePinchOn = !STATE.gazePinchOn;
  $('btn-gaze-pinch').textContent = `Gaze+Pinch: ${STATE.gazePinchOn ? 'ON' : 'OFF'}`;
  $('btn-gaze-pinch').classList.toggle('active', STATE.gazePinchOn);
  updateGazeDotsUI();
});
bind('btn-gaze-dwell', 'click', () => {
  STATE.gazeDwellOn = !STATE.gazeDwellOn;
  $('btn-gaze-dwell').textContent = `1s Gaze Dwell: ${STATE.gazeDwellOn ? 'ON' : 'OFF'}`;
  $('btn-gaze-dwell').classList.toggle('active', STATE.gazeDwellOn);
});

/* =========================================================================
   4. SHARED SCENE OBJECT STEPPER + REAL-TIME RENDER & TRACKING LOOP
   ========================================================================= */
const lerpDeg = (cur, tgt, k) => cur + (((tgt - cur + 540) % 360) - 180) * k;

function stepSceneObjects(dt, now) {
  let selRt = null;
  for (const o of STATE.objects) {
    const rt = objectRuntimes.get(o.id); if (!rt) continue;
    const d = rt.disp, k = 0.28;
    d.px += (o.px - d.px) * k;
    d.py += (o.py - d.py) * k;
    d.pz += (o.pz - d.pz) * k;
    d.rx = lerpDeg(d.rx, o.rx, k);
    d.ry = lerpDeg(d.ry, o.ry, k);
    d.rz = lerpDeg(d.rz, o.rz, k);
    d.sc += (o.sc - d.sc) * k;
    d.ex += (o.ex - d.ex) * 0.16;
    if (o.spin) rt.spin += dt * 0.65;

    rt.pivot.position.set(d.px * 0.001, d.py * 0.001, d.pz * 0.001);
    rt.pivot.rotation.set((d.rx * Math.PI) / 180, (d.ry * Math.PI) / 180 + rt.spin, (d.rz * Math.PI) / 180);
    rt.pivot.scale.setScalar(d.sc);
    for (const a of rt.anim) { a.m.rotation.x += a.sx * dt; a.m.rotation.y += a.sy * dt; a.m.rotation.z += a.sz * dt; }
    for (const m of rt.exp) m.position.copy(m.userData.rest).addScaledVector(m.userData.exp, d.ex);
    if (o.id === STATE.selectedId) selRt = rt;
  }

  if (selRt && selectionRing.visible) {
    selectionRing.position.set(selRt.pivot.position.x, 0.0012, selRt.pivot.position.z);
    selectionRing.scale.setScalar(clamp(selRt.disp.sc, 0.5, 2.0) * (1 + Math.sin(now * 0.006) * 0.06));
  }
}

let frameIdx = 0, lastT = performance.now(), fpsN = 0, fpsLast = performance.now();

function animate(now) {
  requestAnimationFrame(animate);

  if (WebXRStudio.isActive()) {
    lastT = now;
    return;
  }

  frameIdx++;
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  fpsN++;
  if (now - fpsLast >= 550) {
    STATE.liveFps = Math.round((fpsN * 1000) / (now - fpsLast));
    fpsN = 0; fpsLast = now;
    if ($('badge-perf')) $('badge-perf').textContent = `${STATE.liveFps} FPS`;
    if ($('badge-diag')) $('badge-diag').textContent = `Markers: ${STATE.markerCount}`;
  }

  // 1. Camera / AR Tracking / iOS Gyro Off-Board Hold / Hand AI / Depth Anything V2
  if (STATE.mode === 'sim') {
    controls.update();
    STATE.currentAzimuthDeg = (((Math.atan2(camera.position.x, camera.position.z) * 180) / Math.PI) + 360) % 360;
    if (STATE.gesturesOn && isHost()) {
      try { handEngine.run(camVideo, now); } catch (_) {}
      try { drawOverlay2D(); } catch (_) {}
    }
  } else if (isARTrackingMode()) {
    const runHands = STATE.gesturesOn && isHost() && (frameIdx % 2 === 1);
    const runCharuco = !STATE.gesturesOn || (frameIdx % 2 === 0);

    if (runHands) {
      try { handEngine.run(camVideo, now); } catch (_) {}
    }

    if (runCharuco && !STATE.poseSoftLocked) {
      try {
        const res = tracker.processFrame(camVideo, STATE.fovDeg);
        const szChg = res.w > 0 && (res.w !== STATE.lastTrackerRes.w || res.h !== STATE.lastTrackerRes.h);
        STATE.lastTrackerRes = res;
        if (szChg) updateCameraProjection();
        STATE.markerCount = res.detected.length;

        if (res.pose) {
          STATE.arLocked = true; STATE.lastLockTime = now;
          applyPoseFusion(res.pose.position, res.pose.quaternion);
          recordIOSGyroAnchor(STATE.smoothPos, STATE.smoothQuat);
          anchorGroup.position.copy(STATE.smoothPos);
          anchorGroup.quaternion.copy(STATE.smoothQuat);
          const camLoc = STATE.smoothPos.clone().negate().applyQuaternion(STATE.smoothQuat.clone().invert());
          STATE.currentAzimuthDeg = (((Math.atan2(camLoc.x, camLoc.z) * 180) / Math.PI) + 360) % 360;
        } else if (now - STATE.lastLockTime > 320) {
          if (isIOSSpatialActive() && applyIOSGyroHold()) {
            STATE.arLocked = false;
            anchorGroup.position.copy(STATE.smoothPos);
            anchorGroup.quaternion.copy(STATE.smoothQuat);
          } else {
            STATE.arLocked = false; STATE.hasSmoothPose = false;
          }
        }
        updateVisibilityGate(); updateModeButtons();
        if (isIOSSpatialActive() && frameIdx % 6 === 0) updateIOSSpatialBarUI();
      } catch (_) {}
    } else if (STATE.poseSoftLocked && STATE.hasSmoothPose) {
      anchorGroup.position.copy(STATE.smoothPos);
      anchorGroup.quaternion.copy(STATE.smoothQuat);
    }

    // Background Depth Anything V2 inference + ChArUco Metric Disparity Auto-Calibration
    try {
      AIDepthEngine.tick(camVideo, anchorGroup, camera, now);
    } catch (_) {}

    if (STATE.mode === 'ar') {
      try { drawOverlay2D(); } catch (_) {}
      try { DepthOcclusion.renderInfernoOverlay(camVideo); } catch (_) {}
    } else if (STATE.mode === 'vr' && camVideo.readyState >= 2) {
      const sw = window.innerWidth, sh = window.innerHeight, hw = Math.floor(sw * 0.5);
      if (stereoVidCanvas.width !== sw || stereoVidCanvas.height !== sh) {
        stereoVidCanvas.width = sw; stereoVidCanvas.height = sh;
      }
      const mir = STATE.facing === 'user';
      drawCoverStereoEye(stereoVidCtx, camVideo, 0, 0, hw, sh, mir);
      drawCoverStereoEye(stereoVidCtx, camVideo, hw, 0, sw - hw, sh, mir);
    }
  }

  // 2. 360° Scan Update
  STATE.currentSectorIdx = Math.floor(STATE.currentAzimuthDeg / 45) % 8;
  if (STATE.scanActive && isHost() && (STATE.mode === 'sim' || STATE.arLocked)) captureScanSector();
  if (frameIdx % 6 === 0 && $('pane-scan')?.classList.contains('active')) renderRadarSVG();

  // 3. Animate Scene Objects
  stepSceneObjects(dt, now);

  // 4. Spatial AR Panels Cursor & Smooth Damping
  try {
    SpatialOS.updateGaze(now);
    SpatialOS.updateSmooth(dt);
  } catch (_) {}

  // 5. Render Mono or Side-by-Side AR-Passthrough Stereo VR (With Shared Z-Buffer Occlusion)
  try {
    if (STATE.mode === 'vr') {
      const sw = window.innerWidth, sh = window.innerHeight, hw = Math.floor(sw * 0.5);
      camera.updateMatrixWorld();
      stereoCam.aspect = 0.5;
      stereoCam.update(camera);
      renderer.setScissorTest(true);

      renderer.setViewport(0, 0, hw, sh); renderer.setScissor(0, 0, hw, sh);
      DepthOcclusion.syncForViewport(hw, sh, camVideo, camera);
      renderer.render(scene, stereoCam.cameraL);

      renderer.setViewport(hw, 0, sw - hw, sh); renderer.setScissor(hw, 0, sw - hw, sh);
      DepthOcclusion.syncForViewport(sw - hw, sh, camVideo, camera);
      renderer.render(scene, stereoCam.cameraR);

      renderer.setScissorTest(false);
    } else {
      DepthOcclusion.syncForViewport(window.innerWidth, window.innerHeight, camVideo, camera);
      renderer.render(scene, camera);
    }
  } catch (_) {}
}

/* =========================================================================
   5. SAFE BOOTSTRAP
   ========================================================================= */
function bootApp() {
  try {
    if ($('inp-lobby-name')) $('inp-lobby-name').value = STATE.deviceName;
    if ($('lobby-dev-id-tag')) $('lobby-dev-id-tag').textContent = `ID: ${STATE.deviceId.slice(-6).toUpperCase()}`;
    mountHybridDepthUI();
    onResize();
    applyBoardConfig(STATE.boardConfig, { broadcast: false });
    addSceneObject({ name: 'Gyro-Core', kind: 'preset', modelId: 'gyro', color: '#22d3ee' }, true);
    renderRadarSVG();
    updateVisibilityGate();
    updateModeButtons();
    updateHandAIUI();
    updateDepthUI();
    const r = new URLSearchParams(window.location.search).get('room');
    if (r && $('inp-lobby-code')) {
      $('inp-lobby-code').value = r.trim().toUpperCase();
      toast(`Room ${r.toUpperCase()} pre-filled — select your device & tap Join`, 'ok');
    }
    window.__APP_BOOTED__ = true;
    $('boot-error-banner')?.classList.add('hidden');
    requestAnimationFrame(animate);
  } catch (err) {
    console.error('Boot error:', err);
    if (typeof window.showBootError === 'function') window.showBootError('Startup error: ' + err.message);
  }
}

if (document.readyState === 'complete') bootApp();
else window.addEventListener('load', bootApp);
