import * as THREE from 'three';
import {
  $, bind, clamp, wrapDeg, toast, escapeHtml,
  STATE, isHost, getSelectedObj, hooks
} from './state.js';
import {
  camera, renderer, anchorGroup,
  parseText3D, addSceneObject, reconcileSceneObjects,
  renderObjList, syncSlidersFromSelected,
  pushUndoSnapshot, undoSceneAction, resetAllSceneObjects,
  bakeAutoSpinIfNeeded, localBlobCache
} from './scene3d.js';
import { SpatialOS, toggleARScreen } from './spatial_ai.js';

const VOICE_PREFS_KEY = 'spacialsync_voice_prefs_v1';
const GEMINI_KEY_STORAGE = 'spacialsync_gemini_key_v1';

const COLOR_MAP = {
  red: '#ef4444', blue: '#3b82f6', green: '#10b981', yellow: '#eab308',
  orange: '#f97316', purple: '#a855f7', violet: '#a855f7', pink: '#ec4899',
  cyan: '#22d3ee', aqua: '#22d3ee', teal: '#14b8a6', gold: '#fbbf24',
  golden: '#fbbf24', silver: '#cbd5e1', white: '#f8fafc', black: '#1e293b',
  gray: '#64748b', grey: '#64748b', brown: '#92400e', indigo: '#6366f1'
};

const PRESET_ALIASES = [
  { id: 'gyro',     name: 'Gyro-Core',   words: ['gyro', 'gyroscope', 'gyro core', 'core'] },
  { id: 'pavilion', name: 'Pavilion',    words: ['pavilion', 'building', 'gazebo', 'structure'] },
  { id: 'atom',     name: 'Solar Atom',  words: ['solar atom', 'atom', 'molecule', 'orbit'] },
  { id: 'drone',    name: 'Cyber Drone', words: ['cyber drone', 'drone', 'quadcopter', 'uav'] }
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

// Reusable math vectors for camera-relative voice placement & movement (zero per-call GC)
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

// Compute camera-relative right/forward unit vectors projected onto the ChArUco / ARCore table plane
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

function extractNumber(text, fallback) {
  const m = text.match(/(-?\d+(?:\.\d+)?)/);
  if (m) return parseFloat(m[1]);
  const words = text.split(/\s+/);
  for (const w of words) {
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
  const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/);
  for (const w of words) {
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
  const words = q.split(/\s+/).filter((w) => w.length >= 3);
  for (const w of words) {
    const hit = STATE.objects.find((o) => (o.name || '').toLowerCase().includes(w) || (o.modelId || '').toLowerCase().includes(w));
    if (hit) return hit;
  }
  return null;
}

/* =========================================================================
   LOCAL INSTANT SPATIAL COMMAND PARSER (< 5ms, ZERO API KEY)
   ========================================================================= */
function parseSingleLocalClause(rawClause) {
  const text = (rawClause || '').trim().toLowerCase().replace(/[.,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;

  // 1. UNDO & RESET
  if (/^(undo|go back|revert|take that back|undo last)/.test(text)) {
    return { type: 'undo' };
  }
  if (/\b(reset all|tidy all|clean up|reset scene|reset everything)\b/.test(text)) {
    return { type: 'reset_all' };
  }
  if (/\b(reset object|reset selected|reset position|reset it|reset)\b/.test(text) && !/\bpanel\b/.test(text)) {
    return { type: 'reset_obj' };
  }

  // 2. AR PANEL & WORKSPACE COMMANDS
  if (/\b(ar panel|panel|menu|screen)\b/.test(text)) {
    if (/\b(close|hide|dismiss|remove|off)\b/.test(text)) return { type: 'panel', action: 'close' };
    if (/\b(bring|here|recenter|reset|come|front)\b/.test(text)) return { type: 'panel', action: 'recenter' };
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
    return { type: 'gravity' };
  }

  // 3. DELETE / REMOVE / HIDE / SHOW / DUPLICATE OBJECT
  if (/^(delete|remove|destroy|clear)\b/.test(text)) {
    if (/\b(all|everything)\b/.test(text)) return { type: 'clear_all' };
    const targetName = text.replace(/^(delete|remove|destroy|clear)\s*(the|selected|this|current|object|model)?\s*/, '').trim();
    return { type: 'delete', target: targetName || null };
  }
  if (/^(duplicate|clone|copy)\b/.test(text)) {
    return { type: 'duplicate' };
  }
  if (/^(hide|invisible)\b/.test(text) && !/\b(panel|overlay)\b/.test(text)) {
    return { type: 'visibility', value: false };
  }
  if (/^(show|unhide)\b/.test(text) && !/\b(panel|overlay)\b/.test(text)) {
    return { type: 'visibility', value: true };
  }

  // 4. SELECT OBJECT
  if (/^(select|pick|choose|focus|switch to|next|previous)\b/.test(text)) {
    if (/\bnext\b/.test(text)) return { type: 'select_cycle', dir: 1 };
    if (/\b(prev|previous)\b/.test(text)) return { type: 'select_cycle', dir: -1 };
    const target = text.replace(/^(select|pick|choose|focus|switch to)\s*(the|object|model)?\s*/, '').trim();
    if (target) return { type: 'select', target };
  }

  // 5. BRING / ADD / PLACE / SPAWN / CREATE 3D OBJECT
  const isSpawnVerb = /\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new)\b/.test(text);
  if (isSpawnVerb) {
    const slot = extractPlacementSlot(text);
    const colInfo = extractColorHex(text);
    let sc = 1.0;
    if (/\b(tiny|mini|small|little)\b/.test(text)) sc = 0.65;
    else if (/\b(big|large|huge|giant)\b/.test(text)) sc = 1.45;

    // Check 4 built-in animated presets first
    for (const pr of PRESET_ALIASES) {
      if (pr.words.some((w) => text.includes(w))) {
        return {
          type: 'spawn',
          kind: 'preset',
          modelId: pr.id,
          name: pr.name,
          color: colInfo?.hex || '#22d3ee',
          sc,
          slot
        };
      }
    }

    // Check all Text-to-3D shapes (with friendly synonyms)
    const cleanedForShape = normalizeShapePhrase(
      text
        .replace(/\b(bring|add|place|spawn|create|make me|put|generate|drop|load|insert|new|a|an|the|please|me|in|on|at|to|of|with|left|right|front|back|center|middle|side|here|there|board|table)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    const parsed = parseText3D(cleanedForShape);
    if (parsed) {
      return {
        type: 'spawn',
        kind: 'text3d',
        spec: parsed,
        modelId: parsed.shape,
        name: parsed.label.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 22),
        color: parsed.color,
        sc: parsed.sc,
        wf: parsed.wf,
        slot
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
    if (/\b(forward|away|back|farther|further)\b/.test(text)) {
      if (/\b(back|closer|towards|toward|near|front)\b/.test(text) && !/\b(forward|away|farther|further)\b/.test(text)) {
        fwdMm -= step;
      } else {
        fwdMm += step;
      }
    }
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
    let deg = extractNumber(text, /\b(flip|around)\b/.test(text) ? 180 : 45);
    if (/\bleft\b|\bcounter/.test(text)) return { type: 'rotate', ry: -deg };
    if (/\bright\b|\bclockwise/.test(text)) return { type: 'rotate', ry: deg };
    if (/\b(tilt up|up|back)\b/.test(text)) return { type: 'rotate', rx: -deg };
    if (/\b(tilt down|down|forward)\b/.test(text)) return { type: 'rotate', rx: deg };
    return { type: 'rotate', ry: deg };
  }
  if (/\b(explode|disassemble|split apart|open up)\b/.test(text)) {
    return { type: 'explode', value: 1 };
  }
  if (/\b(assemble|reassemble|put back|close up|collapse)\b/.test(text)) {
    return { type: 'explode', value: 0 };
  }

  // 9. WIREFRAME & COLOR STYLE
  if (/\bwireframe\b/.test(text)) {
    if (/\b(off|disable|solid)\b/.test(text)) return { type: 'wireframe', value: false };
    if (/\b(on|enable)\b/.test(text)) return { type: 'wireframe', value: true };
    return { type: 'wireframe', value: 'toggle' };
  }
  if (/\b(solid view|solid mode|make it solid)\b/.test(text)) {
    return { type: 'wireframe', value: false };
  }
  if (/\b(color|colour|paint|make it|change to|turn it)\b/.test(text)) {
    const col = extractColorHex(text);
    if (col) return { type: 'color', hex: col.hex, word: col.word };
  }

  return null;
}

function parseLocalTranscript(transcript) {
  const clean = (transcript || '').trim();
  if (!clean) return [];
  // Allow natural chaining ("add a gold rocket and enlarge it")
  const clauses = clean
    .split(/\s+(?:and then|then|and)\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);

  const actions = [];
  for (const c of clauses) {
    const act = parseSingleLocalClause(c);
    if (act) actions.push(act);
    else return []; // Any unrecognized clause triggers optional Gemini AI fallback cleanly!
  }
  return actions;
}

/* =========================================================================
   ACTION EXECUTOR (WITH AUTO-UNDO + LIVE FIREBASE ROOM SYNC)
   ========================================================================= */
function executeSpatialActions(actions, { skipUndo = false } = {}) {
  if (!isHost() || !Array.isArray(actions) || !actions.length) return null;

  const mutatingTypes = new Set([
    'move', 'move_center', 'scale', 'rotate', 'spin', 'explode', 'wireframe',
    'color', 'visibility', 'delete', 'clear_all', 'duplicate', 'reset_obj'
  ]);
  const needsUndo = !skipUndo && actions.some((a) => mutatingTypes.has(a.type));
  if (needsUndo) pushUndoSnapshot();

  const summaries = [];
  let needReconcile = false;
  let needSync = false;

  for (const a of actions) {
    if (!a || !a.type) continue;

    if (a.type === 'undo') {
      undoSceneAction();
      summaries.push('Undid last action');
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
        if (typeof hooks.toggleOverlay === 'function') hooks.toggleOverlay();
        else window.AR_ACTIONS?.toggleOverlay?.();
      }
      summaries.push(`Overlay ${STATE.overlayOn ? 'ON' : 'OFF'}`);
      continue;
    }
    if (a.type === 'gravity') {
      if (typeof hooks.toggleGravity === 'function') hooks.toggleGravity();
      else window.AR_ACTIONS?.toggleGravity?.();
      summaries.push('Toggled Gravity Lock');
      continue;
    }

    if (a.type === 'spawn') {
      const coords = computePlacementSlotCoords(a.slot);
      const overrides = {
        kind: a.kind || 'preset',
        modelId: a.modelId || 'gyro',
        name: (a.name || '3D Object').slice(0, 22),
        color: a.color || '#22d3ee',
        sc: clamp(Number(a.sc) || 1.0, 0.3, 2.5),
        wf: Boolean(a.wf),
        spin: a.kind === 'preset'
      };
      if (a.spec) overrides.spec = a.spec;
      if (coords) {
        overrides.px = coords.px;
        overrides.pz = coords.pz;
      }
      if (Number.isFinite(a.px)) overrides.px = clamp(Math.round(a.px), -150, 150);
      if (Number.isFinite(a.py)) overrides.py = clamp(Math.round(a.py), 0, 160);
      if (Number.isFinite(a.pz)) overrides.pz = clamp(Math.round(a.pz), -120, 120);
      addSceneObject(overrides, false);
      summaries.push(`Added ${overrides.name}`);
      continue;
    }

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

    const sel = getSelectedObj();
    if (!sel) {
      summaries.push('No 3D object selected');
      continue;
    }

    if (a.type === 'duplicate') {
      const copy = {
        ...sel,
        id: undefined,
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
      summaries.push(`Scaled to ${sel.sc.toFixed(2)}x`);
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

  return summaries.length ? summaries.join(' • ') : null;
}

/* =========================================================================
   OPTIONAL FREE GEMINI API FALLBACK (CONVERSATIONAL & MULTI-STEP COMMANDS)
   ========================================================================= */
async function callGeminiSpatialFallback(transcript, apiKey) {
  const sceneSummary = STATE.objects.map((o) => ({
    name: o.name,
    selected: o.id === STATE.selectedId,
    posMm: [o.px, o.py, o.pz],
    scale: o.sc,
    color: o.color,
    spin: o.spin
  }));

  const systemPrompt = `You are the Spatial Voice Controller for SpacialSync AR Studio.
Convert the Host's voice command into a JSON object: {"reply":"short 4-8 word confirmation","actions":[...]}.
Allowed actions ONLY:
- {"type":"spawn","kind":"preset","modelId":"gyro|pavilion|atom|drone","name":"...","color":"#hex","sc":1.0,"slot":"auto|center|left|right|front|back"}
- {"type":"spawn","kind":"text3d","shape":"sphere|cube|cylinder|cone|torus|pyramid|icosahedron|table|chair|house|tree|rocket|snowman","mat":"matte|metal|glass|glow","name":"...","color":"#hex","sc":1.0,"slot":"auto|center|left|right|front|back"}
- {"type":"select","target":"object name"}
- {"type":"move","rightMm":0,"fwdMm":0,"upMm":0}
- {"type":"move_center"}
- {"type":"scale","mode":"mult|abs","value":1.3}
- {"type":"rotate","rx":0,"ry":45,"rz":0}
- {"type":"spin","value":true}
- {"type":"explode","value":1}
- {"type":"wireframe","value":true}
- {"type":"color","hex":"#fbbf24","word":"gold"}
- {"type":"delete","target":null}
- {"type":"duplicate"}
- {"type":"undo"}
- {"type":"reset_obj"}
- {"type":"reset_all"}
- {"type":"panel","action":"open|close|recenter|next|prev|keyboard"}
- {"type":"overlay","value":"toggle"}
Return ONLY valid JSON with no markdown fences.`;

  const body = {
    contents: [{
      role: 'user',
      parts: [{ text: `${systemPrompt}\nCurrent scene: ${JSON.stringify(sceneSummary)}\nHost voice command: "${transcript}"` }]
    }],
    generationConfig: {
      temperature: 0.15,
      responseMimeType: 'application/json'
    }
  };

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = null;

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        if (res.status === 404) { lastErr = new Error(`${model} unavailable`); continue; }
        throw new Error(`Gemini HTTP ${res.status}: ${errTxt.slice(0, 80)}`);
      }
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleanJson);
      const acts = Array.isArray(parsed.actions) ? parsed.actions : [];

      // Normalize any text3d spawn actions to include `spec`
      const normalized = acts.map((a) => {
        if (a && a.type === 'spawn' && a.kind === 'text3d') {
          return {
            ...a,
            modelId: a.shape || a.modelId || 'cube',
            spec: { shape: a.shape || 'cube', mat: a.mat || 'matte', color: a.color || '#22d3ee', sc: a.sc || 1.0, wf: false }
          };
        }
        return a;
      });
      return { reply: parsed.reply || '', actions: normalized };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Gemini request failed');
}

/* =========================================================================
   VOICE AI CONTROLLER, SPEECH RECOGNITION & HOST UI
   ========================================================================= */
export const VoiceAI = (() => {
  const SpeechCtor = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null;

  let initialized = false;
  let recognition = null;
  let listening = false;
  let processingAI = false;
  let handsFree = false;
  let speakReplies = false;
  let pillHideTimer = null;
  let restartTimer = null;

  let btnTopMic = null;
  let btnArMic = null;
  let btnPanelListen = null;
  let badgeVoiceState = null;
  let livePill = null;
  let livePillText = null;
  let livePillDot = null;
  let fallbackBox = null;

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) || '{}');
      handsFree = Boolean(p.handsFree);
      speakReplies = Boolean(p.speakReplies);
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify({ handsFree, speakReplies }));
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
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch (_) {}
    updateVoiceUI();
  }

  function speakShort(msg) {
    if (!speakReplies || !msg || typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(msg);
      u.rate = 1.12;
      u.pitch = 1.0;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  function injectStyles() {
    if ($('voice-ai-styles')) return;
    const st = document.createElement('style');
    st.id = 'voice-ai-styles';
    st.textContent = `
      @keyframes voicePulse {
        0%   { box-shadow: 0 0 0 0 rgba(251, 113, 133, 0.7); }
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
        max-width: min(92vw, 420px); padding: 8px 14px; border-radius: 999px;
        background: rgba(9, 14, 26, 0.92); border: 1px solid rgba(34, 211, 238, 0.55);
        backdrop-filter: blur(16px); box-shadow: 0 12px 30px rgba(0, 0, 0, 0.6);
        font-size: 12px; font-weight: 600; color: #f8fafc; pointer-events: auto;
      }
      #voice-live-dot {
        width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: #22d3ee;
      }
      #voice-live-dot.rec { background: #fb7185; box-shadow: 0 0 10px #fb7185; }
      #voice-live-dot.ok  { background: #34d399; box-shadow: 0 0 10px #34d399; }
      #voice-live-dot.ai  { background: #a78bfa; box-shadow: 0 0 10px #a78bfa; }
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
      if (lbl) lbl.textContent = listening ? 'Listening' : (processingAI ? 'AI…' : 'Voice');
    }
    if (btnArMic) {
      btnArMic.textContent = listening ? 'Stop' : 'Mic';
    }
    if (btnPanelListen) {
      btnPanelListen.textContent = listening
        ? 'Stop Listening'
        : (handsFree ? 'Start Hands-Free ("Hey Sync")' : 'Tap & Speak Command');
      btnPanelListen.classList.toggle('danger', listening);
      btnPanelListen.classList.toggle('primary', !listening);
    }
    if (badgeVoiceState) {
      badgeVoiceState.textContent = listening
        ? (handsFree ? 'Hands-Free ON' : 'Listening…')
        : (hasKey ? 'Local + Gemini Ready' : 'Instant Local Ready');
      badgeVoiceState.className = listening ? 'badge warn' : (hasKey ? 'badge ok' : 'badge cyan');
    }
    if ($('btn-voice-handsfree')) {
      $('btn-voice-handsfree').textContent = `Hands-Free "Hey Sync": ${handsFree ? 'ON' : 'OFF'}`;
      $('btn-voice-handsfree').classList.toggle('active', handsFree);
    }
    if ($('btn-voice-tts')) {
      $('btn-voice-tts').textContent = `Voice Replies: ${speakReplies ? 'ON' : 'OFF'}`;
      $('btn-voice-tts').classList.toggle('active', speakReplies);
    }
    if ($('voice-gemini-badge')) {
      $('voice-gemini-badge').textContent = hasKey ? 'Key Saved (Local)' : 'Optional (Free)';
      $('voice-gemini-badge').className = hasKey ? 'badge ok' : 'badge';
    }
  }

  async function processTranscript(rawTranscript, { fromWakeCheck = false } = {}) {
    if (!isHost()) return;
    let transcript = (rawTranscript || '').trim();
    if (!transcript) return;

    // In Hands-Free mode, require wake word ("Hey Sync", "Sync", "Spatial") so room chatter is ignored
    if (fromWakeCheck && handsFree) {
      const wakeMatch = transcript.match(/^(?:hey\s+|ok\s+|okay\s+)?(?:sync|sink|spacial|spatial)(?:\s+sync)?[\s,:-]+(.+)$/i);
      if (!wakeMatch) return;
      transcript = wakeMatch[1].trim();
      if (!transcript) return;
    }

    // 1. Try Instant Local Spatial Parser (< 5ms, zero latency, zero API usage)
    const localActions = parseLocalTranscript(transcript);
    if (localActions.length) {
      const summary = executeSpatialActions(localActions);
      if (summary) {
        showLivePill(`✓ ${summary}`, 'ok', 2000);
        toast(`🎙️ ${summary}`, 'ok');
        speakShort(summary);
      }
      return;
    }

    // 2. If unrecognized locally & Host saved an optional free Gemini API key -> call Gemini!
    const apiKey = getSavedGeminiKey();
    if (apiKey) {
      processingAI = true;
      updateVoiceUI();
      showLivePill(`Gemini AI: "${transcript}"…`, 'ai', 0);
      try {
        const res = await callGeminiSpatialFallback(transcript, apiKey);
        if (res.actions && res.actions.length) {
          const summary = executeSpatialActions(res.actions) || res.reply || 'Done';
          const outMsg = res.reply || summary;
          showLivePill(`✨ ${outMsg}`, 'ok', 2400);
          toast(`✨ ${outMsg}`, 'ok');
          speakShort(outMsg);
        } else {
          showLivePill(`Heard "${transcript}" — no spatial action`, 'ai', 2200);
        }
      } catch (err) {
        showLivePill(`Gemini error — check API key`, 'rec', 2600);
        toast('Gemini fallback error: ' + (err?.message || 'Check key'), 'warn');
      } finally {
        processingAI = false;
        updateVoiceUI();
      }
      return;
    }

    // 3. Helpful hint if command wasn't recognized and no Gemini key is configured
    showLivePill(`Try: "bring rocket", "enlarge", "move left", "undo"`, 'rec', 2400);
    toast(`Didn't catch "${transcript}" — try "add red rocket" or "make it bigger"`, 'warn');
  }

  function startListening() {
    if (!isHost()) {
      toast('Voice AI is Host-only', 'warn');
      return;
    }
    if (!SpeechCtor) {
      // Fallback inline text command bar for browsers without Web Speech API (e.g., Firefox)
      if (fallbackBox) {
        fallbackBox.classList.remove('hidden');
        fallbackBox.querySelector('input')?.focus();
      }
      toast('Browser speech mic unavailable — type command in Voice AI box!', 'warn');
      window.selectDrawerTab?.('spatial');
      return;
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
          handsFree ? 'Listening for "Hey Sync…"' : 'Listening… speak a spatial command',
          'rec',
          0
        );
      };

      recognition.onresult = (ev) => {
        let interim = '';
        let finalTxt = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalTxt += r[0].transcript;
          else interim += r[0].transcript;
        }
        if (interim.trim()) {
          showLivePill(`"${interim.trim()}…"`, 'rec', 0);
        }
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
        const shouldContinue = listening && handsFree && isHost();
        if (shouldContinue) {
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (listening && handsFree && isHost()) {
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

    // 1. Live Floating Listening Transcript Pill (protected against WebXR select taps)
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

    // 2. Compact Host-Only Voice Mic Button in Top HUD (.hud-right, right beside Tools)
    const hudRight = document.querySelector('.hud-right');
    if (hudRight && !$('btn-voice-mic')) {
      btnTopMic = document.createElement('button');
      btnTopMic.id = 'btn-voice-mic';
      btnTopMic.type = 'button';
      btnTopMic.className = 'hud-pill host-only';
      btnTopMic.title = 'Host Voice Spatial AI (Tap & Speak)';
      btnTopMic.innerHTML = `
        <svg class="ic" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>
        <span class="lbl">Voice</span>
      `;
      btnTopMic.addEventListener('beforexrselect', (e) => e.preventDefault());
      btnTopMic.addEventListener('click', toggleListening);
      hudRight.insertBefore(btnTopMic, $('btn-tools-menu') || null);
    }

    // 3. Thumb-Zone Mic Button inside floating AR Touch Bar (for AR View & ARCore XR)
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

    // 4. Voice Spatial AI Studio Card inside Tab 5 (#pane-spatial) with Optional Free Gemini Key Slot
    const paneSpatial = $('pane-spatial');
    if (paneSpatial && !$('card-voice-ai')) {
      const card = document.createElement('div');
      card.id = 'card-voice-ai';
      card.className = 'card host-only';
      card.innerHTML = `
        <div class="card-t">
          <span>Host Voice Spatial AI</span>
          <span id="badge-voice-state" class="badge cyan">Instant Local Ready</span>
        </div>
        <div class="row">
          <button id="btn-voice-panel-listen" class="btn primary sm" style="flex:1;" type="button">Tap &amp; Speak Command</button>
          <button id="btn-voice-handsfree" class="btn sm" type="button">Hands-Free "Hey Sync": OFF</button>
          <button id="btn-voice-tts" class="btn sm" type="button">Voice Replies: OFF</button>
        </div>
        <div id="voice-text-fallback" class="row">
          <input id="inp-voice-cmd" class="inp" style="flex:1;min-width:150px;" placeholder='Test command: "bring gold rocket on the left", "enlarge", "undo"...' />
          <button id="btn-voice-run-txt" class="btn sm emerald" type="button">Run</button>
        </div>
        <div class="divider"></div>
        <div class="card-t">
          <span>Optional Free Gemini AI Brain (Complex Commands)</span>
          <span id="voice-gemini-badge" class="badge">Optional (Free)</span>
        </div>
        <div class="row">
          <input id="inp-gemini-key" class="inp mono" type="password" autocomplete="off" style="flex:1;min-width:150px;" placeholder="Paste free Gemini API key (stays on this phone only)..." />
          <button id="btn-gemini-save" class="btn sm indigo" type="button">Save Key</button>
          <button id="btn-gemini-clear" class="btn sm danger" type="button">Clear</button>
        </div>
        <div class="muted">
          <b>Instant Zero-Key Examples:</b> "Bring a gold rocket", "Add red sphere on the left", "Enlarge", "Move right 40", "Rotate 90", "Explode", "Open AR panel", "Undo".
          Leave Gemini key blank for 100% instant local control—or paste a free key from <b>aistudio.google.com</b> for conversational multi-step commands.
        </div>
      `;
      paneSpatial.insertBefore(card, paneSpatial.firstChild);

      btnPanelListen = $('btn-voice-panel-listen');
      badgeVoiceState = $('badge-voice-state');
      fallbackBox = $('voice-text-fallback');

      bind('btn-voice-panel-listen', 'click', toggleListening);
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
        if (!val) { toast('Paste a Gemini API key first (or leave empty for local mode)', 'warn'); return; }
        saveGeminiKey(val);
        toast('Gemini API key saved locally on this device!', 'ok');
      });
      bind('btn-gemini-clear', 'click', () => {
        if ($('inp-gemini-key')) $('inp-gemini-key').value = '';
        saveGeminiKey('');
        toast('Gemini API key cleared — using instant local Voice AI', 'info');
      });
    }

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
