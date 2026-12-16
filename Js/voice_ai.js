import * as THREE from 'three';
import {
  $, bind, clamp, wrapDeg, toast, escapeHtml,
  STATE, isHost, canUseVR, getSelectedObj, getWorkspaceBounds, hooks
} from './state.js';
import { applyBoardConfig } from './charuco.js';
import {
  scene, camera, renderer, anchorGroup, objectRuntimes,
  parseText3D, addSceneObject, reconcileSceneObjects,
  renderObjList, syncSlidersFromSelected,
  pushUndoSnapshot, undoSceneAction, resetAllSceneObjects,
  bakeAutoSpinIfNeeded, localBlobCache, isIOSSpatialActive,
  exportSelectedObjectSTL, exportSelectedObjectCAD,
  setWorkspaceScope, setRoomGridVisible,
  addSpatialPin, clearSpatialPins, findSpatialPin
} from './scene3d.js';
import { getScultaSpec, validateScultaScript } from './cad_builder.js';
import { createThinkingOrb3D, drawMiniOrb2D, createMiniOrb2D } from './thinking_orb.js';
import { SpatialOS, toggleARScreen } from './spatial_ai.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { AIDepthEngine } from './ai_depth.js';
import { TeachingHUD } from './teaching_hud.js';

const VOICE_PREFS_KEY = 'spacialsync_voice_prefs_v6';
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
const MIN_MIC_START_GAP_MS = 280;
const MAX_EMPTY_FOLLOWUP_CYCLES = 3;

const SCULTA_TEST_FLANGE_SCRIPT =
  'flange = cyl(r=32, h=8) | cut(cyl(r=12, h=14)) | cut(cyl(r=3.5, h=14), at=[22,0,0]) | cut(cyl(r=3.5, h=14), at=[-22,0,0]) | cut(cyl(r=3.5, h=14), at=[0,0,22]) | cut(cyl(r=3.5, h=14), at=[0,0,-22])';

const GREETINGS = [
  'SpatialSync AI ready. How can I help?',
  'Hello Host, I am listening. What shall we build?',
  'Voice AI active. Ready for your command.',
  'Hi there! SpatialSync AI is listening.'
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
  { id: 'motor',    name: '2-Stroke Engine', color: '#38bdf8', spin: false, words: ['2 stroke engine', 'two stroke engine', 'working motor', 'engine', 'motor', 'piston'] },
  { id: 'heart',    name: 'Beating Heart',   color: '#fb7185', spin: false, words: ['beating heart', 'human heart', 'heart', 'anatomy'] },
  { id: 'building', name: 'Smart Tower',     color: '#22d3ee', spin: false, words: ['smart tower', 'smart building', 'architecture building', 'building', 'skyscraper', 'tower'] },
  { id: 'gyro',     name: 'Gyro-Core',       color: '#22d3ee', spin: true,  words: ['gyro', 'gyroscope', 'gyro core', 'core'] },
  { id: 'pavilion', name: 'Pavilion',        color: '#22d3ee', spin: true,  words: ['pavilion', 'gazebo', 'structure'] },
  { id: 'atom',     name: 'Solar Atom',      color: '#22d3ee', spin: true,  words: ['solar atom', 'atom', 'molecule', 'orbit'] },
  { id: 'drone',    name: 'Cyber Drone',     color: '#22d3ee', spin: true,  words: ['cyber drone', 'drone', 'quadcopter', 'uav'] }
];

const PHONETIC_FIXES = [
  [/\b(write|wright|ride)\b/g, 'right'],
  [/\b(read|rad)\s+(sphere|cube|box|rocket|cone|pyramid|ball|tree|house|table|chair|ring|torus|crystal|drone|atom|gyro|pavilion|heart|engine|motor|tower)\b/g, 'red $2'],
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
   3D VOLUMETRIC THINKING ORB COMPANION
   ========================================================================= */
const VoiceBuddy3D = (() => {
  const orb = createThinkingOrb3D({ radius: 0.024 });
  const root = orb.group;
  root.visible = false;
  anchorGroup.add(root);

  let enabled = true;
  let status = 'idle';
  let targetObjId = null;
  let actionFlashUntil = 0;
  let wakeUntil = 0;
  let curScale = 0.001;
  let flightPhase = 0;
  let audioLevel = 0;

  const _tPos = new THREE.Vector3(0.08, 0.13, 0.02);

  function isActive() {
    if (!enabled || STATE.inLobby) return false;
    return status !== 'idle' || curScale > 0.02 || performance.now() < actionFlashUntil;
  }

  function setState(nextStatus, { objId = null, wake = false, actFlashMs = 0 } = {}) {
    const now = performance.now();
    if (nextStatus) status = nextStatus;
    if (objId !== undefined && objId !== null) targetObjId = objId;
    if (wake) {
      wakeUntil = now + 1100;
      if (curScale < 0.05) root.position.set(0.06, 0.24, 0.04);
    }
    if (actFlashMs > 0) actionFlashUntil = now + actFlashMs;
  }

  function setAudioLevel(lvl) {
    audioLevel = clamp(Number(lvl) || 0, 0, 1);
  }

  function update(dt = 0.016, now = performance.now()) {
    const wantVisible = enabled && !STATE.inLobby && (status !== 'idle' || now < actionFlashUntil);
    const targetScale = wantVisible ? 1.0 : 0.001;
    curScale += (targetScale - curScale) * clamp(dt * 8.5, 0.08, 0.35);

    if (curScale <= 0.015 && !wantVisible) {
      root.visible = false;
      return;
    }
    root.visible = true;
    root.scale.setScalar(curScale);

    const effState = now < actionFlashUntil ? 'acting' : status;
    flightPhase += dt * (effState === 'thinking' || effState === 'shaping' ? 2.6 : effState === 'speaking' ? 2.0 : 1.15);

    const rt = (targetObjId && objectRuntimes.get(targetObjId)) || (STATE.selectedId && objectRuntimes.get(STATE.selectedId)) || null;
    if (effState === 'acting' && rt) {
      _tPos.set(rt.pivot.position.x, clamp(rt.pivot.position.y + 0.105, 0.095, 0.175), rt.pivot.position.z);
    } else if (now < wakeUntil) {
      _tPos.set(0.04, 0.125 + Math.sin(flightPhase * 3.5) * 0.012, 0.06);
    } else if (effState === 'shaping') {
      const bx = rt ? clamp(rt.pivot.position.x, -0.10, 0.10) : 0;
      const bz = rt ? clamp(rt.pivot.position.z, -0.08, 0.08) : 0;
      _tPos.set(bx, 0.13 + Math.sin(flightPhase * 2.2) * 0.008, bz);
    } else if (effState === 'thinking') {
      const r = 0.052;
      _tPos.set(Math.cos(flightPhase) * r, 0.135 + Math.sin(flightPhase * 1.7) * 0.011, Math.sin(flightPhase) * r);
    } else if (effState === 'speaking') {
      const bx = rt ? clamp(rt.pivot.position.x + 0.072, -0.13, 0.13) : 0.072;
      const bz = rt ? clamp(rt.pivot.position.z + 0.03, -0.10, 0.10) : 0.03;
      _tPos.set(bx, 0.125 + Math.sin(flightPhase * 2.6) * 0.012, bz);
    } else {
      _tPos.set(
        0.075 + Math.sin(flightPhase * 0.85) * 0.028,
        0.125 + Math.sin(flightPhase * 1.7) * 0.009,
        0.025 + Math.sin(flightPhase * 1.7) * 0.016
      );
    }

    const posLerp = 1 - Math.exp(-(effState === 'acting' || effState === 'shaping' ? 7.5 : 4.2) * dt);
    root.position.lerp(_tPos, posLerp);

    const effAudio = effState === 'listening'
      ? Math.max(audioLevel, 0.25 + 0.20 * Math.abs(Math.sin(now * 0.007)))
      : 0;
    orb.update(dt, now, effState, effAudio);
  }

  return {
    update,
    setState,
    setAudioLevel,
    isActive,
    setEnabled(on) {
      enabled = Boolean(on);
      if (!enabled) { root.visible = false; curScale = 0.001; }
    },
    isEnabled: () => enabled,
    getTargetObjId: () => targetObjId
  };
})();

/* =========================================================================
   CAMERA-RELATIVE BOARD/ROOM HELPERS, SMART TARGETING & FAST LOCAL PARSER
   ========================================================================= */
const PRONOUN_RX = /^(?:it|this|that|one|this\s+one|that\s+one|the\s+one|current|selected|object|model|the\s+object|the\s+model|selected\s+object|current\s+object)$/i;

function normalizeTargetQuery(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[-_.,!?'"`]+/g, ' ')
    .replace(/\b(please|can you|could you|the|my|a|an|this|that|current|selected|object|model|one)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPronounTarget(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[.,!?]+/g, '').trim();
  if (!s) return true;
  return PRONOUN_RX.test(s);
}

function findObjectByName(query) {
  if (!STATE.objects.length) return null;
  if (isPronounTarget(query)) return getSelectedObj();

  const rawTrim = String(query || '').trim();
  const byId = STATE.objects.find((o) => o.id === rawTrim);
  if (byId) return byId;

  const q = normalizeTargetQuery(rawTrim);
  if (!q) return getSelectedObj();

  const matches = [];
  for (let i = 0; i < STATE.objects.length; i++) {
    const o = STATE.objects[i];
    const nNorm = normalizeTargetQuery(o.name || '');
    const mNorm = normalizeTargetQuery(o.modelId || '');
    if (nNorm === q || mNorm === q) {
      matches.push({ o, score: 3, idx: i });
    } else if (nNorm.includes(q) || mNorm.includes(q) || q.includes(nNorm)) {
      matches.push({ o, score: 2, idx: i });
    } else {
      const words = q.split(/\s+/).filter((w) => w.length >= 2);
      if (words.length && words.every((w) => nNorm.includes(w) || mNorm.includes(w))) {
        matches.push({ o, score: 1, idx: i });
      }
    }
  }

  if (!matches.length) return null;
  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aSel = a.o.id === STATE.selectedId ? 1 : 0;
    const bSel = b.o.id === STATE.selectedId ? 1 : 0;
    if (bSel !== aSel) return bSel - aSel;
    return b.idx - a.idx;
  });
  return matches[0].o;
}

function findInlineTargetInText(text) {
  if (!STATE.objects.length) return null;
  const normText = normalizeTargetQuery(text);
  if (!normText) return null;
  for (let i = STATE.objects.length - 1; i >= 0; i--) {
    const o = STATE.objects[i];
    const nNorm = normalizeTargetQuery(o.name || '');
    const mNorm = normalizeTargetQuery(o.modelId || '');
    if (nNorm && nNorm.length >= 3 && normText.includes(nNorm)) return o.name;
    if (mNorm && mNorm.length >= 3 && normText.includes(mNorm)) return o.name;
  }
  return null;
}

function findInlinePinInText(text) {
  if (!STATE.spatialPins || !STATE.spatialPins.length) return null;
  const low = String(text || '').toLowerCase();
  for (let i = STATE.spatialPins.length - 1; i >= 0; i--) {
    const p = STATE.spatialPins[i];
    const pn = String(p.name || '').trim().toLowerCase();
    if (pn && pn.length >= 2 && low.includes(pn)) return p;
  }
  return null;
}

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
  const b = getWorkspaceBounds();
  obj.px = clamp(Math.round((obj.px || 0) + right.x * rightMm + fwd.x * forwardMm), b.minX, b.maxX);
  obj.pz = clamp(Math.round((obj.pz || 0) + right.z * rightMm + fwd.z * forwardMm), b.minZ, b.maxZ);
  if (upMm !== 0) obj.py = clamp(Math.round((obj.py || 0) + upMm), b.minY, b.maxY);
}

function computePlacementSlotCoords(slot, pinName = null) {
  if (pinName) {
    const pin = findSpatialPin(pinName);
    if (pin) return { px: pin.px || 0, py: pin.py || 0, pz: pin.pz || 0 };
  }
  if (!slot || slot === 'auto') return null;
  const s = String(slot).toLowerCase();
  if (s === 'center' || s === 'middle') return { px: 0, pz: 0 };
  const { right, fwd } = getBoardRelativeAxes();
  const b = getWorkspaceBounds();
  let rMm = 0, fMm = 0;
  if (s.includes('left')) rMm -= 68;
  if (s.includes('right')) rMm += 68;
  if (s.includes('back') || s.includes('far') || s.includes('behind')) fMm += 54;
  if (s.includes('front') || s.includes('near') || s.includes('closer')) fMm -= 54;
  return {
    px: clamp(Math.round(right.x * rMm + fwd.x * fMm), b.minX, b.maxX),
    pz: clamp(Math.round(right.z * rMm + fwd.z * fMm), b.minZ, b.maxZ)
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
  if (/\b(in the center|at the center|to the center|center|middle)\b/.test(text)) return 'center';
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

  const core = text.replace(/^(?:please|can you|could you|would you|hey sync|sync|ok|okay)\s+/i, '').trim();
  const inlineTarget = findInlineTargetInText(core);
  const inlinePin = findInlinePinInText(core);

  // Teaching Mode Controls (Play/Pause, Slow-Mo, X-Ray Shell, Flow, Labels)
  if (/\b(pause simulation|pause engine|pause heart|pause model|freeze simulation)\b/.test(core)) {
    return { type: 'teaching', patch: { playing: false }, label: 'Simulation Paused' };
  }
  if (/\b(resume simulation|play simulation|start simulation|start engine|play model)\b/.test(core)) {
    return { type: 'teaching', patch: { playing: true }, label: 'Simulation Playing' };
  }
  if (/\b(slow motion|slow mo|super slow|1\/10)\b/.test(core)) {
    return { type: 'teaching', patch: { slowMo: 0.1 }, label: 'Slow Motion (1/10x)' };
  }
  if (/\b(normal speed|full speed|real time|1x speed)\b/.test(core)) {
    return { type: 'teaching', patch: { slowMo: 1.0 }, label: 'Normal Speed (1x)' };
  }
  if (/\b(x ray|xray|outer shell|shell|cutaway)\b/.test(core)) {
    if (/\b(hide|off|remove|disable)\b/.test(core)) return { type: 'teaching', patch: { showShell: false }, label: 'X-Ray Shell Hidden' };
    if (/\b(show|on|enable)\b/.test(core)) return { type: 'teaching', patch: { showShell: true }, label: 'X-Ray Shell Shown' };
    return { type: 'teaching', toggle: 'showShell', label: 'Toggled X-Ray Shell' };
  }
  if (/\b(flow particles|flow|airflow|blood flow|pressure wave)\b/.test(core)) {
    if (/\b(hide|off|disable)\b/.test(core)) return { type: 'teaching', patch: { showFlow: false }, label: 'Flow Hidden' };
    if (/\b(show|on|enable)\b/.test(core)) return { type: 'teaching', patch: { showFlow: true }, label: 'Flow Shown' };
    return { type: 'teaching', toggle: 'showFlow', label: 'Toggled Flow' };
  }
  if (/\b(teaching labels|callouts|labels|annotations)\b/.test(core)) {
    if (/\b(hide|off|disable)\b/.test(core)) return { type: 'teaching', patch: { showLabels: false }, label: 'Labels Hidden' };
    if (/\b(show|on|enable)\b/.test(core)) return { type: 'teaching', patch: { showLabels: true }, label: 'Labels Shown' };
    return { type: 'teaching', toggle: 'showLabels', label: 'Toggled Labels' };
  }

  // Room-Scale Workspace & Spatial Pins
  if (/\b(room mode|room scale|room workspace|unlock room|4 meter|4m)\b/.test(core)) {
    return { type: 'workspace_scope', value: 'room' };
  }
  if (/\b(board mode|board scale|board workspace|tabletop mode)\b/.test(core)) {
    return { type: 'workspace_scope', value: 'board' };
  }
  if (/\broom grid\b/.test(core)) {
    if (/\b(off|hide|disable)\b/.test(core)) return { type: 'room_grid', value: false };
    if (/\b(on|show|enable)\b/.test(core)) return { type: 'room_grid', value: true };
    return { type: 'room_grid', value: 'toggle' };
  }
  if (/\b(clear pins|delete pins|remove all pins|remove pins)\b/.test(core)) {
    return { type: 'pin_clear' };
  }
  if (/\b(drop|add|place|create)\b/.test(core) && /\bpin\b/.test(core)) {
    const lblMatch = core.match(/\b(?:called|named|labeled)\s+([a-z0-9\s]{1,18})$/i);
    return { type: 'pin_add', name: lblMatch ? lblMatch[1].trim() : '', slot: extractPlacementSlot(core) };
  }
  if (inlinePin && /\b(move|put|send|place|bring)\b/.test(core) && /\b(to|at)\b/.test(core)) {
    return { type: 'move', pin: inlinePin.name, target: inlineTarget };
  }

  if (/\b(switch|go|open|start|enter|launch|change|turn on)\b/.test(core) || /^(3d view|ar view|vr mode|spatial xr|xr mode|ar mode|3d mode)$/.test(core)) {
    if (/\b(spatial xr|xr mode|xr view|arcore)\b/.test(core)) return { type: 'mode', value: 'xr' };
    if (/\b(vr mode|vr view|virtual reality|stereo vr)\b/.test(core)) return { type: 'mode', value: 'vr' };
    if (/\b(ar view|ar mode|camera view|augmented reality)\b/.test(core) && !/\bpanel\b/.test(core)) return { type: 'mode', value: 'ar' };
    if (/\b(3d view|3d mode|studio view|simulator)\b/.test(core)) return { type: 'mode', value: 'sim' };
    if (/\b(orbit mode|orbit view)\b/.test(core)) return { type: 'sim_drag', value: 'orbit' };
    if (/\b(edit mode|edit object|edit obj)\b/.test(core)) return { type: 'sim_drag', value: 'edit' };
  }

  if (/\b(hand gestures|gestures|hand tracking)\b/.test(core)) {
    if (/\b(off|stop|disable|close)\b/.test(core)) return { type: 'tool', name: 'gestures', value: false };
    if (/\b(on|start|enable|open)\b/.test(core)) return { type: 'tool', name: 'gestures', value: true };
    return { type: 'tool', name: 'gestures', value: 'toggle' };
  }
  if (/\b(ai depth|depth occlusion|depth anything|depth mode)\b/.test(core)) {
    if (/\b(off|stop|disable|close)\b/.test(core)) return { type: 'tool', name: 'ai_depth', value: false };
    if (/\b(on|start|enable|open)\b/.test(core)) return { type: 'tool', name: 'ai_depth', value: true };
    return { type: 'tool', name: 'ai_depth', value: 'toggle' };
  }
  if (/\binferno\b/.test(core)) {
    if (/\b(off|close|hide|disable)\b/.test(core)) return { type: 'tool', name: 'inferno', value: 'off' };
    if (/\bsplit\b/.test(core)) return { type: 'tool', name: 'inferno', value: 'split' };
    if (/\boverlay\b/.test(core)) return { type: 'tool', name: 'inferno', value: 'overlay' };
    if (/\b(pip|picture|corner|mini)\b/.test(core)) return { type: 'tool', name: 'inferno', value: 'pip' };
    return { type: 'tool', name: 'inferno', value: 'split' };
  }
  if (/\b(flip camera|flip cam|switch camera|front camera|rear camera|back camera)\b/.test(core)) return { type: 'tool', name: 'flip_cam' };
  if (/\b(qr code|invite qr|show qr|join qr)\b/.test(core)) return { type: 'tool', name: 'qr' };
  if (/\bboard\b/.test(core) || /\b(a3|a4)\b/.test(core)) {
    if (/\bfullscreen\b/.test(core)) return { type: 'board', preset: /\b(exit|close|hide|off)\b/.test(core) ? 'fullscreen_close' : 'fullscreen_open' };
    if (/\ba3\b/.test(core)) return { type: 'board', preset: 'a3' };
    if (/\ba4\b/.test(core)) return { type: 'board', preset: 'a4' };
    if (/\b(tablet|tab)\b/.test(core)) return { type: 'board', preset: 'tab' };
    if (/\btable\b/.test(core) && /\bboard\b/.test(core)) return { type: 'board', preset: 'table' };
  }

  if (/\b(undo|go back|revert|take that back|undo last)\b/.test(core)) return { type: 'undo' };
  if (/\b(export step|download step|save step|step file)\b/.test(core)) return { type: 'export_cad', format: 'step' };
  if (/\b(export 3mf|download 3mf|save 3mf|3mf file)\b/.test(core)) return { type: 'export_cad', format: '3mf' };
  if (/\b(export stl|download stl|save stl|3d print|print file)\b/.test(core)) return { type: 'export_stl' };
  if (/\b(sculta flange|test sculta|build flange|mounting flange)\b/.test(core)) {
    return {
      type: 'sculta',
      name: 'Sculta Flange',
      color: '#38bdf8',
      mat: 'metal',
      script: SCULTA_TEST_FLANGE_SCRIPT,
      slot: extractPlacementSlot(core),
      pin: inlinePin?.name || null
    };
  }
  if (/\b(reset all|tidy all|clean up|reset scene|reset everything)\b/.test(core)) return { type: 'reset_all' };
  if (/\b(reset object|reset selected|reset position|reset it|reset)\b/.test(core) && !/\bpanel\b/.test(core)) return { type: 'reset_obj', target: inlineTarget };

  if (/\b(ar panel|panel|menu|screen)\b/.test(core)) {
    if (/\b(close|hide|dismiss|remove|off)\b/.test(core)) return { type: 'panel', action: 'close' };
    if (/\b(bring|here|recenter|reset|come|front|closer)\b/.test(core)) return { type: 'panel', action: 'recenter' };
    if (/\b(next)\b/.test(core)) return { type: 'panel', action: 'next' };
    if (/\b(prev|previous|back)\b/.test(core)) return { type: 'panel', action: 'prev' };
    if (/\b(keyboard|type)\b/.test(core)) return { type: 'panel', action: 'keyboard' };
    if (/\b(open|show|summon|on)\b/.test(core)) return { type: 'panel', action: 'open' };
  }
  if (/\boverlay\b/.test(core)) {
    if (/\b(hide|off|disable)\b/.test(core)) return { type: 'overlay', value: false };
    if (/\b(show|on|enable)\b/.test(core)) return { type: 'overlay', value: true };
    return { type: 'overlay', value: 'toggle' };
  }
  if (/\bgravity\b/.test(core)) {
    if (/\b(off|disable)\b/.test(core)) return { type: 'gravity', value: false };
    if (/\b(on|enable)\b/.test(core)) return { type: 'gravity', value: true };
    return { type: 'gravity', value: 'toggle' };
  }

  if (/\b(delete|remove|destroy|erase|clear)\b/.test(core)) {
    if (/\b(all|everything|all objects|the scene)\b/.test(core)) return { type: 'clear_all' };
    const m = core.match(/\b(?:delete|remove|destroy|erase|clear)\b(.*)$/);
    const after = (m ? m[1] : '').trim();
    const target = isPronounTarget(after) ? null : (inlineTarget || after);
    return { type: 'delete', target };
  }

  if (/\b(duplicate|clone|copy)\b/.test(core)) return { type: 'duplicate', target: inlineTarget };
  if (/\b(hide|invisible)\b/.test(core) && !/\b(panel|overlay)\b/.test(core)) return { type: 'visibility', value: false, target: inlineTarget };
  if (/\b(show|unhide)\b/.test(core) && !/\b(panel|overlay|qr|inferno)\b/.test(core)) {
    for (const pr of PRESET_ALIASES) {
      if (pr.words.some((w) => core.includes(w))) {
        return { type: 'spawn', kind: 'preset', modelId: pr.id, name: pr.name, color: pr.color || '#22d3ee', spin: pr.spin, sc: 1.0, slot: extractPlacementSlot(core), pin: inlinePin?.name || null };
      }
    }
    return { type: 'visibility', value: true, target: inlineTarget };
  }

  if (/\b(select|pick|choose|focus|switch to)\b/.test(core) || /^(next|previous)\b/.test(core)) {
    if (/\bnext\b/.test(core)) return { type: 'select_cycle', dir: 1 };
    if (/\b(prev|previous)\b/.test(core)) return { type: 'select_cycle', dir: -1 };
    const m = core.match(/\b(?:select|pick|choose|focus|switch to)\b(.*)$/);
    const after = (m ? m[1] : '').trim();
    if (after) return { type: 'select', target: inlineTarget || after };
  }

  const isPutMove = /\bput\b/.test(core) && (/\b(it|this|that)\b/.test(core) || Boolean(inlineTarget));
  if (isPutMove) {
    const slot = extractPlacementSlot(core);
    if (slot !== 'auto' || inlinePin) return { type: 'move', slot, pin: inlinePin?.name || null, target: inlineTarget };
  }

  if (!isPutMove && /\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new)\b/.test(core)) {
    const slot = extractPlacementSlot(core);
    const colInfo = extractColorHex(core);
    let sc = 1.0;
    if (/\b(tiny|mini|small|little)\b/.test(core)) sc = 0.65;
    else if (/\b(big|large|huge|giant)\b/.test(core)) sc = 1.45;

    for (const pr of PRESET_ALIASES) {
      if (pr.words.some((w) => core.includes(w))) {
        return { type: 'spawn', kind: 'preset', modelId: pr.id, name: pr.name, color: colInfo?.hex || pr.color || '#22d3ee', spin: pr.spin, sc, slot, pin: inlinePin?.name || null };
      }
    }

    const cleanedForShape = normalizeShapePhrase(
      core
        .replace(/\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new|a|an|the|please|me|in|on|at|to|of|with|left|right|front|back|center|middle|side|here|there|board|table)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    const parsed = parseText3D(cleanedForShape);
    if (parsed) {
      return {
        type: 'spawn', kind: 'text3d', spec: parsed, modelId: parsed.shape,
        name: parsed.label.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 22),
        color: parsed.color, sc: parsed.sc, wf: parsed.wf, slot, pin: inlinePin?.name || null
      };
    }
  }

  if (/\b(enlarge|bigger|larger|grow|increase size|scale up|zoom in|make it big|double size|double it|twice as big)\b/.test(core)) {
    const isDouble = /\b(double|twice)\b/.test(core);
    const pctMatch = core.match(/(\d+(?:\.\d+)?)\s*%/);
    const mult = isDouble ? 2.0 : (pctMatch ? (1 + parseFloat(pctMatch[1]) / 100) : 1.32);
    return { type: 'scale', mode: 'mult', value: mult, target: inlineTarget };
  }
  if (/\b(shrink|smaller|tiny|decrease size|scale down|zoom out|make it small|half size|half it)\b/.test(core)) {
    return { type: 'scale', mode: 'mult', value: /\bhalf\b/.test(core) ? 0.5 : 0.74, target: inlineTarget };
  }
  if (/\b(normal size|original size|default size|reset scale|reset size)\b/.test(core)) return { type: 'scale', mode: 'abs', value: 1.0, target: inlineTarget };
  if (/\bscale\b/.test(core)) {
    const pct = core.match(/(\d+(?:\.\d+)?)\s*(%|percent)/);
    if (pct) return { type: 'scale', mode: 'abs', value: parseFloat(pct[1]) / 100, target: inlineTarget };
    const val = extractNumber(core, null);
    if (val !== null && val > 0) return { type: 'scale', mode: 'abs', value: val > 5 ? val / 100 : val, target: inlineTarget };
  }

  if (/\b(center it|center object|move to center|back to center|put in center|in the center|to the center)\b/.test(core)) {
    return { type: 'move_center', target: inlineTarget };
  }

  if (/\b(move|slide|shift|push|pull|lift|raise|elevate|hover|float|lower|drop|bring closer|push away|position)\b/.test(core) ||
      /^(left|right|up|down|forward|back|closer|away)(\s+\d+)?$/.test(core)) {
    let step = extractNumber(core, 40);
    if (/\bcm\b/.test(core)) step *= 10;
    else if (/\b(m|meter|meters)\b/.test(core)) step *= 1000;
    else if (/\b(bit|little|slightly)\b/.test(core)) step = 20;
    else if (/\b(lot|far|more)\b/.test(core)) step = 65;

    let rightMm = 0, fwdMm = 0, upMm = 0;
    if (/\bleft\b/.test(core)) rightMm -= step;
    if (/\bright\b/.test(core)) rightMm += step;
    if (/\b(forward|away|farther|further)\b/.test(core)) fwdMm += step;
    else if (/\bback\b/.test(core) && !/\b(front|closer|near)\b/.test(core)) fwdMm += step;
    if (/\b(closer|near|front|towards me|toward me|pull)\b/.test(core)) fwdMm -= step;
    if (/\b(up|lift|raise|higher|elevate|float|hover)\b/.test(core)) upMm += step;
    if (/\b(down|lower|drop|ground|floor)\b/.test(core)) upMm -= step;

    if (rightMm !== 0 || fwdMm !== 0 || upMm !== 0) {
      return { type: 'move', rightMm, fwdMm, upMm, target: inlineTarget };
    }
  }

  if (/\b(stop spinning|pause spin|stop spin|freeze spin|dont spin|don't spin)\b/.test(core)) return { type: 'spin', value: false, target: inlineTarget };
  if (/\b(start spinning|auto spin|keep spinning|spin it|spin)\b/.test(core) && !/\b(left|right|\d+)\b/.test(core)) return { type: 'spin', value: true, target: inlineTarget };
  if (/\b(rotate|turn|twist|flip|tilt|spin)\b/.test(core)) {
    const deg = extractNumber(core, /\b(flip|around)\b/.test(core) ? 180 : 45);
    if (/\bleft\b|\bcounter/.test(core)) return { type: 'rotate', ry: -deg, target: inlineTarget };
    if (/\bright\b|\bclockwise/.test(core)) return { type: 'rotate', ry: deg, target: inlineTarget };
    if (/\b(tilt up|up|back)\b/.test(core)) return { type: 'rotate', rx: -deg, target: inlineTarget };
    if (/\b(tilt down|down|forward)\b/.test(core)) return { type: 'rotate', rx: deg, target: inlineTarget };
    return { type: 'rotate', ry: deg, target: inlineTarget };
  }
  if (/\b(explode|disassemble|split apart|open up)\b/.test(core)) return { type: 'explode', value: 1, target: inlineTarget };
  if (/\b(assemble|reassemble|put back|close up|collapse)\b/.test(core)) return { type: 'explode', value: 0, target: inlineTarget };

  if (/\bwireframe\b/.test(core)) {
    if (/\b(off|disable|solid)\b/.test(core)) return { type: 'wireframe', value: false, target: inlineTarget };
    if (/\b(on|enable)\b/.test(core)) return { type: 'wireframe', value: true, target: inlineTarget };
    return { type: 'wireframe', value: 'toggle', target: inlineTarget };
  }
  if (/\b(solid view|solid mode|make it solid)\b/.test(core)) return { type: 'wireframe', value: false, target: inlineTarget };
  if (/\b(color|colour|paint|make it|change to|turn it)\b/.test(core)) {
    const col = extractColorHex(core);
    if (col) return { type: 'color', hex: col.hex, word: col.word, target: inlineTarget };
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

function resolveActionTarget(a) {
  const rawTarget = a.target || a.name || a.object || a.id || null;
  if (!rawTarget || isPronounTarget(rawTarget)) return getSelectedObj();
  const found = findObjectByName(rawTarget);
  if (found) {
    STATE.selectedId = found.id;
    return found;
  }
  return null;
}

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

    if (a.type === 'teaching') {
      const cur = TeachingHUD.getState();
      const patch = { ...(a.patch || {}) };
      if (a.toggle && Object.prototype.hasOwnProperty.call(cur, a.toggle)) {
        patch[a.toggle] = !cur[a.toggle];
      }
      if (typeof a.playing === 'boolean') patch.playing = a.playing;
      if (Number.isFinite(a.slowMo)) patch.slowMo = a.slowMo;
      if (Number.isFinite(a.speed)) patch.speed = a.speed;
      if (typeof a.showShell === 'boolean') patch.showShell = a.showShell;
      if (typeof a.showFlow === 'boolean') patch.showFlow = a.showFlow;
      if (typeof a.showLabels === 'boolean') patch.showLabels = a.showLabels;
      TeachingHUD.setControl(patch);
      summaries.push(a.label || 'Updated Teaching Mode');
      continue;
    }

    if (a.type === 'workspace_scope') {
      setWorkspaceScope(a.value === 'room' ? 'room' : 'board');
      summaries.push(STATE.workspaceScope === 'room' ? 'Room Scale (4m) ON' : 'Board Scope ON');
      continue;
    }
    if (a.type === 'room_grid') {
      const next = a.value === 'toggle' ? !STATE.roomGridOn : Boolean(a.value);
      setRoomGridVisible(next);
      summaries.push(STATE.roomGridOn ? 'Room Grid ON' : 'Room Grid OFF');
      continue;
    }
    if (a.type === 'pin_add') {
      const coords = computePlacementSlotCoords(a.slot);
      const sel = getSelectedObj();
      const pin = addSpatialPin({
        name: a.name || a.label || '',
        px: Number.isFinite(a.px) ? a.px : (coords ? coords.px : (sel?.px || 0)),
        py: Number.isFinite(a.py) ? a.py : 0,
        pz: Number.isFinite(a.pz) ? a.pz : (coords ? coords.pz : (sel?.pz || 0)),
        color: a.color || '#38bdf8'
      });
      if (pin) summaries.push(`Dropped Pin: ${pin.name}`);
      continue;
    }
    if (a.type === 'pin_clear') {
      clearSpatialPins();
      summaries.push('Cleared all pins');
      continue;
    }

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
    if (a.type === 'export_stl') {
      exportSelectedObjectSTL();
      summaries.push('Exporting STL (1:1 mm)');
      continue;
    }
    if (a.type === 'export_cad') {
      const fmt = String(a.format || 'step').toLowerCase();
      exportSelectedObjectCAD(fmt);
      summaries.push(`Exporting ${fmt.toUpperCase()} (1:1 mm)`);
      continue;
    }
    if (a.type === 'sculta') {
      VoiceBuddy3D.setState('shaping', { objId: STATE.selectedId });
      const coords = computePlacementSlotCoords(a.slot, a.pin);
      const script = String(a.script || '').trim() || SCULTA_TEST_FLANGE_SCRIPT;
      const overrides = {
        kind: 'sculta',
        modelId: 'sculta_brep',
        name: (a.name || 'Sculta CAD').slice(0, 22),
        color: a.color || '#38bdf8',
        sc: clamp(Number(a.sc) || 1.0, 0.3, 2.5),
        wf: Boolean(a.wf),
        spin: false,
        spec: { script, mat: a.mat || 'metal', color: a.color || '#38bdf8', unitScale: 0.001 }
      };
      if (coords) { overrides.px = coords.px; overrides.pz = coords.pz; if (Number.isFinite(coords.py)) overrides.py = coords.py; }
      addSceneObject(overrides, false);
      summaries.push(`Built B-rep: ${overrides.name}`);
      continue;
    }
    if (a.type === 'cad') {
      const coords = computePlacementSlotCoords(a.slot, a.pin);
      const overrides = {
        kind: 'cad',
        modelId: 'cad_part',
        name: (a.name || 'CAD Part').slice(0, 22),
        color: a.color || '#22d3ee',
        sc: clamp(Number(a.sc) || 1.0, 0.3, 2.5),
        wf: Boolean(a.wf),
        spin: false,
        spec: { ops: Array.isArray(a.ops) ? a.ops : [], mat: a.mat || 'matte', color: a.color || '#22d3ee' }
      };
      if (coords) { overrides.px = coords.px; overrides.pz = coords.pz; if (Number.isFinite(coords.py)) overrides.py = coords.py; }
      addSceneObject(overrides, false);
      summaries.push(`Built CAD: ${overrides.name}`);
      continue;
    }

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
      const b = getWorkspaceBounds();
      const isTeachPreset = a.kind === 'preset' && ['motor', 'heart', 'building'].includes(a.modelId);
      for (let i = 0; i < count; i++) {
        const coords = computePlacementSlotCoords(a.slot, a.pin);
        const overrides = {
          kind: a.kind || 'preset',
          modelId: a.modelId || a.shape || 'motor',
          name: (a.name || '3D Object').slice(0, 22),
          color: a.color || '#38bdf8',
          sc: clamp(Number(a.sc) || 1.0, 0.3, 2.5),
          wf: Boolean(a.wf),
          spin: a.spin !== undefined ? Boolean(a.spin) : (a.kind === 'preset' && !isTeachPreset)
        };
        if (a.spec) overrides.spec = a.spec;
        if (coords) {
          overrides.px = clamp(coords.px + (i > 0 ? i * 38 : 0), b.minX, b.maxX);
          overrides.pz = coords.pz;
          if (Number.isFinite(coords.py)) overrides.py = coords.py;
        }
        if (Number.isFinite(a.px)) overrides.px = clamp(Math.round(a.px), b.minX, b.maxX);
        if (Number.isFinite(a.py)) overrides.py = clamp(Math.round(a.py), b.minY, b.maxY);
        if (Number.isFinite(a.pz)) overrides.pz = clamp(Math.round(a.pz), b.minZ, b.maxZ);
        addSceneObject(overrides, false);
      }
      summaries.push(count > 1 ? `Added ${count}× ${a.name || 'Object'}` : `Added ${a.name || 'Object'}`);
      continue;
    }

    if (a.type === 'select') {
      const rawT = a.target || a.name || a.object || a.id || '';
      const target = findObjectByName(rawT);
      if (target) {
        STATE.selectedId = target.id;
        needSync = true;
        summaries.push(`Selected ${target.name}`);
      } else {
        summaries.push(`Couldn't find "${rawT}"`);
      }
      continue;
    }
    if (a.type === 'select_cycle' && STATE.objects.length > 0) {
      const idx = Math.max(0, STATE.objects.findIndex((o) => o.id === STATE.selectedId));
      const next = STATE.objects[(idx + (a.dir || 1) + STATE.objects.length) % STATE.objects.length];
      STATE.selectedId = next.id;
      needSync = true;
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
      const rawT = a.target || a.name || a.object || a.id || '';
      if (/^(all|everything|all objects)$/i.test(String(rawT).trim())) {
        STATE.objects.forEach((o) => localBlobCache.delete(o.id));
        STATE.objects = []; STATE.selectedId = null;
        needReconcile = true; needSync = true;
        summaries.push('Cleared all objects');
        continue;
      }
      const target = isPronounTarget(rawT) ? getSelectedObj() : findObjectByName(rawT);
      if (target) {
        const idx = STATE.objects.findIndex((o) => o.id === target.id);
        if (idx !== -1) {
          localBlobCache.delete(target.id);
          STATE.objects.splice(idx, 1);
          if (STATE.selectedId === target.id) STATE.selectedId = STATE.objects[0]?.id || null;
          needReconcile = true; needSync = true;
          summaries.push(`Deleted ${target.name}`);
        }
      } else {
        summaries.push(rawT ? `Couldn't find "${rawT}"` : 'No object to delete');
      }
      continue;
    }

    const sel = resolveActionTarget(a);
    if (!sel) { summaries.push('No matching 3D object'); continue; }

    const b = getWorkspaceBounds();

    if (a.type === 'duplicate') {
      const copy = {
        ...sel,
        name: `${sel.name} 2`.slice(0, 22),
        px: clamp((sel.px || 0) + 45, b.minX, b.maxX),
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
      let moved = false;
      if (a.pin) {
        const pin = findSpatialPin(a.pin);
        if (pin) {
          sel.px = clamp(Math.round(pin.px || 0), b.minX, b.maxX);
          sel.py = clamp(Math.round(pin.py || 0), b.minY, b.maxY);
          sel.pz = clamp(Math.round(pin.pz || 0), b.minZ, b.maxZ);
          moved = true;
        }
      }
      if (!moved && a.slot && a.slot !== 'auto') {
        const coords = computePlacementSlotCoords(a.slot);
        if (coords) { sel.px = coords.px; sel.pz = coords.pz; moved = true; }
      }
      if (Number.isFinite(a.px) || Number.isFinite(a.py) || Number.isFinite(a.pz) ||
          Number.isFinite(a.x) || Number.isFinite(a.y) || Number.isFinite(a.z)) {
        if (Number.isFinite(a.px ?? a.x)) sel.px = clamp(Math.round(a.px ?? a.x), b.minX, b.maxX);
        if (Number.isFinite(a.py ?? a.y)) sel.py = clamp(Math.round(a.py ?? a.y), b.minY, b.maxY);
        if (Number.isFinite(a.pz ?? a.z)) sel.pz = clamp(Math.round(a.pz ?? a.z), b.minZ, b.maxZ);
        moved = true;
      }
      let rMm = Number(a.rightMm ?? a.dx ?? 0) || 0;
      let fMm = Number(a.fwdMm ?? a.dz ?? 0) || 0;
      let uMm = Number(a.upMm ?? a.dy ?? 0) || 0;
      if (a.direction) {
        const d = String(a.direction).toLowerCase();
        const dist = Number(a.distance ?? a.amount ?? 40) || 40;
        if (d.includes('left')) rMm -= dist;
        if (d.includes('right')) rMm += dist;
        if (d.includes('back') || d.includes('forward') || d.includes('away')) fMm += dist;
        if (d.includes('front') || d.includes('closer') || d.includes('near')) fMm -= dist;
        if (d.includes('up') || d.includes('high')) uMm += dist;
        if (d.includes('down') || d.includes('low')) uMm -= dist;
      }
      if (rMm !== 0 || fMm !== 0 || uMm !== 0) {
        moveObjRelativeMm(sel, rMm, fMm, uMm);
        moved = true;
      }
      if (moved) { needSync = true; summaries.push(a.pin ? `Moved ${sel.name} → ${a.pin}` : `Moved ${sel.name}`); }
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
   FAST GEMINI ENGINE + LIVE SCULTA_SPEC() + 1-SHOT AUTO-REPAIR
   ========================================================================= */
function buildSlimAppContext() {
  return {
    mode: isIOSSpatialActive() ? 'ios_xr' : STATE.mode,
    scope: STATE.workspaceScope,
    roomGrid: STATE.roomGridOn,
    room: STATE.roomCode || '-',
    peers: (STATE.participants || []).length || 1,
    board: `${(STATE.boardConfig.sheetW_mm / 10).toFixed(0)}x${(STATE.boardConfig.sheetH_mm / 10).toFixed(0)}cm`,
    panel: STATE.arScreenOn,
    teaching: TeachingHUD.exportSyncState(),
    pins: (STATE.spatialPins || []).map((p) => ({ n: p.name, p: [p.px, p.py, p.pz] })),
    objs: STATE.objects.map((o) => ({
      id: o.id, n: o.name, m: o.modelId, sel: o.id === STATE.selectedId, p: [o.px, o.py, o.pz], s: o.sc, c: o.color
    }))
  };
}

const GEMINI_BASE_SYSTEM_INSTRUCTION = `You are SpatialSync AI, a fast voice/chat AR/VR studio assistant.
Fix speech-to-text typos ("write"->right, "fear"->sphere, "jairo"->gyro, "off now"/bye->endConversation).
Return ONLY valid JSON: {"reply":"short 4-14 word reply","actions":[...],"endConversation":false}
Set "endConversation":true if the user says goodbye, thanks/that's all, off now, stop listening, stop talking, or wraps up.
IMPORTANT: Any object action can include "target":"exact object name or id" to select & act on it, and "pin":"exact spatial pin name" to place/move at a named 3D pin.
Action types:
- teaching mode controls:
  {"type":"teaching","playing":true|false,"slowMo":0.1|0.25|1,"showShell":true|false,"showFlow":true|false,"showLabels":true|false}
- room workspace & pins:
  {"type":"workspace_scope","value":"board|room"}
  {"type":"room_grid","value":true|false}
  {"type":"pin_add","name":"Desk","slot":"auto|center|left|right|front|back"}
  {"type":"pin_clear"}
- spawn preset (flagship teaching models: motor, heart, building; legacy: gyro, pavilion, atom, drone):
  {"type":"spawn","kind":"preset","modelId":"motor|heart|building|gyro|pavilion|atom|drone","name":"...","color":"#hex","sc":1,"slot":"auto|center|left|right|front|back","pin":"optional pin name","count":1}
- spawn shape: {"type":"spawn","kind":"text3d","shape":"sphere|cube|cylinder|cone|torus|pyramid|icosahedron|table|chair|house|tree|rocket|snowman","mat":"matte|metal|glass|glow","name":"...","color":"#hex","sc":1,"slot":"auto|center|left|right|front|back","pin":"optional pin name","count":1}
- select: {"type":"select","target":"2-Stroke Engine"} or {"type":"select_cycle","dir":1}
- move: {"type":"move","target":"optional name","rightMm":40,"fwdMm":0,"upMm":0} OR {"type":"move","target":"optional","slot":"left|right|front|back|center"} OR {"type":"move","target":"optional","pin":"Desk"}
- delete: {"type":"delete","target":"optional name (omit to delete selected)"} OR {"type":"clear_all"}
- build precision B-rep CAD part (PREFERRED for mechanical parts, flanges, brackets, enclosures, mounts, beveled parts in mm):
  {"type":"sculta","name":"Mounting Flange","color":"#38bdf8","mat":"metal|matte|glass","slot":"auto|center|left|right","pin":"optional pin name","script":"..."}
  CRITICAL SCULTA-PIPE RULES:
  * Follow the official SCULTA_SPEC attached below STRICTLY. Never use '@' syntax.
  * Always assign to a variable (e.g. "part = ...") and use millimeters (20-120 mm).
  * Make cutting tools slightly taller than the base part so through-holes cut cleanly without coplanar faces.
- build simple CSG CAD part (fallback ops in mm): {"type":"cad","name":"Phone Stand","color":"#38bdf8","mat":"matte|metal|glass","slot":"auto|center|left|right","pin":"optional pin name","ops":[{"op":"base","shape":"box|cylinder|sphere|cone|wedge","size":[w,h,d],"pos":[x,y,z],"rot":[rx,ry,rz]},{"op":"add|cut|intersect","shape":"...","size":[w,h,d],"pos":[x,y,z],"rot":[rx,ry,rz]}]}
- export CAD / 3D print: {"type":"export_cad","format":"step|3mf|stl"} or {"type":"export_stl"}
- object: move_center, scale(mode:"mult|abs",value,target), rotate(rx,ry,rz,target), spin(value,target), explode(value:0|1,target), wireframe(value,target), color(hex,word,target), visibility(value,target), duplicate(target), undo, reset_obj(target), reset_all
- app: panel(action:"open|close|recenter|next|prev|keyboard"), mode(value:"sim|ar|vr|xr"), sim_drag(value:"orbit|edit"), tool(name:"gestures|ai_depth|flip_cam|qr",value:true|false), tool(name:"inferno",value:"off|pip|split|overlay"), overlay(value), gravity(value), board(preset:"tab|a4|a3|table|fullscreen_open|fullscreen_close").`;

async function getFullSystemInstruction() {
  const liveSpec = await getScultaSpec().catch(() => '');
  if (!liveSpec) return GEMINI_BASE_SYSTEM_INSTRUCTION;
  return `${GEMINI_BASE_SYSTEM_INSTRUCTION}\n\n=== OFFICIAL SCULTA_SPEC (FOLLOW EXACTLY) ===\n${liveSpec}`;
}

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

  const sysInstruction = testOnly ? GEMINI_BASE_SYSTEM_INSTRUCTION : await getFullSystemInstruction();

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
      const generationConfig = { responseMimeType: 'application/json', maxOutputTokens: 750 };
      if (useMinimalThinking) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sysInstruction }] },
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
   SMOKED-GLASS 3D FLOATING VOICE CHAT WITH LIVE THINKING ORB HEADER
   ========================================================================= */
const VoiceChat3D = (() => {
  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  const CV_W = 512, CV_H = 192;
  const cv = document.createElement('canvas');
  cv.width = CV_W; cv.height = CV_H;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.72, depthWrite: false, depthTest: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, CV_H / CV_W), mat);
  mesh.renderOrder = 35; mesh.frustumCulled = false; mesh.raycast = () => {};
  group.add(mesh);

  const hud = {
    hostVisible: false, viewerLocalOn: false, buddyOn: true, status: 'idle',
    lastUser: '', lastAi: '', liveRole: 'ai', liveText: '', hostName: 'Host', targetObjId: null, ts: 0
  };
  let dirty = true, lastDrawTs = 0, hasSnapped = false, currentOpacity = 0;
  const _cPos = new THREE.Vector3(), _cQuat = new THREE.Quaternion(), _tPos = new THREE.Vector3(), _tQuat = new THREE.Quaternion(), _localOff = new THREE.Vector3();
  const _tiltQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.05, -0.14, 0, 'YXZ'));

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
    const lines = []; let cur = '';
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width <= maxW) cur = test;
      else { if (cur) lines.push(cur); cur = w; if (lines.length >= maxLines - 1) break; }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    return lines;
  }

  function redraw(now = performance.now()) {
    ctx.clearRect(0, 0, CV_W, CV_H);

    ctx.fillStyle = 'rgba(22, 24, 30, 0.76)';
    roundRect(4, 4, CV_W - 8, CV_H - 8, 24);
    ctx.fill();

    const sheen = ctx.createLinearGradient(0, 4, 0, 72);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheen;
    roundRect(4, 4, CV_W - 8, 68, 24);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 2.0;
    roundRect(4, 4, CV_W - 8, CV_H - 8, 24);
    ctx.stroke();

    drawMiniOrb2D(ctx, 26, 26, 11, hud.status, now * 0.001);

    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#f8fafc';
    ctx.font = '700 13.5px "JetBrains Mono", monospace';
    ctx.fillText(`SPATIALSYNC AI  •  ${hud.status.toUpperCase()}`, 46, 26);

    ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fillRect(18, 46, CV_W - 36, 1.2);

    ctx.font = '500 13px Inter, sans-serif'; ctx.fillStyle = 'rgba(226,232,240,0.68)';
    if (hud.lastUser) ctx.fillText((wrapLines(`Last: "${hud.lastUser}"`, CV_W - 36, 1)[0] || ''), 18, 64);
    if (hud.lastAi) {
      ctx.fillStyle = 'rgba(226,232,240,0.82)';
      ctx.fillText((wrapLines(`AI: ${hud.lastAi}`, CV_W - 36, 1)[0] || ''), 18, 83);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(18, 97, CV_W - 36, 1.2);
    ctx.font = '700 17.5px Inter, sans-serif';
    ctx.fillStyle = hud.liveRole === 'user' ? '#bae6fd' : '#ffffff';
    const lines = wrapLines(`${hud.liveRole === 'user' ? 'You: ' : 'AI: '}${hud.liveText || 'Listening…'}`, CV_W - 36, 3);
    lines.forEach((ln, idx) => ctx.fillText(ln, 18, 122 + idx * 23));

    tex.needsUpdate = true; dirty = false; lastDrawTs = now;
  }

  function shouldRender() {
    if (STATE.inLobby) return false;
    const on = isHost() ? hud.hostVisible : (hud.hostVisible && hud.viewerLocalOn);
    return on && Boolean(hud.liveText || hud.lastUser || hud.lastAi || hud.status !== 'idle');
  }

  function update(dt = 0.016, now = performance.now()) {
    if (!shouldRender()) { group.visible = false; currentOpacity = 0; hasSnapped = false; return; }
    const targetOp = hud.status !== 'idle' ? 0.84 : ((now - hud.ts) > 12000 ? 0.32 : 0.62);
    currentOpacity += (targetOp - currentOpacity) * clamp(dt * 6, 0.08, 0.35);
    mat.opacity = currentOpacity; group.visible = true;

    const interval = hud.status !== 'idle' ? 125 : 280;
    if ((dirty || hud.status !== 'idle') && (now - lastDrawTs) >= interval) redraw(now);

    const activeCam = getActiveCam();
    if (!activeCam) return;
    activeCam.updateMatrixWorld(); activeCam.getWorldPosition(_cPos); activeCam.getWorldQuaternion(_cQuat);
    const isVR = STATE.mode === 'vr', isSim = STATE.mode === 'sim';
    const dist = isVR ? 1.05 : (isSim ? 0.44 : 0.85);
    const fovRad = THREE.MathUtils.degToRad(clamp(activeCam.fov || 60, 38, 90));
    const effAspect = isVR ? clamp((window.innerWidth * 0.5) / Math.max(1, window.innerHeight), 0.42, 1.8) : clamp(activeCam.aspect || (window.innerWidth / Math.max(1, window.innerHeight)), 0.42, 2.2);
    const halfH = dist * Math.tan(fovRad * 0.5), halfW = halfH * effAspect;
    const cardW = clamp(halfW * 2 * (effAspect < 0.85 ? 0.34 : 0.25), isSim ? 0.11 : 0.18, isSim ? 0.22 : 0.34);
    mesh.scale.set(cardW, cardW, 1);
    _localOff.set(halfW - cardW * 0.5 - halfW * 0.05, halfH * (effAspect < 0.85 ? 0.44 : 0.48), -dist);
    _tPos.copy(_localOff).applyQuaternion(_cQuat).add(_cPos);
    _tQuat.copy(_cQuat).multiply(_tiltQ);
    if (!hasSnapped) { group.position.copy(_tPos); group.quaternion.copy(_tQuat); hasSnapped = true; }
    else { const k = 1 - Math.exp(-6.5 * clamp(dt, 0.005, 0.06)); group.position.lerp(_tPos, k); group.quaternion.slerp(_tQuat, k); }
  }

  function exportSyncPayload() {
    return {
      visible: hud.hostVisible, buddyOn: VoiceBuddy3D.isEnabled(), status: hud.status,
      targetObjId: STATE.selectedId || null, lastUser: hud.lastUser.slice(0, 120),
      lastAi: hud.lastAi.slice(0, 140), liveRole: hud.liveRole, liveText: hud.liveText.slice(0, 160),
      hostName: STATE.deviceName || 'Host', ts: Date.now()
    };
  }

  function setState(patch, { broadcast = true, immediate = false } = {}) {
    Object.assign(hud, patch);
    hud.ts = performance.now();
    dirty = true;
    if (immediate && shouldRender()) redraw(hud.ts);
    if (broadcast && isHost() && (hud.hostVisible || VoiceBuddy3D.isEnabled())) {
      hooks.syncVoiceHud?.(exportSyncPayload(), { immediate });
    }
  }

  function applyRemote(remoteHud) {
    if (!remoteHud || isHost()) return;
    hud.hostVisible = Boolean(remoteHud.visible);
    hud.status = remoteHud.status || 'idle';
    hud.lastUser = remoteHud.lastUser || ''; hud.lastAi = remoteHud.lastAi || '';
    hud.liveRole = remoteHud.liveRole || 'ai'; hud.liveText = remoteHud.liveText || '';
    hud.ts = performance.now(); dirty = true;
    if (remoteHud.buddyOn !== undefined) VoiceBuddy3D.setEnabled(Boolean(remoteHud.buddyOn));
    VoiceBuddy3D.setState(hud.status, { objId: remoteHud.targetObjId || null });
    if (shouldRender()) redraw(hud.ts);
  }

  return {
    update, setState, applyRemote, isActive: shouldRender,
    setHostVisible(on) { hud.hostVisible = Boolean(on); if (!hud.hostVisible) group.visible = false; dirty = true; if (isHost()) hooks.syncVoiceHud?.(exportSyncPayload(), { immediate: true }); },
    isHostVisible: () => hud.hostVisible,
    setViewerLocalVisible(on) { hud.viewerLocalOn = Boolean(on); if (!hud.viewerLocalOn) group.visible = false; dirty = true; },
    isViewerLocalVisible: () => hud.viewerLocalOn,
    clearContent() { hud.lastUser = ''; hud.lastAi = ''; hud.liveText = ''; hud.status = 'idle'; group.visible = false; dirty = true; if (isHost()) hooks.syncVoiceHud?.(exportSyncPayload(), { immediate: true }); }
  };
})();

/* =========================================================================
   VOICE AI CONTROLLER: 3D THINKING ORB + 2D MINI ORBS + AUTO-REPAIR
   ========================================================================= */
export const VoiceAI = (() => {
  const SpeechCtor = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;

  let initialized = false, recognition = null, listening = false, conversationActive = false, processingAI = false, speakingNow = false, shapingNow = false;
  let autoFollowUp = true, greetingEnabled = true, speakReplies = true, chat3DEnabled = false, buddyEnabled = true, brainMode = 'hybrid';
  let connectedModel = getCachedModelId(), greetingIdx = 0;
  let activeTurnToken = 0, turnCommitted = false, latestTranscript = '', idleDeadlineTs = 0, lastMicStartTs = 0, consecutiveEmptyTurns = 0;
  let lastCompletedUser = '', lastCompletedAi = '';
  let pauseCommitTimer = null, restartTimer = null, idleTickInterval = null, pillHideTimer = null, speakGuardTimer = null;

  const chatMessages = [], geminiTurns = [];
  let btnTopMic = null, btnArMic = null, btnPanelListen = null, badgeVoiceState = null, livePill = null, livePillText = null, chatLogEl = null;
  let headerMiniOrb = null, pillMiniOrb = null;

  function syncMiniOrbsState(explicitState = null) {
    const st = explicitState || (shapingNow ? 'shaping' : listening ? 'listening' : speakingNow ? 'speaking' : processingAI ? 'thinking' : 'idle');
    headerMiniOrb?.setState(st);
    pillMiniOrb?.setState(st);
  }

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) || '{}');
      if (typeof p.autoFollowUp === 'boolean') autoFollowUp = p.autoFollowUp;
      if (typeof p.greetingEnabled === 'boolean') greetingEnabled = p.greetingEnabled;
      if (typeof p.speakReplies === 'boolean') speakReplies = p.speakReplies;
      if (typeof p.chat3DEnabled === 'boolean') chat3DEnabled = p.chat3DEnabled;
      if (typeof p.buddyEnabled === 'boolean') buddyEnabled = p.buddyEnabled;
      if (p.brainMode === 'hybrid' || p.brainMode === 'gemini') brainMode = p.brainMode;
      VoiceChat3D.setHostVisible(chat3DEnabled);
      VoiceChat3D.setViewerLocalVisible(chat3DEnabled);
      VoiceBuddy3D.setEnabled(buddyEnabled);
    } catch (_) {}
  }

  function savePrefs() {
    try { localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify({ autoFollowUp, greetingEnabled, speakReplies, chat3DEnabled, buddyEnabled, brainMode })); } catch (_) {}
  }

  function getSavedGeminiKey() { try { return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim(); } catch (_) { return ''; } }
  function saveGeminiKey(val) {
    try {
      const clean = (val || '').trim();
      if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean);
      else { localStorage.removeItem(GEMINI_KEY_STORAGE); setCachedModelId(''); connectedModel = ''; }
    } catch (_) {}
    updateVoiceUI();
  }

  function recordTurnMemory(userTxt, replyTxt, actions = []) {
    geminiTurns.push({ role: 'user', text: userTxt });
    geminiTurns.push({ role: 'model', text: JSON.stringify({ reply: replyTxt, actions }) });
    while (geminiTurns.length > 8) geminiTurns.shift();
  }

  function cancelSpeechNow() { clearTimeout(speakGuardTimer); speakingNow = false; try { window.speechSynthesis?.cancel(); } catch (_) {} }
  function unlockVoiceAudio() { try { if (typeof window !== 'undefined' && window.speechSynthesis) { const s = new SpeechSynthesisUtterance(''); s.volume = 0; window.speechSynthesis.speak(s); } } catch (_) {} }

  function speakTextAsync(msg, { force = false, maxWaitMs = 1400 } = {}) {
    return new Promise((resolve) => {
      if ((!speakReplies && !force) || !msg || typeof window === 'undefined' || !window.speechSynthesis) { resolve(); return; }
      try {
        clearTimeout(speakGuardTimer); window.speechSynthesis.cancel(); speakingNow = true; syncMiniOrbsState('speaking');
        let done = false;
        const finish = () => { if (done) return; done = true; speakingNow = false; clearTimeout(speakGuardTimer); syncMiniOrbsState(); resolve(); };
        const u = new SpeechSynthesisUtterance(msg.slice(0, 180));
        u.rate = 1.1; u.pitch = 1.0; u.onend = finish; u.onerror = finish;
        window.speechSynthesis.speak(u);
        speakGuardTimer = setTimeout(finish, clamp(maxWaitMs, 600, 2200));
      } catch (_) { speakingNow = false; syncMiniOrbsState(); resolve(); }
    });
  }

  function pushChatBubble(sender, text, { chips = [], model = '', ms = 0 } = {}) {
    chatMessages.push({ sender, text, chips, model, ms });
    if (chatMessages.length > 24) chatMessages.shift();
    renderChatLog();
  }

  function renderChatLog() {
    if (!chatLogEl) chatLogEl = $('ai-chat-log');
    if (!chatLogEl) return;
    if (!chatMessages.length) {
      chatLogEl.innerHTML = `<div class="ai-empty muted">Tap <b>Start Conversation</b>, say <b>"Show beating heart"</b> or <b>"Slow motion"</b>, or hold <b>👍 Thumbs Up (1.0s)</b>!</div>`;
      return;
    }
    chatLogEl.innerHTML = chatMessages.map((m) => {
      const isUser = m.sender === 'user';
      const chipHtml = (m.chips && m.chips.length) ? `<div class="ai-chips-row">${m.chips.map((c) => `<span class="ai-act-chip">✓ ${escapeHtml(c)}</span>`).join('')}</div>` : '';
      const spd = !isUser && m.ms ? ` · ${m.ms}ms` : '';
      const tag = !isUser && m.model ? `<span class="ai-model-tag">${escapeHtml(m.model + spd)}</span>` : '';
      return `<div class="ai-msg ${isUser ? 'user' : 'bot'}"><div class="ai-bubble"><div class="ai-meta">${isUser ? 'You (Host)' : 'SpatialSync AI'}${tag}</div><div>${escapeHtml(m.text)}</div>${chipHtml}</div></div>`;
    }).join('');
    chatLogEl.scrollTop = chatLogEl.scrollHeight;
  }

  function injectStyles() {
    if ($('voice-ai-styles')) return;
    const st = document.createElement('style');
    st.id = 'voice-ai-styles';
    st.textContent = `
      @keyframes voicePulse { 0%{box-shadow:0 0 0 0 rgba(56,189,248,0.65);} 70%{box-shadow:0 0 0 9px rgba(56,189,248,0);} 100%{box-shadow:0 0 0 0 rgba(56,189,248,0);} }
      .voice-listening { border-color:rgba(56,189,248,0.85)!important; background:rgba(14,165,233,0.26)!important; color:#ffffff!important; animation:voicePulse 1.35s infinite; }
      .voice-convo-wait { border-color:rgba(255,255,255,0.34)!important; background:rgba(255,255,255,0.16)!important; color:#ffffff!important; }
      #voice-live-pill { position:fixed; bottom:calc(82px + env(safe-area-inset-bottom,0px)); left:50%; transform:translateX(-50%); z-index:46; display:none; align-items:center; gap:9px; max-width:min(92vw,440px); padding:8px 15px 8px 10px; border-radius:999px; background:rgba(22,24,30,0.84); border:1px solid rgba(255,255,255,0.18); backdrop-filter:blur(24px) saturate(165%); -webkit-backdrop-filter:blur(24px) saturate(165%); box-shadow:0 16px 36px rgba(0,0,0,0.58), inset 0 1px 0 rgba(255,255,255,0.22); font-size:12px; font-weight:600; color:#f8fafc; pointer-events:auto; cursor:pointer; }
      .ai-chat-log { display:flex; flex-direction:column; gap:7px; max-height:165px; min-height:54px; overflow-y:auto; padding:8px; border-radius:14px; background:rgba(10,12,16,0.56); border:1px solid rgba(255,255,255,0.09); box-shadow:inset 0 2px 6px rgba(0,0,0,0.34); }
      .ai-empty { text-align:center; padding:10px 6px; font-size:11px; }
      .ai-msg { display:flex; width:100%; } .ai-msg.user { justify-content:flex-end; } .ai-msg.bot { justify-content:flex-start; }
      .ai-bubble { max-width:88%; padding:7px 11px; border-radius:14px; font-size:11.5px; line-height:1.42; color:#f1f5f9; background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.12); }
      .ai-msg.user .ai-bubble { background:rgba(14,165,233,0.22); border-color:rgba(56,189,248,0.42); color:#f0f9ff; }
      .ai-meta { display:flex; align-items:center; gap:6px; font-size:9.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:rgba(226,232,240,0.62); margin-bottom:2px; }
      .ai-model-tag { padding:1px 6px; border-radius:999px; font-family:'JetBrains Mono',monospace; background:rgba(167,139,250,0.20); color:#ddd6fe; font-size:9px; }
      .ai-chips-row { display:flex; flex-wrap:wrap; gap:4px; margin-top:5px; }
      .ai-act-chip { padding:2px 8px; border-radius:999px; font-size:10px; font-weight:600; background:rgba(16,185,129,0.22); border:1px solid rgba(52,211,153,0.42); color:#a7f3d0; }
      .ai-sugg-row { display:flex; gap:5px; overflow-x:auto; padding-bottom:2px; }
      .ai-sugg-btn { padding:5px 10px; border-radius:999px; font-size:10.5px; font-weight:600; border:1px solid rgba(255,255,255,0.14); background:rgba(255,255,255,0.07); color:#e2e8f0; cursor:pointer; white-space:nowrap; flex-shrink:0; transition:0.15s ease; }
      .ai-sugg-btn:hover { border-color:rgba(56,189,248,0.55); background:rgba(255,255,255,0.14); color:#ffffff; }
    `;
    document.head.appendChild(st);
  }

  function showLivePill(text, orbState = 'listening', autoHideMs = 0) {
    if (!livePill || !livePillText) return;
    clearTimeout(pillHideTimer);
    livePillText.textContent = text;
    pillMiniOrb?.setState(orbState);
    livePill.style.display = 'inline-flex';
    if (autoHideMs > 0) pillHideTimer = setTimeout(() => { if (!listening && !processingAI && !conversationActive && !shapingNow) livePill.style.display = 'none'; }, autoHideMs);
  }

  function updateVoiceUI() {
    const hasKey = Boolean(getSavedGeminiKey());
    [btnTopMic, btnArMic].forEach((b) => { if (!b) return; b.classList.toggle('voice-listening', listening); b.classList.toggle('voice-convo-wait', !listening && conversationActive); });
    if (btnTopMic) { const lbl = btnTopMic.querySelector('.lbl'); if (lbl) lbl.textContent = shapingNow ? 'Shaping…' : listening ? 'Listening' : (processingAI ? 'Thinking…' : (conversationActive ? 'Convo ON' : (hasKey ? 'AI Voice' : 'Voice'))); }
    if (btnArMic) btnArMic.textContent = (listening || conversationActive) ? 'Stop' : (processingAI ? 'AI…' : 'Mic');
    if (!btnPanelListen) btnPanelListen = $('btn-voice-panel-listen');
    if (!badgeVoiceState) badgeVoiceState = $('badge-voice-state');
    if (btnPanelListen) {
      btnPanelListen.textContent = (listening || conversationActive) ? 'Stop Mic' : (autoFollowUp ? 'Start Conversation' : 'Tap & Speak');
      btnPanelListen.classList.toggle('danger', listening || conversationActive);
      btnPanelListen.classList.toggle('primary', !listening && !conversationActive);
    }
    if (badgeVoiceState) {
      badgeVoiceState.textContent = shapingNow ? 'Shaping B-Rep…' : listening ? 'Listening…' : speakingNow ? 'Speaking…' : processingAI ? 'Thinking…' : (hasKey ? (connectedModel ? `Fast • ${connectedModel}` : 'Fast Hybrid + Gemini') : 'Fast Local Mode');
      badgeVoiceState.className = (listening || shapingNow) ? 'badge cyan' : processingAI ? 'badge warn' : (hasKey ? 'badge ok' : 'badge');
    }
    if ($('btn-voice-buddy-toggle')) {
      $('btn-voice-buddy-toggle').textContent = `3D AI Orb: ${buddyEnabled ? 'ON' : 'OFF'}`;
      $('btn-voice-buddy-toggle').classList.toggle('active', buddyEnabled);
      $('btn-voice-buddy-toggle').classList.toggle('primary', buddyEnabled);
    }
    if ($('btn-voice-3dchat-toggle')) {
      $('btn-voice-3dchat-toggle').textContent = `3D Chat: ${chat3DEnabled ? 'ON' : 'OFF'}`;
      $('btn-voice-3dchat-toggle').classList.toggle('active', chat3DEnabled);
    }
    if ($('btn-viewer-3dchat-toggle')) {
      const vOn = VoiceChat3D.isViewerLocalVisible();
      $('btn-viewer-3dchat-toggle').textContent = `3D Voice Chat: ${vOn ? 'ON' : 'OFF'}`;
      $('btn-viewer-3dchat-toggle').classList.toggle('primary', vOn);
    }
    if ($('btn-voice-greeting')) { $('btn-voice-greeting').textContent = `Greeting: ${greetingEnabled ? 'ON' : 'OFF'}`; $('btn-voice-greeting').classList.toggle('active', greetingEnabled); }
    if ($('btn-voice-followup')) { $('btn-voice-followup').textContent = autoFollowUp ? 'Follow-Up: 60s ON' : 'Single Turn'; $('btn-voice-followup').classList.toggle('active', autoFollowUp); }
    if ($('btn-voice-route')) { $('btn-voice-route').textContent = brainMode === 'hybrid' ? 'Hybrid Fast' : 'Gemini Always'; $('btn-voice-route').classList.toggle('active', brainMode === 'hybrid'); }
    if ($('btn-voice-tts')) { $('btn-voice-tts').textContent = `Voice Replies: ${speakReplies ? 'ON' : 'OFF'}`; $('btn-voice-tts').classList.toggle('active', speakReplies); }
    if ($('voice-gemini-badge')) { $('voice-gemini-badge').textContent = hasKey ? (connectedModel ? `Connected • ${connectedModel}` : 'Key Saved') : 'Free Key Slot'; $('voice-gemini-badge').className = hasKey ? 'badge ok' : 'badge'; }
    syncMiniOrbsState();
  }

  async function repairScultaActionsIfNeeded(actions, apiKey, userMessage) {
    if (!Array.isArray(actions) || !actions.length || !apiKey) return actions;
    const hasSculta = actions.some((a) => a && a.type === 'sculta' && a.script);
    if (!hasSculta) return actions;

    shapingNow = true;
    VoiceBuddy3D.setState('shaping', { objId: STATE.selectedId });
    VoiceChat3D.setState({ status: 'shaping', liveRole: 'ai', liveText: 'Shaping B-rep geometry…' }, { immediate: true });
    updateVoiceUI();

    const out = [];
    try {
      for (const a of actions) {
        if (!a || a.type !== 'sculta' || !a.script) {
          out.push(a);
          continue;
        }

        const v1 = await validateScultaScript(a.script);
        if (v1.ok) {
          out.push(a);
          continue;
        }

        try {
          showLivePill('Shaping & repairing B-rep script…', 'shaping', 0);
          const repairPrompt =
            `Your Sculta-Pipe script for "${userMessage}" failed to compile.\n` +
            `BROKEN SCRIPT:\n${a.script}\n` +
            `COMPILER ERROR:\n${v1.error}\n` +
            `Fix the script using ONLY valid syntax from SCULTA_SPEC and return JSON with the repaired "sculta" action.`;
          const fixedRes = await callGeminiInteractive(repairPrompt, apiKey, []);
          const fixedAct = (fixedRes.actions || []).find((x) => x && x.type === 'sculta' && x.script);
          if (fixedAct) {
            const v2 = await validateScultaScript(fixedAct.script);
            if (v2.ok) {
              out.push({ ...a, ...fixedAct });
              continue;
            }
          }
        } catch (_) {}

        toast(`CAD script error: ${v1.error.slice(0, 100)}`, 'warn');
      }
    } finally {
      shapingNow = false;
      updateVoiceUI();
    }
    return out;
  }

  function stopCurrentRecognitionOnly() {
    clearTimeout(pauseCommitTimer); clearTimeout(restartTimer); listening = false;
    if (recognition) {
      const r = recognition; recognition = null;
      try { r.onresult = null; r.onspeechend = null; r.onerror = null; r.onend = null; r.abort ? r.abort() : r.stop(); } catch (_) {}
    }
    updateVoiceUI();
  }

  function endConversationSession(reasonMsg = 'Mic off — tap Voice anytime', { speakGoodbye = false } = {}) {
    activeTurnToken++; conversationActive = false; consecutiveEmptyTurns = 0; shapingNow = false;
    clearInterval(idleTickInterval); idleTickInterval = null;
    stopCurrentRecognitionOnly();
    if (!speakGoodbye) cancelSpeechNow();
    VoiceBuddy3D.setState('idle');
    VoiceChat3D.setState({ status: 'idle' }, { immediate: true });
    showLivePill(`✓ ${reasonMsg}`, 'acting', 2400);
    updateVoiceUI();
  }

  function startIdleWatchdog() {
    clearInterval(idleTickInterval);
    idleTickInterval = setInterval(() => {
      if (!conversationActive && !listening) { clearInterval(idleTickInterval); idleTickInterval = null; return; }
      if (processingAI || speakingNow || shapingNow || latestTranscript.trim()) return;
      const remMs = idleDeadlineTs - performance.now();
      if (remMs <= 0) { endConversationSession(autoFollowUp ? 'Mic auto-off (60s silence)' : 'No speech — mic off'); return; }
      if (autoFollowUp && listening && consecutiveEmptyTurns === 0) {
        const remSec = Math.ceil(remMs / 1000);
        if (remSec <= 55) showLivePill(`Listening… (${remSec}s) · say "off now" to stop`, 'listening', 0);
      }
    }, 1000);
  }

  function scheduleFollowUpTurn() {
    if (!conversationActive || !autoFollowUp || !isHost()) return;
    idleDeadlineTs = performance.now() + IDLE_CONVO_TIMEOUT_MS;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (conversationActive && autoFollowUp && !listening && !processingAI && !speakingNow && isHost()) openSingleRecognitionTurn({ isFollowUp: true });
    }, 450);
  }

  function commitCapturedSpeech(rawText, token) {
    if (token !== activeTurnToken || turnCommitted) return;
    const text = (rawText || '').trim();
    if (!text) return;
    turnCommitted = true; consecutiveEmptyTurns = 0; latestTranscript = '';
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
    pauseCommitTimer = setTimeout(() => { if (token === activeTurnToken && !turnCommitted && latestTranscript.trim()) commitCapturedSpeech(latestTranscript, token); }, waitMs);
  }

  function openSingleRecognitionTurn({ isFollowUp = false, fromGesture = false } = {}) {
    if (!isHost() || !SpeechCtor) return;
    const sinceLast = performance.now() - lastMicStartTs;
    if (sinceLast < MIN_MIC_START_GAP_MS) {
      clearTimeout(restartTimer);
      restartTimer = setTimeout(() => openSingleRecognitionTurn({ isFollowUp, fromGesture }), MIN_MIC_START_GAP_MS - sinceLast + 40);
      return;
    }
    stopCurrentRecognitionOnly();
    lastMicStartTs = performance.now();
    const myToken = ++activeTurnToken;
    turnCommitted = false; latestTranscript = ''; let gotAnySpeechThisTurn = false;

    try {
      const r = new SpeechCtor();
      recognition = r; r.lang = 'en-US'; r.interimResults = true; r.maxAlternatives = 1; r.continuous = false;

      r.onstart = () => {
        if (myToken !== activeTurnToken) return;
        listening = true; updateVoiceUI();
        VoiceBuddy3D.setState('listening', { objId: STATE.selectedId });
        VoiceChat3D.setState({ status: 'listening', lastUser: lastCompletedUser, lastAi: lastCompletedAi, liveRole: 'user', liveText: isFollowUp ? 'Listening for follow-up…' : 'Listening…' }, { immediate: true });
        showLivePill(autoFollowUp ? 'Listening… (say "off now" to stop)' : 'Listening… speak a command', 'listening', 0);
      };

      r.onresult = (ev) => {
        if (myToken !== activeTurnToken || turnCommitted || speakingNow) return;
        let combined = '', hasFinal = false;
        for (let i = 0; i < ev.results.length; i++) { combined += ev.results[i][0].transcript + ' '; if (ev.results[i].isFinal) hasFinal = true; }
        const cleaned = combined.replace(/\s+/g, ' ').trim();
        if (!cleaned) return;
        gotAnySpeechThisTurn = true; consecutiveEmptyTurns = 0; latestTranscript = cleaned;
        VoiceBuddy3D.setAudioLevel(0.75);
        idleDeadlineTs = performance.now() + (autoFollowUp ? IDLE_CONVO_TIMEOUT_MS : SINGLE_TURN_SILENCE_MS);
        showLivePill(`"${cleaned}…"`, 'listening', 0);
        VoiceChat3D.setState({ status: 'listening', liveRole: 'user', liveText: `${cleaned}…` }, { immediate: false });
        if (checkStopCommand(cleaned).isPureStop) { clearTimeout(pauseCommitTimer); pauseCommitTimer = setTimeout(() => commitCapturedSpeech(latestTranscript, myToken), 260); return; }
        if (hasFinal) { clearTimeout(pauseCommitTimer); pauseCommitTimer = setTimeout(() => commitCapturedSpeech(latestTranscript, myToken), 220); }
        else schedulePauseAutoCommit(myToken);
      };

      r.onspeechend = () => {
        if (myToken !== activeTurnToken || turnCommitted) return;
        VoiceBuddy3D.setAudioLevel(0);
        if (latestTranscript.trim()) { clearTimeout(pauseCommitTimer); pauseCommitTimer = setTimeout(() => commitCapturedSpeech(latestTranscript, myToken), 240); }
      };

      r.onerror = (ev) => {
        if (myToken !== activeTurnToken) return;
        const err = ev?.error || 'mic';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          endConversationSession(fromGesture ? 'Tap here to confirm Mic' : 'Mic permission denied');
          if (!fromGesture) toast('Microphone permission denied', 'err');
        } else if (err === 'audio-capture') {
          endConversationSession('Microphone unavailable');
          toast('No microphone available on this device', 'err');
        }
      };

      r.onend = () => {
        if (myToken !== activeTurnToken) return;
        listening = false; recognition = null; clearTimeout(pauseCommitTimer); VoiceBuddy3D.setAudioLevel(0);
        if (!turnCommitted && latestTranscript.trim()) { commitCapturedSpeech(latestTranscript, myToken); return; }
        updateVoiceUI();
        if (conversationActive && autoFollowUp && !processingAI && !speakingNow && isHost()) {
          if (!gotAnySpeechThisTurn) consecutiveEmptyTurns++; else consecutiveEmptyTurns = 0;
          if (consecutiveEmptyTurns >= MAX_EMPTY_FOLLOWUP_CYCLES) {
            endConversationSession('Paused (no speech) — tap here to resume');
            showLivePill('🎙️ Mic paused — tap here to speak again', 'idle', 6000);
            return;
          }
          const remMs = idleDeadlineTs - performance.now();
          if (remMs > 1500) {
            const backoffMs = consecutiveEmptyTurns === 0 ? 450 : (consecutiveEmptyTurns === 1 ? 900 : 1800);
            clearTimeout(restartTimer);
            restartTimer = setTimeout(() => { if (conversationActive && autoFollowUp && !listening && !processingAI && !speakingNow && isHost()) openSingleRecognitionTurn({ isFollowUp: true }); }, backoffMs);
            return;
          }
          endConversationSession('Mic auto-off (60s silence)');
          return;
        }
        if (!conversationActive && !processingAI) pillHideTimer = setTimeout(() => { if (!listening && !processingAI && !conversationActive && livePill) livePill.style.display = 'none'; }, 900);
      };

      r.start();
    } catch (_) {
      endConversationSession(fromGesture ? 'Tap here to confirm Mic' : 'Could not start mic');
    }
  }

  async function processTranscript(rawTranscript, { fromVoice = false } = {}) {
    if (!isHost()) return;
    const raw = (rawTranscript || '').trim();
    if (!raw) { if (fromVoice) scheduleFollowUpTurn(); return; }
    const t0 = performance.now();

    const stopInfo = checkStopCommand(raw);
    if (stopInfo.isPureStop) {
      cancelSpeechNow();
      pushChatBubble('user', raw);
      pushChatBubble('bot', 'Mic off. Tap Voice or show 👍 Thumbs Up anytime.', { model: 'Instant', ms: Math.round(performance.now() - t0) });
      endConversationSession('Mic off', { speakGoodbye: false });
      toast('Voice mic turned OFF', 'info');
      return;
    }

    const effectiveText = stopInfo.hasTrailingStop ? stopInfo.stripped : raw;
    pushChatBubble('user', raw);
    VoiceBuddy3D.setState('thinking', { objId: STATE.selectedId });
    VoiceChat3D.setState({ status: 'thinking', lastUser: lastCompletedUser, lastAi: lastCompletedAi, liveRole: 'user', liveText: effectiveText }, { immediate: true });

    const apiKey = getSavedGeminiKey();
    const shouldTryLocalFirst = !apiKey || brainMode === 'hybrid';
    let shouldEndConvo = stopInfo.hasTrailingStop;

    if (shouldTryLocalFirst) {
      const localActions = parseLocalTranscript(effectiveText);
      if (localActions.length) {
        const isScultaLocal = localActions.some((a) => a.type === 'sculta');
        if (isScultaLocal) {
          shapingNow = true;
          VoiceBuddy3D.setState('shaping', { objId: STATE.selectedId });
          updateVoiceUI();
        }
        const chips = executeSpatialActions(localActions);
        shapingNow = false;
        const summary = chips.join(' • ') || 'Done!';
        const ms = Math.max(1, Math.round(performance.now() - t0));
        recordTurnMemory(effectiveText, summary, localActions);
        pushChatBubble('bot', summary, { chips, model: 'Instant', ms });
        showLivePill(`✓ ${summary}`, 'acting', shouldEndConvo ? 2200 : 1800);
        toast(summary, 'ok');

        VoiceBuddy3D.setState(speakReplies ? 'speaking' : 'idle', { objId: STATE.selectedId, actFlashMs: 1100 });
        VoiceChat3D.setState({ status: speakReplies ? 'speaking' : 'idle', lastUser: lastCompletedUser, lastAi: lastCompletedAi, liveRole: 'ai', liveText: summary }, { immediate: true });

        await speakTextAsync(summary, { maxWaitMs: 1200 });
        lastCompletedUser = effectiveText; lastCompletedAi = summary;
        if (shouldEndConvo) endConversationSession('Done — mic off');
        else if (fromVoice && autoFollowUp && conversationActive) scheduleFollowUpTurn();
        else { VoiceBuddy3D.setState('idle'); VoiceChat3D.setState({ status: 'idle' }, { immediate: true }); updateVoiceUI(); if (fromVoice) endConversationSession(summary); }
        return;
      }
    }

    if (apiKey) {
      processingAI = true; updateVoiceUI(); showLivePill(`Thinking: "${effectiveText}"…`, 'thinking', 0);
      try {
        const res = await callGeminiInteractive(effectiveText, apiKey, geminiTurns);
        const verifiedActions = await repairScultaActionsIfNeeded(res.actions || [], apiKey, effectiveText);
        const ms = Math.round(performance.now() - t0);
        connectedModel = res.model || connectedModel;
        const chips = verifiedActions.length ? executeSpatialActions(verifiedActions) : [];
        const replyText = res.reply || (chips.length ? chips.join(' • ') : 'Ready!');
        if (res.endConversation) shouldEndConvo = true;

        recordTurnMemory(effectiveText, replyText, verifiedActions);
        pushChatBubble('bot', replyText, { chips, model: res.model || 'Gemini', ms });
        showLivePill(chips.length ? `✓ ${replyText}` : `✨ ${replyText}`, chips.length ? 'acting' : 'speaking', shouldEndConvo ? 2600 : 2200);
        if (chips.length) toast(chips.join(' • '), 'ok');

        processingAI = false; updateVoiceUI();
        VoiceBuddy3D.setState(speakReplies ? 'speaking' : 'idle', { objId: STATE.selectedId, actFlashMs: chips.length ? 1100 : 0 });
        VoiceChat3D.setState({ status: speakReplies ? 'speaking' : 'idle', lastUser: lastCompletedUser, lastAi: lastCompletedAi, liveRole: 'ai', liveText: replyText }, { immediate: true });

        await speakTextAsync(replyText, { maxWaitMs: 1500 });
        lastCompletedUser = effectiveText; lastCompletedAi = replyText;
        if (shouldEndConvo) endConversationSession('Conversation ended — mic off');
        else if (fromVoice && autoFollowUp && conversationActive) scheduleFollowUpTurn();
        else { VoiceBuddy3D.setState('idle'); VoiceChat3D.setState({ status: 'idle' }, { immediate: true }); updateVoiceUI(); if (fromVoice) endConversationSession(replyText); }
        return;
      } catch (err) {
        processingAI = false; shapingNow = false; updateVoiceUI();
        const errMsg = err?.message || 'Check your Gemini API key';
        pushChatBubble('bot', `Gemini error: ${errMsg}`, { model: 'Error' });
        VoiceBuddy3D.setState('idle');
        VoiceChat3D.setState({ status: 'idle', liveRole: 'ai', liveText: 'Gemini key error' }, { immediate: true });
        showLivePill('Gemini error — tap Test Key', 'idle', 2600);
        toast('Gemini AI: ' + errMsg, 'warn');
        if (shouldEndConvo) endConversationSession('Mic off');
        else if (fromVoice && autoFollowUp && conversationActive) scheduleFollowUpTurn();
        return;
      }
    }

    const hint = 'Try "show beating heart", "slow motion", "hide x-ray", "room mode", or paste a free Gemini key below.';
    pushChatBubble('bot', hint, { model: 'Local' });
    VoiceBuddy3D.setState('idle');
    VoiceChat3D.setState({ status: 'idle', liveRole: 'ai', liveText: hint }, { immediate: true });
    showLivePill('Didn’t catch that — try again or say "off now"', 'idle', 2400);
    if (shouldEndConvo) endConversationSession('Mic off');
    else if (fromVoice && autoFollowUp && conversationActive) scheduleFollowUpTurn();
  }

  async function testGeminiKey() {
    const apiKey = ($('inp-gemini-key')?.value || getSavedGeminiKey()).trim();
    if (!apiKey) { toast('Paste your free Gemini API key first', 'warn'); return; }
    saveGeminiKey(apiKey); processingAI = true; updateVoiceUI(); showLivePill('Testing Gemini speed…', 'thinking', 0);
    const t0 = performance.now();
    try {
      const res = await callGeminiInteractive('', apiKey, [], { testOnly: true });
      const ms = Math.round(performance.now() - t0);
      connectedModel = res.model || 'gemini-3.5-flash-lite';
      pushChatBubble('bot', `Connected to ${connectedModel} in ${ms}ms!`, { model: connectedModel, ms });
      showLivePill(`✓ ${connectedModel} (${ms}ms)`, 'acting', 2500);
      toast(`Connected: ${connectedModel} (${ms}ms)!`, 'ok');
    } catch (err) {
      connectedModel = ''; setCachedModelId('');
      pushChatBubble('bot', `Key test failed: ${err?.message || 'Invalid key'}`, { model: 'Error' });
      toast('Key test failed: ' + (err?.message || 'Invalid key'), 'err');
    } finally { processingAI = false; updateVoiceUI(); }
  }

  async function startListening({ fromGesture = false } = {}) {
    if (!isHost()) { toast('Voice AI is Host-only', 'warn'); return; }
    if (!SpeechCtor) { toast('Browser mic unavailable — type commands in Voice AI tab!', 'warn'); window.selectDrawerTab?.('voice'); return; }
    cancelSpeechNow(); stopCurrentRecognitionOnly();
    conversationActive = true; consecutiveEmptyTurns = 0;
    const startToken = ++activeTurnToken; updateVoiceUI();

    VoiceBuddy3D.setState('speaking', { objId: STATE.selectedId, wake: true });
    if (greetingEnabled) {
      const greet = GREETINGS[greetingIdx++ % GREETINGS.length];
      pushChatBubble('bot', greet, { model: fromGesture ? '👍 Gesture' : 'Greeting' });
      showLivePill(greet, 'speaking', 0);
      VoiceChat3D.setState({ status: 'speaking', lastUser: lastCompletedUser, lastAi: lastCompletedAi, liveRole: 'ai', liveText: greet }, { immediate: true });
      await speakTextAsync(greet, { force: true, maxWaitMs: 1300 });
      if (!conversationActive || startToken !== activeTurnToken) return;
      await new Promise((r) => setTimeout(r, 220));
      if (!conversationActive || startToken !== activeTurnToken) return;
    }
    idleDeadlineTs = performance.now() + (autoFollowUp ? IDLE_CONVO_TIMEOUT_MS : SINGLE_TURN_SILENCE_MS);
    startIdleWatchdog();
    openSingleRecognitionTurn({ isFollowUp: false, fromGesture });
  }

  function stopListening() { endConversationSession('Mic off'); if (livePill) livePill.style.display = 'none'; }
  function toggleListening() { if (!isHost()) return; if (listening || conversationActive || speakingNow) { stopListening(); toast('Voice mic OFF', 'info'); } else startListening({ fromGesture: false }); }

  function mountUI() {
    injectStyles();
    bind('btn-viewer-3dchat-toggle', 'click', () => {
      const next = !VoiceChat3D.isViewerLocalVisible();
      VoiceChat3D.setViewerLocalVisible(next); chat3DEnabled = next; savePrefs(); updateVoiceUI();
    });

    if (!$('voice-live-pill')) {
      livePill = document.createElement('div'); livePill.id = 'voice-live-pill'; livePill.className = 'host-only';
      livePill.innerHTML = '<canvas id="voice-pill-orb" style="flex-shrink:0;"></canvas><span id="voice-live-text">Listening…</span>';
      livePill.addEventListener('beforexrselect', (e) => e.preventDefault());
      livePill.addEventListener('click', () => { if (listening || conversationActive || speakingNow) stopListening(); else startListening({ fromGesture: false }); });
      $('app-root')?.appendChild(livePill);
      livePillText = $('voice-live-text');
      pillMiniOrb = createMiniOrb2D($('voice-pill-orb'), { size: 22 });
    }

    const hudRight = document.querySelector('.hud-right');
    if (hudRight && !$('btn-voice-mic')) {
      btnTopMic = document.createElement('button'); btnTopMic.id = 'btn-voice-mic'; btnTopMic.type = 'button'; btnTopMic.className = 'hud-pill host-only';
      btnTopMic.innerHTML = `<svg class="ic" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg><span class="lbl">Voice</span>`;
      btnTopMic.addEventListener('beforexrselect', (e) => e.preventDefault());
      btnTopMic.addEventListener('click', toggleListening);
      hudRight.insertBefore(btnTopMic, $('btn-tools-menu') || null);
    }

    const arBar = $('ar-touch-bar');
    if (arBar && !$('btn-ar-voice')) {
      btnArMic = document.createElement('button'); btnArMic.id = 'btn-ar-voice'; btnArMic.type = 'button'; btnArMic.className = 'btn sm primary';
      btnArMic.style.cssText = 'border-radius:999px;padding:4px 10px;'; btnArMic.textContent = 'Mic';
      btnArMic.addEventListener('beforexrselect', (e) => e.preventDefault());
      btnArMic.addEventListener('click', toggleListening);
      arBar.insertBefore(btnArMic, $('btn-ar-touch-undo') || null);
    }

    const mountHost = $('voice-ai-mount') || $('pane-voice') || $('pane-vision');
    if (mountHost && !$('card-voice-ai')) {
      const card = document.createElement('div'); card.id = 'card-voice-ai'; card.className = 'card';
      card.innerHTML = `
        <div class="card-t">
          <span style="display:inline-flex;align-items:center;gap:7px;">
            <canvas id="voice-mini-orb" style="flex-shrink:0;"></canvas>
            <span>Spatial Thinking Orb AI</span>
          </span>
          <span id="badge-voice-state" class="badge cyan">Fast Local Mode</span>
        </div>
        <div class="row">
          <button id="btn-voice-buddy-toggle" class="btn sm primary active" style="flex:1;" type="button">3D AI Orb: ON</button>
          <button id="btn-voice-3dchat-toggle" class="btn sm" type="button">3D Chat: OFF</button>
          <button id="btn-voice-tts" class="btn sm active" type="button">Voice Replies: ON</button>
        </div>
        <div id="ai-chat-log" class="ai-chat-log no-scroll"></div>
        <div class="ai-sugg-row no-scroll">
          <button type="button" class="ai-sugg-btn" data-prompt="Show beating heart">+ Beating Heart</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Show smart tower">+ Smart Tower</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Slow motion">Slow Motion</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Hide x-ray">Hide X-Ray</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Room mode">Room Mode (4m)</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Drop a pin on the left called Desk">+ Pin: Desk</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Build Sculta flange">+ Sculta Flange</button>
          <button type="button" class="ai-sugg-btn" data-prompt="Undo">Undo</button>
        </div>
        <div class="row">
          <input id="inp-voice-cmd" class="inp" style="flex:1;min-width:140px;" placeholder="Ask AI or give any voice/teaching command..." />
          <button id="btn-voice-panel-listen" class="btn primary sm" type="button">Start Conversation</button>
          <button id="btn-voice-run-txt" class="btn emerald sm" type="button">Send</button>
        </div>
        <div class="row">
          <button id="btn-voice-greeting" class="btn sm active" type="button">Greeting: ON</button>
          <button id="btn-voice-followup" class="btn sm active" type="button">Follow-Up: 60s ON</button>
          <button id="btn-voice-route" class="btn sm active" type="button">Hybrid Fast</button>
          <button id="btn-voice-clear-chat" class="btn sm" type="button">Clear Chat</button>
        </div>
        <div class="divider"></div>
        <div class="card-t"><span>Free Gemini API Key (aistudio.google.com)</span><span id="voice-gemini-badge" class="badge">Free Key Slot</span></div>
        <div class="row">
          <input id="inp-gemini-key" class="inp mono" type="password" autocomplete="off" style="flex:1;min-width:145px;" placeholder="Paste AIza... free key" />
          <button id="btn-gemini-save" class="btn sm indigo" type="button">Save Key</button>
          <button id="btn-gemini-test" class="btn sm emerald" type="button">Test Key</button>
          <button id="btn-gemini-clear" class="btn sm danger" type="button">Clear</button>
        </div>
      `;
      mountHost.appendChild(card);
      chatLogEl = $('ai-chat-log'); btnPanelListen = $('btn-voice-panel-listen'); badgeVoiceState = $('badge-voice-state');
      headerMiniOrb = createMiniOrb2D($('voice-mini-orb'), { size: 22 });

      bind('btn-voice-buddy-toggle', 'click', () => {
        buddyEnabled = !buddyEnabled; VoiceBuddy3D.setEnabled(buddyEnabled); savePrefs(); updateVoiceUI();
        toast(buddyEnabled ? '3D AI Orb ON' : '3D AI Orb OFF', 'ok');
      });
      bind('btn-voice-3dchat-toggle', 'click', () => { chat3DEnabled = !chat3DEnabled; VoiceChat3D.setHostVisible(chat3DEnabled); savePrefs(); updateVoiceUI(); });
      bind('btn-voice-greeting', 'click', () => { greetingEnabled = !greetingEnabled; savePrefs(); updateVoiceUI(); });
      bind('btn-voice-panel-listen', 'click', toggleListening);
      bind('btn-voice-followup', 'click', () => { autoFollowUp = !autoFollowUp; savePrefs(); updateVoiceUI(); });
      bind('btn-voice-route', 'click', () => { brainMode = brainMode === 'hybrid' ? 'gemini' : 'hybrid'; savePrefs(); updateVoiceUI(); });
      bind('btn-voice-tts', 'click', () => { speakReplies = !speakReplies; savePrefs(); if (!speakReplies) cancelSpeechNow(); updateVoiceUI(); });
      bind('btn-voice-clear-chat', 'click', () => { chatMessages.length = 0; geminiTurns.length = 0; lastCompletedUser = ''; lastCompletedAi = ''; VoiceChat3D.clearContent(); renderChatLog(); });
      card.querySelectorAll('.ai-sugg-btn').forEach((btn) => btn.addEventListener('click', () => { if (btn.dataset.prompt) processTranscript(btn.dataset.prompt, { fromVoice: false }); }));
      const runTyped = () => { const inp = $('inp-voice-cmd'), val = (inp?.value || '').trim(); if (!val) return; inp.value = ''; processTranscript(val, { fromVoice: false }); };
      bind('btn-voice-run-txt', 'click', runTyped);
      bind('inp-voice-cmd', 'keydown', (e) => { if (e.key === 'Enter') runTyped(); });
      const keyInp = $('inp-gemini-key'); if (keyInp) keyInp.value = getSavedGeminiKey();
      bind('btn-gemini-save', 'click', () => { const v = ($('inp-gemini-key')?.value || '').trim(); if (v) { saveGeminiKey(v); renderChatLog(); toast('Gemini key saved!', 'ok'); } });
      bind('btn-gemini-test', 'click', testGeminiKey);
      bind('btn-gemini-clear', 'click', () => { if ($('inp-gemini-key')) $('inp-gemini-key').value = ''; saveGeminiKey(''); renderChatLog(); toast('Gemini key cleared', 'info'); });
    }
    renderChatLog(); updateVoiceUI();
  }

  function ensureMounted() { try { mountUI(); } catch (err) { console.error('VoiceAI mount error:', err); } }
  function init() {
    try {
      loadPrefs(); mountUI();
      if (!initialized) {
        initialized = true;
        window.unlockVoiceAudio = unlockVoiceAudio;
        window.startVoiceAIFromGesture = () => { if (!isHost() || listening || conversationActive || speakingNow) return false; startListening({ fromGesture: true }); return true; };
        window.isVoiceAIActive = () => Boolean(listening || conversationActive || speakingNow);
        window.addEventListener('pagehide', stopListening);
      }
    } catch (err) { console.error('VoiceAI init error:', err); }
  }

  return {
    init, ensureMounted,
    start: () => startListening({ fromGesture: false }),
    stop: stopListening, toggle: toggleListening,
    runCommand: (txt) => processTranscript(txt, { fromVoice: false }),
    isListening: () => listening || conversationActive,
    isVisualsActive: () => VoiceBuddy3D.isActive() || VoiceChat3D.isActive(),
    updateVisuals: (dt, now) => {
      if (VoiceBuddy3D.isActive()) VoiceBuddy3D.update(dt, now);
      if (VoiceChat3D.isActive()) VoiceChat3D.update(dt, now);
    },
    is3DChatActive: () => VoiceBuddy3D.isActive() || VoiceChat3D.isActive(),
    update3DChat: (dt, now) => {
      if (VoiceBuddy3D.isActive()) VoiceBuddy3D.update(dt, now);
      if (VoiceChat3D.isActive()) VoiceChat3D.update(dt, now);
    },
    applyRemoteVoiceHud: (vh) => VoiceChat3D.applyRemote(vh)
  };
})();
