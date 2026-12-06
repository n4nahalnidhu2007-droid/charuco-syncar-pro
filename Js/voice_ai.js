import * as THREE from 'three';
import {
  $, bind, clamp, wrapDeg, toast, escapeHtml,
  STATE, isHost, canUseVR, getSelectedObj, hooks
} from './state.js';
import { applyBoardConfig } from './charuco.js';
import {
  camera, renderer, anchorGroup,
  parseText3D, addSceneObject, reconcileSceneObjects,
  renderObjList, syncSlidersFromSelected,
  pushUndoSnapshot, undoSceneAction, resetAllSceneObjects,
  bakeAutoSpinIfNeeded, localBlobCache, isIOSSpatialActive
} from './scene3d.js';
import { SpatialOS, toggleARScreen } from './spatial_ai.js';
import { DepthOcclusion } from './depth_occlusion.js';
import { AIDepthEngine } from './ai_depth.js';

const VOICE_PREFS_KEY = 'spacialsync_voice_prefs_v2';
const GEMINI_KEY_STORAGE = 'spacialsync_gemini_key_v1';
const GEMINI_MODEL_CACHE_KEY = 'spacialsync_gemini_model_v1';

// Active Google AI Studio fast Flash models (ordered newest/best free-tier first)
const PREFERRED_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-2.5-flash'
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

// Common mobile Speech-to-Text phonetic mishearing fixes (helps both Local Mode & offline fallback)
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
  [/\b(shrink\s*it|shrimp)\b/g, 'shrink'],
  [/\b(just\s*yours|jesters|gesture)\b/g, 'gestures'],
  [/\b(ai\s*debt|a\s*i\s*depth|hey\s*i\s*depth)\b/g, 'ai depth'],
  [/\b(queue\s*are|cure|qr)\s*(code|join|invite)?\b/g, 'qr code']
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

// Reusable math vectors for camera-relative placement & movement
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
  if (upMm !== 0) {
    obj.py = clamp(Math.round((obj.py || 0) + upMm), 0, 160);
  }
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

function applyPhoneticFixes(raw) {
  let s = (raw || '').trim().toLowerCase().replace(/[.,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [rx, rep] of PHONETIC_FIXES) s = s.replace(rx, rep);
  return s.replace(/\s+/g, ' ').trim();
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

/* =========================================================================
   UPGRADED LOCAL SPATIAL + FULL APP-CONTROL PARSER (PHONETIC + ZERO-KEY)
   ========================================================================= */
function parseSingleLocalClause(rawClause) {
  const text = applyPhoneticFixes(rawClause);
  if (!text) return null;

  // 0. APP MODES (3D / AR / VR / Spatial XR / Orbit / Edit)
  if (/\b(switch|go|open|start|enter|launch|change|turn on)\b/.test(text) || /^(3d view|ar view|vr mode|spatial xr|xr mode|ar mode|3d mode)$/.test(text)) {
    if (/\b(spatial xr|xr mode|xr view|arcore)\b/.test(text)) return { type: 'mode', value: 'xr' };
    if (/\b(vr mode|vr view|virtual reality|stereo vr)\b/.test(text)) return { type: 'mode', value: 'vr' };
    if (/\b(ar view|ar mode|camera view|augmented reality)\b/.test(text) && !/\bpanel\b/.test(text)) return { type: 'mode', value: 'ar' };
    if (/\b(3d view|3d mode|studio view|simulator)\b/.test(text)) return { type: 'mode', value: 'sim' };
    if (/\b(orbit mode|orbit view)\b/.test(text)) return { type: 'sim_drag', value: 'orbit' };
    if (/\b(edit mode|edit object|edit obj)\b/.test(text)) return { type: 'sim_drag', value: 'edit' };
  }

  // 0B. FULL APP TOOLS (Hand Gestures, AI Depth, Inferno, Flip Cam, QR, Board Size)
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
  if (/\b(flip camera|flip cam|switch camera|front camera|rear camera|back camera)\b/.test(text)) {
    return { type: 'tool', name: 'flip_cam' };
  }
  if (/\b(qr code|invite qr|show qr|join qr)\b/.test(text)) {
    return { type: 'tool', name: 'qr' };
  }
  if (/\bboard\b/.test(text) || /\b(a3|a4)\b/.test(text)) {
    if (/\bfullscreen\b/.test(text)) {
      if (/\b(exit|close|hide|off)\b/.test(text)) return { type: 'board', preset: 'fullscreen_close' };
      return { type: 'board', preset: 'fullscreen_open' };
    }
    if (/\ba3\b/.test(text)) return { type: 'board', preset: 'a3' };
    if (/\ba4\b/.test(text)) return { type: 'board', preset: 'a4' };
    if (/\b(tablet|tab)\b/.test(text)) return { type: 'board', preset: 'tab' };
    if (/\btable\b/.test(text) && /\bboard\b/.test(text)) return { type: 'board', preset: 'table' };
  }

  // 1. UNDO & RESET
  if (/^(undo|go back|revert|take that back|undo last)/.test(text)) return { type: 'undo' };
  if (/\b(reset all|tidy all|clean up|reset scene|reset everything)\b/.test(text)) return { type: 'reset_all' };
  if (/\b(reset object|reset selected|reset position|reset it|reset)\b/.test(text) && !/\bpanel\b/.test(text)) return { type: 'reset_obj' };

  // 2. AR PANEL & OVERLAY / GRAVITY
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

  // 3. DELETE / DUPLICATE / VISIBILITY
  if (/^(delete|remove|destroy|clear)\b/.test(text)) {
    if (/\b(all|everything)\b/.test(text)) return { type: 'clear_all' };
    const targetName = text.replace(/^(delete|remove|destroy|clear)\s*(the|selected|this|current|object|model)?\s*/, '').trim();
    return { type: 'delete', target: targetName || null };
  }
  if (/^(duplicate|clone|copy)\b/.test(text)) return { type: 'duplicate' };
  if (/^(hide|invisible)\b/.test(text) && !/\b(panel|overlay)\b/.test(text)) return { type: 'visibility', value: false };
  if (/^(show|unhide)\b/.test(text) && !/\b(panel|overlay|qr|inferno)\b/.test(text)) return { type: 'visibility', value: true };

  // 4. SELECT OBJECT
  if (/^(select|pick|choose|focus|switch to|next|previous)\b/.test(text)) {
    if (/\bnext\b/.test(text)) return { type: 'select_cycle', dir: 1 };
    if (/\b(prev|previous)\b/.test(text)) return { type: 'select_cycle', dir: -1 };
    const target = text.replace(/^(select|pick|choose|focus|switch to)\s*(the|object|model)?\s*/, '').trim();
    if (target) return { type: 'select', target };
  }

  // 5. BRING / ADD / PLACE / SPAWN 3D OBJECT
  if (/\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new)\b/.test(text)) {
    const slot = extractPlacementSlot(text);
    const colInfo = extractColorHex(text);
    let sc = 1.0;
    if (/\b(tiny|mini|small|little)\b/.test(text)) sc = 0.65;
    else if (/\b(big|large|huge|giant)\b/.test(text)) sc = 1.45;

    for (const pr of PRESET_ALIASES) {
      if (pr.words.some((w) => text.includes(w))) {
        return {
          type: 'spawn', kind: 'preset', modelId: pr.id, name: pr.name,
          color: colInfo?.hex || '#22d3ee', sc, slot
        };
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

  // 6. SCALE / ENLARGE / SHRINK
  if (/\b(enlarge|bigger|larger|grow|increase size|scale up|zoom in|make it big|double size|double it|twice as big)\b/.test(text)) {
    const isDouble = /\b(double|twice)\b/.test(text);
    const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%/);
    const mult = isDouble ? 2.0 : (pctMatch ? (1 + parseFloat(pctMatch[1]) / 100) : 1.32);
    return { type: 'scale', mode: 'mult', value: mult };
  }
  if (/\b(shrink|smaller|tiny|decrease size|scale down|zoom out|make it small|half size|half it)\b/.test(text)) {
    const isHalf = /\bhalf\b/.test(text);
    return { type: 'scale', mode: 'mult', value: isHalf ? 0.5 : 0.74 };
  }
  if (/\b(normal size|original size|default size|reset scale|reset size)\b/.test(text)) {
    return { type: 'scale', mode: 'abs', value: 1.0 };
  }
  if (/\bscale\b/.test(text)) {
    const pct = text.match(/(\d+(?:\.\d+)?)\s*(%|percent)/);
    if (pct) return { type: 'scale', mode: 'abs', value: parseFloat(pct[1]) / 100 };
    const val = extractNumber(text, null);
    if (val !== null && val > 0) return { type: 'scale', mode: 'abs', value: val > 5 ? val / 100 : val };
  }

  // 7. MOVE / SLIDE / LIFT / LOWER / CENTER
  if (/\b(center it|center object|move to center|back to center|put in center)\b/.test(text)) {
    return { type: 'move_center' };
  }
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

    if (rightMm !== 0 || fwdMm !== 0 || upMm !== 0) {
      return { type: 'move', rightMm, fwdMm, upMm };
    }
  }

  // 8. ROTATE / TURN / SPIN / EXPLODE
  if (/\b(stop spinning|pause spin|stop spin|freeze spin|dont spin|don't spin)\b/.test(text)) {
    return { type: 'spin', value: false };
  }
  if (/\b(start spinning|auto spin|keep spinning|spin it|spin)\b/.test(text) && !/\b(left|right|\d+)\b/.test(text)) {
    return { type: 'spin', value: true };
  }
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

  // 9. WIREFRAME & COLOR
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
  if (!clean) return [];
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
   FULL APP + 3D SCENE ACTION EXECUTOR (AUTO-UNDO + LIVE FIREBASE SYNC)
   ========================================================================= */
function executeSpatialActions(actions, { skipUndo = false } = {}) {
  if (!isHost() || !Array.isArray(actions) || !actions.length) return [];

  const mutatingTypes = new Set([
    'move', 'move_center', 'scale', 'rotate', 'spin', 'explode', 'wireframe',
    'color', 'visibility', 'delete', 'clear_all', 'duplicate', 'reset_obj'
  ]);
  if (!skipUndo && actions.some((a) => mutatingTypes.has(a.type))) {
    pushUndoSnapshot();
  }

  const summaries = [];
  let needReconcile = false;
  let needSync = false;

  for (const a of actions) {
    if (!a || !a.type) continue;

    // --- APP VIEW MODES ---
    if (a.type === 'mode') {
      if (a.value === 'sim') {
        window.AR_ACTIONS?.switchToSim?.();
        summaries.push('Switched to 3D View');
      } else if (a.value === 'ar') {
        window.AR_ACTIONS?.startARCam?.();
        summaries.push('Switched to AR View');
      } else if (a.value === 'vr') {
        if (canUseVR()) {
          window.AR_ACTIONS?.startVRMode?.();
          summaries.push('Started VR Mode');
        } else {
          summaries.push('VR Mode requires phone');
        }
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

    // --- APP SPATIAL TOOLS ---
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

    // --- CHARUCO BOARD CONTROLS ---
    if (a.type === 'board') {
      if (a.preset === 'fullscreen_open') {
        $('btn-fs-board')?.click();
        summaries.push('Fullscreen Board ON');
      } else if (a.preset === 'fullscreen_close') {
        $('btn-close-fs')?.click();
        summaries.push('Fullscreen Board Closed');
      } else if (a.preset === 'a3' || a.preset === 'a4' || a.preset === 'tab' || a.preset === 'table') {
        const mapW = { tab: '23.7', a4: '29.7', a3: '42.0', table: '80.0' };
        const btn = document.querySelector(`.board-preset[data-w="${mapW[a.preset]}"]`);
        if (btn) btn.click();
        summaries.push(`Board → ${a.preset.toUpperCase()}`);
      } else if (Number.isFinite(a.wCm) && Number.isFinite(a.hCm)) {
        if (applyBoardConfig({ sheetW_mm: a.wCm * 10, sheetH_mm: a.hCm * 10 })) {
          summaries.push(`Board → ${a.wCm}×${a.hCm} cm`);
        }
      }
      continue;
    }

    // --- UNDO / RESET / PANEL / OVERLAY / GRAVITY ---
    if (a.type === 'undo') {
      undoSceneAction();
      summaries.push('Undid last change');
      continue;
    }
    if (a.type === 'reset_all') {
      resetAllSceneObjects();
      summaries.push('Reset all objects');
      continue;
    }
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
      if (want !== STATE.overlayOn) {
        (hooks.toggleOverlay || window.AR_ACTIONS?.toggleOverlay)?.();
      }
      summaries.push(`Overlay ${STATE.overlayOn ? 'ON' : 'OFF'}`);
      continue;
    }
    if (a.type === 'gravity') {
      const want = a.value === 'toggle' || a.value === undefined ? !STATE.gravityOn : Boolean(a.value);
      if (want !== STATE.gravityOn) {
        (hooks.toggleGravity || window.AR_ACTIONS?.toggleGravity)?.();
      }
      summaries.push(`Gravity ${want ? 'ON' : 'OFF'}`);
      continue;
    }

    // --- SPAWN 3D OBJECTS ---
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

    // --- SELECTION / DELETE / CLEAR ---
    if (a.type === 'select') {
      const target = findObjectByName(a.target);
      if (target) {
        STATE.selectedId = target.id;
        renderObjList();
        syncSlidersFromSelected();
        needSync = true;
        summaries.push(`Selected ${target.name}`);
      } else {
        summaries.push(`Couldn't find "${a.target}"`);
      }
      continue;
    }
    if (a.type === 'select_cycle' && STATE.objects.length > 0) {
      const idx = Math.max(0, STATE.objects.findIndex((o) => o.id === STATE.selectedId));
      const next = STATE.objects[(idx + (a.dir || 1) + STATE.objects.length) % STATE.objects.length];
      STATE.selectedId = next.id;
      renderObjList();
      syncSlidersFromSelected();
      needSync = true;
      summaries.push(`Selected ${next.name}`);
      continue;
    }
    if (a.type === 'clear_all') {
      STATE.objects.forEach((o) => localBlobCache.delete(o.id));
      STATE.objects = [];
      STATE.selectedId = null;
      needReconcile = true;
      needSync = true;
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
          needReconcile = true;
          needSync = true;
          summaries.push(`Removed ${target.name}`);
        }
      }
      continue;
    }

    // --- SELECTED OBJECT TRANSFORMS ---
    const sel = getSelectedObj();
    if (!sel) {
      summaries.push('No 3D object selected');
      continue;
    }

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
      needSync = true;
      summaries.push(`Reset ${sel.name}`);
    } else if (a.type === 'move_center') {
      sel.px = 0;
      sel.pz = 0;
      needSync = true;
      summaries.push(`Centered ${sel.name}`);
    } else if (a.type === 'move') {
      moveObjRelativeMm(sel, a.rightMm || 0, a.fwdMm || 0, a.upMm || 0);
      needSync = true;
      summaries.push(`Moved ${sel.name}`);
    } else if (a.type === 'scale') {
      const nextSc = a.mode === 'abs' ? Number(a.value) : (sel.sc || 1.0) * Number(a.value || 1.25);
      sel.sc = clamp(+nextSc.toFixed(2), 0.3, 2.5);
      needSync = true;
      summaries.push(`Scaled ${sel.sc.toFixed(2)}x`);
    } else if (a.type === 'rotate') {
      bakeAutoSpinIfNeeded(sel);
      if (Number.isFinite(a.rx)) sel.rx = wrapDeg((sel.rx || 0) + a.rx);
      if (Number.isFinite(a.ry)) sel.ry = wrapDeg((sel.ry || 0) + a.ry);
      if (Number.isFinite(a.rz)) sel.rz = wrapDeg((sel.rz || 0) + a.rz);
      needSync = true;
      summaries.push(`Rotated ${sel.name}`);
    } else if (a.type === 'spin') {
      sel.spin = Boolean(a.value);
      needSync = true;
      summaries.push(sel.spin ? 'Auto-Spin ON' : 'Auto-Spin OFF');
    } else if (a.type === 'explode') {
      sel.ex = a.value > 0.5 ? 1 : 0;
      needSync = true;
      summaries.push(sel.ex ? `Exploded ${sel.name}` : `Assembled ${sel.name}`);
    } else if (a.type === 'wireframe') {
      sel.wf = a.value === 'toggle' ? !sel.wf : Boolean(a.value);
      needReconcile = true;
      needSync = true;
      summaries.push(sel.wf ? 'Wireframe ON' : 'Solid View');
    } else if (a.type === 'color' && a.hex) {
      sel.color = a.hex;
      needReconcile = true;
      needSync = true;
      summaries.push(`Colored ${a.word || a.hex}`);
    } else if (a.type === 'visibility') {
      sel.vis = Boolean(a.value);
      needReconcile = true;
      needSync = true;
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
   INTERACTIVE GEMINI AI ENGINE (CONVERSATIONAL MEMORY + AUTO-MODEL DISCOVERY)
   ========================================================================= */
function buildLiveAppContext() {
  return {
    mode: isIOSSpatialActive() ? 'ios_spatial_xr' : STATE.mode,
    roomCode: STATE.roomCode || 'none',
    onlineDevices: (STATE.participants || []).length || 1,
    boardCm: `${(STATE.boardConfig.sheetW_mm / 10).toFixed(1)}x${(STATE.boardConfig.sheetH_mm / 10).toFixed(1)} (${STATE.boardConfig.markerCount} markers)`,
    arPanelOpen: STATE.arScreenOn,
    handGesturesOn: STATE.gesturesOn,
    aiDepthOn: AIDepthEngine.isEnabled(),
    infernoMode: DepthOcclusion.getInfernoMode(),
    overlayOn: STATE.overlayOn,
    gravityOn: STATE.gravityOn,
    objects: STATE.objects.map((o) => ({
      name: o.name,
      selected: o.id === STATE.selectedId,
      posMm: [o.px, o.py, o.pz],
      scale: o.sc,
      rotDeg: [o.rx, o.ry, o.rz],
      color: o.color,
      spin: o.spin,
      wireframe: o.wf,
      visible: o.vis !== false
    }))
  };
}

const GEMINI_SYSTEM_INSTRUCTION = `You are SpacialSync AI, the friendly, concise interactive spatial assistant for the Host inside SpacialSync (a multi-device AR/VR/XR studio).
Your job:
1. Understand natural voice & chat messages—INCLUDING speech-to-text mishearings (e.g. "move write" -> move right, "red fear" -> red sphere, "spacial ex ar" -> launch Spatial XR, "jai ro" -> Gyro-Core, "in ferno" -> Inferno).
2. You can BOTH chat conversationally (answering questions about the board, objects, room code, or creative ideas) AND execute any combination of app or 3D scene commands!
3. Always respond with valid JSON ONLY (no markdown fences):
{"reply":"friendly concise 1-2 sentence response","actions":[...]}
If the user is just asking a question or chatting, set "actions": [].
If the user wants actions, include one or more objects from this exact schema:
- {"type":"spawn","kind":"preset","modelId":"gyro|pavilion|atom|drone","name":"...","color":"#hex","sc":1.0,"slot":"auto|center|left|right|front|back","count":1}
- {"type":"spawn","kind":"text3d","shape":"sphere|cube|cylinder|cone|torus|pyramid|icosahedron|table|chair|house|tree|rocket|snowman","mat":"matte|metal|glass|glow","name":"...","color":"#hex","sc":1.0,"slot":"auto|center|left|right|front|back","count":1}
- {"type":"select","target":"object name"}
- {"type":"select_cycle","dir":1}
- {"type":"move","rightMm":0,"fwdMm":0,"upMm":0}  (positive rightMm=right, positive fwdMm=farther/back, negative fwdMm=closer/front, positive upMm=up)
- {"type":"move_center"}
- {"type":"scale","mode":"mult|abs","value":1.35}
- {"type":"rotate","rx":0,"ry":45,"rz":0}
- {"type":"spin","value":true}
- {"type":"explode","value":1}
- {"type":"wireframe","value":true}
- {"type":"color","hex":"#fbbf24","word":"gold"}
- {"type":"visibility","value":true}
- {"type":"duplicate"}
- {"type":"delete","target":null}
- {"type":"clear_all"}
- {"type":"undo"}
- {"type":"reset_obj"}
- {"type":"reset_all"}
- {"type":"panel","action":"open|close|recenter|next|prev|keyboard"}
- {"type":"mode","value":"sim|ar|vr|xr"}
- {"type":"sim_drag","value":"orbit|edit"}
- {"type":"tool","name":"gestures|ai_depth|flip_cam|qr","value":true}
- {"type":"tool","name":"inferno","value":"off|pip|split|overlay"}
- {"type":"overlay","value":true}
- {"type":"gravity","value":true}
- {"type":"board","preset":"tab|a4|a3|table|fullscreen_open|fullscreen_close"}
Keep replies short, helpful, and natural for spoken AR demos.`;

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

async function discoverFlashModel(apiKey) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) return null;
    const data = await res.json();
    const list = (data?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => (m.name || '').replace(/^models\//, ''));
    const flash = list.find((n) => /flash/i.test(n) && !/tts|live|image|audio|thinking|transcribe/i.test(n));
    return flash || list.find((n) => /^gemini-/i.test(n) && !/tts|live|image|audio|embedding/i.test(n)) || null;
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
    // Include up to last 8 conversation turns for smooth interactive follow-ups
    for (const turn of historyTurns.slice(-8)) {
      contents.push({ role: turn.role, parts: [{ text: turn.text }] });
    }
    const ctxText = `[LIVE SPACIALSYNC STATE]\n${JSON.stringify(buildLiveAppContext())}\n\n[HOST MESSAGE]\n${userMessage}`;
    contents.push({ role: 'user', parts: [{ text: ctxText }] });
  } else {
    contents.push({ role: 'user', parts: [{ text: 'Reply with JSON: {"reply":"Connected and ready!","actions":[]}' }] });
  }

  const body = {
    systemInstruction: { parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }] },
    contents,
    generationConfig: {
      temperature: 0.25,
      responseMimeType: 'application/json'
    }
  };

  let triedDiscovery = false;
  let lastErr = null;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        const errMsg = errJson?.error?.message || `HTTP ${res.status}`;
        if (res.status === 404 || res.status === 400 && /model/i.test(errMsg)) {
          lastErr = new Error(`${model}: ${errMsg}`);
          if (i === candidates.length - 1 && !triedDiscovery) {
            triedDiscovery = true;
            const discovered = await discoverFlashModel(apiKey);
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
      try {
        parsed = JSON.parse(cleanJson);
      } catch (_) {
        parsed = { reply: rawText.trim().slice(0, 180) || 'Done!', actions: [] };
      }

      const acts = Array.isArray(parsed.actions) ? parsed.actions : [];
      const normalized = acts.map((a) => {
        if (a && a.type === 'spawn' && a.kind === 'text3d') {
          return {
            ...a,
            modelId: a.shape || a.modelId || 'cube',
            spec: {
              shape: a.shape || 'cube',
              mat: a.mat || 'matte',
              color: a.color || '#22d3ee',
              sc: a.sc || 1.0,
              wf: Boolean(a.wf)
            }
          };
        }
        return a;
      });

      setCachedModelId(model);
      return { reply: parsed.reply || '', actions: normalized, model };
    } catch (err) {
      lastErr = err;
      if (/API key not valid|API_KEY_INVALID|permission/i.test(err?.message || '')) {
        throw err;
      }
    }
  }
  throw lastErr || new Error('Gemini request failed');
}

/* =========================================================================
   VOICE AI CONTROLLER, ECHO-SAFE TTS & INTERACTIVE CHAT CONSOLE
   ========================================================================= */
export const VoiceAI = (() => {
  const SpeechCtor = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null;

  let initialized = false;
  let recognition = null;
  let listening = false;
  let processingAI = false;
  let speakingNow = false;
  let resumeAfterSpeak = false;
  let handsFree = false;
  let speakReplies = false;
  let geminiFirst = true; // Smart AI (Gemini First) when API key is saved
  let connectedModel = getCachedModelId();

  let pillHideTimer = null;
  let restartTimer = null;
  let speakGuardTimer = null;

  // Interactive Conversation History (8-turn memory + visible chat feed)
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
      handsFree = Boolean(p.handsFree);
      speakReplies = Boolean(p.speakReplies);
      if (typeof p.geminiFirst === 'boolean') geminiFirst = p.geminiFirst;
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify({ handsFree, speakReplies, geminiFirst }));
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

  // Echo-Safe Spoken Replies: pauses SpeechRecognition while talking so phone never hears itself!
  function speakSafe(msg) {
    if (!speakReplies || !msg || typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      clearTimeout(speakGuardTimer);
      window.speechSynthesis.cancel();
      const wasHandsFreeListening = listening && handsFree;
      if (listening) {
        resumeAfterSpeak = wasHandsFreeListening;
        stopListening();
      } else {
        resumeAfterSpeak = false;
      }

      speakingNow = true;
      const finishSpeak = () => {
        if (!speakingNow) return;
        speakingNow = false;
        clearTimeout(speakGuardTimer);
        if (resumeAfterSpeak && handsFree && isHost()) {
          resumeAfterSpeak = false;
          setTimeout(() => { if (handsFree && !listening && isHost()) startListening(); }, 280);
        }
      };

      const u = new SpeechSynthesisUtterance(msg.slice(0, 220));
      u.rate = 1.08;
      u.pitch = 1.0;
      u.onend = finishSpeak;
      u.onerror = finishSpeak;
      window.speechSynthesis.speak(u);
      // Safety fallback if mobile Safari drops utterance.onend
      speakGuardTimer = setTimeout(finishSpeak, Math.max(2500, msg.length * 75));
    } catch (_) {
      speakingNow = false;
    }
  }

  function pushChatBubble(sender, text, { chips = [], model = '' } = {}) {
    chatMessages.push({ sender, text, chips, model });
    if (chatMessages.length > 24) chatMessages.shift();
    renderChatLog();
  }

  function renderChatLog() {
    if (!chatLogEl) return;
    if (!chatMessages.length) {
      const hasKey = Boolean(getSavedGeminiKey());
      chatLogEl.innerHTML = `<div class="ai-empty muted">${
        hasKey
          ? 'Tap <b>Mic</b> or type below to talk with <b>Gemini AI</b> &amp; control SpacialSync live.'
          : 'Paste your free Gemini API key below for full conversational AI, or speak commands directly using Instant Local mode.'
      }</div>`;
      return;
    }
    chatLogEl.innerHTML = chatMessages.map((m) => {
      const isUser = m.sender === 'user';
      const chipHtml = (m.chips && m.chips.length)
        ? `<div class="ai-chips-row">${m.chips.map((c) => `<span class="ai-act-chip">✓ ${escapeHtml(c)}</span>`).join('')}</div>`
        : '';
      const tag = !isUser && m.model ? `<span class="ai-model-tag">${escapeHtml(m.model)}</span>` : '';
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
      #voice-live-pill {
        position: fixed; bottom: calc(82px + env(safe-area-inset-bottom, 0px)); left: 50%;
        transform: translateX(-50%); z-index: 46; display: none; align-items: center; gap: 8px;
        max-width: min(92vw, 430px); padding: 8px 14px; border-radius: 999px;
        background: rgba(9, 14, 26, 0.94); border: 1px solid rgba(34, 211, 238, 0.55);
        backdrop-filter: blur(16px); box-shadow: 0 12px 30px rgba(0, 0, 0, 0.62);
        font-size: 12px; font-weight: 600; color: #f8fafc; pointer-events: auto;
      }
      #voice-live-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: #22d3ee; }
      #voice-live-dot.rec { background: #fb7185; box-shadow: 0 0 10px #fb7185; }
      #voice-live-dot.ok  { background: #34d399; box-shadow: 0 0 10px #34d399; }
      #voice-live-dot.ai  { background: #a78bfa; box-shadow: 0 0 10px #a78bfa; }

      .ai-chat-log {
        display: flex; flex-direction: column; gap: 7px;
        max-height: 175px; min-height: 58px; overflow-y: auto;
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
        if (!listening && !processingAI) livePill.style.display = 'none';
      }, autoHideMs);
    }
  }

  function updateVoiceUI() {
    const hasKey = Boolean(getSavedGeminiKey());
    [btnTopMic, btnArMic].forEach((b) => {
      if (!b) return;
      b.classList.toggle('voice-listening', listening);
    });
    if (btnTopMic) {
      const lbl = btnTopMic.querySelector('.lbl');
      if (lbl) lbl.textContent = listening ? 'Listening' : (processingAI ? 'AI…' : (hasKey ? 'AI Voice' : 'Voice'));
    }
    if (btnArMic) {
      btnArMic.textContent = listening ? 'Stop' : (processingAI ? 'AI…' : 'Mic');
    }
    if (btnPanelListen) {
      btnPanelListen.textContent = listening
        ? 'Stop Mic'
        : (handsFree ? 'Start "Hey Sync"' : 'Speak');
      btnPanelListen.classList.toggle('danger', listening);
      btnPanelListen.classList.toggle('primary', !listening);
    }
    if (badgeVoiceState) {
      badgeVoiceState.textContent = listening
        ? (handsFree ? 'Hands-Free ON' : 'Listening…')
        : processingAI
          ? 'Gemini Thinking…'
          : (hasKey ? (connectedModel ? `Gemini • ${connectedModel}` : 'Gemini Interactive Ready') : 'Offline Local Mode');
      badgeVoiceState.className = listening ? 'badge warn' : (hasKey ? 'badge ok' : 'badge cyan');
    }
    if ($('btn-voice-route')) {
      $('btn-voice-route').textContent = geminiFirst ? 'Brain: Gemini First' : 'Brain: Fast Local + AI';
      $('btn-voice-route').classList.toggle('active', geminiFirst && hasKey);
    }
    if ($('btn-voice-handsfree')) {
      $('btn-voice-handsfree').textContent = `Hands-Free: ${handsFree ? 'ON' : 'OFF'}`;
      $('btn-voice-handsfree').classList.toggle('active', handsFree);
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

  async function processTranscript(rawTranscript, { fromWakeCheck = false } = {}) {
    if (!isHost()) return;
    let transcript = (rawTranscript || '').trim();
    if (!transcript) return;

    if (fromWakeCheck && handsFree) {
      const wakeMatch = transcript.match(/^(?:hey\s+|ok\s+|okay\s+)?(?:sync|sink|spacial|spatial)(?:\s+sync)?[\s,:-]+(.+)$/i);
      if (!wakeMatch) return;
      transcript = wakeMatch[1].trim();
      if (!transcript) return;
    }

    pushChatBubble('user', transcript);

    const apiKey = getSavedGeminiKey();
    const shouldTryLocalFirst = !apiKey || !geminiFirst;

    // ROUTE 1: Instant Local Parser (when no API key OR user chose Fast Local + AI)
    if (shouldTryLocalFirst) {
      const localActions = parseLocalTranscript(transcript);
      if (localActions.length) {
        const chips = executeSpatialActions(localActions);
        const summary = chips.join(' • ') || 'Done!';
        pushChatBubble('bot', summary, { chips, model: 'Local' });
        showLivePill(`✓ ${summary}`, 'ok', 2200);
        toast(summary, 'ok');
        speakSafe(summary);
        return;
      }
    }

    // ROUTE 2: Interactive Gemini AI (Full Conversational + Phonetic Fix + App Control!)
    if (apiKey) {
      processingAI = true;
      updateVoiceUI();
      showLivePill(`Gemini AI: "${transcript}"…`, 'ai', 0);
      try {
        const res = await callGeminiInteractive(transcript, apiKey, geminiTurns);
        connectedModel = res.model || connectedModel;
        const chips = (res.actions && res.actions.length) ? executeSpatialActions(res.actions) : [];
        const replyText = res.reply || (chips.length ? chips.join(' • ') : 'Ready for your next command!');

        // Record short-term memory (keep last 8 turns = 16 messages)
        geminiTurns.push({ role: 'user', text: transcript });
        geminiTurns.push({ role: 'model', text: JSON.stringify({ reply: replyText, actions: res.actions || [] }) });
        while (geminiTurns.length > 16) geminiTurns.shift();

        pushChatBubble('bot', replyText, { chips, model: res.model || 'Gemini' });
        showLivePill(chips.length ? `✓ ${replyText}` : `✨ ${replyText}`, chips.length ? 'ok' : 'ai', 3200);
        if (chips.length) toast(chips.join(' • '), 'ok');
        speakSafe(replyText);
        return;
      } catch (err) {
        // Automatic offline/quota fallback to upgraded phonetic local parser!
        const fallbackActs = parseLocalTranscript(transcript);
        if (fallbackActs.length) {
          const chips = executeSpatialActions(fallbackActs);
          const summary = chips.join(' • ');
          pushChatBubble('bot', `${summary} (Local fallback — ${err?.message || 'Gemini unavailable'})`, { chips, model: 'Local' });
          showLivePill(`✓ ${summary}`, 'ok', 2400);
          speakSafe(summary);
        } else {
          const errMsg = err?.message || 'Check your Gemini API key';
          pushChatBubble('bot', `Gemini error: ${errMsg}`, { model: 'Error' });
          showLivePill(`Gemini error — tap Test Key`, 'rec', 2800);
          toast('Gemini AI: ' + errMsg, 'warn');
        }
        return;
      } finally {
        processingAI = false;
        updateVoiceUI();
      }
    }

    // ROUTE 3: Unrecognized with no Gemini key saved
    const hint = 'I did not catch that locally. Try "add gold rocket", "enlarge", "switch to AR", or add a free Gemini API key below for natural conversation!';
    pushChatBubble('bot', hint, { model: 'Local' });
    showLivePill('Add free Gemini key in XR & AI for natural voice!', 'rec', 2800);
    toast('Try "add gold rocket", "enlarge", or add your free Gemini key', 'warn');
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
    showLivePill('Testing Gemini API key…', 'ai', 0);
    try {
      const res = await callGeminiInteractive('', apiKey, [], { testOnly: true });
      connectedModel = res.model || 'gemini';
      pushChatBubble('bot', `Gemini API connected cleanly using ${connectedModel}! Talk or type anything to control SpacialSync.`, { model: connectedModel });
      showLivePill(`✓ Connected (${connectedModel})`, 'ok', 2500);
      toast(`Gemini Connected (${connectedModel})!`, 'ok');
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

  function startListening() {
    if (!isHost()) {
      toast('Voice AI is Host-only', 'warn');
      return;
    }
    if (!SpeechCtor) {
      toast('Browser mic unavailable — chat with Gemini in XR & AI tab!', 'warn');
      window.selectDrawerTab?.('spatial');
      $('inp-voice-cmd')?.focus();
      return;
    }

    if (speakingNow && window.speechSynthesis) {
      window.speechSynthesis.cancel();
      speakingNow = false;
    }

    stopListening();
    try {
      recognition = new SpeechCtor();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.continuous = handsFree;

      recognition.onstart = () => {
        listening = true;
        updateVoiceUI();
        showLivePill(
          handsFree ? 'Listening for "Hey Sync…"' : 'Listening… speak naturally to SpacialSync AI',
          'rec',
          0
        );
      };

      recognition.onresult = (ev) => {
        if (speakingNow) return;
        let interim = '';
        let finalTxt = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalTxt += r[0].transcript;
          else interim += r[0].transcript;
        }
        if (interim.trim()) showLivePill(`"${interim.trim()}…"`, 'rec', 0);
        if (finalTxt.trim()) {
          const cmd = finalTxt.trim();
          if (!handsFree) stopListening();
          processTranscript(cmd, { fromWakeCheck: handsFree });
        }
      };

      recognition.onerror = (ev) => {
        const err = ev?.error || 'mic';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          handsFree = false;
          savePrefs();
          stopListening();
          toast('Microphone permission denied — allow mic in browser settings', 'err');
        } else if (err !== 'no-speech' && err !== 'aborted') {
          if (!handsFree) stopListening();
          showLivePill(`Voice issue: ${err}`, 'rec', 1800);
        }
      };

      recognition.onend = () => {
        const shouldContinue = listening && handsFree && isHost() && !speakingNow;
        if (shouldContinue) {
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (listening && handsFree && isHost() && !speakingNow) {
              try { recognition.start(); } catch (_) { stopListening(); }
            }
          }, 420);
        } else {
          listening = false;
          updateVoiceUI();
          if (!processingAI) {
            pillHideTimer = setTimeout(() => {
              if (!listening && !processingAI && livePill) livePill.style.display = 'none';
            }, 900);
          }
        }
      };

      recognition.start();
    } catch (err) {
      listening = false;
      updateVoiceUI();
      toast('Could not start voice mic: ' + (err?.message || 'Try again'), 'err');
    }
  }

  function stopListening() {
    clearTimeout(restartTimer);
    listening = false;
    if (recognition) {
      const r = recognition;
      recognition = null;
      try { r.onend = null; r.stop(); } catch (_) {}
    }
    updateVoiceUI();
  }

  function toggleListening() {
    if (!isHost()) return;
    if (listening) {
      stopListening();
      if (livePill) livePill.style.display = 'none';
    } else {
      startListening();
    }
  }

  function mountUI() {
    injectStyles();

    // 1. Live Floating Listening / AI Reply Pill
    if (!$('voice-live-pill')) {
      livePill = document.createElement('div');
      livePill.id = 'voice-live-pill';
      livePill.className = 'host-only';
      livePill.innerHTML = '<span id="voice-live-dot"></span><span id="voice-live-text">Listening…</span>';
      livePill.addEventListener('beforexrselect', (e) => e.preventDefault());
      livePill.addEventListener('click', () => { if (listening) stopListening(); });
      $('app-root')?.appendChild(livePill);
      livePillDot = $('voice-live-dot');
      livePillText = $('voice-live-text');
    }

    // 2. Host-Only Voice AI Mic Pill in Top HUD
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

    // 3. Thumb-Zone Mic Button inside floating AR Touch Bar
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

    // 4. Interactive Gemini AI Console Card inside Tab 5 (#pane-spatial)
    const paneSpatial = $('pane-spatial');
    if (paneSpatial && !$('card-voice-ai')) {
      const card = document.createElement('div');
      card.id = 'card-voice-ai';
      card.className = 'card host-only';
      card.innerHTML = `
        <div class="card-t">
          <span>SpacialSync Interactive AI Assistant</span>
          <span id="badge-voice-state" class="badge cyan">Offline Local Mode</span>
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
          <button id="btn-voice-panel-listen" class="btn primary sm" type="button">Speak</button>
          <button id="btn-voice-run-txt" class="btn emerald sm" type="button">Send</button>
        </div>

        <div class="row">
          <button id="btn-voice-route" class="btn sm active" type="button">Brain: Gemini First</button>
          <button id="btn-voice-handsfree" class="btn sm" type="button">Hands-Free: OFF</button>
          <button id="btn-voice-tts" class="btn sm" type="button">Voice Replies: OFF</button>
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
          Get a 100% free key (no credit card) at <b>aistudio.google.com</b> → <b>Get API key</b> → <b>Create API key</b>. Saved only in your phone's local storage—never uploaded to GitHub or Firebase.
        </div>
      `;
      paneSpatial.insertBefore(card, paneSpatial.firstChild);

      chatLogEl = $('ai-chat-log');
      btnPanelListen = $('btn-voice-panel-listen');
      badgeVoiceState = $('badge-voice-state');

      bind('btn-voice-panel-listen', 'click', toggleListening);
      bind('btn-voice-route', 'click', () => {
        geminiFirst = !geminiFirst;
        savePrefs();
        updateVoiceUI();
        toast(geminiFirst ? 'Smart AI: Gemini handles all voice & chat first' : 'Fast Local: Instant local commands + Gemini fallback', 'ok');
      });
      bind('btn-voice-handsfree', 'click', () => {
        handsFree = !handsFree;
        savePrefs();
        if (listening) { stopListening(); startListening(); }
        updateVoiceUI();
        toast(handsFree ? 'Hands-Free ON — say "Hey Sync..." before commands' : 'Switched to Tap-to-Speak mode', 'ok');
      });
      bind('btn-voice-tts', 'click', () => {
        speakReplies = !speakReplies;
        savePrefs();
        updateVoiceUI();
      });
      bind('btn-voice-clear-chat', 'click', () => {
        chatMessages.length = 0;
        geminiTurns.length = 0;
        renderChatLog();
      });

      card.querySelectorAll('.ai-sugg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = btn.dataset.prompt;
          if (p) processTranscript(p, { fromWakeCheck: false });
        });
      });

      const runTyped = () => {
        const inp = $('inp-voice-cmd');
        const val = (inp?.value || '').trim();
        if (!val) return;
        inp.value = '';
        processTranscript(val, { fromWakeCheck: false });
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
        toast('Gemini API key saved locally — tap Test Key to verify!', 'ok');
      });
      bind('btn-gemini-test', 'click', testGeminiKey);
      bind('btn-gemini-clear', 'click', () => {
        if ($('inp-gemini-key')) $('inp-gemini-key').value = '';
        saveGeminiKey('');
        renderChatLog();
        toast('Gemini key cleared — using offline Local Mode', 'info');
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
    window.addEventListener('pagehide', stopListening);
  }

  return {
    init,
    start: startListening,
    stop: stopListening,
    toggle: toggleListening,
    runCommand: (txt) => processTranscript(txt, { fromWakeCheck: false }),
    isListening: () => listening
  };
})();
