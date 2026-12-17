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
  ovCanvas, ovCtx, stereoVidCanvas, stereoVidCtx, camVideo, renderer, scene, camera, stereoCam, controls,
  anchorGroup, selectionRing, handJointMat,
  isIOSDevice, isIOSSpatialActive, startIOSSpatialXR, stopIOSSpatialXR,
  resetIOSGyroHold, recordIOSGyroAnchor, applyIOSGyroHold, getIOSGyroHoldStatus,
  launchAppleQuickLookUSDZ,
  parseText3D, localBlobCache, objectRuntimes,
  reconcileSceneObjects, addSceneObject, renderObjList, syncSlidersFromSelected,
  reconcileSpatialPins, updateRoomScopeUI,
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
import { VoiceAI } from './voice_ai.js';
import { RoomMapper } from './room_mapper.js';
import { TEACHING_MODELS_META } from './teaching_models.js';
import { TeachingHUD } from './teaching_hud.js';
import { ScreenRecorder } from './screen_recorder.js';
import { PeerCam } from './peer_cam.js';
import { StudioFX } from './studio_fx.js';
import { OpticalMirror } from './optical_mirror.js';

MODE_NAMES.xr = 'ARCore XR';
MODE_NAMES.ios_xr = 'Spatial XR';

hooks.onSelectionSynced = (sel) => TeachingHUD.syncFromSelected(sel);

function setBtnLabel(el, text) {
  if (!el) return;
  const lbl = el.querySelector('.lbl');
  if (lbl) lbl.textContent = text;
  else el.textContent = text;
}

function updateToolsIndicator() {
  const dot = $('tools-active-dot');
  if (!dot) return;
  const anyActive = Boolean(
    AIDepthEngine.isEnabled() ||
    AIDepthEngine.isLoading() ||
    STATE.gesturesOn ||
    STATE.arScreenOn ||
    STATE.gravityOn ||
    ScreenRecorder.isRecording() ||
    PeerCam.isSharing() ||
    PeerCam.isWatching() ||
    OpticalMirror.isActive()
  );
  dot.classList.toggle('hidden', !anyActive);
}

/* =========================================================================
   0. SAVED PREFERENCES, TAB IDENTITY & LAST-ROOM MEMORY (LOCALSTORAGE)
   ========================================================================= */
const PREFS_KEY = 'charuco_syncar_prefs_v1';
const LAST_ROOM_KEY = 'charuco_syncar_last_room_v1';
const TAB_DEVID_KEY = 'charuco_syncar_tab_devid_v1';
const LAST_ROOM_TTL_MS = 24 * 60 * 60 * 1000;

function readJSONStorage(store, key) {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeJSONStorage(store, key, val) {
  try {
    if (val === null) store.removeItem(key);
    else store.setItem(key, JSON.stringify(val));
  } catch (_) {}
}

function detectDefaultViewerDevice() {
  const ua = navigator.userAgent || '';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    return 'tablet';
  }
  if (/iPhone|iPod|Android|Mobile/i.test(ua)) return 'phone';
  return 'laptop';
}

function initTabDeviceId() {
  try {
    const existing = sessionStorage.getItem(TAB_DEVID_KEY);
    if (existing && existing.length >= 6) {
      STATE.deviceId = existing;
    } else {
      sessionStorage.setItem(TAB_DEVID_KEY, STATE.deviceId);
    }
  } catch (_) {}
}

function setTabDeviceId(devId) {
  if (!devId) return;
  STATE.deviceId = devId;
  try { sessionStorage.setItem(TAB_DEVID_KEY, devId); } catch (_) {}
  if ($('lobby-dev-id-tag')) $('lobby-dev-id-tag').textContent = `ID: ${STATE.deviceId.slice(-6).toUpperCase()}`;
}

function selectViewerDeviceTile(devType) {
  const target = devType || 'phone';
  window.SELECTED_VIEWER_DEVICE = target;
  STATE.viewerDevice = target;
  document.querySelectorAll('#lobby-dev-grid .dev-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.dev === target);
  });
}

function saveUserPrefs(partial = {}) {
  const prev = readJSONStorage(localStorage, PREFS_KEY) || {};
  const next = {
    ...prev,
    deviceName: STATE.deviceName,
    viewerDevice: window.SELECTED_VIEWER_DEVICE || STATE.viewerDevice || 'phone',
    fovDeg: STATE.fovDeg,
    ipdMm: STATE.ipdMm,
    depthBiasCm: DepthOcclusion.getBiasCm(),
    depthScale: AIDepthEngine.getManualScale(),
    ...partial
  };
  writeJSONStorage(localStorage, PREFS_KEY, next);
}

function saveHostBoardPref() {
  saveUserPrefs({
    boardConfig: {
      sheetW_mm: STATE.boardConfig.sheetW_mm,
      sheetH_mm: STATE.boardConfig.sheetH_mm,
      squareMM: STATE.boardConfig.squareMM,
      markerMM: STATE.boardConfig.markerMM
    }
  });
}

function saveLastRoomRecord(code, role) {
  if (!code) return;
  writeJSONStorage(localStorage, LAST_ROOM_KEY, {
    code,
    role,
    hostDeviceId: role === 'host' ? STATE.deviceId : null,
    viewerDevice: window.SELECTED_VIEWER_DEVICE || STATE.viewerDevice || 'phone',
    savedAt: Date.now()
  });
}

function getValidLastRoom() {
  const rec = readJSONStorage(localStorage, LAST_ROOM_KEY);
  if (!rec || !rec.code || !rec.savedAt) return null;
  if (Date.now() - rec.savedAt > LAST_ROOM_TTL_MS) {
    writeJSONStorage(localStorage, LAST_ROOM_KEY, null);
    return null;
  }
  return rec;
}

function loadSavedPrefs() {
  const prefs = readJSONStorage(localStorage, PREFS_KEY) || {};
  if (prefs.deviceName && typeof prefs.deviceName === 'string' && prefs.deviceName.trim()) {
    STATE.deviceName = prefs.deviceName.trim().slice(0, 28);
  }
  const chosenDev = prefs.viewerDevice || detectDefaultViewerDevice();
  selectViewerDeviceTile(chosenDev);

  if (Number.isFinite(prefs.fovDeg)) {
    STATE.fovDeg = clamp(Math.round(prefs.fovDeg), 40, 85);
    if ($('sl-fov')) $('sl-fov').value = STATE.fovDeg;
    if ($('val-fov')) $('val-fov').textContent = `${STATE.fovDeg}°`;
  }
  if (Number.isFinite(prefs.ipdMm)) {
    STATE.ipdMm = clamp(Math.round(prefs.ipdMm), 50, 75);
    stereoCam.eyeSep = STATE.ipdMm * 0.001;
    if ($('sl-vr-ipd')) $('sl-vr-ipd').value = STATE.ipdMm;
    if ($('val-vr-ipd')) $('val-vr-ipd').textContent = `${STATE.ipdMm} mm`;
  }
  if (Number.isFinite(prefs.depthBiasCm)) {
    const b = clamp(Number(prefs.depthBiasCm), -4, 8);
    DepthOcclusion.setBiasCm(b);
    if ($('sl-depth-bias')) $('sl-depth-bias').value = b;
    if ($('val-depth-bias')) $('val-depth-bias').textContent = `${b >= 0 ? '+' : ''}${b.toFixed(1)} cm`;
  }
  if (Number.isFinite(prefs.depthScale)) {
    const s = clamp(Number(prefs.depthScale), 0.6, 1.6);
    AIDepthEngine.setManualScale(s);
    if ($('sl-depth-scale')) $('sl-depth-scale').value = s;
    if ($('val-depth-scale')) $('val-depth-scale').textContent = `${s.toFixed(2)}x`;
  }
  if (prefs.boardConfig && Number.isFinite(prefs.boardConfig.sheetW_mm) && Number.isFinite(prefs.boardConfig.sheetH_mm)) {
    STATE.boardConfig = {
      ...STATE.boardConfig,
      sheetW_mm: prefs.boardConfig.sheetW_mm,
      sheetH_mm: prefs.boardConfig.sheetH_mm,
      squareMM: prefs.boardConfig.squareMM || 40.0,
      markerMM: prefs.boardConfig.markerMM || 30.0
    };
  }
}

/* =========================================================================
   0B. INSTANT QR CODE INVITE GENERATOR (LAZY-LOADED + ZERO STARTUP DELAY)
   ========================================================================= */
let qrLibPromise = null;
let qrModalEl = null;

function buildRoomInviteUrl(code) {
  const u = new URL(window.location.origin + window.location.pathname);
  u.searchParams.set('room', code);
  return u.toString();
}

async function getQRCodeLib() {
  if (!qrLibPromise) {
    qrLibPromise = import('https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm')
      .then((m) => m.default || m)
      .catch(() => null);
  }
  return qrLibPromise;
}

async function renderQRCodeInto(container, url, sizePx = 196) {
  if (!container || !url) return;
  container.innerHTML = '<div class="muted" style="padding:18px;color:#334155;">Generating QR…</div>';
  const QRCode = await getQRCodeLib();
  if (QRCode && typeof QRCode.toString === 'function') {
    try {
      const svg = await QRCode.toString(url, {
        type: 'svg',
        width: sizePx,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#050811', light: '#ffffff' }
      });
      container.innerHTML = svg;
      const svgEl = container.querySelector('svg');
      if (svgEl) {
        svgEl.style.width = `${sizePx}px`;
        svgEl.style.height = `${sizePx}px`;
        svgEl.style.display = 'block';
      }
      return;
    } catch (_) {}
  }
  const img = document.createElement('img');
  img.src = `https://api.qrserver.com/v1/create-qr-code/?size=${sizePx}x${sizePx}&margin=6&data=${encodeURIComponent(url)}`;
  img.alt = 'Room QR Code';
  img.width = sizePx;
  img.height = sizePx;
  img.style.display = 'block';
  img.style.borderRadius = '6px';
  container.innerHTML = '';
  container.appendChild(img);
}

function ensureQRInviteUI() {
  const copyLinkBtn = $('btn-copy-link');
  const syncActionsRow = copyLinkBtn?.parentElement;
  if (syncActionsRow && !$('btn-show-qr')) {
    const qrBtn = document.createElement('button');
    qrBtn.id = 'btn-show-qr';
    qrBtn.type = 'button';
    qrBtn.className = 'btn sm indigo';
    qrBtn.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2"/></svg><span>QR Join</span>';
    syncActionsRow.insertBefore(qrBtn, $('btn-room-leave') || null);
    qrBtn.addEventListener('click', openQRInviteModal);
  }

  const syncCard = copyLinkBtn?.closest('.card');
  if (syncCard && !$('sync-qr-inline')) {
    const box = document.createElement('div');
    box.id = 'sync-qr-inline';
    box.style.cssText = 'display:none;align-items:center;gap:12px;padding:10px;border-radius:12px;background:rgba(5,8,17,0.65);border:1px solid rgba(255,255,255,0.1);';
    box.innerHTML = `
      <div id="sync-qr-thumb" style="background:#fff;padding:6px;border-radius:10px;cursor:pointer;flex-shrink:0;" title="Tap to enlarge QR"></div>
      <div style="display:flex;flex-direction:column;gap:5px;min-width:0;">
        <div style="font-size:12px;font-weight:700;color:#f8fafc;">Scan to Join Room</div>
        <div class="muted">Point any iPhone or Android camera at this QR code to join automatically.</div>
        <div><button id="btn-qr-enlarge" type="button" class="btn sm cyan" style="border-color:rgba(34,211,238,0.45);color:#67e8f9;">Enlarge QR</button></div>
      </div>
    `;
    syncCard.appendChild(box);
    $('sync-qr-thumb')?.addEventListener('click', openQRInviteModal);
    $('btn-qr-enlarge')?.addEventListener('click', openQRInviteModal);
  }

  if (!qrModalEl) {
    qrModalEl = document.createElement('div');
    qrModalEl.id = 'qr-invite-modal';
    qrModalEl.style.cssText = 'position:fixed;inset:0;z-index:88;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(5,8,17,0.86);backdrop-filter:blur(16px);';
    qrModalEl.innerHTML = `
      <div style="width:min(92vw,340px);background:rgba(11,18,34,0.96);border:1px solid rgba(34,211,238,0.42);border-radius:20px;padding:18px;display:flex;flex-direction:column;align-items:center;gap:12px;box-shadow:0 24px 56px rgba(0,0,0,0.72);text-align:center;">
        <div style="width:100%;display:flex;align-items:center;justify-content:space-between;">
          <span class="badge cyan">Instant Room Invite</span>
          <button id="btn-qr-modal-close" class="btn sm icon-only" type="button" aria-label="Close QR">
            <svg class="ic" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
        </div>
        <div id="qr-modal-canvas" style="background:#ffffff;padding:12px;border-radius:16px;box-shadow:0 8px 26px rgba(0,0,0,0.35);"></div>
        <div>
          <div class="muted" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.08em;">Room Code</div>
          <div id="qr-modal-code" class="mono" style="font-size:26px;font-weight:700;letter-spacing:0.18em;color:#ffffff;margin-top:2px;">------</div>
        </div>
        <div class="muted">Scan with your iPhone or Android camera to open &amp; join live.</div>
        <div class="row" style="width:100%;">
          <button id="btn-qr-modal-copy" class="btn primary sm" style="flex:1;" type="button">Copy Invite Link</button>
          <button id="btn-qr-modal-done" class="btn sm" type="button">Done</button>
        </div>
      </div>
    `;
    document.body.appendChild(qrModalEl);
    const close = () => { qrModalEl.style.display = 'none'; };
    qrModalEl.addEventListener('click', (e) => { if (e.target === qrModalEl) close(); });
    $('btn-qr-modal-close')?.addEventListener('click', close);
    $('btn-qr-modal-done')?.addEventListener('click', close);
    $('btn-qr-modal-copy')?.addEventListener('click', () => {
      if (STATE.roomCode) copyText(buildRoomInviteUrl(STATE.roomCode), 'Invite Link');
    });
  }
}

async function refreshInlineQR() {
  const box = $('sync-qr-inline');
  const thumb = $('sync-qr-thumb');
  if (!box || !thumb) return;
  if (!STATE.roomCode) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'flex';
  await renderQRCodeInto(thumb, buildRoomInviteUrl(STATE.roomCode), 96);
}

async function openQRInviteModal() {
  if (!STATE.roomCode) {
    toast('Create or join a room first', 'warn');
    return;
  }
  ensureQRInviteUI();
  if ($('qr-modal-code')) $('qr-modal-code').textContent = STATE.roomCode;
  qrModalEl.style.display = 'flex';
  await renderQRCodeInto($('qr-modal-canvas'), buildRoomInviteUrl(STATE.roomCode), 220);
}

/* =========================================================================
   0C. 1-TAP REJOIN LAST ROOM CHIP IN STARTUP LOBBY
   ========================================================================= */
function renderRejoinLastRoomBar() {
  const old = $('lobby-rejoin-bar');
  if (old) old.remove();

  const urlRoom = new URLSearchParams(window.location.search).get('room');
  const rec = getValidLastRoom();
  if (!rec || (urlRoom && urlRoom.trim().toUpperCase() !== rec.code)) return;

  const nameBar = document.querySelector('.lobby-name-bar');
  if (!nameBar || !nameBar.parentElement) return;

  const bar = document.createElement('div');
  bar.id = 'lobby-rejoin-bar';
  bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border-radius:14px;background:rgba(34,211,238,0.10);border:1px solid rgba(34,211,238,0.38);';
  const roleLabel = rec.role === 'host' ? 'Host' : `Viewer (${DEV_LABELS[rec.viewerDevice] || 'Phone'})`;
  bar.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;min-width:0;">
      <span class="badge cyan">Recent Room</span>
      <span class="mono" style="font-size:13px;font-weight:700;letter-spacing:0.12em;color:#fff;">${escapeHtml(rec.code)}</span>
      <span class="muted">as ${escapeHtml(roleLabel)}</span>
    </div>
    <div style="display:flex;align-items:center;gap:6px;">
      <button id="btn-rejoin-last" class="btn sm primary" type="button">Rejoin ${escapeHtml(rec.code)}</button>
      <button id="btn-rejoin-dismiss" class="btn sm icon-only" type="button" aria-label="Dismiss">
        <svg class="ic" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
  `;
  nameBar.parentElement.insertBefore(bar, nameBar.nextSibling);

  $('btn-rejoin-dismiss')?.addEventListener('click', () => {
    writeJSONStorage(localStorage, LAST_ROOM_KEY, null);
    bar.remove();
  });

  $('btn-rejoin-last')?.addEventListener('click', async () => {
    if (rec.role === 'host' && rec.hostDeviceId) {
      setTabDeviceId(rec.hostDeviceId);
    } else if (rec.viewerDevice) {
      selectViewerDeviceTile(rec.viewerDevice);
    }
    if ($('inp-lobby-code')) $('inp-lobby-code').value = rec.code;
    await joinViewerRoom({ restoreSceneIfHost: true });
  });
}

/* =========================================================================
   0D. DEMO STUDIO RECORDER & MULTI-CAM DIRECTOR UI MOUNTING
   ========================================================================= */
function updatePeerCamButtonsUI() {
  const btn = $('btn-peer-cam-action');
  if (!btn) return;
  if (isHost()) {
    const watching = PeerCam.isWatching();
    btn.textContent = watching ? '⏹ Stop Peer Cam' : '📡 Watch Peer AR Cam';
    btn.classList.toggle('active', watching);
  } else {
    const sharing = PeerCam.isSharing();
    btn.textContent = sharing ? '⏹ Stop Sharing AR' : '📡 Share My AR View';
    btn.classList.toggle('active', sharing);
  }
  updateToolsIndicator();
}

function mountDemoStudioUI() {
  const hudRight = document.querySelector('.hud-right');
  if (hudRight && !$('btn-studio-rec')) {
    const recBtn = document.createElement('button');
    recBtn.id = 'btn-studio-rec';
    recBtn.type = 'button';
    recBtn.className = 'hud-pill';
    recBtn.title = 'Record SpatialSync Demo Video';
    recBtn.textContent = '🔴 Rec';
    recBtn.addEventListener('beforexrselect', (e) => e.preventDefault());
    recBtn.addEventListener('click', async () => {
      if (ScreenRecorder.isRecording()) ScreenRecorder.stop();
      else await ScreenRecorder.start({ fullTab: false });
      updateToolsIndicator();
    });
    hudRight.insertBefore(recBtn, $('btn-app-fullscreen') || $('btn-tools-menu') || null);
  }

  const pop = $('hud-tools-popover');
  if (pop && !$('studio-tools-row')) {
    const row = document.createElement('div');
    row.id = 'studio-tools-row';
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.12);';
    row.innerHTML = `
      <button id="btn-studio-mic" type="button" class="btn sm" style="flex:1;">🎙️ Mic: OFF</button>
      <button id="btn-studio-layout" type="button" class="btn sm" style="flex:1;">🎬 Layout</button>
      <button id="btn-studio-fulltab" type="button" class="btn sm indigo" style="width:100%;">🖥️ Full-Tab Record (Desktop)</button>
    `;
    pop.appendChild(row);

    $('btn-studio-mic')?.addEventListener('click', () => {
      const next = !ScreenRecorder.isMicEnabled();
      ScreenRecorder.setMicEnabled(next);
      const b = $('btn-studio-mic');
      if (b) {
        b.textContent = next ? '🎙️ Mic: ON' : '🎙️ Mic: OFF';
        b.classList.toggle('active', next);
      }
      toast(`Recording Mic Narration: ${next ? 'ON' : 'OFF'}`, 'info');
    });

    $('btn-studio-layout')?.addEventListener('click', () => {
      ScreenRecorder.cycleLayout();
    });

    $('btn-studio-fulltab')?.addEventListener('click', async () => {
      window.setToolsPopover?.(false);
      if (ScreenRecorder.isRecording()) ScreenRecorder.stop();
      else await ScreenRecorder.start({ fullTab: true });
      updateToolsIndicator();
    });
  }

  const devList = $('dev-list');
  if (devList && devList.parentElement && !$('peer-cam-bar')) {
    const bar = document.createElement('div');
    bar.id = 'peer-cam-bar';
    bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;';
    bar.innerHTML = `
      <button id="btn-peer-cam-action" type="button" class="btn sm primary" style="flex:1;">📡 Watch Peer AR Cam</button>
    `;
    devList.parentElement.insertBefore(bar, devList);

    $('btn-peer-cam-action')?.addEventListener('click', async () => {
      if (isHost()) {
        if (PeerCam.isWatching()) PeerCam.stopAll();
        else await PeerCam.watchPeerCam();
      } else {
        if (PeerCam.isSharing()) PeerCam.stopAll();
        else await PeerCam.startSharingARView();
      }
      updatePeerCamButtonsUI();
    });
  }
}

/* =========================================================================
   1. PER-DEVICE ROOM IDENTITY, JOINED ROSTER & FIREBASE / LOCAL SYNC
   ========================================================================= */
const SYNC_THROTTLE_MS = 110;
let fbDb = null, fbFns = null, fbUnsubRoom = null, fbUnsubPeers = null, syncTimer = null, hbTimer = null;
let lastSyncSentTs = 0, lastSyncSignature = '';
let voiceHudTimer = null, lastVoiceHudSentTs = 0, pendingVoiceHud = null;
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
    PeerCam.init({ fbDb, fbFns, appId: getAppId(), anchorGroup });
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
  saveUserPrefs();
  return STATE.deviceName;
}

function renderParticipants(list) {
  const sorted = [...list].sort((a, b) => (a.role === 'host' ? -1 : b.role === 'host' ? 1 : (a.deviceName || '').localeCompare(b.deviceName || '')));
  STATE.participants = sorted;
  PeerCam.updatePeerFrustums(sorted);

  const next = new Map();
  sorted.forEach((p) => next.set(p.deviceId, p));
  if (peersReady) {
    next.forEach((p, id) => { if (id !== STATE.deviceId && !knownPeers.has(id)) toast(`${p.deviceName || 'Device'} joined`, 'ok'); });
    knownPeers.forEach((p, id) => { if (id !== STATE.deviceId && !next.has(id)) toast(`${p.deviceName || 'Device'} left`, 'warn'); });
  } else peersReady = true;
  knownPeers = next;

  const cnt = Math.max(1, sorted.length);
  if ($('dev-count')) $('dev-count').textContent = `${cnt} online`;
  setBtnLabel($('badge-peers'), `${cnt}`);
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

  VoiceAI.ensureMounted();

  if (viewer) {
    STATE.gesturesOn = false; STATE.arScreenOn = false; STATE.simDragMode = 'orbit';
    VoiceAI.stop();
    SpatialOS.setVisible(false);
    controls.enabled = (STATE.mode === 'sim');
    window.selectDrawerTab('board');
  } else {
    window.selectDrawerTab('objects');
  }
  updateVisibilityGate(); updateModeButtons(); updateGazeDotsUI(); updateDepthUI();
  updateRoomScopeUI();
  updatePeerCamButtonsUI();
  TeachingHUD.syncFromSelected(getSelectedObj());
  refreshInlineQR();
}

function computeBoardLocalCamPose() {
  if (!isARTrackingMode() || !STATE.hasSmoothPose) return null;
  try {
    const invQ = STATE.smoothQuat.clone().invert();
    const camPosLocal = STATE.smoothPos.clone().negate().applyQuaternion(invQ);
    return {
      p: [+camPosLocal.x.toFixed(3), +camPosLocal.y.toFixed(3), +camPosLocal.z.toFixed(3)],
      q: [+invQ.x.toFixed(3), +invQ.y.toFixed(3), +invQ.z.toFixed(3), +invQ.w.toFixed(3)]
    };
  } catch (_) {
    return null;
  }
}

async function sendParticipantHeartbeat() {
  if (!STATE.roomCode) return;
  const reportedMode = isIOSSpatialActive() ? 'ios_xr' : STATE.mode;
  const entry = {
    roomCode: STATE.roomCode, deviceId: STATE.deviceId, deviceName: STATE.deviceName,
    deviceType: isHost() ? 'host' : STATE.viewerDevice, role: STATE.role, mode: reportedMode,
    pose: computeBoardLocalCamPose(),
    lastSeen: Date.now()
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
  }, 5000);
}

function handleLocalBus(msg) {
  if (!msg || !STATE.roomCode) return;
  if (msg.type === 'peer_hb' && msg.entry?.roomCode === STATE.roomCode) {
    const room = localRooms.get(STATE.roomCode) || { peers: new Map() };
    room.peers.set(msg.entry.deviceId, msg.entry);
    localRooms.set(STATE.roomCode, room);
    renderParticipants(Array.from(room.peers.values()));
    if (isHost()) {
      localBus.postMessage({
        type: 'room_sync',
        roomCode: STATE.roomCode,
        boardConfig: STATE.boardConfig,
        objects: serializableObjects(),
        selectedId: STATE.selectedId,
        teachingState: TeachingHUD.exportSyncState(),
        scanMap: STATE.scanMap,
        roomMap: RoomMapper.exportRoomMap(),
        workspaceScope: STATE.workspaceScope,
        roomGridOn: STATE.roomGridOn,
        spatialPins: STATE.spatialPins,
        voiceHud: STATE.voiceHud || null
      });
    }
  } else if (msg.type === 'peer_leave' && msg.roomCode === STATE.roomCode) {
    const room = localRooms.get(STATE.roomCode);
    if (room) { room.peers.delete(msg.deviceId); renderParticipants(Array.from(room.peers.values())); }
  } else if (msg.type === 'room_sync' && msg.roomCode === STATE.roomCode && !isHost()) {
    applyRemoteRoomData(msg);
  } else if (msg.type === 'voice_hud' && msg.roomCode === STATE.roomCode && !isHost()) {
    if (msg.voiceHud) VoiceAI.applyRemoteVoiceHud?.(msg.voiceHud);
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

function applyRemoteRoomData(d, { silentBoardToast = false } = {}) {
  if (d.boardConfig && boardConfigDiffers(d.boardConfig, STATE.boardConfig)) {
    applyBoardConfig(d.boardConfig, { broadcast: false });
    if (!silentBoardToast) {
      toast(`Board synced: ${(STATE.boardConfig.sheetW_mm / 10).toFixed(1)}×${(STATE.boardConfig.sheetH_mm / 10).toFixed(1)} cm (${STATE.boardConfig.markerCount} markers)`, 'ok');
    }
  }
  if (d.workspaceScope === 'board' || d.workspaceScope === 'room') {
    STATE.workspaceScope = d.workspaceScope;
  }
  if (typeof d.roomGridOn === 'boolean') {
    STATE.roomGridOn = d.roomGridOn;
  }
  if (d.spatialPins) {
    try {
      const pins = typeof d.spatialPins === 'string' ? JSON.parse(d.spatialPins) : d.spatialPins;
      if (Array.isArray(pins)) {
        STATE.spatialPins = pins;
        reconcileSpatialPins();
      }
    } catch (_) {}
  }
  if (d.roomMap) {
    try {
      const rm = typeof d.roomMap === 'string' ? JSON.parse(d.roomMap) : d.roomMap;
      if (rm) RoomMapper.importRoomMap(rm);
    } catch (_) {}
  }
  if (d.teachingState) {
    try {
      const ts = typeof d.teachingState === 'string' ? JSON.parse(d.teachingState) : d.teachingState;
      if (ts) TeachingHUD.applyRemoteState(ts);
    } catch (_) {}
  }
  updateRoomScopeUI();
  updateVisibilityGate();

  if (d.scanMap) {
    const sm = typeof d.scanMap === 'string' ? JSON.parse(d.scanMap) : d.scanMap;
    if (sm && sm.updatedAt !== STATE.scanMap.updatedAt) { STATE.scanMap = sm; rebuildAnchorDots(); }
  }
  if (d.objects) {
    const arr = typeof d.objects === 'string' ? JSON.parse(d.objects) : d.objects;
    if (Array.isArray(arr)) {
      STATE.objects = arr.slice(0, MAX_OBJECTS);
      if (d.selectedId && STATE.objects.some((o) => o.id === d.selectedId)) {
        STATE.selectedId = d.selectedId;
      } else if (STATE.objects.length && !STATE.objects.some((o) => o.id === STATE.selectedId)) {
        STATE.selectedId = STATE.objects[0].id;
      }
      reconcileSceneObjects();
      renderObjList();
      syncSlidersFromSelected();
    }
  }
  if (!isHost() && d.voiceHud) {
    try {
      const vh = typeof d.voiceHud === 'string' ? JSON.parse(d.voiceHud) : d.voiceHud;
      if (vh) VoiceAI.applyRemoteVoiceHud?.(vh);
    } catch (_) {}
  }
}

const serializableObjects = () => STATE.objects.map((o) => ({ ...o, fileData: o.localOnly ? null : o.fileData }));

function flushRoomSync() {
  if (!isHost() || !STATE.roomCode) return;
  const objs = serializableObjects();
  const objectsStr = JSON.stringify(objs);
  const scanMapStr = JSON.stringify(STATE.scanMap);
  const pinsStr = JSON.stringify(STATE.spatialPins || []);
  const teachObj = TeachingHUD.exportSyncState();
  const teachStr = JSON.stringify(teachObj);
  const roomMapObj = RoomMapper.exportRoomMap();
  const roomMapStr = JSON.stringify(roomMapObj);
  const boardSig = `${STATE.boardConfig.sheetW_mm}|${STATE.boardConfig.sheetH_mm}|${STATE.boardConfig.squareMM}|${STATE.boardConfig.markerMM}`;
  const sig = `${STATE.roomCode}|${boardSig}|${STATE.workspaceScope}|${STATE.roomGridOn}|${STATE.selectedId}|${teachStr}|${objectsStr}|${scanMapStr}|${pinsStr}|${roomMapObj.updatedAt}`;
  if (sig === lastSyncSignature) return;

  lastSyncSignature = sig;
  lastSyncSentTs = performance.now();

  const payload = {
    hostDeviceId: STATE.deviceId, hostName: STATE.deviceName,
    boardConfig: STATE.boardConfig, objects: objectsStr,
    selectedId: STATE.selectedId || null,
    teachingState: teachStr,
    scanMap: scanMapStr,
    roomMap: roomMapStr,
    workspaceScope: STATE.workspaceScope,
    roomGridOn: STATE.roomGridOn,
    spatialPins: pinsStr,
    updatedAt: Date.now()
  };
  if (fbDb && STATE.userId) fbFns.setDoc(roomDocRef(STATE.roomCode), payload, { merge: true }).catch(() => {});
  else if (localBus) {
    localBus.postMessage({
      type: 'room_sync',
      roomCode: STATE.roomCode,
      boardConfig: STATE.boardConfig,
      objects: objs,
      selectedId: STATE.selectedId || null,
      teachingState: teachObj,
      scanMap: STATE.scanMap,
      roomMap: roomMapObj,
      workspaceScope: STATE.workspaceScope,
      roomGridOn: STATE.roomGridOn,
      spatialPins: STATE.spatialPins,
      voiceHud: STATE.voiceHud || null
    });
  }
}

function syncRoomState() {
  if (!isHost() || !STATE.roomCode) return;
  const elapsed = performance.now() - lastSyncSentTs;
  if (elapsed >= SYNC_THROTTLE_MS) {
    clearTimeout(syncTimer);
    syncTimer = null;
    flushRoomSync();
  } else if (!syncTimer) {
    syncTimer = setTimeout(() => {
      syncTimer = null;
      flushRoomSync();
    }, SYNC_THROTTLE_MS - elapsed);
  }
}

function flushVoiceHudPayload() {
  if (!isHost() || !STATE.roomCode || !pendingVoiceHud) return;
  const vh = pendingVoiceHud;
  pendingVoiceHud = null;
  lastVoiceHudSentTs = performance.now();
  if (fbDb && STATE.userId) {
    fbFns.setDoc(roomDocRef(STATE.roomCode), { voiceHud: vh }, { merge: true }).catch(() => {});
  } else if (localBus) {
    localBus.postMessage({ type: 'voice_hud', roomCode: STATE.roomCode, voiceHud: vh });
  }
}

function syncVoiceHud(hudPayload, { immediate = false } = {}) {
  STATE.voiceHud = hudPayload;
  if (!isHost() || !STATE.roomCode) return;
  pendingVoiceHud = hudPayload;
  clearTimeout(voiceHudTimer);
  const elapsed = performance.now() - lastVoiceHudSentTs;
  if (immediate || elapsed >= 450) {
    flushVoiceHudPayload();
  } else {
    voiceHudTimer = setTimeout(flushVoiceHudPayload, Math.max(80, 450 - elapsed));
  }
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
  lastSyncSignature = '';
  knownPeers.clear(); peersReady = false;

  if (await ensureFirebase()) {
    try {
      await fbFns.setDoc(roomDocRef(code), {
        hostDeviceId: STATE.deviceId, hostName: STATE.deviceName,
        boardConfig: STATE.boardConfig, objects: JSON.stringify(serializableObjects()),
        selectedId: STATE.selectedId || null,
        teachingState: JSON.stringify(TeachingHUD.exportSyncState()),
        scanMap: JSON.stringify(STATE.scanMap),
        roomMap: JSON.stringify(RoomMapper.exportRoomMap()),
        workspaceScope: STATE.workspaceScope,
        roomGridOn: STATE.roomGridOn,
        spatialPins: JSON.stringify(STATE.spatialPins || []),
        voiceHud: STATE.voiceHud || null, updatedAt: Date.now()
      });
      subscribeRoom(code);
      toast(`Host Room ${code} created!`, 'ok');
    } catch (err) { toast('Cloud room error: ' + err.message, 'err'); return; }
  } else {
    if ($('sync-status')) { $('sync-status').textContent = 'Local Multi-Tab'; $('sync-status').className = 'badge warn'; }
    localRooms.set(code, { peers: new Map() });
    toast(`Host Room ${code} ready (Local Mode)`, 'ok');
  }
  saveLastRoomRecord(code, 'host');
  startHeartbeat();
  STATE.inLobby = false;
  $('entry-lobby').style.display = 'none';
  applyRoleAndDeviceUI();
}

async function joinViewerRoom({ restoreSceneIfHost = false } = {}) {
  readDeviceName();
  const code = ($('inp-lobby-code')?.value || '').trim().toUpperCase();
  if (code.length < 4) { toast('Enter a valid 6-character Room Code', 'warn'); return; }
  STATE.viewerDevice = window.SELECTED_VIEWER_DEVICE || 'phone';
  saveUserPrefs();
  lastSyncSignature = '';
  knownPeers.clear(); peersReady = false;

  if (await ensureFirebase()) {
    try {
      const snap = await fbFns.getDoc(roomDocRef(code));
      if (!snap.exists()) { toast(`Room "${code}" not found`, 'err'); return; }
      const d = snap.data();
      STATE.roomCode = code;
      STATE.role = (d.hostDeviceId && d.hostDeviceId === STATE.deviceId) ? 'host' : 'viewer';
      if (!isHost() || restoreSceneIfHost) {
        try { applyRemoteRoomData(d, { silentBoardToast: isHost() }); } catch (_) {}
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
  saveLastRoomRecord(code, STATE.role);
  startHeartbeat();
  STATE.inLobby = false;
  $('entry-lobby').style.display = 'none';
  applyRoleAndDeviceUI();
}

function cleanupPresence() {
  clearInterval(hbTimer);
  PeerCam.stopAll();
  if (ScreenRecorder.isRecording()) ScreenRecorder.stop();
  if (STATE.roomCode) {
    if (fbDb && STATE.userId) fbFns.deleteDoc(peerDocRef(STATE.roomCode, STATE.deviceId)).catch(() => {});
    else if (localBus) localBus.postMessage({ type: 'peer_leave', roomCode: STATE.roomCode, deviceId: STATE.deviceId });
  }
}

async function leaveRoomToLobby() {
  VoiceAI.stop();
  PeerCam.stopAll();
  OpticalMirror.setActive(false);
  if (ScreenRecorder.isRecording()) ScreenRecorder.stop();
  RoomMapper.setRelocalization(false);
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
  lastSyncSignature = '';
  knownPeers.clear(); peersReady = false;
  window.setToolsPopover?.(false);
  if (qrModalEl) qrModalEl.style.display = 'none';
  renderRejoinLastRoomBar();
  $('entry-lobby').style.display = 'flex';
  TeachingHUD.syncFromSelected(null);
  updatePeerCamButtonsUI();
  toast('Returned to Room Lobby', 'warn');
}
window.addEventListener('pagehide', cleanupPresence);

hooks.syncRoomState = syncRoomState;
hooks.syncVoiceHud = syncVoiceHud;
hooks.sendParticipantHeartbeat = sendParticipantHeartbeat;

/* =========================================================================
   2. UNIFIED SPATIAL XR & HYBRID DEPTH CONTROLS
   ========================================================================= */
const INFERNO_LABELS = { off: 'Inferno: OFF', pip: 'Inferno: PiP', split: 'Inferno: Split', overlay: 'Inferno: Overlay' };

let btnModeXR = null;
let btnTopDepth = null;
let btnTopInferno = null;
let badgeDepthStatus = null;
let badgeXRStatus = null;
let btnPanelDepth = null;
let btnPanelXR = null;

let iosBar = null;
let iosStatusTxt = null;
let btnIosDepth = null;

function ensureIOSSpatialBar() {
  if (iosBar) return;
  iosBar = document.createElement('div');
  iosBar.id = 'ios-spatial-bar';
  iosBar.style.cssText = 'position:fixed;top:84px;left:50%;transform:translateX(-50%);z-index:38;display:none;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;padding:6px 10px;border-radius:14px;max-width:94vw;';

  const qlBtnHtml = isIOSDevice()
    ? '<button id="btn-ios-quicklook" class="btn sm indigo" type="button">Quick Look</button>'
    : '';

  iosBar.innerHTML = `
    <span id="ios-xr-pill" class="mono" style="font-size:11px;font-weight:700;color:#67e8f9;padding:0 4px;">Spatial XR</span>
    <button id="btn-ios-depth" class="btn sm" type="button">AI Depth</button>
    ${qlBtnHtml}
    <button id="btn-ios-rescan" class="btn sm" type="button">Re-Scan</button>
    <button id="btn-ios-exit" class="btn sm danger" type="button">Exit</button>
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
      iosStatusTxt.textContent = 'Gyro Hold (Off-Board)';
      iosStatusTxt.style.color = '#fde68a';
    } else if (STATE.arLocked) {
      iosStatusTxt.textContent = st.imuHasFullQuat
        ? `Board + Gyro (${STATE.markerCount})`
        : `Board Locked (${STATE.markerCount})`;
      iosStatusTxt.style.color = '#6ee7b7';
    } else {
      iosStatusTxt.textContent = 'Scan ChArUco Board…';
      iosStatusTxt.style.color = '#67e8f9';
    }
  }
  if (btnIosDepth) {
    const aiOn = AIDepthEngine.isEnabled();
    btnIosDepth.classList.toggle('active', aiOn);
    btnIosDepth.textContent = AIDepthEngine.isLoading() ? 'Loading…' : (aiOn ? 'Depth: ON' : 'AI Depth');
  }
}

async function safeSwitchToSim() {
  window.setToolsPopover?.(false);
  if (WebXRStudio.isActive()) {
    STATE.mode = 'sim';
    await WebXRStudio.stop();
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  switchToSim();
}

async function safeStartARCam() {
  window.setToolsPopover?.(false);
  if (WebXRStudio.isActive()) {
    STATE.mode = 'ar';
    await WebXRStudio.stop();
    return;
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  await startARCam();
}

async function safeStartVRMode() {
  window.setToolsPopover?.(false);
  if (WebXRStudio.isActive()) {
    STATE.mode = 'vr';
    await WebXRStudio.stop();
  }
  if (isIOSSpatialActive()) stopIOSSpatialXR();
  await startVRMode();
}

async function toggleSpatialXRMode() {
  window.setToolsPopover?.(false);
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

function safeToggleOverlay() {
  const prevSvg = $('btn-overlay')?.querySelector('svg')?.outerHTML || '';
  toggleOverlay();
  const btn = $('btn-overlay');
  if (btn && prevSvg) {
    btn.innerHTML = `${prevSvg}<span class="lbl">Overlay: ${STATE.overlayOn ? 'ON' : 'OFF'}</span>`;
    btn.classList.toggle('active', STATE.overlayOn);
  }
}

async function safeToggleGravity() {
  const prevSvg = $('btn-gravity')?.querySelector('svg')?.outerHTML || '';
  await toggleGravity();
  const btn = $('btn-gravity');
  if (btn && prevSvg) {
    btn.innerHTML = `${prevSvg}<span class="lbl">Gravity: ${STATE.gravityOn ? 'ON' : 'OFF'}</span>`;
    btn.classList.toggle('active', STATE.gravityOn);
  }
  updateToolsIndicator();
}

async function safeToggleGestures() {
  await toggleGestures();
  updateToolsIndicator();
}

function safeToggleARScreen() {
  toggleARScreen();
  updateToolsIndicator();
}

hooks.toggleOverlay = safeToggleOverlay;
hooks.toggleGravity = safeToggleGravity;

function mountHybridDepthUI() {
  ensureIOSSpatialBar();
  ensureQRInviteUI();
  mountDemoStudioUI();

  btnModeXR = $('btn-mode-xr');
  btnTopDepth = $('btn-ai-depth');
  btnTopInferno = $('btn-inferno-view');
  badgeXRStatus = $('badge-xr-status');
  btnPanelXR = $('btn-panel-xr');
  badgeDepthStatus = $('badge-ai-depth');
  btnPanelDepth = $('btn-panel-aidepth');

  btnModeXR?.addEventListener('click', toggleSpatialXRMode);
  btnTopDepth?.addEventListener('click', toggleAIDepth);
  btnTopInferno?.addEventListener('click', cycleInfernoView);

  bind('btn-panel-xr', 'click', toggleSpatialXRMode);
  bind('btn-panel-quicklook', 'click', launchAppleQuickLookUSDZ);
  bind('btn-panel-aidepth', 'click', toggleAIDepth);
  bind('btn-depth-recal', 'click', () => AIDepthEngine.resetCalibration());

  document.querySelectorAll('.inf-mode').forEach((btn) => {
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
    saveUserPrefs();
  });

  bind('sl-depth-scale', 'input', (e) => {
    const v = parseFloat(e.target.value);
    AIDepthEngine.setManualScale(v);
    if ($('val-depth-scale')) $('val-depth-scale').textContent = `${v.toFixed(2)}x`;
    saveUserPrefs();
  });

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
        ? 'Exit Spatial XR'
        : (st.supported ? 'Launch ARCore XR' : (isIOSDevice() ? 'Launch iOS Spatial XR' : 'Launch Spatial XR'));
    }
    updateDepthUI();
  });

  AIDepthEngine.setStatusListener((st) => {
    if (badgeDepthStatus) {
      badgeDepthStatus.textContent = st.text;
      badgeDepthStatus.className = st.badgeClass;
    }
    if (btnTopDepth) {
      setBtnLabel(btnTopDepth, st.loading ? st.text : (st.enabled ? 'AI Depth: ON' : 'AI Depth'));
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
    setBtnLabel(btnTopInferno, INFERNO_LABELS[inf] || 'Inferno');
    btnTopInferno.classList.toggle('active', inf !== 'off');
  }
  if (btnModeXR) {
    btnModeXR.classList.toggle('active', xrOn || iosOn);
  }
  if (badgeXRStatus && iosOn && !xrOn) {
    badgeXRStatus.textContent = 'iOS Spatial XR Active';
    badgeXRStatus.className = 'badge ok';
  }
  if (btnPanelXR && !xrOn) {
    btnPanelXR.textContent = iosOn
      ? 'Exit Spatial XR'
      : (WebXRStudio.isSupported() ? 'Launch ARCore XR' : (isIOSDevice() ? 'Launch iOS Spatial XR' : 'Launch Spatial XR'));
  }
  document.querySelectorAll('.inf-mode').forEach((b) => {
    b.classList.toggle('active', b.dataset.inf === inf);
  });
  updateIOSSpatialBarUI();
  updateToolsIndicator();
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
  createHostRoom,
  joinViewerRoom: () => joinViewerRoom({ restoreSceneIfHost: false }),
  switchToSim: safeSwitchToSim,
  startARCam: safeStartARCam,
  startVRMode: safeStartVRMode,
  setSimOrbit, setSimEdit, flipCam,
  toggleOverlay: safeToggleOverlay,
  toggleGravity: safeToggleGravity,
  toggleGestures: safeToggleGestures,
  toggleARScreen: safeToggleARScreen
});

bind('inp-lobby-name', 'change', () => readDeviceName());
document.querySelectorAll('#lobby-dev-grid .dev-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    STATE.viewerDevice = btn.dataset.dev || 'phone';
    saveUserPrefs();
  });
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
  const id = b.dataset.preset;
  const meta = TEACHING_MODELS_META[id];
  const legacyNames = { gyro: 'Gyro-Core', pavilion: 'Pavilion', atom: 'Solar Atom', drone: 'Cyber Drone' };
  const defaultColors = { motor: '#38bdf8', heart: '#fb7185', building: '#22d3ee', gyro: '#22d3ee' };
  addSceneObject({
    kind: 'preset',
    modelId: id,
    name: meta ? meta.name : (legacyNames[id] || 'Model'),
    color: defaultColors[id] || '#22d3ee',
    spin: !meta
  });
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
bind('sl-fov', 'input', (e) => {
  STATE.fovDeg = parseInt(e.target.value, 10);
  $('val-fov').textContent = `${STATE.fovDeg}°`;
  updateCameraProjection();
  saveUserPrefs();
});
bind('btn-spin', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; s.spin = !s.spin; syncSlidersFromSelected(); syncRoomState(); });
bind('btn-wire', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; s.wf = !s.wf; reconcileSceneObjects(); syncSlidersFromSelected(); syncRoomState(); });
bind('btn-explode', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; s.ex = s.ex > 0.5 ? 0 : 1; syncSlidersFromSelected(); syncRoomState(); });
bind('btn-obj-reset', 'click', () => { const s = getSelectedObj(); if (!isHost() || !s) return; Object.assign(s, { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, sc: 1, ex: 0 }); syncSlidersFromSelected(); syncRoomState(); });

document.querySelectorAll('.board-preset').forEach((b) => b.addEventListener('click', () => {
  if (!isHost()) return;
  if (applyBoardConfig({ sheetW_mm: parseFloat(b.dataset.w) * 10, sheetH_mm: parseFloat(b.dataset.h) * 10 })) {
    saveHostBoardPref();
    toast(`Board set to ${b.textContent} (Saved)`, 'ok');
  }
}));
bind('btn-apply-board', 'click', () => {
  if (!isHost()) return;
  const w = parseFloat($('inp-bw').value), h = parseFloat($('inp-bh').value);
  if (applyBoardConfig({ sheetW_mm: w * 10, sheetH_mm: h * 10 })) {
    saveHostBoardPref();
    toast(`Board saved (${STATE.boardConfig.cols}×${STATE.boardConfig.rows})`, 'ok');
  }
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
  a.href = url; a.download = `SpatialSync_Board_${STATE.boardConfig.sheetW_mm.toFixed(0)}x${STATE.boardConfig.sheetH_mm.toFixed(0)}mm.svg`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Downloaded Vector SVG', 'ok');
});
bind('btn-dl-png', 'click', () => {
  const a = document.createElement('a');
  a.href = masterBoardCanvas.toDataURL('image/png');
  a.download = `SpatialSync_Board_${STATE.boardConfig.sheetW_mm.toFixed(0)}x${STATE.boardConfig.sheetH_mm.toFixed(0)}mm.png`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  toast('Downloaded PNG', 'ok');
});

bind('btn-scan-toggle', 'click', () => { STATE.scanActive = !STATE.scanActive; $('btn-scan-toggle').textContent = STATE.scanActive ? 'Pause Scan' : 'Start 360° Scan'; });
bind('btn-scan-reset', 'click', () => { STATE.scanActive = false; STATE.scanMap = { sectors: Array(8).fill(false), anchors: [], updatedAt: Date.now() }; rebuildAnchorDots(); renderRadarSVG(); syncRoomState(); });
bind('btn-map-sync', 'click', () => { syncRoomState(); toast('360° Map synced to room', 'ok'); });
bind('btn-panel-gravity', 'click', safeToggleGravity);

bind('btn-copy-code', 'click', () => { if (STATE.roomCode) copyText(STATE.roomCode, 'Room Code'); });
bind('btn-copy-link', 'click', () => {
  if (!STATE.roomCode) return;
  copyText(buildRoomInviteUrl(STATE.roomCode), 'Invite Link');
});
bind('btn-room-leave', 'click', leaveRoomToLobby);
bind('sl-vr-ipd', 'input', (e) => {
  STATE.ipdMm = Number(e.target.value);
  stereoCam.eyeSep = STATE.ipdMm * 0.001;
  if ($('val-vr-ipd')) $('val-vr-ipd').textContent = `${STATE.ipdMm} mm`;
  saveUserPrefs();
});

bind('btn-panel-gestures', 'click', safeToggleGestures);
bind('btn-hand-occl', 'click', () => {
  STATE.handOcclOn = !STATE.handOcclOn;
  $('btn-hand-occl').textContent = `Occlusion: ${STATE.handOcclOn ? 'ON' : 'OFF'}`;
  $('btn-hand-occl').classList.toggle('active', STATE.handOcclOn);
});
bind('btn-hand-dbg', 'click', () => {
  STATE.handDebug = !STATE.handDebug;
  handJointMat.colorWrite = STATE.handDebug;
  $('btn-hand-dbg').textContent = `Debug: ${STATE.handDebug ? 'ON' : 'OFF'}`;
  $('btn-hand-dbg').classList.toggle('active', STATE.handDebug);
});
bind('btn-panel-arscreen', 'click', safeToggleARScreen);
bind('btn-ar-closer', 'click', () => { if (!STATE.arScreenOn) safeToggleARScreen(); SpatialOS.resetPanelTransform(); });
bind('btn-ar-kb', 'click', () => { if (!STATE.arScreenOn) safeToggleARScreen(); SpatialOS.toggleKeyboard(); });
bind('btn-gaze-pinch', 'click', () => {
  STATE.gazePinchOn = !STATE.gazePinchOn;
  $('btn-gaze-pinch').textContent = `Laser+Pinch: ${STATE.gazePinchOn ? 'ON' : 'OFF'}`;
  $('btn-gaze-pinch').classList.toggle('active', STATE.gazePinchOn);
  updateGazeDotsUI();
});
bind('btn-gaze-dwell', 'click', () => {
  STATE.gazeDwellOn = !STATE.gazeDwellOn;
  $('btn-gaze-dwell').textContent = `Hover Click: ${STATE.gazeDwellOn ? 'ON' : 'OFF'}`;
  $('btn-gaze-dwell').classList.toggle('active', STATE.gazeDwellOn);
});

/* =========================================================================
   4. SHARED SCENE OBJECT STEPPER + TEACHING SIMULATION + CALLOUTS + LOOP
   ========================================================================= */
const lerpDeg = (cur, tgt, k) => cur + (((tgt - cur + 540) % 360) - 180) * k;
let activeTeachingRuntime = null;

function stepSceneObjects(dt, now) {
  const safeDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
  const k = 1 - Math.exp(-14 * safeDt);
  const kEx = 1 - Math.exp(-9 * safeDt);
  let selRt = null;
  activeTeachingRuntime = null;

  const teachSim = TeachingHUD.getState();
  const stepDelta = TeachingHUD.consumeStepDelta();

  for (const o of STATE.objects) {
    const rt = objectRuntimes.get(o.id); if (!rt) continue;
    const d = rt.disp;
    d.px += (o.px - d.px) * k;
    d.py += (o.py - d.py) * k;
    d.pz += (o.pz - d.pz) * k;
    d.rx = lerpDeg(d.rx, o.rx, k);
    d.ry = lerpDeg(d.ry, o.ry, k);
    d.rz = lerpDeg(d.rz, o.rz, k);
    d.sc += (o.sc - d.sc) * k;
    d.ex += (o.ex - d.ex) * kEx;
    if (o.spin) rt.spin += safeDt * 0.65;

    rt.pivot.position.set(d.px * 0.001, d.py * 0.001, d.pz * 0.001);
    rt.pivot.rotation.set((d.rx * Math.PI) / 180, (d.ry * Math.PI) / 180 + rt.spin, (d.rz * Math.PI) / 180);
    rt.pivot.scale.setScalar(d.sc);
    for (const a of rt.anim) { a.m.rotation.x += a.sx * safeDt; a.m.rotation.y += a.sy * safeDt; a.m.rotation.z += a.sz * safeDt; }
    for (const m of rt.exp) m.position.copy(m.userData.rest).addScaledVector(m.userData.exp, d.ex);

    if (rt.teaching) {
      rt.teaching.setLayers({ shell: teachSim.showShell, flow: teachSim.showFlow });
      rt.teaching.update(safeDt, {
        playing: teachSim.playing,
        slowMo: teachSim.slowMo,
        speed: teachSim.speed,
        explode: d.ex,
        stepDelta: o.id === STATE.selectedId ? stepDelta : 0
      });
    }

    if (o.id === STATE.selectedId) {
      selRt = rt;
      if (rt.teaching && o.vis !== false) {
        activeTeachingRuntime = rt.teaching;
        TeachingHUD.setPhaseText(rt.teaching.getPhase());
      }
    }
  }

  if (selRt && selectionRing.visible) {
    selectionRing.position.set(selRt.pivot.position.x, 0.0012, selRt.pivot.position.z);
    selectionRing.scale.setScalar(clamp(selRt.disp.sc, 0.5, 2.0) * (1 + Math.sin(now * 0.006) * 0.06));
  }

  RoomMapper.updateVisibility();

  if (VoiceAI.is3DChatActive?.()) {
    try { VoiceAI.update3DChat(safeDt, now); } catch (_) {}
  }
}

let frameIdx = 0, lastT = performance.now(), fpsN = 0, fpsLast = performance.now();
let isTabHidden = typeof document !== 'undefined' && document.hidden;
let rafId = null;

function scheduleNextFrame() {
  if (!isTabHidden && rafId === null) {
    rafId = requestAnimationFrame(animate);
  }
}

document.addEventListener('visibilitychange', () => {
  isTabHidden = document.hidden;
  if (isTabHidden) {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  } else {
    lastT = performance.now();
    fpsN = 0;
    fpsLast = lastT;
    if (window.__APP_BOOTED__) scheduleNextFrame();
  }
});

function animate(now) {
  rafId = null;
  if (isTabHidden) return;
  scheduleNextFrame();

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

  if (STATE.mode === 'sim') {
    controls.update();
    STATE.currentAzimuthDeg = (((Math.atan2(camera.position.x, camera.position.z) * 180) / Math.PI) + 360) % 360;
    if (STATE.gesturesOn && isHost()) {
      try { handEngine.run(camVideo, now); } catch (_) {}
    }
    try { drawOverlay2D(); } catch (_) {}
  } else if (isARTrackingMode()) {
    const runHands = STATE.gesturesOn && isHost() && (frameIdx % 2 === 1);
    const runCharuco = !STATE.gesturesOn || (frameIdx % 2 === 0);

    if (runHands) {
      try { handEngine.run(camVideo, now); } catch (_) {}
    }

    if (runCharuco && !STATE.poseSoftLocked) {
      try {
        tracker.dispatchFrame(camVideo, STATE.fovDeg);

        const res = tracker.consumeResult();
        if (res) {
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
          }
        }

        if (now - STATE.lastLockTime > 320) {
          RoomMapper.tickRelocalization(camVideo, now, (relocPose) => {
            STATE.arLocked = true;
            STATE.lastLockTime = performance.now();
            applyPoseFusion(relocPose.position, relocPose.quaternion);
            recordIOSGyroAnchor(STATE.smoothPos, STATE.smoothQuat);
            anchorGroup.position.copy(STATE.smoothPos);
            anchorGroup.quaternion.copy(STATE.smoothQuat);
          });

          if (isIOSSpatialActive() && applyIOSGyroHold()) {
            STATE.arLocked = false;
            anchorGroup.position.copy(STATE.smoothPos);
            anchorGroup.quaternion.copy(STATE.smoothQuat);
          } else if (!RoomMapper.isRelocLocked()) {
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

  STATE.currentSectorIdx = Math.floor(STATE.currentAzimuthDeg / 45) % 8;
  if (STATE.scanActive && isHost() && (STATE.mode === 'sim' || STATE.arLocked)) captureScanSector();
  if (frameIdx % 6 === 0 && $('pane-scan')?.classList.contains('active')) renderRadarSVG();

  stepSceneObjects(dt, now);
  if (!OpticalMirror.isActive()) {
    StudioFX.update(dt, now);
  }

  if (activeTeachingRuntime && anchorGroup.visible && STATE.mode !== 'vr') {
    try {
      camera.updateMatrixWorld();
      TeachingHUD.drawCallouts2D(ovCtx, ovCanvas, activeTeachingRuntime, camera, anchorGroup.visible);
    } catch (_) {}
  }

  try {
    SpatialOS.updateGaze(now);
    SpatialOS.updateSmooth(dt);
  } catch (_) {}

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

  // Demo Studio Screen Recorder & Peer Cam Broadcast hooks (zero idle overhead)
  if (ScreenRecorder.isRecording()) {
    try {
      ScreenRecorder.captureFrame({
        arVideo: camVideo,
        stereoCanvas: stereoVidCanvas,
        glCanvas: renderer.domElement,
        ovCanvas
      });
    } catch (_) {}
  }
  if (PeerCam.isSharing()) {
    try {
      PeerCam.captureBroadcastFrame({
        arVideo: camVideo,
        glCanvas: renderer.domElement,
        ovCanvas
      });
    } catch (_) {}
  }
}

/* =========================================================================
   5. SAFE BOOTSTRAP
   ========================================================================= */
function bootApp() {
  try {
    initTabDeviceId();
    loadSavedPrefs();
    if ($('inp-lobby-name')) $('inp-lobby-name').value = STATE.deviceName;
    if ($('lobby-dev-id-tag')) $('lobby-dev-id-tag').textContent = `ID: ${STATE.deviceId.slice(-6).toUpperCase()}`;

    StudioFX.init({ scene, camera, controls, selectionRing });
    OpticalMirror.init({ scene, renderer, anchorGroup, onToggle: updateToolsIndicator });

    PeerCam.init({
      anchorGroup,
      appId: getAppId(),
      onRemoteStream: (vidEl, label) => {
        ScreenRecorder.setRemotePeerSource(vidEl, label);
        if (vidEl && ScreenRecorder.getLayout() === 'solo') {
          ScreenRecorder.setLayout('pip');
        }
        updatePeerCamButtonsUI();
      },
      onLayoutRequest: (lay) => {
        ScreenRecorder.setLayout(lay);
        toast(`Studio Layout: ${lay.toUpperCase()}`, 'ok');
      }
    });

    mountHybridDepthUI();
    TeachingHUD.mountUI();
    VoiceAI.init();
    RoomMapper.mountUI(
      () => camVideo,
      () => (renderer.xr.isPresenting ? renderer.xr.getCamera() : camera)
    );
    onResize();
    applyBoardConfig(STATE.boardConfig, { broadcast: false });
    addSceneObject({ name: '2-Stroke Engine', kind: 'preset', modelId: 'motor', color: '#38bdf8', spin: false }, true);
    reconcileSpatialPins();
    updateRoomScopeUI();
    renderRadarSVG();
    updateVisibilityGate();
    updateModeButtons();
    updateHandAIUI();
    updateDepthUI();

    const r = new URLSearchParams(window.location.search).get('room');
    if (r && $('inp-lobby-code')) {
      const cleanCode = r.trim().toUpperCase().slice(0, 6);
      $('inp-lobby-code').value = cleanCode;
      toast(`Room ${cleanCode} ready — tap Join Room as Viewer!`, 'ok');
    } else {
      renderRejoinLastRoomBar();
    }

    window.__APP_BOOTED__ = true;
    $('boot-error-banner')?.classList.add('hidden');
    scheduleNextFrame();
  } catch (err) {
    console.error('Boot error:', err);
    if (typeof window.showBootError === 'function') window.showBootError('Startup error: ' + err.message);
  }
}

if (document.readyState === 'complete') bootApp();
else window.addEventListener('load', bootApp);

/* =========================================================================
   WEBPAGE FULLSCREEN TOGGLE (HUD PILL + AUTO CANVAS RESIZE)
   ========================================================================= */
(function initAppFullscreen() {
  const hudRight = document.querySelector('.hud-right');
  if (!hudRight || document.getElementById('btn-app-fullscreen')) return;

  const btn = document.createElement('button');
  btn.id = 'btn-app-fullscreen';
  btn.type = 'button';
  btn.className = 'hud-pill';
  btn.title = 'Toggle Webpage Fullscreen';
  btn.innerHTML = `
    <svg class="ic" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
    <span class="lbl">Full</span>
  `;
  btn.addEventListener('beforexrselect', (e) => e.preventDefault());

  const syncFullscreenUI = () => {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    btn.classList.toggle('active', isFs);
    const lbl = btn.querySelector('.lbl');
    if (lbl) lbl.textContent = isFs ? 'Exit' : 'Full';
    setTimeout(() => window.dispatchEvent(new Event('resize')), 120);
  };

  btn.addEventListener('click', async () => {
    const docEl = document.documentElement;
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    try {
      if (!isFs) {
        if (docEl.requestFullscreen) await docEl.requestFullscreen();
        else if (docEl.webkitRequestFullscreen) await docEl.webkitRequestFullscreen();
        else if (typeof toast === 'function') toast('On iPhone, tap Share → Add to Home Screen for fullscreen', 'info');
      } else {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
      }
    } catch (_) {
      if (typeof toast === 'function') toast('Fullscreen blocked by browser', 'warn');
    }
  });

  document.addEventListener('fullscreenchange', syncFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUI);
  hudRight.insertBefore(btn, document.getElementById('btn-tools-menu') || null);
})();
