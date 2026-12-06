import * as THREE from 'three';
import {
  $, bind, clamp, wrapDeg, toast, escapeHtml,
  STATE, isHost, canUseVR, getSelectedObj, hooks
} from './state.js';
import { applyBoardConfig } from './charuco.js';
import {
  scene, camera, renderer, anchorGroup,
  parseText3D, addSceneObject, reconcileSceneObjects,
  renderObjList, syncSlidersFromSelected,
  pushUndoSnapshot, undoSceneAction, resetAllSceneObjects,
  bakeAutoSpinIfNeeded, localBlobCache, isIOSSpatialActive
} from './scene3d.js';
import { SpatialOS, toggleARScreen } from './spatial_ai.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { AIDepthEngine } from './ai_depth.js';

const VOICE_PREFS_KEY = 'spacialsync_voice_prefs_v4';
const GEMINI_KEY_STORAGE = 'spacialsync_gemini_key_v1';
const GEMINI_MODEL_CACHE_KEY = 'spacialsync_gemini_model_v2';

const PREFERRED_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash'
];

const SHORT_CMD_PAUSE_MS = 650;
const SENTENCE_PAUSE_MS = 1100;
const IDLE_CONVO_TIMEOUT_MS = 60000;
const SINGLE_TURN_SILENCE_MS = 7000;

const GREETINGS = [
  'SpacialSync AI ready. How can I help?',
  'Hello Host, I am listening. What shall we build?',
  'Voice AI active. Ready for your command.',
  'Hi there! SpacialSync AI is listening.'
];

const COLOR_MAP = {
  red: '#ef4444', crimson: '#ef4444', blue: '#3b82f6', navy: '#3b82f6',
  green: '#10b981', emerald: '#10b981', lime: '#84cc16', yellow: '#eab308',
  orange: '#f97316', purple: '#a855f7', violet: '#a855f7', pink: '#ec4899',
  magenta: '#ec4899', cyan: '#22d3ee', aqua: '#22d3ee', teal: '#14b8a6',
  gold: '#fbbf24', golden: '#fbbf24', silver: '#cbd5e1', chrome: '#cbd5e1',
  white: '#f8fafc', black: '#1e293b', gray: '#64748b', grey: '#64748b',
  brown: '#92400e', indigo: '#6366f1'
};

const PRESET_ALIASES = [
  { id: 'gyro',     name: 'Gyro-Core',   words: ['gyro', 'gyroscope', 'gyro core', 'core'] },
  { id: 'pavilion', name: 'Pavilion',    words: ['pavilion', 'building', 'gazebo', 'structure'] },
  { id: 'atom',     name: 'Solar Atom',  words: ['solar atom', 'atom', 'molecule', 'orbit'] },
  { id: 'drone',    name: 'Cyber Drone', words: ['cyber drone', 'drone', 'quadcopter', 'uav'] }
];

const PHONETIC_FIXES = [
  [/\b(write|wright|ride)\b/g, 'right'],
  [/\b(read|rad)\s+(sphere|cube|box|rocket|cone|pyramid|ball|tree|house|table|chair|ring|torus|crystal|drone|atom|gyro|pavilion)\b/g, 'red $2'],
  [/\b(fear|spear|steer|peer|sphere's)\b/g, 'sphere'],
  [/\b(cute|coop|cub)\b/g, 'cube'],
  [/\b(jai\s*ro|jairo|jiro|euro|hero)\s*(core)?\b/g, 'gyro'],
  [/\b(drawn|throne|grown)\b/g, 'drone'],
  [/\b(adam|autumn|item)\b/g, 'atom'],
  [/\b(pocket|locket|socket)\b/g, 'rocket'],
  [/\b(on\s*do|an\s*do|and\s*do|un\s*do)\b/g, 'undo'],
  [/\b(in\s*ferno|infernal)\b/g, 'inferno'],
  [/\b(spacial|spatial)\s*(ex\s*ar|xr|x\s*r|air)\b/g, 'spatial xr'],
  [/\b(ar\s*core|air\s*core)\b/g, 'spatial xr'],
  [/\b(a\s*three|a\s*3|eight\s*three)\b/g, 'a3'],
  [/\b(a\s*four|a\s*for|a\s*4)\b/g, 'a4'],
  [/\b(we\s*are|v\s*r|beer)\s*(mode|view)?\b/g, 'vr mode'],
  [/\b(a\s*r|air)\s*(view|mode|camera)\b/g, 'ar view'],
  [/\b(three\s*d|3\s*d)\s*(view|mode)\b/g, '3d view'],
  [/\b(wire\s*frame|why\s*frame)\b/g, 'wireframe'],
  [/\b(and\s*large|in\s*large|n\s*large)\b/g, 'enlarge'],
  [/\b(shrimp)\b/g, 'shrink'],
  [/\b(just\s*yours|jesters|gesture)\b/g, 'gestures'],
  [/\b(ai\s*debt|a\s*i\s*depth|hey\s*i\s*depth)\b/g, 'ai depth'],
  [/\b(queue\s*are|cure|qr)\s*(code|join|invite)?\b/g, 'qr code'],
  [/\b(stop\s+lesson|stop\s+lisenting|stop\s+lessoning|stopped\s+listening)\b/g, 'stop listening'],
  [/\b(of\s+now|often\s+now)\b/g, 'off now']
];

const SHAPE_SYNONYMS = [
  [/\b(spaceship|starship|ship|missile)\b/g, 'rocket'],
  [/\b(globe|marble|planet|orb)\b/g, 'sphere'],
  [/\b(block|dice|crate)\b/g, 'cube'],
  [/\b(pillar|column|tube|pipe|barrel)\b/g, 'cylinder'],
  [/\b(donut|doughnut|hoop)\b/g, 'torus'],
  [/\b(gem|diamond|jewel)\b/g, 'crystal'],
  [/\b(desk|bench)\b/g, 'table'],
  [/\b(seat|stool)\b/g, 'chair'],
  [/\b(home|cabin|cottage)\b/g, 'house'],
  [/\b(pine|forest|plant)\b/g, 'tree']
];

const NUM_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fortyfive: 45, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, half: 0.5, double: 2, twice: 2
};

const STOP_PHRASE_EXACT_RX = /^(?:ok(?:ay)?\s+|alright\s+|please\s+|hey\s+sync\s+|sync\s+)?(?:off\s*now|turn\s*off(?:\s+(?:mic|voice|now|ai))?|switch\s*off(?:\s+(?:mic|voice))?|mic\s*off|voice\s*off|close\s*mic|mute(?:\s*mic)?|stop\s+talking|stop\s+listening|stop\s+voice|stop\s+now|stop\s+mic|shut\s*up|be\s+quiet|go\s+to\s+sleep|sleep\s*now|stand\s*by|standby|that'?s\s+all(?:\s+for\s+now)?|that\s+is\s+all|all\s+done|we'?re\s+done|i'?m\s+done|done\s+for\s+now|nothing\s+else|no\s+more|never\s*mind|cancel(?:\s+voice)?|thank\s*you(?:\s+(?:so\s+much|sync|ai))?|thanks(?:\s+(?:a\s+lot|sync|ai))?|bye(?:\s*bye)?|goodbye|good\s*night|exit\s+voice)$/i;
const TRAILING_STOP_RX = /(?:\s+(?:and|then|ok|okay))?\s*,?\s*(off\s*now|stop\s+talking|stop\s+listening|turn\s*off(?:\s+mic)?|mic\s*off|that'?s\s+all(?:\s+for\s+now)?|we'?re\s+done|i'?m\s+done|go\s+to\s+sleep|goodbye|bye\s*bye)$/i;

function applyPhoneticFixes(raw) {
  let s = (raw || '').trim().toLowerCase().replace(/[.,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [rx, rep] of PHONETIC_FIXES) s = s.replace(rx, rep);
  return s.replace(/\s+/g, ' ').trim();
}

function checkStopCommand(raw) {
  const norm = applyPhoneticFixes(raw);
  if (!norm) return { isPureStop: false, hasTrailingStop: false, stripped: '' };
  if (STOP_PHRASE_EXACT_RX.test(norm)) return { isPureStop: true, hasTrailingStop: true, stripped: '' };
  const trail = norm.match(TRAILING_STOP_RX);
  if (trail) {
    const stripped = norm.slice(0, trail.index).trim();
    return { isPureStop: !stripped, hasTrailingStop: true, stripped };
  }
  return { isPureStop: false, hasTrailingStop: false, stripped: raw.trim() };
}

const _camQ = new THREE.Quaternion();
const _invAnchorQ = new THREE.Quaternion();
const _vRight = new THREE.Vector3();
const _vFwd = new THREE.Vector3();

function getActiveCam() {
  if (renderer?.xr?.isPresenting) {
    const xrCam = renderer.xr.getCamera();
    return (xrCam && xrCam.cameras && xrCam.cameras.length > 0) ? xrCam.cameras[0] : xrCam;
  }
  return camera;
}

/* =========================================================================
   TRANSPARENT 3D FLOATING VOICE CHAT (3D, AR, VR, XR + VIEWER SYNC)
   - Zero buttons, zero raycasts, non-intrusive upper-right peripheral float
   - Displays ONLY the Last exchange + Ongoing live speech / AI reply
   ========================================================================= */
const VoiceChat3D = (() => {
  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  const CV_W = 640;
  const CV_H = 236;
  const CARD_ASPECT = CV_W / CV_H;

  const cv = document.createElement('canvas');
  cv.width = CV_W;
  cv.height = CV_H;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1 / CARD_ASPECT), mat);
  mesh.renderOrder = 45;
  mesh.frustumCulled = false;
  mesh.raycast = () => {}; // Strictly non-interactive — never steals taps or hand grabs!
  group.add(mesh);

  const hud = {
    hostVisible: true,    // Host's shared ON/OFF toggle
    viewerLocalOn: true,  // Viewer's local ON/OFF override
    status: 'idle',       // 'idle' | 'listening' | 'thinking' | 'speaking'
    lastUser: '',
    lastAi: '',
    liveRole: 'ai',       // 'user' | 'ai'
    liveText: '',
    hostName: 'Host',
    ts: 0
  };

  let dirty = true;
  let lastDrawTs = 0;
  let hasSnapped = false;
  let currentOpacity = 0.0;

  const _cPos = new THREE.Vector3();
  const _cQuat = new THREE.Quaternion();
  const _tPos = new THREE.Vector3();
  const _tQuat = new THREE.Quaternion();
  const _localOff = new THREE.Vector3();
  const _tiltQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.06, -0.14, 0, 'YXZ'));

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }

  function wrapLines(text, maxW, maxLines) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width <= maxW) {
        cur = test;
      } else {
        if (cur) lines.push(cur);
        cur = w;
        if (lines.length >= maxLines - 1) break;
      }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    if (lines.length === maxLines) {
      let last = lines[maxLines - 1];
      while (last.length > 4 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
      if (words.join(' ').length > lines.join(' ').length) lines[maxLines - 1] = last.trim() + '…';
    }
    return lines;
  }

  function statusMeta(st) {
    if (st === 'listening') return { label: 'LISTENING', border: 'rgba(34, 211, 238, 0.85)', dot: '#22d3ee', bg: 'rgba(6, 15, 28, 0.56)' };
    if (st === 'thinking')  return { label: 'THINKING…', border: 'rgba(251, 191, 36, 0.85)', dot: '#fbbf24', bg: 'rgba(18, 14, 26, 0.58)' };
    if (st === 'speaking')  return { label: 'AI SPEAKING', border: 'rgba(167, 139, 250, 0.88)', dot: '#a78bfa', bg: 'rgba(14, 12, 30, 0.58)' };
    return { label: 'VOICE AI', border: 'rgba(148, 163, 184, 0.36)', dot: '#64748b', bg: 'rgba(8, 13, 24, 0.44)' };
  }

  function redraw(now = performance.now()) {
    const m = statusMeta(hud.status);
    ctx.clearRect(0, 0, CV_W, CV_H);

    // Ultra-clean semi-transparent frosted glass card (non-blocking)
    ctx.fillStyle = m.bg;
    roundRect(4, 4, CV_W - 8, CV_H - 8, 26);
    ctx.fill();

    // Soft glass highlight sheen
    const grad = ctx.createLinearGradient(0, 4, 0, 100);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.11)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    roundRect(4, 4, CV_W - 8, 96, 26);
    ctx.fill();

    // Status-colored glowing rim
    ctx.strokeStyle = m.border;
    ctx.lineWidth = 3;
    roundRect(4, 4, CV_W - 8, CV_H - 8, 26);
    ctx.stroke();

    // Header Row: Live Status Dot + Label
    ctx.beginPath();
    ctx.arc(28, 30, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = m.dot;
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 17px "JetBrains Mono", monospace';
    ctx.fillText(`SPACIALSYNC AI  •  ${m.label}`, 44, 30);

    // Subtle divider
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(20, 50, CV_W - 40, 1.5);

    // SLOT 1 (TOP): LAST CONVERSATION (softly faded)
    const hasLast = Boolean(hud.lastUser || hud.lastAi);
    ctx.font = '500 16px Inter, sans-serif';
    if (hasLast) {
      let y1 = 72;
      if (hud.lastUser) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.88)';
        const uLines = wrapLines(`Last: "${hud.lastUser}"`, CV_W - 44, 1);
        ctx.fillText(uLines[0] || '', 22, y1);
        y1 += 24;
      }
      if (hud.lastAi) {
        ctx.fillStyle = 'rgba(203, 213, 225, 0.82)';
        const aLines = wrapLines(`AI: ${hud.lastAi}`, CV_W - 44, 1);
        ctx.fillText(aLines[0] || '', 22, y1);
      }
    } else {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.fillText('Previous: Ready for conversation', 22, 82);
    }

    // Soft slot separator
    ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.fillRect(20, 114, CV_W - 40, 1.5);

    // SLOT 2 (BOTTOM): ONGOING LIVE CONVERSATION (crisp high-contrast)
    const livePrefix = hud.liveRole === 'user' ? 'You: ' : 'AI: ';
    const liveContent = hud.liveText || (hud.status === 'listening' ? 'Listening… speak a command' : 'Say a command or show 👍 Thumbs Up');
    ctx.font = '700 22px Inter, sans-serif';
    ctx.fillStyle = hud.liveRole === 'user' ? '#67e8f9' : '#f8fafc';
    const liveLines = wrapLines(`${livePrefix}${liveContent}`, CV_W - 44, 3);
    const startY = liveLines.length === 1 ? 168 : (liveLines.length === 2 ? 154 : 142);
    liveLines.forEach((ln, idx) => {
      ctx.fillText(ln, 22, startY + idx * 30);
    });

    tex.needsUpdate = true;
    dirty = false;
    lastDrawTs = now;
  }

  function hasAnyContent() {
    return Boolean(hud.liveText || hud.lastUser || hud.lastAi || hud.status !== 'idle');
  }

  function shouldRender() {
    if (STATE.inLobby) return false;
    const enabledForMe = isHost() ? hud.hostVisible : (hud.hostVisible && hud.viewerLocalOn);
    return enabledForMe && hasAnyContent();
  }

  function update(dt = 0.016, now = performance.now()) {
    const show = shouldRender();
    if (!show) {
      group.visible = false;
      currentOpacity = 0;
      hasSnapped = false;
      return;
    }

    // Calm ambient fade: crisp when active, softly translucent when idle > 12s so view stays clear
    const idleAge = hud.ts > 0 ? (now - hud.ts) : 0;
    const targetOp = (hud.status !== 'idle') ? 0.94 : (idleAge > 14000 ? 0.34 : 0.72);
    currentOpacity += (targetOp - currentOpacity) * clamp(dt * 6, 0.08, 0.35);
    mat.opacity = currentOpacity;
    group.visible = true;

    // Dirty-flag canvas redraw (max ~8 FPS during live interim speech -> zero lag!)
    if (dirty && (now - lastDrawTs) >= 120) {
      redraw(now);
    }

    // Mode-aware peripheral upper-right floating anchor (works in 3D, AR, VR Stereo & ARCore XR!)
    const activeCam = getActiveCam();
    if (!activeCam) return;
    activeCam.updateMatrixWorld();
    activeCam.getWorldPosition(_cPos);
    activeCam.getWorldQuaternion(_cQuat);

    const isVR = STATE.mode === 'vr';
    const isSim = STATE.mode === 'sim';
    const dist = isVR ? 0.96 : (isSim ? 0.38 : 0.76);
    const fovRad = THREE.MathUtils.degToRad(clamp(activeCam.fov || 60, 38, 90));
    const effAspect = isVR
      ? clamp((window.innerWidth * 0.5) / Math.max(1, window.innerHeight), 0.42, 1.8)
      : clamp(activeCam.aspect || (window.innerWidth / Math.max(1, window.innerHeight)), 0.42, 2.2);

    const halfH = dist * Math.tan(fovRad * 0.5);
    const halfW = halfH * effAspect;

    // Compact readable width (~36-42% of screen width in portrait, ~30% in landscape/VR)
    const widthFrac = effAspect < 0.85 ? 0.44 : 0.31;
    const cardW = clamp(halfW * 2 * widthFrac, isSim ? 0.13 : 0.22, isSim ? 0.28 : 0.44);
    mesh.scale.set(cardW, cardW, 1);

    // Park neatly in upper-right peripheral zone (below Top HUD, completely clear of center 3D model)
    const marginX = halfW * 0.06;
    const localX = halfW - cardW * 0.5 - marginX;
    const localY = halfH * (effAspect < 0.85 ? 0.40 : 0.46);
    _localOff.set(localX, localY, -dist);

    _tPos.copy(_localOff).applyQuaternion(_cQuat).add(_cPos);
    _tQuat.copy(_cQuat).multiply(_tiltQ);

    if (!hasSnapped) {
      group.position.copy(_tPos);
      group.quaternion.copy(_tQuat);
      hasSnapped = true;
    } else {
      // Smooth weightless hologram lag so phone hand micro-shake never jitters the text
      const k = 1 - Math.exp(-6.5 * clamp(dt, 0.005, 0.06));
      group.position.lerp(_tPos, k);
      group.quaternion.slerp(_tQuat, k);
    }
  }

  function exportSyncPayload() {
    return {
      visible: hud.hostVisible,
      status: hud.status,
      lastUser: hud.lastUser.slice(0, 120),
      lastAi: hud.lastAi.slice(0, 140),
      liveRole: hud.liveRole,
      liveText: hud.liveText.slice(0, 160),
      hostName: STATE.deviceName || 'Host',
      ts: Date.now()
    };
  }

  function setState(patch, { broadcast = true, immediate = false } = {}) {
    Object.assign(hud, patch);
    hud.ts = performance.now();
    dirty = true;
    if (immediate) redraw(hud.ts);
    if (broadcast && isHost()) {
      hooks.syncVoiceHud?.(exportSyncPayload(), { immediate });
    }
  }

  function applyRemote(remoteHud) {
    if (!remoteHud || isHost()) return;
    hud.hostVisible = remoteHud.visible !== false;
    hud.status = remoteHud.status || 'idle';
    hud.lastUser = remoteHud.lastUser || '';
    hud.lastAi = remoteHud.lastAi || '';
    hud.liveRole = remoteHud.liveRole || 'ai';
    hud.liveText = remoteHud.liveText || '';
    hud.hostName = remoteHud.hostName || 'Host';
    hud.ts = performance.now();
    dirty = true;
    redraw(hud.ts);
  }

  return {
    update,
    setState,
    applyRemote,
    setHostVisible(on) {
      hud.hostVisible = Boolean(on);
      dirty = true;
      if (isHost()) hooks.syncVoiceHud?.(exportSyncPayload(), { immediate: true });
    },
    isHostVisible: () => hud.hostVisible,
    setViewerLocalVisible(on) {
      hud.viewerLocalOn = Boolean(on);
      dirty = true;
    },
    isViewerLocalVisible: () => hud.viewerLocalOn,
    clearContent() {
      hud.lastUser = '';
      hud.lastAi = '';
      hud.liveText = '';
      hud.status = 'idle';
      dirty = true;
      if (isHost()) hooks.syncVoiceHud?.(exportSyncPayload(), { immediate: true });
    }
  };
})();

/* =========================================================================
   CAMERA-RELATIVE BOARD HELPERS & FAST LOCAL PARSER
   ========================================================================= */
function getBoardRelativeAxes() {
  const activeCam = getActiveCam();
  activeCam.updateMatrixWorld(true);
  anchorGroup.updateMatrixWorld(true);
  activeCam.getWorldQuaternion(_camQ);
  anchorGroup.getWorldQuaternion(_invAnchorQ).invert();

  _vRight.set(1, 0, 0).applyQuaternion(_camQ).applyQuaternion(_invAnchorQ);
  _vRight.y = 0;
  if (_vRight.lengthSq() < 1e-4) _vRight.set(1, 0, 0);
  _vRight.normalize();

  _vFwd.set(0, 0, -1).applyQuaternion(_camQ).applyQuaternion(_invAnchorQ);
  _vFwd.y = 0;
  if (_vFwd.lengthSq() < 0.04) {
    _vFwd.set(0, 1, 0).applyQuaternion(_camQ).applyQuaternion(_invAnchorQ);
    _vFwd.y = 0;
  }
  if (_vFwd.lengthSq() < 1e-4) _vFwd.set(0, 0, -1);
  _vFwd.normalize();

  return { right: _vRight, fwd: _vFwd };
}

function moveObjRelativeMm(obj, rightMm, forwardMm, upMm = 0) {
  if (!obj) return;
  const { right, fwd } = getBoardRelativeAxes();
  obj.px = clamp(Math.round((obj.px || 0) + right.x * rightMm + fwd.x * forwardMm), -150, 150);
  obj.pz = clamp(Math.round((obj.pz || 0) + right.z * rightMm + fwd.z * forwardMm), -120, 120);
  if (upMm !== 0) obj.py = clamp(Math.round((obj.py || 0) + upMm), 0, 160);
}

function computePlacementSlotCoords(slot) {
  if (!slot || slot === 'auto') return null;
  if (slot === 'center' || slot === 'middle') return { px: 0, pz: 0 };
  const { right, fwd } = getBoardRelativeAxes();
  let rMm = 0, fMm = 0;
  if (slot.includes('left')) rMm -= 68;
  if (slot.includes('right')) rMm += 68;
  if (slot.includes('back') || slot.includes('far') || slot.includes('behind')) fMm += 54;
  if (slot.includes('front') || slot.includes('near') || slot.includes('closer')) fMm -= 54;
  return {
    px: clamp(Math.round(right.x * rMm + fwd.x * fMm), -135, 135),
    pz: clamp(Math.round(right.z * rMm + fwd.z * fMm), -105, 105)
  };
}

function extractNumber(text, fallback) {
  const m = text.match(/(-?\d+(?:\.\d+)?)/);
  if (m) return parseFloat(m[1]);
  for (const w of text.split(/\s+/)) {
    if (Object.prototype.hasOwnProperty.call(NUM_WORDS, w)) return NUM_WORDS[w];
  }
  return fallback;
}

function extractPlacementSlot(text) {
  const parts = [];
  if (/\b(on the left|to the left|at left|left side|left)\b/.test(text)) parts.push('left');
  if (/\b(on the right|to the right|at right|right side|right)\b/.test(text)) parts.push('right');
  if (/\b(in the back|at the back|behind|back|far)\b/.test(text)) parts.push('back');
  if (/\b(in front|at the front|front|closer|near)\b/.test(text)) parts.push('front');
  if (/\b(in the center|at the center|center|middle)\b/.test(text)) return 'center';
  return parts.length ? parts.join('_') : 'auto';
}

function extractColorHex(text) {
  for (const w of text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/)) {
    if (COLOR_MAP[w]) return { hex: COLOR_MAP[w], word: w };
  }
  return null;
}

function normalizeShapePhrase(raw) {
  let s = raw.toLowerCase();
  for (const [rx, rep] of SHAPE_SYNONYMS) s = s.replace(rx, rep);
  return s;
}

function findObjectByName(query) {
  const q = (query || '').trim().toLowerCase();
  if (!q || !STATE.objects.length) return null;
  const exact = STATE.objects.find((o) => (o.name || '').toLowerCase() === q);
  if (exact) return exact;
  const partial = STATE.objects.find((o) => (o.name || '').toLowerCase().includes(q) || (o.modelId || '').toLowerCase().includes(q));
  if (partial) return partial;
  for (const w of q.split(/\s+/).filter((x) => x.length >= 3)) {
    const hit = STATE.objects.find((o) => (o.name || '').toLowerCase().includes(w) || (o.modelId || '').toLowerCase().includes(w));
    if (hit) return hit;
  }
  return null;
}

function looksLikeQuestionOrComplex(raw) {
  const s = (raw || '').trim().toLowerCase();
  if (s.includes('?')) return true;
  if (/^(what|how|why|who|where|when|tell me|explain|suggest|can you tell|give me|list|describe|compare|hi|hello|hey\b)\b/.test(s)) return true;
  if (/\b(beside the|next to the|around the|between the|on top of|instead of)\b/.test(s)) return true;
  return false;
}

function parseSingleLocalClause(rawClause) {
  const text = applyPhoneticFixes(rawClause);
  if (!text) return null;

  if (/\b(switch|go|open|start|enter|launch|change|turn on)\b/.test(text) || /^(3d view|ar view|vr mode|spatial xr|xr mode|ar mode|3d mode)$/.test(text)) {
    if (/\b(spatial xr|xr mode|xr view|arcore)\b/.test(text)) return { type: 'mode', value: 'xr' };
    if (/\b(vr mode|vr view|virtual reality|stereo vr)\b/.test(text)) return { type: 'mode', value: 'vr' };
    if (/\b(ar view|ar mode|camera view|augmented reality)\b/.test(text) && !/\bpanel\b/.test(text)) return { type: 'mode', value: 'ar' };
    if (/\b(3d view|3d mode|studio view|simulator)\b/.test(text)) return { type: 'mode', value: 'sim' };
    if (/\b(orbit mode|orbit view)\b/.test(text)) return { type: 'sim_drag', value: 'orbit' };
    if (/\b(edit mode|edit object|edit obj)\b/.test(text)) return { type: 'sim_drag', value: 'edit' };
  }

  if (/\b(hand gestures|gestures|hand tracking)\b/.test(text)) {
    if (/\b(off|stop|disable|close)\b/.test(text)) return { type: 'tool', name: 'gestures', value: false };
    if (/\b(on|start|enable|open)\b/.test(text)) return { type: 'tool', name: 'gestures', value: true };
    return { type: 'tool', name: 'gestures', value: 'toggle' };
  }
  if (/\b(ai depth|depth occlusion|depth anything|depth mode)\b/.test(text)) {
    if (/\b(off|stop|disable|close)\b/.test(text)) return { type: 'tool', name: 'ai_depth', value: false };
    if (/\b(on|start|enable|open)\b/.test(text)) return { type: 'tool', name: 'ai_depth', value: true };
    return { type: 'tool', name: 'ai_depth', value: 'toggle' };
  }
  if (/\binferno\b/.test(text)) {
    if (/\b(off|close|hide|disable)\b/.test(text)) return { type: 'tool', name: 'inferno', value: 'off' };
    if (/\bsplit\b/.test(text)) return { type: 'tool', name: 'inferno', value: 'split' };
    if (/\boverlay\b/.test(text)) return { type: 'tool', name: 'inferno', value: 'overlay' };
    if (/\b(pip|picture|corner|mini)\b/.test(text)) return { type: 'tool', name: 'inferno', value: 'pip' };
    return { type: 'tool', name: 'inferno', value: 'split' };
  }
  if (/\b(flip camera|flip cam|switch camera|front camera|rear camera|back camera)\b/.test(text)) return { type: 'tool', name: 'flip_cam' };
  if (/\b(qr code|invite qr|show qr|join qr)\b/.test(text)) return { type: 'tool', name: 'qr' };
  if (/\bboard\b/.test(text) || /\b(a3|a4)\b/.test(text)) {
    if (/\bfullscreen\b/.test(text)) return { type: 'board', preset: /\b(exit|close|hide|off)\b/.test(text) ? 'fullscreen_close' : 'fullscreen_open' };
    if (/\ba3\b/.test(text)) return { type: 'board', preset: 'a3' };
    if (/\ba4\b/.test(text)) return { type: 'board', preset: 'a4' };
    if (/\b(tablet|tab)\b/.test(text)) return { type: 'board', preset: 'tab' };
    if (/\btable\b/.test(text) && /\bboard\b/.test(text)) return { type: 'board', preset: 'table' };
  }

  if (/^(undo|go back|revert|take that back|undo last)/.test(text)) return { type: 'undo' };
  if (/\b(reset all|tidy all|clean up|reset scene|reset everything)\b/.test(text)) return { type: 'reset_all' };
  if (/\b(reset object|reset selected|reset position|reset it|reset)\b/.test(text) && !/\bpanel\b/.test(text)) return { type: 'reset_obj' };

  if (/\b(ar panel|panel|menu|screen)\b/.test(text)) {
    if (/\b(close|hide|dismiss|remove|off)\b/.test(text)) return { type: 'panel', action: 'close' };
    if (/\b(bring|here|recenter|reset|come|front|closer)\b/.test(text)) return { type: 'panel', action: 'recenter' };
    if (/\b(next)\b/.test(text)) return { type: 'panel', action: 'next' };
    if (/\b(prev|previous|back)\b/.test(text)) return { type: 'panel', action: 'prev' };
    if (/\b(keyboard|type)\b/.test(text)) return { type: 'panel', action: 'keyboard' };
    if (/\b(open|show|summon|on)\b/.test(text)) return { type: 'panel', action: 'open' };
  }
  if (/\boverlay\b/.test(text)) {
    if (/\b(hide|off|disable)\b/.test(text)) return { type: 'overlay', value: false };
    if (/\b(show|on|enable)\b/.test(text)) return { type: 'overlay', value: true };
    return { type: 'overlay', value: 'toggle' };
  }
  if (/\bgravity\b/.test(text)) {
    if (/\b(off|disable)\b/.test(text)) return { type: 'gravity', value: false };
    if (/\b(on|enable)\b/.test(text)) return { type: 'gravity', value: true };
    return { type: 'gravity', value: 'toggle' };
  }

  if (/^(delete|remove|destroy|clear)\b/.test(text)) {
    if (/\b(all|everything)\b/.test(text)) return { type: 'clear_all' };
    const targetName = text.replace(/^(delete|remove|destroy|clear)\s*(the|selected|this|current|object|model)?\s*/, '').trim();
    return { type: 'delete', target: targetName || null };
  }
  if (/^(duplicate|clone|copy)\b/.test(text)) return { type: 'duplicate' };
  if (/^(hide|invisible)\b/.test(text) && !/\b(panel|overlay)\b/.test(text)) return { type: 'visibility', value: false };
  if (/^(show|unhide)\b/.test(text) && !/\b(panel|overlay|qr|inferno)\b/.test(text)) return { type: 'visibility', value: true };

  if (/^(select|pick|choose|focus|switch to|next|previous)\b/.test(text)) {
    if (/\bnext\b/.test(text)) return { type: 'select_cycle', dir: 1 };
    if (/\b(prev|previous)\b/.test(text)) return { type: 'select_cycle', dir: -1 };
    const target = text.replace(/^(select|pick|choose|focus|switch to)\s*(the|object|model)?\s*/, '').trim();
    if (target) return { type: 'select', target };
  }

  if (/\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new)\b/.test(text)) {
    const slot = extractPlacementSlot(text);
    const colInfo = extractColorHex(text);
    let sc = 1.0;
    if (/\b(tiny|mini|small|little)\b/.test(text)) sc = 0.65;
    else if (/\b(big|large|huge|giant)\b/.test(text)) sc = 1.45;

    for (const pr of PRESET_ALIASES) {
      if (pr.words.some((w) => text.includes(w))) {
        return { type: 'spawn', kind: 'preset', modelId: pr.id, name: pr.name, color: colInfo?.hex || '#22d3ee', sc, slot };
      }
    }

    const cleanedForShape = normalizeShapePhrase(
      text
        .replace(/\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new|a|an|the|please|me|in|on|at|to|of|with|left|right|front|back|center|middle|side|here|there|board|table)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    const parsed = parseText3D(cleanedForShape);
    if (parsed) {
      return {
        type: 'spawn', kind: 'text3d', spec: parsed, modelId: parsed.shape,
        name: parsed.label.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 22),
        color: parsed.color, sc: parsed.sc, wf: parsed.wf, slot
      };
    }
  }

  if (/\b(enlarge|bigger|larger|grow|increase size|scale up|zoom in|make it big|double size|double it|twice as big)\b/.test(text)) {
    const isDouble = /\b(double|twice)\b/.test(text);
    const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%/);
    const mult = isDouble ? 2.0 : (pctMatch ? (1 + parseFloat(pctMatch[1]) / 100) : 1.32);
    return { type: 'scale', mode: 'mult', value: mult };
  }
  if (/\b(shrink|smaller|tiny|decrease size|scale down|zoom out|make it small|half size|half it)\b/.test(text)) {
    return { type: 'scale', mode: 'mult', value: /\bhalf\b/.test(text) ? 0.5 : 0.74 };
  }
  if (/\b(normal size|original size|default size|reset scale|reset size)\b/.test(text)) return { type: 'scale', mode: 'abs', value: 1.0 };
  if (/\bscale\b/.test(text)) {
    const pct = text.match(/(\d+(?:\.\d+)?)\s*(%|percent)/);
    if (pct) return { type: 'scale', mode: 'abs', value: parseFloat(pct[1]) / 100 };
    const val = extractNumber(text, null);
    if (val !== null && val > 0) return { type: 'scale', mode: 'abs', value: val > 5 ? val / 100 : val };
  }

  if (/\b(center it|center object|move to center|back to center|put in center)\b/.test(text)) return { type: 'move_center' };
  if (/\b(move|slide|shift|push|pull|lift|raise|elevate|hover|float|lower|drop|bring closer|push away)\b/.test(text) ||
      /^(left|right|up|down|forward|back|closer|away)(\s+\d+)?$/.test(text)) {
    let step = extractNumber(text, 35);
    if (/\bcm\b/.test(text)) step *= 10;
    else if (/\b(bit|little|slightly)\b/.test(text)) step = 18;
    else if (/\b(lot|far|more)\b/.test(text)) step = 60;

    let rightMm = 0, fwdMm = 0, upMm = 0;
    if (/\bleft\b/.test(text)) rightMm -= step;
    if (/\bright\b/.test(text)) rightMm += step;
    if (/\b(forward|away|farther|further)\b/.test(text)) fwdMm += step;
    else if (/\bback\b/.test(text) && !/\b(front|closer|near)\b/.test(text)) fwdMm += step;
    if (/\b(closer|near|front|towards me|toward me|pull)\b/.test(text)) fwdMm -= step;
    if (/\b(up|lift|raise|higher|elevate|float|hover)\b/.test(text)) upMm += step;
    if (/\b(down|lower|drop|ground|floor)\b/.test(text)) upMm -= step;

    if (rightMm !== 0 || fwdMm !== 0 || upMm !== 0) return { type: 'move', rightMm, fwdMm, upMm };
  }

  if (/\b(stop spinning|pause spin|stop spin|freeze spin|dont spin|don't spin)\b/.test(text)) return { type: 'spin', value: false };
  if (/\b(start spinning|auto spin|keep spinning|spin it|spin)\b/.test(text) && !/\b(left|right|\d+)\b/.test(text)) return { type: 'spin', value: true };
  if (/\b(rotate|turn|twist|flip|tilt|spin)\b/.test(text)) {
    const deg = extractNumber(text, /\b(flip|around)\b/.test(text) ? 180 : 45);
    if (/\bleft\b|\bcounter/.test(text)) return { type: 'rotate', ry: -deg };
    if (/\bright\b|\bclockwise/.test(text)) return { type: 'rotate', ry: deg };
    if (/\b(tilt up|up|back)\b/.test(text)) return { type: 'rotate', rx: -deg };
    if (/\b(tilt down|down|forward)\b/.test(text)) return { type: 'rotate', rx: deg };
    return { type: 'rotate', ry: deg };
  }
  if (/\b(explode|disassemble|split apart|open up)\b/.test(text)) return { type: 'explode', value: 1 };
  if (/\b(assemble|reassemble|put back|close up|collapse)\b/.test(text)) return { type: 'explode', value: 0 };

  if (/\bwireframe\b/.test(text)) {
    if (/\b(off|disable|solid)\b/.test(text)) return { type: 'wireframe', value: false };
    if (/\b(on|enable)\b/.test(text)) return { type: 'wireframe', value: true };
    return { type: 'wireframe', value: 'toggle' };
  }
  if (/\b(solid view|solid mode|make it solid)\b/.test(text)) return { type: 'wireframe', value: false };
  if (/\b(color|colour|paint|make it|change to|turn it)\b/.test(text)) {
    const col = extractColorHex(text);
    if (col) return { type: 'color', hex: col.hex, word: col.word };
  }

  return null;
}

function parseLocalTranscript(transcript) {
  const clean = (transcript || '').trim();
  if (!clean || looksLikeQuestionOrComplex(clean)) return [];
  const clauses = clean.split(/\s+(?:and then|then|and)\s+/i).map((c) => c.trim()).filter(Boolean);
  const actions = [];
  for (const c of clauses) {
    const act = parseSingleLocalClause(c);
    if (act) actions.push(act);
    else return [];
  }
  return actions;
}

/* =========================================================================
   FULL APP + 3D SCENE ACTION EXECUTOR
   ========================================================================= */
function executeSpatialActions(actions, { skipUndo = false } = {}) {
  if (!isHost() || !Array.isArray(actions) || !actions.length) return [];

  const mutatingTypes = new Set([
    'move', 'move_center', 'scale', 'rotate', 'spin', 'explode', 'wireframe',
    'color', 'visibility', 'delete', 'clear_all', 'duplicate', 'reset_obj'
  ]);
  if (!skipUndo && actions.some((a) => mutatingTypes.has(a.type))) pushUndoSnapshot();

  const summaries = [];
  let needReconcile = false;
  let needSync = false;

  for (const a of actions) {
    if (!a || !a.type) continue;

    if (a.type === 'mode') {
      if (a.value === 'sim') { window.AR_ACTIONS?.switchToSim?.(); summaries.push('Switched to 3D View'); }
      else if (a.value === 'ar') { window.AR_ACTIONS?.startARCam?.(); summaries.push('Switched to AR View'); }
      else if (a.value === 'vr') {
        if (canUseVR()) { window.AR_ACTIONS?.startVRMode?.(); summaries.push('Started VR Mode'); }
        else summaries.push('VR requires phone');
      } else if (a.value === 'xr') {
        const xrBtn = $('btn-mode-xr');
        if (xrBtn && STATE.mode !== 'xr' && !isIOSSpatialActive()) xrBtn.click();
        summaries.push('Launched Spatial XR');
      }
      continue;
    }

    if (a.type === 'sim_drag') {
      if (a.value === 'orbit') { window.AR_ACTIONS?.setSimOrbit?.(); summaries.push('3D Orbit Mode'); }
      else if (a.value === 'edit') { window.AR_ACTIONS?.setSimEdit?.(); summaries.push('3D Edit Mode'); }
      continue;
    }

    if (a.type === 'tool') {
      if (a.name === 'gestures') {
        const want = a.value === 'toggle' ? !STATE.gesturesOn : Boolean(a.value);
        if (want !== STATE.gesturesOn) window.AR_ACTIONS?.toggleGestures?.();
        summaries.push(want ? 'Hand Gestures ON' : 'Hand Gestures OFF');
      } else if (a.name === 'ai_depth') {
        const cur = AIDepthEngine.isEnabled();
        const want = a.value === 'toggle' ? !cur : Boolean(a.value);
        if (want !== cur) $('btn-ai-depth')?.click();
        summaries.push(want ? 'AI Depth ON' : 'AI Depth OFF');
      } else if (a.name === 'inferno') {
        const target = ['off', 'pip', 'split', 'overlay'].includes(a.value) ? a.value : 'split';
        const btn = document.querySelector(`.inf-mode[data-inf="${target}"]`);
        if (btn) btn.click();
        else { DepthOcclusion.setInfernoMode(target); hooks.updateDepthUI?.(); }
        summaries.push(`Inferno: ${target.toUpperCase()}`);
      } else if (a.name === 'flip_cam') {
        window.AR_ACTIONS?.flipCam?.();
        summaries.push('Flipped Camera');
      } else if (a.name === 'qr') {
        $('btn-show-qr')?.click();
        summaries.push('Opened Room QR');
      }
      continue;
    }

    if (a.type === 'board') {
      if (a.preset === 'fullscreen_open') { $('btn-fs-board')?.click(); summaries.push('Fullscreen Board ON'); }
      else if (a.preset === 'fullscreen_close') { $('btn-close-fs')?.click(); summaries.push('Fullscreen Board Closed'); }
      else if (a.preset === 'a3' || a.preset === 'a4' || a.preset === 'tab' || a.preset === 'table') {
        const mapW = { tab: '23.7', a4: '29.7', a3: '42.0', table: '80.0' };
        const btn = document.querySelector(`.board-preset[data-w="${mapW[a.preset]}"]`);
        if (btn) btn.click();
        summaries.push(`Board → ${a.preset.toUpperCase()}`);
      } else if (Number.isFinite(a.wCm) && Number.isFinite(a.hCm)) {
        if (applyBoardConfig({ sheetW_mm: a.wCm * 10, sheetH_mm: a.hCm * 10 })) summaries.push(`Board → ${a.wCm}×${a.hCm} cm`);
      }
      continue;
    }

    if (a.type === 'undo') { undoSceneAction(); summaries.push('Undid last change'); continue; }
    if (a.type === 'reset_all') { resetAllSceneObjects(); summaries.push('Reset all objects'); continue; }
    if (a.type === 'panel') {
      if (a.action === 'open' && !STATE.arScreenOn) toggleARScreen();
      else if (a.action === 'close' && STATE.arScreenOn) toggleARScreen();
      else if (a.action === 'recenter') {
        if (!STATE.arScreenOn) toggleARScreen();
        SpatialOS.placeInFrontOfViewer(false);
      } else if (a.action === 'next') {
        if (!STATE.arScreenOn) toggleARScreen();
        SpatialOS.nextPage(1);
      } else if (a.action === 'prev') {
        if (!STATE.arScreenOn) toggleARScreen();
        SpatialOS.nextPage(-1);
      } else if (a.action === 'keyboard') {
        if (!STATE.arScreenOn) toggleARScreen();
        SpatialOS.setPage(2);
      }
      summaries.push(`AR Panel: ${a.action}`);
      continue;
    }
    if (a.type === 'overlay') {
      const want = a.value === 'toggle' ? !STATE.overlayOn : Boolean(a.value);
      if (want !== STATE.overlayOn) (hooks.toggleOverlay || window.AR_ACTIONS?.toggleOverlay)?.();
      summaries.push(`Overlay ${STATE.overlayOn ? 'ON' : 'OFF'}`);
      continue;
    }
    if (a.type === 'gravity') {
      const want = a.value === 'toggle' || a.value === undefined ? !STATE.gravityOn : Boolean(a.value);
      if (want !== STATE.gravityOn) (hooks.toggleGravity || window.AR_ACTIONS?.toggleGravity)?.();
      summaries.push(`Gravity ${want ? 'ON' : 'OFF'}`);
      continue;
    }

    if (a.type === 'spawn') {
      const count = clamp(Math.round(Number(a.count) || 1), 1, 4);
      for (let i = 0; i < count; i++) {
        const coords = computePlacementSlotCoords(a.slot);
        const overrides = {
          kind: a.kind || 'preset',
          modelId: a.modelId || a.shape || 'gyro',
          name: (a.name || '3D Object').slice(0, 22),
          color: a.color || '#22d3ee',
          sc: clamp(Number(a.sc) || 1.0, 0.3, 2.5),
          wf: Boolean(a.wf),
          spin: a.spin !== undefined ? Boolean(a.spin) : (a.kind === 'preset')
        };
        if (a.spec) overrides.spec = a.spec;
        if (coords) {
          overrides.px = clamp(coords.px + (i > 0 ? i * 38 : 0), -145, 145);
          overrides.pz = coords.pz;
        }
        if (Number.isFinite(a.px)) overrides.px = clamp(Math.round(a.px), -150, 150);
        if (Number.isFinite(a.py)) overrides.py = clamp(Math.round(a.py), 0, 160);
        if (Number.isFinite(a.pz)) overrides.pz = clamp(Math.round(a.pz), -120, 120);
        addSceneObject(overrides, false);
      }
      summaries.push(count > 1 ? `Added ${count}× ${a.name || 'Object'}` : `Added ${a.name || 'Object'}`);
      continue;
    }

    if (a.type === 'select') {
      const target = findObjectByName(a.target);
      if (target) {
        STATE.selectedId = target.id;
        renderObjList(); syncSlidersFromSelected(); needSync = true;
        summaries.push(`Selected ${target.name}`);
      } else summaries.push(`Couldn't find "${a.target}"`);
      continue;
    }
    if (a.type === 'select_cycle' && STATE.objects.length > 0) {
      const idx = Math.max(0, STATE.objects.findIndex((o) => o.id === STATE.selectedId));
      const next = STATE.objects[(idx + (a.dir || 1) + STATE.objects.length) % STATE.objects.length];
      STATE.selectedId = next.id;
      renderObjList(); syncSlidersFromSelected(); needSync = true;
      summaries.push(`Selected ${next.name}`);
      continue;
    }
    if (a.type === 'clear_all') {
      STATE.objects.forEach((o) => localBlobCache.delete(o.id));
      STATE.objects = []; STATE.selectedId = null;
      needReconcile = true; needSync = true;
      summaries.push('Cleared all objects');
      continue;
    }
    if (a.type === 'delete') {
      const target = a.target ? findObjectByName(a.target) : getSelectedObj();
      if (target) {
        const idx = STATE.objects.findIndex((o) => o.id === target.id);
        if (idx !== -1) {
          localBlobCache.delete(target.id);
          STATE.objects.splice(idx, 1);
          if (STATE.selectedId === target.id) STATE.selectedId = STATE.objects[0]?.id || null;
          needReconcile = true; needSync = true;
          summaries.push(`Removed ${target.name}`);
        }
      }
      continue;
    }

    const sel = getSelectedObj();
    if (!sel) { summaries.push('No 3D object selected'); continue; }

    if (a.type === 'duplicate') {
      const copy = {
        ...sel,
        name: `${sel.name} 2`.slice(0, 22),
        px: clamp((sel.px || 0) + 45, -145, 145),
        spec: sel.spec ? { ...sel.spec } : null
      };
      delete copy.id;
      addSceneObject(copy, false);
      summaries.push(`Duplicated ${sel.name}`);
    } else if (a.type === 'reset_obj') {
      Object.assign(sel, { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, sc: 1.0, ex: 0 });
      needSync = true; summaries.push(`Reset ${sel.name}`);
    } else if (a.type === 'move_center') {
      sel.px = 0; sel.pz = 0;
      needSync = true; summaries.push(`Centered ${sel.name}`);
    } else if (a.type === 'move') {
      moveObjRelativeMm(sel, a.rightMm || 0, a.fwdMm || 0, a.upMm || 0);
      needSync = true; summaries.push(`Moved ${sel.name}`);
    } else if (a.type === 'scale') {
      const nextSc = a.mode === 'abs' ? Number(a.value) : (sel.sc || 1.0) * Number(a.value || 1.25);
      sel.sc = clamp(+nextSc.toFixed(2), 0.3, 2.5);
      needSync = true; summaries.push(`Scaled ${sel.sc.toFixed(2)}x`);
    } else if (a.type === 'rotate') {
      bakeAutoSpinIfNeeded(sel);
      if (Number.isFinite(a.rx)) sel.rx = wrapDeg((sel.rx || 0) + a.rx);
      if (Number.isFinite(a.ry)) sel.ry = wrapDeg((sel.ry || 0) + a.ry);
      if (Number.isFinite(a.rz)) sel.rz = wrapDeg((sel.rz || 0) + a.rz);
      needSync = true; summaries.push(`Rotated ${sel.name}`);
    } else if (a.type === 'spin') {
      sel.spin = Boolean(a.value);
      needSync = true; summaries.push(sel.spin ? 'Auto-Spin ON' : 'Auto-Spin OFF');
    } else if (a.type === 'explode') {
      sel.ex = a.value > 0.5 ? 1 : 0;
      needSync = true; summaries.push(sel.ex ? `Exploded ${sel.name}` : `Assembled ${sel.name}`);
    } else if (a.type === 'wireframe') {
      sel.wf = a.value === 'toggle' ? !sel.wf : Boolean(a.value);
      needReconcile = true; needSync = true;
      summaries.push(sel.wf ? 'Wireframe ON' : 'Solid View');
    } else if (a.type === 'color' && a.hex) {
      sel.color = a.hex;
      needReconcile = true; needSync = true;
      summaries.push(`Colored ${a.word || a.hex}`);
    } else if (a.type === 'visibility') {
      sel.vis = Boolean(a.value);
      needReconcile = true; needSync = true;
      summaries.push(sel.vis ? `Shown ${sel.name}` : `Hidden ${sel.name}`);
    }
  }

  if (needReconcile) reconcileSceneObjects();
  renderObjList();
  syncSlidersFromSelected();
  if (needSync) hooks.syncRoomState();

  return summaries;
}

/* =========================================================================
   FAST GEMINI 3.5 FLASH-LITE ENGINE (MINIMAL THINKING)
   ========================================================================= */
function buildSlimAppContext() {
  return {
    mode: isIOSSpatialActive() ? 'ios_xr' : STATE.mode,
    room: STATE.roomCode || '-',
    peers: (STATE.participants || []).length || 1,
    board: `${(STATE.boardConfig.sheetW_mm / 10).toFixed(0)}x${(STATE.boardConfig.sheetH_mm / 10).toFixed(0)}cm`,
    panel: STATE.arScreenOn,
    objs: STATE.objects.map((o) => ({
      n: o.name, sel: o.id === STATE.selectedId, p: [o.px, o.py, o.pz], s: o.sc, c: o.color
    }))
  };
}

const GEMINI_SYSTEM_INSTRUCTION = `You are SpacialSync AI, a fast voice/chat AR/VR studio assistant.
Fix speech-to-text typos ("write"->right, "fear"->sphere, "jairo"->gyro, "off now"/bye->endConversation).
Return ONLY valid JSON: {"reply":"short 4-14 word reply","actions":[...],"endConversation":false}
Set "endConversation":true if the user says goodbye, thanks/that's all, off now, stop listening, stop talking, or wraps up.
Action types:
- spawn preset: {"type":"spawn","kind":"preset","modelId":"gyro|pavilion|atom|drone","name":"...","color":"#hex","sc":1,"slot":"auto|center|left|right|front|back","count":1}
- spawn shape: {"type":"spawn","kind":"text3d","shape":"sphere|cube|cylinder|cone|torus|pyramid|icosahedron|table|chair|house|tree|rocket|snowman","mat":"matte|metal|glass|glow","name":"...","color":"#hex","sc":1,"slot":"auto|center|left|right|front|back","count":1}
- object: select(target), select_cycle(dir), move(rightMm,fwdMm,upMm), move_center, scale(mode:"mult|abs",value), rotate(rx,ry,rz), spin(value), explode(value:0|1), wireframe(value), color(hex,word), visibility(value), duplicate, delete(target), clear_all, undo, reset_obj, reset_all
- app: panel(action:"open|close|recenter|next|prev|keyboard"), mode(value:"sim|ar|vr|xr"), sim_drag(value:"orbit|edit"), tool(name:"gestures|ai_depth|flip_cam|qr",value:true|false), tool(name:"inferno",value:"off|pip|split|overlay"), overlay(value), gravity(value), board(preset:"tab|a4|a3|table|fullscreen_open|fullscreen_close").`;

function getCachedModelId() {
  try { return (localStorage.getItem(GEMINI_MODEL_CACHE_KEY) || '').trim(); }
  catch (_) { return ''; }
}

function setCachedModelId(m) {
  try {
    if (m) localStorage.setItem(GEMINI_MODEL_CACHE_KEY, m);
    else localStorage.removeItem(GEMINI_MODEL_CACHE_KEY);
  } catch (_) {}
}

async function discoverFastFlashModel(apiKey) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) return null;
    const data = await res.json();
    const list = (data?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => (m.name || '').replace(/^models\//, ''));
    const lite = list.find((n) => /flash-lite/i.test(n) && !/tts|live|image|audio|transcribe/i.test(n));
    const flash = list.find((n) => /flash/i.test(n) && !/tts|live|image|audio|thinking|transcribe/i.test(n));
    return lite || flash || null;
  } catch (_) {
    return null;
  }
}

async function callGeminiInteractive(userMessage, apiKey, historyTurns = [], { testOnly = false } = {}) {
  const cached = getCachedModelId();
  const candidates = [];
  if (cached) candidates.push(cached);
  for (const m of PREFERRED_GEMINI_MODELS) {
    if (!candidates.includes(m)) candidates.push(m);
  }

  const contents = [];
  if (!testOnly) {
    for (const turn of historyTurns.slice(-8)) {
      contents.push({ role: turn.role, parts: [{ text: turn.text }] });
    }
    contents.push({ role: 'user', parts: [{ text: `STATE:${JSON.stringify(buildSlimAppContext())}\nHOST:${userMessage}` }] });
  } else {
    contents.push({ role: 'user', parts: [{ text: 'Return JSON: {"reply":"Fast AI ready!","actions":[],"endConversation":false}' }] });
  }

  let triedDiscovery = false;
  let lastErr = null;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const attemptCall = async (useMinimalThinking) => {
      const generationConfig = { responseMimeType: 'application/json', maxOutputTokens: 180 };
      if (useMinimalThinking) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }] },
          contents,
          generationConfig
        })
      });
    };

    try {
      let res = await attemptCall(true);
      if (res.status === 400) {
        const probeTxt = await res.clone().text().catch(() => '');
        if (/thinking/i.test(probeTxt)) res = await attemptCall(false);
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        const errMsg = errJson?.error?.message || `HTTP ${res.status}`;
        if (res.status === 404 || (res.status === 400 && /model/i.test(errMsg))) {
          lastErr = new Error(`${model}: ${errMsg}`);
          if (i === candidates.length - 1 && !triedDiscovery) {
            triedDiscovery = true;
            const discovered = await discoverFastFlashModel(apiKey);
            if (discovered && !candidates.includes(discovered)) candidates.push(discovered);
          }
          continue;
        }
        if (res.status === 429) {
          lastErr = new Error('Free-tier rate limit — wait a few seconds');
          continue;
        }
        throw new Error(errMsg);
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();

      let parsed;
      try { parsed = JSON.parse(cleanJson); }
      catch (_) { parsed = { reply: rawText.trim().slice(0, 160) || 'Done!', actions: [], endConversation: false }; }

      const acts = Array.isArray(parsed.actions) ? parsed.actions : [];
      const normalized = acts.map((a) => {
        if (a && a.type === 'spawn' && a.kind === 'text3d') {
          return {
            ...a,
            modelId: a.shape || a.modelId || 'cube',
            spec: { shape: a.shape || 'cube', mat: a.mat || 'matte', color: a.color || '#22d3ee', sc: a.sc || 1.0, wf: Boolean(a.wf) }
          };
        }
        return a;
      });

      setCachedModelId(model);
      return { reply: parsed.reply || '', actions: normalized, endConversation: Boolean(parsed.endConversation), model };
    } catch (err) {
      lastErr = err;
      if (/API key not valid|API_KEY_INVALID|permission/i.test(err?.message || '')) throw err;
    }
  }
  throw lastErr || new Error('Gemini request failed');
}

/* =========================================================================
   VOICE AI CONTROLLER: GREETING + 3D FLOATING CHAT + 60s AUTO-FOLLOW-UP
   ========================================================================= */
export const VoiceAI = (() => {
  const SpeechCtor = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null;

  let initialized = false;
  let recognition = null;
  let listening = false;
  let conversationActive = false;
  let processingAI = false;
  let speakingNow = false;

  // Preferences
  let autoFollowUp = true;
  let greetingEnabled = true;      // Always greets on AI Voice start!
  let speakReplies = true;         // Speaks replies & greetings aloud (echo-safe!)
  let chat3DEnabled = true;        // 3D Floating Transparent Voice Chat ON by default
  let brainMode = 'hybrid';
  let connectedModel = getCachedModelId();
  let greetingIdx = 0;

  let activeTurnToken = 0;
  let turnCommitted = false;
  let latestTranscript = '';
  let idleDeadlineTs = 0;

  // Track last completed exchange for 3D Floating Voice Chat
  let lastCompletedUser = '';
  let lastCompletedAi = '';

  let pauseCommitTimer = null;
  let restartTimer = null;
  let idleTickInterval = null;
  let pillHideTimer = null;
  let speakGuardTimer = null;

  const chatMessages = [];
  const geminiTurns = [];

  let btnTopMic = null;
  let btnArMic = null;
  let btnPanelListen = null;
  let badgeVoiceState = null;
  let livePill = null;
  let livePillText = null;
  let livePillDot = null;
  let chatLogEl = null;

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) || '{}');
      if (typeof p.autoFollowUp === 'boolean') autoFollowUp = p.autoFollowUp;
      if (typeof p.greetingEnabled === 'boolean') greetingEnabled = p.greetingEnabled;
      if (typeof p.speakReplies === 'boolean') speakReplies = p.speakReplies;
      if (typeof p.chat3DEnabled === 'boolean') chat3DEnabled = p.chat3DEnabled;
      if (p.brainMode === 'hybrid' || p.brainMode === 'gemini') brainMode = p.brainMode;
      VoiceChat3D.setHostVisible(chat3DEnabled);
      VoiceChat3D.setViewerLocalVisible(chat3DEnabled);
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify({
        autoFollowUp, greetingEnabled, speakReplies, chat3DEnabled, brainMode
      }));
    } catch (_) {}
  }

  function getSavedGeminiKey() {
    try { return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim(); }
    catch (_) { return ''; }
  }

  function saveGeminiKey(val) {
    try {
      const clean = (val || '').trim();
      if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean);
      else {
        localStorage.removeItem(GEMINI_KEY_STORAGE);
        setCachedModelId('');
        connectedModel = '';
      }
    } catch (_) {}
    updateVoiceUI();
  }

  function recordTurnMemory(userTxt, replyTxt, actions = []) {
    geminiTurns.push({ role: 'user', text: userTxt });
    geminiTurns.push({ role: 'model', text: JSON.stringify({ reply: replyTxt, actions }) });
    while (geminiTurns.length > 8) geminiTurns.shift();
  }

  function cancelSpeechNow() {
    clearTimeout(speakGuardTimer);
    speakingNow = false;
    try { window.speechSynthesis?.cancel(); } catch (_) {}
  }

  // Pre-unlock browser speechSynthesis on user gesture (helps 👍 Thumbs Up greeting play on iOS/Android)
  function unlockVoiceAudio() {
    try {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        const silent = new SpeechSynthesisUtterance('');
        silent.volume = 0;
        window.speechSynthesis.speak(silent);
      }
    } catch (_) {}
  }

  // Echo-safe spoken TTS (always resolves cleanly even on iOS Safari)
  function speakTextAsync(msg, { force = false } = {}) {
    return new Promise((resolve) => {
      if ((!speakReplies && !force) || !msg || typeof window === 'undefined' || !window.speechSynthesis) {
        resolve();
        return;
      }
      try {
        clearTimeout(speakGuardTimer);
        window.speechSynthesis.cancel();
        speakingNow = true;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          speakingNow = false;
          clearTimeout(speakGuardTimer);
          resolve();
        };
        const u = new SpeechSynthesisUtterance(msg.slice(0, 200));
        u.rate = 1.08;
        u.pitch = 1.0;
        u.onend = finish;
        u.onerror = finish;
        window.speechSynthesis.speak(u);
        speakGuardTimer = setTimeout(finish, clamp(msg.length * 70 + 700, 1800, 3800));
      } catch (_) {
        speakingNow = false;
        resolve();
      }
    });
  }

  function pushChatBubble(sender, text, { chips = [], model = '', ms = 0 } = {}) {
    chatMessages.push({ sender, text, chips, model, ms });
    if (chatMessages.length > 24) chatMessages.shift();
    renderChatLog();
  }

  function renderChatLog() {
    if (!chatLogEl) return;
    if (!chatMessages.length) {
      const hasKey = Boolean(getSavedGeminiKey());
      chatLogEl.innerHTML = `<div class="ai-empty muted">${
        hasKey
          ? 'Tap <b>AI Voice</b> or hold <b>👍 Thumbs Up (1.0s)</b> to wake SpacialSync AI with a greeting &amp; floating 3D chat.'
          : 'Speak commands immediately in Fast Local mode, or paste a free Gemini key below for conversational AI.'
      }</div>`;
      return;
    }
    chatLogEl.innerHTML = chatMessages.map((m) => {
      const isUser = m.sender === 'user';
      const chipHtml = (m.chips && m.chips.length)
        ? `<div class="ai-chips-row">${m.chips.map((c) => `<span class="ai-act-chip">✓ ${escapeHtml(c)}</span>`).join('')}</div>`
        : '';
      const spd = !isUser && m.ms ? ` · ${m.ms}ms` : '';
      const tag = !isUser && m.model ? `<span class="ai-model-tag">${escapeHtml(m.model + spd)}</span>` : '';
      return `
        <div class="ai-msg ${isUser ? 'user' : 'bot'}">
          <div class="ai-bubble">
            <div class="ai-meta">${isUser ? 'You (Host)' : 'SpacialSync AI'}${tag}</div>
            <div>${escapeHtml(m.text)}</div>
            ${chipHtml}
          </div>
        </div>
      `;
    }).join('');
    chatLogEl.scrollTop = chatLogEl.scrollHeight;
  }

  function injectStyles() {
    if ($('voice-ai-styles')) return;
    const st = document.createElement('style');
    st.id = 'voice-ai-styles';
    st.textContent = `
      @keyframes voicePulse {
        0%   { box-shadow: 0 0 0 0 rgba(251, 113, 133, 0.72); }
        70%  { box-shadow: 0 0 0 9px rgba(251, 113, 133, 0); }
        100% { box-shadow: 0 0 0 0 rgba(251, 113, 133, 0); }
      }
      .voice-listening {
        border-color: rgba(251, 113, 133, 0.85) !important;
        background: rgba(244, 63, 94, 0.24) !important;
        color: #fecdd3 !important;
        animation: voicePulse 1.35s infinite;
      }
      .voice-convo-wait {
        border-color: rgba(34, 211, 238, 0.75) !important;
        background: rgba(34, 211, 238, 0.16) !important;
        color: #cffafe !important;
      }
      #voice-live-pill {
        position: fixed; bottom: calc(82px + env(safe-area-inset-bottom, 0px)); left: 50%;
        transform: translateX(-50%); z-index: 46; display: none; align-items: center; gap: 8px;
        max-width: min(92vw, 430px); padding: 8px 14px; border-radius: 999px;
        background: rgba(9, 14, 26, 0.94); border: 1px solid rgba(34, 211, 238, 0.55);
        backdrop-filter: blur(16px); box-shadow: 0 12px 30px rgba(0, 0, 0, 0.62);
        font-size: 12px; font-weight: 600; color: #f8fafc; pointer-events: auto; cursor: pointer;
      }
      #voice-live-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: #22d3ee; }
      #voice-live-dot.rec { background: #fb7185; box-shadow: 0 0 10px #fb7185; }
      #voice-live-dot.ok  { background: #34d399; box-shadow: 0 0 10px #34d399; }
      #voice-live-dot.ai  { background: #a78bfa; box-shadow: 0 0 10px #a78bfa; }

      .ai-chat-log {
        display: flex; flex-direction: column; gap: 7px;
        max-height: 165px; min-height: 54px; overflow-y: auto;
        padding: 8px; border-radius: 11px;
        background: rgba(5, 8, 17, 0.78); border: 1px solid rgba(255, 255, 255, 0.09);
      }
      .ai-empty { text-align: center; padding: 10px 6px; font-size: 11px; }
      .ai-msg { display: flex; width: 100%; }
      .ai-msg.user { justify-content: flex-end; }
      .ai-msg.bot { justify-content: flex-start; }
      .ai-bubble {
        max-width: 88%; padding: 7px 10px; border-radius: 12px;
        font-size: 11.5px; line-height: 1.4; color: #f1f5f9;
        background: rgba(30, 41, 59, 0.85); border: 1px solid rgba(255, 255, 255, 0.1);
      }
      .ai-msg.user .ai-bubble {
        background: rgba(34, 211, 238, 0.16); border-color: rgba(34, 211, 238, 0.4); color: #ecfeff;
      }
      .ai-meta {
        display: flex; align-items: center; gap: 6px;
        font-size: 9.5px; font-weight: 700; text-transform: uppercase;
        letter-spacing: 0.04em; color: #94a3b8; margin-bottom: 2px;
      }
      .ai-model-tag {
        padding: 1px 5px; border-radius: 6px; font-family: 'JetBrains Mono', monospace;
        background: rgba(167, 139, 250, 0.18); color: #c4b5fd; font-size: 9px;
      }
      .ai-chips-row { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
      .ai-act-chip {
        padding: 2px 7px; border-radius: 999px; font-size: 10px; font-weight: 600;
        background: rgba(16, 185, 129, 0.2); border: 1px solid rgba(52, 211, 153, 0.45); color: #6ee7b7;
      }
      .ai-sugg-row { display: flex; gap: 5px; overflow-x: auto; padding-bottom: 2px; }
      .ai-sugg-btn {
        padding: 4px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 600;
        border: 1px solid rgba(148, 163, 184, 0.26); background: rgba(15, 23, 42, 0.85);
        color: #cbd5e1; cursor: pointer; white-space: nowrap; flex-shrink: 0;
      }
      .ai-sugg-btn:hover { border-color: rgba(34, 211, 238, 0.6); color: #67e8f9; }
    `;
    document.head.appendChild(st);
  }

  function showLivePill(text, mode = 'rec', autoHideMs = 0) {
    if (!livePill || !livePillText || !livePillDot) return;
    clearTimeout(pillHideTimer);
    livePillText.textContent = text;
    livePillDot.className = mode;
    livePill.style.display = 'inline-flex';
    if (autoHideMs > 0) {
      pillHideTimer = setTimeout(() => {
        if (!listening && !processingAI && !conversationActive) livePill.style.display = 'none';
      }, autoHideMs);
    }
  }

  function updateVoiceUI() {
    const hasKey = Boolean(getSavedGeminiKey());
    [btnTopMic, btnArMic].forEach((b) => {
      if (!b) return;
      b.classList.toggle('voice-listening', listening);
      b.classList.toggle('voice-convo-wait', !listening && conversationActive);
    });
    if (btnTopMic) {
      const lbl = btnTopMic.querySelector('.lbl');
      if (lbl) lbl.textContent = listening ? 'Listening' : (processingAI ? 'AI…' : (conversationActive ? 'Convo ON' : (hasKey ? 'AI Voice' : 'Voice')));
    }
    if (btnArMic) {
      btnArMic.textContent = (listening || conversationActive) ? 'Stop' : (processingAI ? 'AI…' : 'Mic');
    }
    if (btnPanelListen) {
      btnPanelListen.textContent = (listening || conversationActive)
        ? 'Stop Mic'
        : (autoFollowUp ? 'Start Conversation' : 'Tap & Speak');
      btnPanelListen.classList.toggle('danger', listening || conversationActive);
      btnPanelListen.classList.toggle('primary', !listening && !conversationActive);
    }
    if (badgeVoiceState) {
      badgeVoiceState.textContent = listening
        ? (autoFollowUp ? 'Auto-Follow-Up ON' : 'Listening…')
        : speakingNow
          ? 'AI Greeting / Speaking'
          : processingAI
            ? 'Thinking…'
            : (hasKey ? (connectedModel ? `Fast • ${connectedModel}` : 'Fast Hybrid + Gemini') : 'Fast Local Mode');
      badgeVoiceState.className = listening ? 'badge warn' : (hasKey ? 'badge ok' : 'badge cyan');
    }
    if ($('btn-voice-3dchat-toggle')) {
      $('btn-voice-3dchat-toggle').textContent = `3D Voice Chat: ${chat3DEnabled ? 'ON' : 'OFF'}`;
      $('btn-voice-3dchat-toggle').classList.toggle('active', chat3DEnabled);
      $('btn-voice-3dchat-toggle').classList.toggle('primary', chat3DEnabled);
    }
    if ($('btn-viewer-3dchat-toggle')) {
      const vOn = VoiceChat3D.isViewerLocalVisible();
      $('btn-viewer-3dchat-toggle').textContent = `3D Voice Chat: ${vOn ? 'ON' : 'OFF'}`;
      $('btn-viewer-3dchat-toggle').classList.toggle('primary', vOn);
      if ($('viewer-voice-hud-badge')) {
        $('viewer-voice-hud-badge').textContent = vOn ? 'Visible' : 'Hidden';
        $('viewer-voice-hud-badge').className = vOn ? 'badge ok' : 'badge';
      }
    }
    if ($('btn-voice-greeting')) {
      $('btn-voice-greeting').textContent = `Greeting: ${greetingEnabled ? 'ON' : 'OFF'}`;
      $('btn-voice-greeting').classList.toggle('active', greetingEnabled);
    }
    if ($('btn-voice-followup')) {
      $('btn-voice-followup').textContent = autoFollowUp ? 'Follow-Up: 60s ON' : 'Single Turn';
      $('btn-voice-followup').classList.toggle('active', autoFollowUp);
    }
    if ($('btn-voice-route')) {
      $('btn-voice-route').textContent = brainMode === 'hybrid' ? 'Hybrid Fast' : 'Gemini Always';
      $('btn-voice-route').classList.toggle('active', brainMode === 'hybrid');
    }
    if ($('btn-voice-tts')) {
      $('btn-voice-tts').textContent = `Voice Replies: ${speakReplies ? 'ON' : 'OFF'}`;
      $('btn-voice-tts').classList.toggle('active', speakReplies);
    }
    if ($('voice-gemini-badge')) {
      $('voice-gemini-badge').textContent = hasKey
        ? (connectedModel ? `Connected • ${connectedModel}` : 'Key Saved (Local)')
        : 'Free Key Slot';
      $('voice-gemini-badge').className = hasKey ? 'badge ok' : 'badge';
    }
  }

  function stopCurrentRecognitionOnly() {
    clearTimeout(pauseCommitTimer);
    clearTimeout(restartTimer);
    listening = false;
    if (recognition) {
      const r = recognition;
      recognition = null;
      try {
        r.onresult = null;
        r.onspeechend = null;
        r.onerror = null;
        r.onend = null;
        r.stop();
      } catch (_) {}
    }
    updateVoiceUI();
  }

  function endConversationSession(reasonMsg = 'Mic off — tap Voice anytime', { speakGoodbye = false } = {}) {
    activeTurnToken++;
    conversationActive = false;
    clearInterval(idleTickInterval);
    idleTickInterval = null;
    stopCurrentRecognitionOnly();
    if (!speakGoodbye) cancelSpeechNow();
    VoiceChat3D.setState({ status: 'idle' }, { immediate: true });
    showLivePill(`✓ ${reasonMsg}`, 'ok', 2200);
    updateVoiceUI();
  }

  function startIdleWatchdog() {
    clearInterval(idleTickInterval);
    idleTickInterval = setInterval(() => {
      if (!conversationActive && !listening) {
        clearInterval(idleTickInterval);
        idleTickInterval = null;
        return;
      }
      if (processingAI || speakingNow || latestTranscript.trim()) return;

      const remMs = idleDeadlineTs - performance.now();
      if (remMs <= 0) {
        endConversationSession(autoFollowUp ? 'Mic auto-off (60s silence)' : 'No speech — mic off');
        toast(autoFollowUp ? 'Voice mic turned off after 60s silence' : 'Mic turned off (no speech)', 'info');
        return;
      }
      if (autoFollowUp && listening) {
        const remSec = Math.ceil(remMs / 1000);
        if (remSec <= 55) {
          showLivePill(`Listening… (${remSec}s) · say "off now" to stop`, 'rec', 0);
        }
      }
    }, 1000);
  }

  function scheduleFollowUpTurn() {
    if (!conversationActive || !autoFollowUp || !isHost()) return;
    idleDeadlineTs = performance.now() + IDLE_CONVO_TIMEOUT_MS;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (conversationActive && autoFollowUp && !listening && !processingAI && !speakingNow && isHost()) {
        openSingleRecognitionTurn({ isFollowUp: true });
      }
    }, 280);
  }

  function commitCapturedSpeech(rawText, token) {
    if (token !== activeTurnToken || turnCommitted) return;
    const text = (rawText || '').trim();
    if (!text) return;
    turnCommitted = true;
    latestTranscript = '';
    stopCurrentRecognitionOnly();
    processTranscript(text, { fromVoice: true });
  }

  function schedulePauseAutoCommit(token) {
    clearTimeout(pauseCommitTimer);
    const snap = latestTranscript.trim();
    if (!snap) return;

    const stopCheck = checkStopCommand(snap);
    const isShortLocal = !stopCheck.isPureStop && parseLocalTranscript(snap).length > 0 && snap.split(/\s+/).length <= 5;
    const waitMs = stopCheck.isPureStop ? 360 : (isShortLocal ? SHORT_CMD_PAUSE_MS : SENTENCE_PAUSE_MS);

    pauseCommitTimer = setTimeout(() => {
      if (token === activeTurnToken && !turnCommitted && latestTranscript.trim()) {
        commitCapturedSpeech(latestTranscript, token);
      }
    }, waitMs);
  }

  function openSingleRecognitionTurn({ isFollowUp = false, fromGesture = false } = {}) {
    if (!isHost() || !SpeechCtor) return;
    stopCurrentRecognitionOnly();

    const myToken = ++activeTurnToken;
    turnCommitted = false;
    latestTranscript = '';

    try {
      const r = new SpeechCtor();
      recognition = r;
      r.lang = 'en-US';
      r.interimResults = true;
      r.maxAlternatives = 1;
      r.continuous = false;

      r.onstart = () => {
        if (myToken !== activeTurnToken) return;
        listening = true;
        updateVoiceUI();
        VoiceChat3D.setState({
          status: 'listening',
          lastUser: lastCompletedUser,
          lastAi: lastCompletedAi,
          liveRole: 'user',
          liveText: isFollowUp ? 'Listening for follow-up…' : 'Listening…'
        }, { immediate: true });

        if (!isFollowUp) {
          showLivePill(
            autoFollowUp ? 'Listening… (60s Follow-Up · say "off now" to stop)' : 'Listening… speak a command',
            'rec',
            0
          );
        } else {
          const remSec = Math.max(1, Math.ceil((idleDeadlineTs - performance.now()) / 1000));
          showLivePill(`Follow-up ready (${remSec}s) · speak or say "off now"`, 'rec', 0);
        }
      };

      r.onresult = (ev) => {
        if (myToken !== activeTurnToken || turnCommitted || speakingNow) return;
        let combined = '';
        let hasFinal = false;
        for (let i = 0; i < ev.results.length; i++) {
          const seg = ev.results[i];
          combined += seg[0].transcript + ' ';
          if (seg.isFinal) hasFinal = true;
        }
        const cleaned = combined.replace(/\s+/g, ' ').trim();
        if (!cleaned) return;

        latestTranscript = cleaned;
        idleDeadlineTs = performance.now() + (autoFollowUp ? IDLE_CONVO_TIMEOUT_MS : SINGLE_TURN_SILENCE_MS);
        showLivePill(`"${cleaned}…"`, 'rec', 0);

        // Stream live spoken words cleanly onto the 3D Floating Voice Chat (throttled for Firebase)
        VoiceChat3D.setState({
          status: 'listening',
          liveRole: 'user',
          liveText: `${cleaned}…`
        }, { immediate: false });

        if (checkStopCommand(cleaned).isPureStop) {
          clearTimeout(pauseCommitTimer);
          pauseCommitTimer = setTimeout(() => commitCapturedSpeech(latestTranscript, myToken), 260);
          return;
        }

        if (hasFinal) {
          clearTimeout(pauseCommitTimer);
          pauseCommitTimer = setTimeout(() => commitCapturedSpeech(latestTranscript, myToken), 220);
        } else {
          schedulePauseAutoCommit(myToken);
        }
      };

      r.onspeechend = () => {
        if (myToken !== activeTurnToken || turnCommitted) return;
        if (latestTranscript.trim()) {
          clearTimeout(pauseCommitTimer);
          pauseCommitTimer = setTimeout(() => commitCapturedSpeech(latestTranscript, myToken), 240);
        }
      };

      r.onerror = (ev) => {
        if (myToken !== activeTurnToken) return;
        const err = ev?.error || 'mic';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          if (fromGesture) {
            // Safari/iOS requires a direct tap to confirm mic after a camera gesture
            endConversationSession('Tap here to confirm Mic');
            showLivePill('👍 Voice Ready — Tap here to confirm Mic', 'ai', 5000);
          } else {
            endConversationSession('Mic permission denied');
            toast('Microphone permission denied — allow mic in browser settings', 'err');
          }
        } else if (err === 'audio-capture') {
          endConversationSession('Microphone unavailable');
          toast('No microphone available on this device', 'err');
        }
      };

      r.onend = () => {
        if (myToken !== activeTurnToken) return;
        listening = false;
        recognition = null;
        clearTimeout(pauseCommitTimer);

        if (!turnCommitted && latestTranscript.trim()) {
          commitCapturedSpeech(latestTranscript, myToken);
          return;
        }

        updateVoiceUI();

        if (conversationActive && autoFollowUp && !processingAI && !speakingNow && isHost()) {
          const remMs = idleDeadlineTs - performance.now();
          if (remMs > 1200) {
            clearTimeout(restartTimer);
            restartTimer = setTimeout(() => {
              if (conversationActive && autoFollowUp && !listening && !processingAI && !speakingNow && isHost()) {
                openSingleRecognitionTurn({ isFollowUp: true });
              }
            }, 340);
            return;
          }
          endConversationSession('Mic auto-off (60s silence)');
          toast('Voice mic turned off after 60s silence', 'info');
          return;
        }

        if (!conversationActive && !processingAI) {
          pillHideTimer = setTimeout(() => {
            if (!listening && !processingAI && !conversationActive && livePill) livePill.style.display = 'none';
          }, 900);
        }
      };

      r.start();
    } catch (_) {
      if (fromGesture) {
        endConversationSession('Tap here to confirm Mic');
        showLivePill('👍 Voice Ready — Tap here to confirm Mic', 'ai', 5000);
      } else if (isFollowUp) {
        endConversationSession('Standing by — tap Mic to continue');
      } else {
        endConversationSession('Could not start mic');
        toast('Could not start microphone — try tapping again', 'warn');
      }
    }
  }

  async function processTranscript(rawTranscript, { fromVoice = false } = {}) {
    if (!isHost()) return;
    const raw = (rawTranscript || '').trim();
    if (!raw) {
      if (fromVoice) scheduleFollowUpTurn();
      return;
    }

    const t0 = performance.now();

    // 1. Instant Stop Phrase Check
    const stopInfo = checkStopCommand(raw);
    if (stopInfo.isPureStop) {
      cancelSpeechNow();
      pushChatBubble('user', raw);
      const byeMsg = 'Mic off. Show 👍 Thumbs Up or tap AI Voice anytime.';
      pushChatBubble('bot', byeMsg, { model: 'Instant', ms: Math.round(performance.now() - t0) });
      VoiceChat3D.setState({
        status: 'idle',
        lastUser: lastCompletedUser,
        lastAi: lastCompletedAi,
        liveRole: 'ai',
        liveText: 'Standing by — mic off'
      }, { immediate: true });
      endConversationSession('Mic off', { speakGoodbye: false });
      toast('Voice mic turned OFF', 'info');
      return;
    }

    const effectiveText = stopInfo.hasTrailingStop ? stopInfo.stripped : raw;
    pushChatBubble('user', raw);

    // Promote previous completed turn to Slot 1 ("Last"), show new ongoing user prompt in Slot 2
    VoiceChat3D.setState({
      status: 'thinking',
      lastUser: lastCompletedUser,
      lastAi: lastCompletedAi,
      liveRole: 'user',
      liveText: effectiveText
    }, { immediate: true });

    const apiKey = getSavedGeminiKey();
    const shouldTryLocalFirst = !apiKey || brainMode === 'hybrid';
    let shouldEndConvo = stopInfo.hasTrailingStop;

    // 2. Hybrid Fast Local Path (< 5ms)
    if (shouldTryLocalFirst) {
      const localActions = parseLocalTranscript(effectiveText);
      if (localActions.length) {
        const chips = executeSpatialActions(localActions);
        const summary = chips.join(' • ') || 'Done!';
        const ms = Math.max(1, Math.round(performance.now() - t0));

        recordTurnMemory(effectiveText, summary, localActions);
        pushChatBubble('bot', summary, { chips, model: 'Instant', ms });
        showLivePill(`✓ ${summary}`, 'ok', shouldEndConvo ? 2200 : 1800);
        toast(summary, 'ok');

        VoiceChat3D.setState({
          status: speakReplies ? 'speaking' : 'idle',
          lastUser: lastCompletedUser,
          lastAi: lastCompletedAi,
          liveRole: 'ai',
          liveText: summary
        }, { immediate: true });

        await speakTextAsync(summary);
        lastCompletedUser = effectiveText;
        lastCompletedAi = summary;

        if (shouldEndConvo) {
          endConversationSession('Done — mic off');
        } else if (fromVoice && autoFollowUp && conversationActive) {
          scheduleFollowUpTurn();
        } else {
          VoiceChat3D.setState({ status: 'idle' }, { immediate: true });
          if (fromVoice) endConversationSession(summary);
        }
        return;
      }
    }

    // 3. Fast Gemini 3.5 Flash-Lite Path
    if (apiKey) {
      processingAI = true;
      updateVoiceUI();
      showLivePill(`AI: "${effectiveText}"…`, 'ai', 0);
      try {
        const res = await callGeminiInteractive(effectiveText, apiKey, geminiTurns);
        const ms = Math.round(performance.now() - t0);
        connectedModel = res.model || connectedModel;
        const chips = (res.actions && res.actions.length) ? executeSpatialActions(res.actions) : [];
        const replyText = res.reply || (chips.length ? chips.join(' • ') : 'Ready!');
        if (res.endConversation) shouldEndConvo = true;

        recordTurnMemory(effectiveText, replyText, res.actions || []);
        pushChatBubble('bot', replyText, { chips, model: res.model || 'Gemini', ms });
        showLivePill(chips.length ? `✓ ${replyText}` : `✨ ${replyText}`, chips.length ? 'ok' : 'ai', shouldEndConvo ? 2600 : 2200);
        if (chips.length) toast(chips.join(' • '), 'ok');

        processingAI = false;
        updateVoiceUI();

        VoiceChat3D.setState({
          status: speakReplies ? 'speaking' : 'idle',
          lastUser: lastCompletedUser,
          lastAi: lastCompletedAi,
          liveRole: 'ai',
          liveText: replyText
        }, { immediate: true });

        await speakTextAsync(replyText);
        lastCompletedUser = effectiveText;
        lastCompletedAi = replyText;

        if (shouldEndConvo) {
          endConversationSession('Conversation ended — mic off');
          toast('Conversation ended — mic OFF', 'info');
        } else if (fromVoice && autoFollowUp && conversationActive) {
          scheduleFollowUpTurn();
        } else {
          VoiceChat3D.setState({ status: 'idle' }, { immediate: true });
          if (fromVoice) endConversationSession(replyText);
        }
        return;
      } catch (err) {
        processingAI = false;
        updateVoiceUI();
        const fallbackActs = parseLocalTranscript(effectiveText);
        if (fallbackActs.length) {
          const chips = executeSpatialActions(fallbackActs);
          const summary = chips.join(' • ');
          pushChatBubble('bot', `${summary} (Local fallback)`, { chips, model: 'Local' });
          VoiceChat3D.setState({ status: 'speaking', liveRole: 'ai', liveText: summary }, { immediate: true });
          await speakTextAsync(summary);
          lastCompletedUser = effectiveText;
          lastCompletedAi = summary;
        } else {
          const errMsg = err?.message || 'Check your Gemini API key';
          pushChatBubble('bot', `Gemini error: ${errMsg}`, { model: 'Error' });
          VoiceChat3D.setState({ status: 'idle', liveRole: 'ai', liveText: 'Gemini key error — check Voice AI tab' }, { immediate: true });
          showLivePill('Gemini error — tap Test Key', 'rec', 2600);
          toast('Gemini AI: ' + errMsg, 'warn');
        }
        if (shouldEndConvo) endConversationSession('Mic off');
        else if (fromVoice && autoFollowUp && conversationActive) scheduleFollowUpTurn();
        return;
      }
    }

    // 4. Offline hint
    const hint = 'Try "add gold rocket", "enlarge", "switch to AR", or add your free Gemini key in Voice AI tab.';
    pushChatBubble('bot', hint, { model: 'Local' });
    VoiceChat3D.setState({ status: 'idle', liveRole: 'ai', liveText: hint }, { immediate: true });
    showLivePill('Didn’t catch that — try again or say "off now"', 'rec', 2400);
    if (shouldEndConvo) endConversationSession('Mic off');
    else if (fromVoice && autoFollowUp && conversationActive) scheduleFollowUpTurn();
  }

  async function testGeminiKey() {
    const keyInp = $('inp-gemini-key');
    const apiKey = (keyInp?.value || getSavedGeminiKey()).trim();
    if (!apiKey) {
      toast('Paste your free Gemini API key from aistudio.google.com first', 'warn');
      return;
    }
    saveGeminiKey(apiKey);
    processingAI = true;
    updateVoiceUI();
    showLivePill('Testing Gemini speed…', 'ai', 0);
    const t0 = performance.now();
    try {
      const res = await callGeminiInteractive('', apiKey, [], { testOnly: true });
      const ms = Math.round(performance.now() - t0);
      connectedModel = res.model || 'gemini-3.5-flash-lite';
      pushChatBubble('bot', `Connected to ${connectedModel} in ${ms}ms! Tap AI Voice or show 👍 Thumbs Up.`, { model: connectedModel, ms });
      showLivePill(`✓ ${connectedModel} (${ms}ms)`, 'ok', 2500);
      toast(`Connected: ${connectedModel} (${ms}ms)!`, 'ok');
    } catch (err) {
      connectedModel = '';
      setCachedModelId('');
      const msg = err?.message || 'Invalid key';
      pushChatBubble('bot', `Key test failed: ${msg}`, { model: 'Error' });
      showLivePill('Key test failed — check API key', 'rec', 2600);
      toast('Key test failed: ' + msg, 'err');
    } finally {
      processingAI = false;
      updateVoiceUI();
    }
  }

  // Strict Echo-Safe Greeting-First Handshake -> then starts listening!
  async function startListening({ fromGesture = false } = {}) {
    if (!isHost()) {
      toast('Voice AI is Host-only', 'warn');
      return;
    }
    if (!SpeechCtor) {
      toast('Browser mic unavailable — chat with AI in the Voice AI tab!', 'warn');
      window.selectDrawerTab?.('voice');
      $('inp-voice-cmd')?.focus();
      return;
    }

    cancelSpeechNow();
    stopCurrentRecognitionOnly();
    conversationActive = true;
    const startToken = ++activeTurnToken;
    updateVoiceUI();

    // 1. Always deliver friendly greeting when AI Voice wakes (paused mic so zero echo loop!)
    if (greetingEnabled) {
      const greet = GREETINGS[greetingIdx++ % GREETINGS.length];
      pushChatBubble('bot', greet, { model: fromGesture ? '👍 Gesture' : 'Greeting' });
      showLivePill(`✨ ${greet}`, 'ai', 0);
      VoiceChat3D.setState({
        status: 'speaking',
        lastUser: lastCompletedUser,
        lastAi: lastCompletedAi,
        liveRole: 'ai',
        liveText: greet
      }, { immediate: true });

      await speakTextAsync(greet, { force: true });

      // Abort cleanly if user stopped Voice AI mid-greeting
      if (!conversationActive || startToken !== activeTurnToken) return;
      // 260ms acoustic buffer before opening mic prevents self-echo!
      await new Promise((r) => setTimeout(r, 260));
      if (!conversationActive || startToken !== activeTurnToken) return;
    }

    // 2. Open microphone with 60s Auto-Follow-Up watchdog
    idleDeadlineTs = performance.now() + (autoFollowUp ? IDLE_CONVO_TIMEOUT_MS : SINGLE_TURN_SILENCE_MS);
    startIdleWatchdog();
    openSingleRecognitionTurn({ isFollowUp: false, fromGesture });
  }

  function stopListening() {
    endConversationSession('Mic off');
    if (livePill) livePill.style.display = 'none';
  }

  function toggleListening() {
    if (!isHost()) return;
    if (listening || conversationActive || speakingNow) {
      stopListening();
      toast('Voice mic OFF', 'info');
    } else {
      startListening({ fromGesture: false });
    }
  }

  function mountUI() {
    injectStyles();

    // Wire Viewer-Only 3D Voice Chat Toggle in Tab 7 (#pane-voice)
    bind('btn-viewer-3dchat-toggle', 'click', () => {
      const next = !VoiceChat3D.isViewerLocalVisible();
      VoiceChat3D.setViewerLocalVisible(next);
      chat3DEnabled = next;
      savePrefs();
      updateVoiceUI();
      toast(next ? '3D Floating Voice Chat ON' : '3D Floating Voice Chat hidden locally', 'ok');
    });

    if (!$('voice-live-pill')) {
      livePill = document.createElement('div');
      livePill.id = 'voice-live-pill';
      livePill.className = 'host-only';
      livePill.title = 'Tap to stop or confirm mic';
      livePill.innerHTML = '<span id="voice-live-dot"></span><span id="voice-live-text">Listening…</span>';
      livePill.addEventListener('beforexrselect', (e) => e.preventDefault());
      livePill.addEventListener('click', () => {
        if (listening || conversationActive || speakingNow) {
          stopListening();
          toast('Voice mic OFF', 'info');
        } else {
          // If Safari showed the "Tap here to confirm Mic" pill after 👍 gesture, tapping starts mic immediately!
          startListening({ fromGesture: false });
        }
      });
      $('app-root')?.appendChild(livePill);
      livePillDot = $('voice-live-dot');
      livePillText = $('voice-live-text');
    }

    const hudRight = document.querySelector('.hud-right');
    if (hudRight && !$('btn-voice-mic')) {
      btnTopMic = document.createElement('button');
      btnTopMic.id = 'btn-voice-mic';
      btnTopMic.type = 'button';
      btnTopMic.className = 'hud-pill host-only';
      btnTopMic.title = 'Host Interactive Gemini Voice AI';
      btnTopMic.innerHTML = `
        <svg class="ic" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>
        <span class="lbl">Voice</span>
      `;
      btnTopMic.addEventListener('beforexrselect', (e) => e.preventDefault());
      btnTopMic.addEventListener('click', toggleListening);
      hudRight.insertBefore(btnTopMic, $('btn-tools-menu') || null);
    }

    const arBar = $('ar-touch-bar');
    if (arBar && !$('btn-ar-voice')) {
      btnArMic = document.createElement('button');
      btnArMic.id = 'btn-ar-voice';
      btnArMic.type = 'button';
      btnArMic.className = 'btn sm primary';
      btnArMic.style.cssText = 'border-radius:999px;padding:4px 10px;';
      btnArMic.textContent = 'Mic';
      btnArMic.addEventListener('beforexrselect', (e) => e.preventDefault());
      btnArMic.addEventListener('click', toggleListening);
      arBar.insertBefore(btnArMic, $('btn-ar-touch-undo') || null);
    }

    // Mount into dedicated Tab 7 (#voice-ai-mount)
    const mountHost = $('voice-ai-mount') || $('pane-voice') || $('pane-vision');
    if (mountHost && !$('card-voice-ai')) {
      const card = document.createElement('div');
      card.id = 'card-voice-ai';
      card.className = 'card host-only';
      card.innerHTML = `
        <div class="card-t">
          <span>Interactive Host Voice AI</span>
          <span id="badge-voice-state" class="badge cyan">Fast Local Mode</span>
        </div>

        <!-- 3D Floating Voice Chat Display Control -->
        <div class="row">
          <button id="btn-voice-3dchat-toggle" class="btn sm primary active" style="flex:1;" type="button">3D Voice Chat: ON</button>
          <button id="btn-voice-greeting" class="btn sm active" type="button">Greeting: ON</button>
          <button id="btn-voice-tts" class="btn sm active" type="button">Voice Replies: ON</button>
        </div>

        <div id="ai-chat-log" class="ai-chat-log no-scroll"></div>

        <div class="ai-sugg-row no-scroll">
          <button type="button" class="ai-sugg-btn" data-prompt="Add a gold rocket on the left">+ Gold Rocket</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Make it bigger and stop spinning">Bigger + Stop Spin</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Switch to AR view">Switch to AR</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Open AR panel">Open AR Panel</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Change board to A3">Board A3</button>
          <button type="button" class="ai-sugg-btn" data-prompt="What is on my board right now?">Ask AI Status</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Undo">Undo</button>
        </div>

        <div class="row">
          <input id="inp-voice-cmd" class="inp" style="flex:1;min-width:140px;" placeholder="Ask AI or give any voice/app command..." />
          <button id="btn-voice-panel-listen" class="btn primary sm" type="button">Start Conversation</button>
          <button id="btn-voice-run-txt" class="btn emerald sm" type="button">Send</button>
        </div>

        <div class="row">
          <button id="btn-voice-followup" class="btn sm active" type="button">Follow-Up: 60s ON</button>
          <button id="btn-voice-route" class="btn sm active" type="button">Hybrid Fast</button>
          <button id="btn-voice-clear-chat" class="btn sm" type="button">Clear Chat</button>
        </div>

        <div class="divider"></div>

        <div class="card-t">
          <span>Free Gemini API Key (aistudio.google.com)</span>
          <span id="voice-gemini-badge" class="badge">Free Key Slot</span>
        </div>
        <div class="row">
          <input id="inp-gemini-key" class="inp mono" type="password" autocomplete="off" style="flex:1;min-width:145px;" placeholder="Paste AIza... free key (stored on this phone only)" />
          <button id="btn-gemini-save" class="btn sm indigo" type="button">Save Key</button>
          <button id="btn-gemini-test" class="btn sm emerald" type="button">Test Key</button>
          <button id="btn-gemini-clear" class="btn sm danger" type="button">Clear</button>
        </div>
        <div class="muted">
          Hold <b>👍 Thumbs Up (1.0s)</b> with Hand Gestures ON (or tap <b>AI Voice</b>) to greet &amp; start listening. Transparent 3D Voice Chat floats in <b>3D, AR, VR &amp; XR</b> and syncs live to Viewers. Say <b>"off now"</b> or <b>"stop listening"</b> to stop.
        </div>
      `;
      mountHost.appendChild(card);

      chatLogEl = $('ai-chat-log');
      btnPanelListen = $('btn-voice-panel-listen');
      badgeVoiceState = $('badge-voice-state');

      bind('btn-voice-3dchat-toggle', 'click', () => {
        chat3DEnabled = !chat3DEnabled;
        VoiceChat3D.setHostVisible(chat3DEnabled);
        savePrefs();
        updateVoiceUI();
        toast(chat3DEnabled ? '3D Floating Voice Chat ON (Host + Viewers)' : '3D Floating Voice Chat OFF', 'ok');
      });
      bind('btn-voice-greeting', 'click', () => {
        greetingEnabled = !greetingEnabled;
        savePrefs();
        updateVoiceUI();
      });
      bind('btn-voice-panel-listen', 'click', toggleListening);
      bind('btn-voice-followup', 'click', () => {
        autoFollowUp = !autoFollowUp;
        savePrefs();
        updateVoiceUI();
        toast(autoFollowUp ? 'Auto-Follow-Up ON (60s silence auto-off)' : 'Switched to Single Turn mode', 'ok');
      });
      bind('btn-voice-route', 'click', () => {
        brainMode = brainMode === 'hybrid' ? 'gemini' : 'hybrid';
        savePrefs();
        updateVoiceUI();
      });
      bind('btn-voice-tts', 'click', () => {
        speakReplies = !speakReplies;
        savePrefs();
        if (!speakReplies) cancelSpeechNow();
        updateVoiceUI();
      });
      bind('btn-voice-clear-chat', 'click', () => {
        chatMessages.length = 0;
        geminiTurns.length = 0;
        lastCompletedUser = '';
        lastCompletedAi = '';
        VoiceChat3D.clearContent();
        renderChatLog();
      });

      card.querySelectorAll('.ai-sugg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.prompt;
          if (p) processTranscript(p, { fromVoice: false });
        });
      });

      const runTyped = () => {
        const inp = $('inp-voice-cmd');
        const val = (inp?.value || '').trim();
        if (!val) return;
        inp.value = '';
        processTranscript(val, { fromVoice: false });
      };
      bind('btn-voice-run-txt', 'click', runTyped);
      bind('inp-voice-cmd', 'keydown', (e) => { if (e.key === 'Enter') runTyped(); });

      const keyInp = $('inp-gemini-key');
      if (keyInp) keyInp.value = getSavedGeminiKey();
      bind('btn-gemini-save', 'click', () => {
        const val = ($('inp-gemini-key')?.value || '').trim();
        if (!val) { toast('Paste your AIza... Gemini API key first', 'warn'); return; }
        saveGeminiKey(val);
        renderChatLog();
        toast('Gemini API key saved — tap Test Key to verify!', 'ok');
      });
      bind('btn-gemini-test', 'click', testGeminiKey);
      bind('btn-gemini-clear', 'click', () => {
        if ($('inp-gemini-key')) $('inp-gemini-key').value = '';
        saveGeminiKey('');
        renderChatLog();
        toast('Gemini key cleared — using Fast Local Mode', 'info');
      });
    }

    renderChatLog();
    updateVoiceUI();
  }

  function init() {
    if (initialized) return;
    initialized = true;
    loadPrefs();
    mountUI();

    // Global bridge for 👍 Thumbs Up hand gesture in Js/spatial_ai.js (zero circular imports!)
    window.unlockVoiceAudio = unlockVoiceAudio;
    window.startVoiceAIFromGesture = () => {
      if (!isHost()) return false;
      if (listening || conversationActive || speakingNow) return false;
      startListening({ fromGesture: true });
      return true;
    };
    window.isVoiceAIActive = () => Boolean(listening || conversationActive || speakingNow);

    window.addEventListener('pagehide', stopListening);
  }

  return {
    init,
    start: () => startListening({ fromGesture: false }),
    stop: stopListening,
    toggle: toggleListening,
    runCommand: (txt) => processTranscript(txt, { fromVoice: false }),
    isListening: () => listening || conversationActive,
    update3DChat: (dt, now) => VoiceChat3D.update(dt, now),
    applyRemoteVoiceHud: (vh) => VoiceChat3D.applyRemote(vh)
  };
})();
