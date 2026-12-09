import * as THREE from 'three';
import { $, clamp, uidGen, toast, STATE, isHost, hooks } from './state.js';
import { anchorGroup, dispose3D } from './scene3d.js';

const MAX_KEYFRAMES = 12;
const WORKER_W = 320;
const WORKER_H = 240;
const RELOC_INTERVAL_MS = 400; // ~2.5 Hz background matching

export const RoomMapper = (() => {
  const mapGroup = new THREE.Group();
  anchorGroup.add(mapGroup);

  const captureCv = document.createElement('canvas');
  captureCv.width = WORKER_W;
  captureCv.height = WORKER_H;
  const captureCtx = captureCv.getContext('2d', { willReadFrequently: true });

  let worker = null;
  let workerBusy = false;
  let reqCounter = 0;
  let pendingResolve = null;

  let keyframes = [];
  let updatedAt = 0;
  let lastQuality = 0;
  let showVisuals = true;

  // Viewer Visual Relocalization State
  let relocActive = false;
  let lastRelocRunTs = 0;
  let lastRelocHitTs = 0;
  let lastMatchCount = 0;
  let relocLocked = false;

  const _camPosW = new THREE.Vector3();
  const _camQuatW = new THREE.Quaternion();
  const _ancPosW = new THREE.Vector3();
  const _ancQuatW = new THREE.Quaternion();
  const _invAncQ = new THREE.Quaternion();
  const _relPos = new THREE.Vector3();
  const _relQuat = new THREE.Quaternion();
  const _rayDir = new THREE.Vector3();

  function ensureWorker() {
    if (worker) return worker;
    try {
      worker = new Worker(new URL('./room_map_worker.js', import.meta.url));
      worker.onmessage = (e) => {
        const msg = e.data;
        if (!msg) return;
        workerBusy = false;
        if (typeof msg.quality === 'number') {
          lastQuality = msg.quality;
          updateUI();
        }
        if (pendingResolve) {
          const fn = pendingResolve;
          pendingResolve = null;
          fn(msg);
        }
      };
      worker.onerror = () => {
        workerBusy = false;
        if (pendingResolve) {
          const fn = pendingResolve;
          pendingResolve = null;
          fn(null);
        }
      };
    } catch (_) {
      worker = null;
    }
    return worker;
  }

  function grabVideoRGBA(video) {
    if (!video || video.readyState < 2 || !video.videoWidth) return null;
    captureCtx.drawImage(video, 0, 0, WORKER_W, WORKER_H);
    const img = captureCtx.getImageData(0, 0, WORKER_W, WORKER_H);
    return img.data.buffer;
  }

  function runWorkerTask(payload, transfer) {
    return new Promise((resolve) => {
      const w = ensureWorker();
      if (!w || workerBusy) {
        resolve(null);
        return;
      }
      workerBusy = true;
      pendingResolve = resolve;
      w.postMessage({ ...payload, reqId: ++reqCounter }, transfer || []);
    });
  }

  function computeCameraRelativePose(activeCam) {
    activeCam.updateMatrixWorld(true);
    anchorGroup.updateMatrixWorld(true);
    activeCam.getWorldPosition(_camPosW);
    activeCam.getWorldQuaternion(_camQuatW);
    anchorGroup.getWorldPosition(_ancPosW);
    anchorGroup.getWorldQuaternion(_ancQuatW);
    _invAncQ.copy(_ancQuatW).invert();

    _relPos.copy(_camPosW).sub(_ancPosW).applyQuaternion(_invAncQ);
    _relQuat.copy(_invAncQ).multiply(_camQuatW).normalize();

    return {
      p: [+_relPos.x.toFixed(4), +_relPos.y.toFixed(4), +_relPos.z.toFixed(4)],
      q: [+_relQuat.x.toFixed(4), +_relQuat.y.toFixed(4), +_relQuat.z.toFixed(4), +_relQuat.w.toFixed(4)]
    };
  }

  function projectKeypointsToFloor(kps, pose, fovDeg = 60) {
    const camPos = new THREE.Vector3(...pose.p);
    const camQuat = new THREE.Quaternion(...pose.q);
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(clamp(fovDeg, 35, 90) * 0.5));
    const tanHalfH = tanHalfV * (WORKER_W / WORKER_H);
    const pts = [];

    for (let i = 0; i < kps.length; i += 4) {
      const kp = kps[i];
      const nx = (kp.u - 0.5) * 2;
      const ny = (0.5 - kp.v) * 2;
      _rayDir.set(nx * tanHalfH, ny * tanHalfV, -1).normalize().applyQuaternion(camQuat);
      if (_rayDir.y < -0.05 && camPos.y > 0.04) {
        const t = -camPos.y / _rayDir.y;
        if (t > 0.12 && t < 3.5) {
          const hx = camPos.x + _rayDir.x * t;
          const hz = camPos.z + _rayDir.z * t;
          pts.push([+hx.toFixed(3), 0.004, +hz.toFixed(3)]);
        }
      }
    }
    return pts.slice(0, 24);
  }

  function rebuildVisuals() {
    while (mapGroup.children.length) dispose3D(mapGroup.children.pop());
    if (!showVisuals || !keyframes.length) return;

    const noRay = () => {};
    const frustMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72 });
    const dotGeo = new THREE.SphereGeometry(0.0045, 6, 6);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.85 });

    for (const kf of keyframes) {
      const p = new THREE.Vector3(...kf.pose.p);
      const q = new THREE.Quaternion(...kf.pose.q);

      const s = 0.045;
      const w = s * 0.8, h = s * 0.6, d = -s;
      const verts = [
        0,0,0, -w,h,d,  0,0,0, w,h,d,  0,0,0, w,-h,d,  0,0,0, -w,-h,d,
        -w,h,d, w,h,d,  w,h,d, w,-h,d, w,-h,d, -w,-h,d, -w,-h,d, -w,h,d
      ];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      const lines = new THREE.LineSegments(g, frustMat);
      lines.position.copy(p);
      lines.quaternion.copy(q);
      lines.raycast = noRay;
      mapGroup.add(lines);

      for (const pt of (kf.pts || [])) {
        const m = new THREE.Mesh(dotGeo, dotMat);
        m.position.set(pt[0], pt[1], pt[2]);
        m.raycast = noRay;
        mapGroup.add(m);
      }
    }
  }

  async function captureKeyframe(video, activeCam) {
    if (!isHost()) return false;
    if (keyframes.length >= MAX_KEYFRAMES) {
      toast(`Room Map full (${MAX_KEYFRAMES}/${MAX_KEYFRAMES} keyframes)`, 'warn');
      return false;
    }

    const buf = grabVideoRGBA(video);
    if (!buf) {
      toast('Switch to AR View or enable camera to capture a Room Keyframe', 'warn');
      return false;
    }

    const res = await runWorkerTask({ type: 'extract', w: WORKER_W, h: WORKER_H, buffer: buf }, [buf]);
    if (!res || !res.kps || res.kps.length < 15) {
      toast('Low visual detail — point at a textured area of the room', 'warn');
      return false;
    }

    const pose = computeCameraRelativePose(activeCam);
    const pts = projectKeypointsToFloor(res.kps, pose, STATE.fovDeg);
    keyframes.push({
      id: uidGen('kf'),
      pose,
      kps: res.kps,
      pts
    });
    updatedAt = Date.now();
    rebuildVisuals();
    updateUI();
    hooks.syncRoomState();
    toast(`Captured Keyframe ${keyframes.length}/${MAX_KEYFRAMES} (${res.kps.length} features)`, 'ok');
    return true;
  }

  function computeBoardPoseFromMatch(hit) {
    if (!hit || !hit.pose) return null;
    const kfCamPos = new THREE.Vector3(...hit.pose.p);
    const kfCamQuat = new THREE.Quaternion(...hit.pose.q).normalize();

    // Invert keyframe's camera-in-board pose -> board-in-camera pose
    const invQ = kfCamQuat.clone().invert();
    const boardPos = kfCamPos.clone().negate().applyQuaternion(invQ);

    // Apply subtle median 2D parallax shift from matched keypoints
    const ms = hit.matches || [];
    if (ms.length >= 6) {
      const dus = ms.map((m) => m.live.u - m.ref.u).sort((a, b) => a - b);
      const dvs = ms.map((m) => m.live.v - m.ref.v).sort((a, b) => a - b);
      const medDu = dus[Math.floor(dus.length * 0.5)];
      const medDv = dvs[Math.floor(dvs.length * 0.5)];
      const depthM = clamp(boardPos.length(), 0.25, 2.5);
      boardPos.x += clamp(medDu * depthM * 0.85, -0.35, 0.35);
      boardPos.y -= clamp(medDv * depthM * 0.65, -0.35, 0.35);
    }

    return { position: boardPos, quaternion: invQ };
  }

  function setRelocalization(on) {
    if (on && !keyframes.length) {
      toast('Host needs to capture at least 1 Room Keyframe first', 'warn');
      return;
    }
    relocActive = Boolean(on);
    if (!relocActive) {
      relocLocked = false;
      lastMatchCount = 0;
    } else {
      toast('Pan camera slowly to match Host Room Map…', 'info');
    }
    updateUI();
  }

  function tickRelocalization(video, now, onPoseMatched) {
    if (!relocActive || !keyframes.length || workerBusy) return;
    if (now - lastRelocRunTs < RELOC_INTERVAL_MS) return;
    lastRelocRunTs = now;

    const buf = grabVideoRGBA(video);
    if (!buf) return;

    runWorkerTask({ type: 'match', w: WORKER_W, h: WORKER_H, buffer: buf, keyframes }, [buf]).then((res) => {
      if (!relocActive || !res) return;
      if (res.hit && res.hit.matchCount >= 10) {
        const pose = computeBoardPoseFromMatch(res.hit);
        if (pose) {
          const wasLocked = relocLocked;
          relocLocked = true;
          lastMatchCount = res.hit.matchCount;
          lastRelocHitTs = performance.now();
          if (typeof onPoseMatched === 'function') onPoseMatched(pose, res.hit.matchCount);
          if (!wasLocked) toast(`Room Matched! (${res.hit.matchCount} visual landmarks)`, 'ok');
          updateUI();
        }
      } else if (relocLocked && (performance.now() - lastRelocHitTs > 1800)) {
        relocLocked = false;
        lastMatchCount = 0;
        updateUI();
      }
    });
  }

  function clearMap(silent = false) {
    keyframes = [];
    relocActive = false;
    relocLocked = false;
    lastMatchCount = 0;
    updatedAt = Date.now();
    rebuildVisuals();
    updateUI();
    if (!silent) {
      hooks.syncRoomState();
      toast('Cleared Room Feature Map', 'info');
    }
  }

  function exportRoomMap() {
    return { updatedAt, keyframes };
  }

  function importRoomMap(data) {
    if (!data || !Array.isArray(data.keyframes)) return;
    if (data.updatedAt && data.updatedAt === updatedAt) return;
    keyframes = data.keyframes.slice(0, MAX_KEYFRAMES);
    updatedAt = data.updatedAt || Date.now();
    rebuildVisuals();
    updateUI();
  }

  function updateVisibility() {
    mapGroup.visible = Boolean(showVisuals && anchorGroup.visible && STATE.mode !== 'vr');
  }

  function updateUI() {
    if ($('rmap-kf-count')) $('rmap-kf-count').textContent = `${keyframes.length} / ${MAX_KEYFRAMES}`;
    const totalPts = keyframes.reduce((acc, k) => acc + (k.kps?.length || 0), 0);
    if ($('rmap-feat-count')) $('rmap-feat-count').textContent = `${totalPts} pts`;
    if ($('rmap-qual-badge')) {
      if (relocLocked) {
        $('rmap-qual-badge').textContent = `Matched (${lastMatchCount})`;
        $('rmap-qual-badge').className = 'badge ok';
      } else if (relocActive) {
        $('rmap-qual-badge').textContent = 'Scanning Room…';
        $('rmap-qual-badge').className = 'badge cyan';
      } else {
        $('rmap-qual-badge').textContent = `Detail: ${lastQuality}%`;
        $('rmap-qual-badge').className = lastQuality >= 60 ? 'badge ok' : (lastQuality >= 30 ? 'badge warn' : 'badge');
      }
    }
    const bVis = $('btn-rmap-vis');
    if (bVis) {
      bVis.textContent = showVisuals ? 'Map Visuals: ON' : 'Map Visuals: OFF';
      bVis.classList.toggle('active', showVisuals);
    }
    const bMatch = $('btn-rmap-match');
    if (bMatch) {
      bMatch.textContent = relocActive ? (relocLocked ? 'Room Matched ✓' : 'Stop Matching') : 'Scan to Match Room';
      bMatch.classList.toggle('active', relocActive);
      bMatch.classList.toggle('emerald', relocLocked);
      bMatch.disabled = !keyframes.length;
      bMatch.style.opacity = keyframes.length ? '1' : '0.45';
    }
  }

  function mountUI(getVideoFn, getCamFn) {
    const pane = $('pane-scan');
    if (!pane || $('card-room-mapper')) return;

    const card = document.createElement('div');
    card.id = 'card-room-mapper';
    card.className = 'card';
    card.innerHTML = `
      <div class="card-t">
        <span>Room Keyframe Scanner</span>
        <span id="rmap-qual-badge" class="badge">Detail: 0%</span>
      </div>
      <div class="row" style="justify-content:space-between;font-size:11px;color:var(--muted);">
        <span>Keyframes: <b id="rmap-kf-count" class="mono" style="color:#fff;">0 / ${MAX_KEYFRAMES}</b></span>
        <span>Features: <b id="rmap-feat-count" class="mono" style="color:#38bdf8;">0 pts</b></span>
      </div>
      <div class="row host-only">
        <button id="btn-rmap-capture" class="btn sm primary" style="flex:1;" type="button">+ Capture Keyframe</button>
        <button id="btn-rmap-vis" class="btn sm active" type="button">Map Visuals: ON</button>
        <button id="btn-rmap-clear" class="btn sm danger" type="button">Clear</button>
      </div>
      <div class="row">
        <button id="btn-rmap-match" class="btn sm indigo" style="flex:1;" type="button">Scan to Match Room</button>
      </div>
      <div class="muted" style="font-size:10.5px;">
        <b>Host:</b> Lock ChArUco board in AR View &amp; capture keyframes. <b>Viewers:</b> Tap <b>Scan to Match Room</b> to align without seeing the board.
      </div>
    `;
    pane.insertBefore(card, pane.firstChild);

    $('btn-rmap-capture')?.addEventListener('click', () => {
      captureKeyframe(getVideoFn(), getCamFn());
    });
    $('btn-rmap-vis')?.addEventListener('click', () => {
      showVisuals = !showVisuals;
      rebuildVisuals();
      updateVisibility();
      updateUI();
    });
    $('btn-rmap-clear')?.addEventListener('click', () => clearMap(false));
    $('btn-rmap-match')?.addEventListener('click', () => setRelocalization(!relocActive));
    updateUI();
  }

  return {
    mountUI,
    captureKeyframe,
    setRelocalization,
    tickRelocalization,
    clearMap,
    exportRoomMap,
    importRoomMap,
    updateVisibility,
    isRelocLocked: () => relocLocked,
    getKeyframeCount: () => keyframes.length
  };
})();
