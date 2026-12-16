import * as THREE from 'three';

export const $ = (id) => document.getElementById(id);
export const bind = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const wrapDeg = (d) => Math.round(((d + 180) % 360 + 360) % 360 - 180);
export const uidGen = (p = 'obj') => p + '_' + Math.random().toString(36).slice(2, 8);

export function toast(msg, type = 'info') {
  const box = $('toast-wrap');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 260); }, 2700);
}

export function copyText(text, label) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); toast(`${label} copied!`, 'ok'); }
  catch (_) { toast('Unable to copy automatically', 'warn'); }
  document.body.removeChild(ta);
}

export function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function detectFriendlyDeviceName() {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad Tablet';
  if (/SM-[A-Z0-9]+/i.test(ua) || /Samsung/i.test(ua)) return /Tab/i.test(ua) ? 'Samsung Tablet' : 'Samsung Phone';
  if (/Pixel/i.test(ua)) return 'Pixel Phone';
  if (/OnePlus/i.test(ua)) return 'OnePlus Phone';
  if (/Xiaomi|Redmi|POCO/i.test(ua)) return 'Xiaomi Phone';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android Phone' : 'Android Tablet';
  if (/CrOS/i.test(ua)) return 'Chromebook';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux PC';
  return 'Web Device';
}

export function createUniqueDeviceId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return 'dev_' + window.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    }
  } catch (_) {}
  return 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export const COLORS = ['#22d3ee', '#34d399', '#fbbf24', '#fb7185', '#a78bfa', '#f472b6', '#f8fafc'];
export const DEV_LABELS = { host: 'Host', phone: 'Phone', tablet: 'Tablet', laptop: 'Laptop', desktop: 'Desktop', smartglass: 'Smart Glass', other: 'Other' };
export const DEV_ICONS  = { host: '👑', phone: '📱', tablet: '📲', laptop: '💻', desktop: '🖥️', smartglass: '👓', other: '🔌' };
export const MODE_NAMES = { sim: '3D View', ar: 'AR View', vr: 'VR Mode' };
export const MAX_ARUCO_IDS = 250;
export const MAX_OBJECTS = 10;
export const MAX_SPATIAL_PINS = 12;
export const MAX_SYNC_BYTES = 350 * 1024;

export const STATE = {
  inLobby: true,
  mode: 'sim',
  simDragMode: 'orbit',
  facing: 'environment',
  overlayOn: true,
  gravityOn: false,
  fovDeg: 60,
  ipdMm: 64,
  liveFps: 60,
  xrPlacing: false,

  role: 'host',
  viewerDevice: 'phone',
  deviceId: createUniqueDeviceId(),
  deviceName: detectFriendlyDeviceName(),
  roomCode: null,
  userId: null,
  participants: [],

  boardConfig: {
    sheetW_mm: 297.0, sheetH_mm: 210.0, squareMM: 40.0, markerMM: 30.0,
    cols: 7, rows: 5, marginXMM: 8.5, marginYMM: 5.0, markerCount: 17,
    widthM: 0.297, heightM: 0.210, updatedAt: Date.now()
  },

  objects: [],
  selectedId: null,

  // Room-Scale Workspace & 3D Spatial Pins
  workspaceScope: 'board', // 'board' | 'room'
  roomGridOn: false,
  spatialPins: [],
  pinDropMode: false,

  arLocked: false,
  lastLockTime: 0,
  markerCount: 0,
  poseSoftLocked: false,
  smoothPos: new THREE.Vector3(0, 0, -0.45),
  smoothQuat: new THREE.Quaternion(),
  hasSmoothPose: false,
  lastTrackerRes: { detected: [], pose: null, w: 0, h: 0, usedRoi: false, roi: null },

  imuSupported: typeof window !== 'undefined' && 'DeviceOrientationEvent' in window,
  imuUpCam: new THREE.Vector3(0, 1, 0),
  imuHasReading: false,

  scanActive: false,
  currentAzimuthDeg: 0,
  currentSectorIdx: 0,
  scanMap: { sectors: Array(8).fill(false), anchors: [], updatedAt: 0 },

  gesturesOn: false,
  handLoading: false,
  handOcclOn: false,
  handDebug: false,
  lastHandLandmarks: [],
  handAiState: 'Off',
  lastHandSeenTs: 0,
  lastHandRunTs: 0,

  arScreenOn: false,
  arPanelPage: 0,
  arPanelFollow: true,
  arPanelCompact: false,
  palmWheelOn: true,
  gazePinchOn: true,
  gazeDwellOn: true,
  arTypedText: ''
};

export const isHost = () => STATE.role === 'host';
export const canUseVR = () => STATE.role === 'host' || STATE.viewerDevice === 'phone';
export const isARTrackingMode = () => STATE.mode === 'ar' || STATE.mode === 'vr';
export const getSelectedObj = () => STATE.objects.find((o) => o.id === STATE.selectedId) || STATE.objects[0] || null;

export function getWorkspaceBounds() {
  if (STATE.workspaceScope === 'room') {
    return { minX: -3000, maxX: 3000, minY: 0, maxY: 2000, minZ: -3000, maxZ: 3000 };
  }
  return { minX: -150, maxX: 150, minY: 0, maxY: 160, minZ: -120, maxZ: 120 };
}

// Live highlight helper for Tab 5 Visual Gesture Guide cards
let lastHighlightedGest = null;
export function highlightGestureCard(code) {
  if (code === lastHighlightedGest) return;
  lastHighlightedGest = code;
  document.querySelectorAll('.gest-card').forEach((card) => {
    card.classList.toggle('live', Boolean(code) && card.dataset.gest === code);
  });
}

// Cross-module hooks (prevents circular ES imports)
export const hooks = {
  rebuildBoardVisuals: () => {},
  syncRoomState: () => {},
  sendParticipantHeartbeat: () => {},
  updateVisibilityGate: () => {},
  updateModeButtons: () => {},
  updateGazeDotsUI: () => {},
  toggleARScreen: () => {}
};
