import * as THREE from 'three';
import { $, clamp, toast, MAX_ARUCO_IDS, STATE, hooks } from './state.js';

const rotate4x4CW = (code) => {
  let out = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out |= (((code >> (15 - (r * 4 + c))) & 1) << (15 - (c * 4 + (3 - r))));
    }
  }
  return out;
};

const popcount16 = (x) => {
  x -= (x >> 1) & 0x5555;
  x = (x & 0x3333) + ((x >> 2) & 0x3333);
  return (((x + (x >> 4)) & 0x0F0F) * 0x0101) >> 8;
};

function buildDict250() {
  const codes = [], rots = [], cands = [];
  let seed = 0x5A3C19D7;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let c = 1; c < 65535; c++) {
    const b = popcount16(c);
    if (b < 4 || b > 12) continue;
    const r1 = rotate4x4CW(c), r2 = rotate4x4CW(r1), r3 = rotate4x4CW(r2);
    if (c === r1 || c === r2 || c === r3 || r1 === r2) continue;
    if (popcount16(c ^ r1) < 3 || popcount16(c ^ r2) < 3 || popcount16(c ^ r3) < 3) continue;
    cands.push([c, r1, r2, r3]);
  }
  for (let i = cands.length - 1; i > 0; i--) {
    const j = rand() % (i + 1);
    [cands[i], cands[j]] = [cands[j], cands[i]];
  }
  for (const minD of [4, 3, 2]) {
    for (let i = 0; i < cands.length && codes.length < MAX_ARUCO_IDS; i++) {
      const c0 = cands[i][0];
      let ok = true;
      for (let k = 0; k < rots.length; k++) {
        const ex = rots[k];
        if (popcount16(c0 ^ ex[0]) < minD || popcount16(c0 ^ ex[1]) < minD ||
            popcount16(c0 ^ ex[2]) < minD || popcount16(c0 ^ ex[3]) < minD) { ok = false; break; }
      }
      if (ok) { codes.push(c0); rots.push(cands[i]); }
    }
    if (codes.length >= MAX_ARUCO_IDS) break;
  }
  return { codes, rots };
}

const { codes: DICT_CODES, rots: DICT_ROTATIONS } = buildDict250();
const MARKER_CORNERS_M = new Map();
export const masterBoardCanvas = document.createElement('canvas');

function computeBoardLayout(sheetW_mm, sheetH_mm, squareMM = 40.0, markerMM = 30.0) {
  const sw = clamp(Number(sheetW_mm) || 297.0, 80, 1400);
  const sh = clamp(Number(sheetH_mm) || 210.0, 80, 1200);
  const cols = Math.max(2, Math.floor(sw / squareMM));
  const rows = Math.max(2, Math.floor(sh / squareMM));
  let markerCount = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if ((r + c) % 2 === 1) markerCount++;
  return {
    sheetW_mm: sw, sheetH_mm: sh, squareMM, markerMM, cols, rows,
    marginXMM: Math.max(0, (sw - cols * squareMM) * 0.5),
    marginYMM: Math.max(0, (sh - rows * squareMM) * 0.5),
    markerCount, widthM: sw * 0.001, heightM: sh * 0.001
  };
}

export function generateCharucoSVG(cfg = STATE.boardConfig, includeRuler = true) {
  const W = cfg.sheetW_mm, H = cfg.sheetH_mm, sq = cfg.squareMM, mk = cfg.markerMM;
  const ins = (sq - mk) * 0.5;
  const extraH = includeRuler ? 11 : 0;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H + extraH}mm" viewBox="0 0 ${W} ${H + extraH}" shape-rendering="crispEdges">`,
    `<rect x="0" y="0" width="${W}" height="${H + extraH}" fill="#ffffff"/>`,
    `<rect x="0.15" y="0.15" width="${W - 0.3}" height="${H - 0.3}" fill="none" stroke="#94a3b8" stroke-width="0.3"/>`
  ];
  let id = 0;
  for (let r = 0; r < cfg.rows; r++) {
    for (let c = 0; c < cfg.cols; c++) {
      const sx = +(cfg.marginXMM + c * sq).toFixed(3);
      const sy = +(cfg.marginYMM + r * sq).toFixed(3);
      if ((r + c) % 2 === 0) {
        out.push(`<rect x="${sx}" y="${sy}" width="${sq}" height="${sq}" fill="#000000"/>`);
      } else if (id < DICT_CODES.length) {
        const mx = +(sx + ins).toFixed(3), my = +(sy + ins).toFixed(3), cell = mk / 6;
        out.push(`<rect x="${mx}" y="${my}" width="${mk}" height="${mk}" fill="#000000"/>`);
        const code = DICT_CODES[id++];
        for (let br = 0; br < 4; br++) for (let bc = 0; bc < 4; bc++) {
          if ((code >> (15 - (br * 4 + bc))) & 1) {
            out.push(`<rect x="${+(mx + (bc + 1) * cell).toFixed(3)}" y="${+(my + (br + 1) * cell).toFixed(3)}" width="${+cell.toFixed(3)}" height="${+cell.toFixed(3)}" fill="#ffffff"/>`);
          }
        }
      }
    }
  }
  if (includeRuler) {
    const ry = H + 2.5, rx = Math.max(4, W - 54);
    out.push(`<text x="4" y="${H + 6.8}" font-family="monospace" font-size="3.0" fill="#334155">SpatialSync | ${W.toFixed(1)}x${H.toFixed(1)}mm | ${cfg.cols}x${cfg.rows} (40mm sq)</text>`);
    for (let i = 0; i < 5; i++) {
      out.push(`<rect x="${rx + i * 10}" y="${ry}" width="10" height="3.2" fill="${i % 2 === 0 ? '#000' : '#fff'}" stroke="#000" stroke-width="0.28"/>`);
    }
    out.push(`<text x="${rx - 22}" y="${ry + 2.5}" font-family="monospace" font-size="2.7" fill="#334155">50mm check:</text>`);
  }
  out.push('</svg>');
  return out.join('\n');
}

function renderMasterBoardCanvas(cfg) {
  const maxDim = Math.max(cfg.sheetW_mm, cfg.sheetH_mm);
  const pxPerMM = Math.min(8, 2400 / maxDim);
  const W = Math.max(400, Math.round(cfg.sheetW_mm * pxPerMM));
  const H = Math.max(300, Math.round(cfg.sheetH_mm * pxPerMM));
  masterBoardCanvas.width = W; masterBoardCanvas.height = H;
  const ctx = masterBoardCanvas.getContext('2d');
  const pxX = W / cfg.sheetW_mm, pxY = H / cfg.sheetH_mm;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  let id = 0;
  const ins = (cfg.squareMM - cfg.markerMM) * 0.5;
  for (let r = 0; r < cfg.rows; r++) {
    for (let c = 0; c < cfg.cols; c++) {
      const sx = (cfg.marginXMM + c * cfg.squareMM) * pxX;
      const sy = (cfg.marginYMM + r * cfg.squareMM) * pxY;
      const sw = cfg.squareMM * pxX, sh = cfg.squareMM * pxY;
      if ((r + c) % 2 === 0) {
        ctx.fillStyle = '#000000'; ctx.fillRect(Math.round(sx), Math.round(sy), Math.ceil(sw), Math.ceil(sh));
      } else if (id < DICT_CODES.length) {
        const mx = (cfg.marginXMM + c * cfg.squareMM + ins) * pxX;
        const my = (cfg.marginYMM + r * cfg.squareMM + ins) * pxY;
        const mw = cfg.markerMM * pxX, mh = cfg.markerMM * pxY, cw = mw / 6, ch = mh / 6;
        ctx.fillStyle = '#000000'; ctx.fillRect(Math.round(mx), Math.round(my), Math.ceil(mw), Math.ceil(mh));
        const code = DICT_CODES[id++];
        ctx.fillStyle = '#ffffff';
        for (let br = 0; br < 4; br++) for (let bc = 0; bc < 4; bc++) {
          if ((code >> (15 - (br * 4 + bc))) & 1) {
            ctx.fillRect(Math.round(mx + (bc + 1) * cw), Math.round(my + (br + 1) * ch), Math.ceil(cw), Math.ceil(ch));
          }
        }
      }
    }
  }
  const prev = $('board-preview-canvas');
  if (prev) {
    const sc = 640 / Math.max(W, H);
    prev.width = Math.round(W * sc); prev.height = Math.round(H * sc);
    prev.getContext('2d').drawImage(masterBoardCanvas, 0, 0, prev.width, prev.height);
  }
}

export function refreshFullscreenSVG() {
  const host = $('fullscreen-svg-host');
  if (host) host.innerHTML = generateCharucoSVG(STATE.boardConfig, false);
  const b = $('fs-board-badge');
  if (b) b.textContent = `${(STATE.boardConfig.sheetW_mm / 10).toFixed(1)}×${(STATE.boardConfig.sheetH_mm / 10).toFixed(1)} cm • ${STATE.boardConfig.cols}×${STATE.boardConfig.rows} (${STATE.boardConfig.markerCount} markers)`;
}

export function printExactBoard() {
  const sheet = $('print-sheet');
  if (sheet) sheet.innerHTML = generateCharucoSVG(STATE.boardConfig, true);
  toast('Print Tip: Landscape & 100% Actual Size', 'ok');
  setTimeout(() => window.print(), 180);
}

/* =========================================================================
   PURE-JS 6-DOF CHARUCO TRACKER (WEB WORKER OFFLOAD + SYNC FALLBACK)
   ========================================================================= */
function solveLin(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col, maxA = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) { const v = Math.abs(M[r][col]); if (v > maxA) { maxA = v; piv = r; } }
    if (maxA < 1e-11) return null;
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((r) => r[n]);
}

function hom4(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLin(A, b);
  return h ? [...h, 1] : null;
}

function norm2D(pts) {
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  let md = 0;
  for (const [x, y] of pts) md += Math.hypot(x - mx, y - my);
  md /= pts.length;
  const s = md > 1e-7 ? Math.SQRT2 / md : 1;
  return { norm: pts.map(([x, y]) => [(x - mx) * s, (y - my) * s]), s, mx, my };
}

function mat3Mul(A, B) {
  const C = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    C[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
  }
  return C;
}

function homDLT(srcPts, dstPts) {
  if (srcPts.length === 4) return hom4(srcPts, dstPts);
  const ns = norm2D(srcPts), nd = norm2D(dstPts);
  const ATA = Array.from({ length: 8 }, () => new Float64Array(8)), ATb = new Float64Array(8);
  const acc = (row, rhs) => {
    for (let i = 0; i < 8; i++) { ATb[i] += row[i] * rhs; for (let j = i; j < 8; j++) ATA[i][j] += row[i] * row[j]; }
  };
  for (let k = 0; k < srcPts.length; k++) {
    const [x, y] = ns.norm[k], [u, v] = nd.norm[k];
    acc([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    acc([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }
  for (let i = 0; i < 8; i++) for (let j = 0; j < i; j++) ATA[i][j] = ATA[j][i];
  const h = solveLin(ATA.map((r) => Array.from(r)), Array.from(ATb));
  if (!h) return null;
  const Ts = [ns.s, 0, -ns.s * ns.mx, 0, ns.s, -ns.s * ns.my, 0, 0, 1];
  const TdInv = [1 / nd.s, 0, nd.mx, 0, 1 / nd.s, nd.my, 0, 0, 1];
  return mat3Mul(TdInv, mat3Mul([...h, 1], Ts));
}

function markerReprojErr(Hom, m) {
  const bc = MARKER_CORNERS_M.get(m.id);
  if (!bc) return Infinity;
  let maxErr = 0;
  for (let k = 0; k < 4; k++) {
    const [X, Y] = bc[k];
    const d = Hom[6] * X + Hom[7] * Y + Hom[8];
    if (Math.abs(d) < 1e-8) return Infinity;
    const px = (Hom[0] * X + Hom[1] * Y + Hom[2]) / d;
    const py = (Hom[3] * X + Hom[4] * Y + Hom[5]) / d;
    const err = Math.hypot(px - m.corners[k][0], py - m.corners[k][1]);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

function intersectLines2D(p1, p2, p3, p4) {
  const x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
  const x3 = p3[0], y3 = p3[1], x4 = p4[0], y4 = p4[1];
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < 1e-6) return null;
  const a = x1 * y2 - y1 * x2;
  const b = x3 * y4 - y3 * x4;
  return [
    (a * (x3 - x4) - (x1 - x2) * b) / denom,
    (a * (y3 - y4) - (y1 - y2) * b) / denom
  ];
}

class CharucoTracker {
  constructor() {
    this.cv = document.createElement('canvas');
    this.ctx = this.cv.getContext('2d', { willReadFrequently: true });
    this.w = 0; this.h = 0; this.roi = null; this.roiFrames = 0;
    this._prof = new Float32Array(11);
    this._grad = new Float32Array(9);
    this._cells = new Float32Array(36);

    // Adaptive tracking resolution state
    this.maxW = 960;
    this.maxH = 640;
    this.slowFrames = 0;
    this.fastFrames = 0;

    // Background Web Worker bridge state
    this.worker = null;
    this.workerDisabled = false;
    this.workerInFlight = false;
    this.frameSeq = 0;
    this.latestResult = null;
    this.hasNewResult = false;
    this._posePos = new THREE.Vector3();
    this._poseQuat = new THREE.Quaternion();
  }

  ensureWorker() {
    if (this.worker || this.workerDisabled || typeof Worker === 'undefined') return Boolean(this.worker);
    try {
      const w = new Worker(new URL('./charuco_worker.js', import.meta.url), { type: 'module' });
      w.onmessage = (e) => {
        const msg = e.data;
        if (!msg || msg.type !== 'result') return;
        this.workerInFlight = false;
        this._tuneResolution(msg.ms || 0);

        let pose = null;
        if (msg.pose) {
          this._posePos.set(msg.pose.px, msg.pose.py, msg.pose.pz);
          this._poseQuat.set(msg.pose.qx, msg.pose.qy, msg.pose.qz, msg.pose.qw);
          pose = { position: this._posePos, quaternion: this._poseQuat };
        }
        this.latestResult = {
          detected: msg.detected || [],
          pose,
          w: msg.w || 0,
          h: msg.h || 0,
          usedRoi: Boolean(msg.usedRoi),
          roi: msg.roi || null
        };
        this.hasNewResult = true;
      };
      w.onerror = () => {
        this.workerDisabled = true;
        this.workerInFlight = false;
        try { w.terminate(); } catch (_) {}
        this.worker = null;
      };
      this.worker = w;
      this.syncWorkerConfig(STATE.boardConfig);
      return true;
    } catch (_) {
      this.workerDisabled = true;
      return false;
    }
  }

  syncWorkerConfig(cfg) {
    if (this.worker && cfg) {
      this.worker.postMessage({ type: 'config', boardConfig: cfg });
    }
  }

  _tuneResolution(dtMs) {
    if (dtMs > 24 || STATE.liveFps < 26) {
      this.slowFrames++;
      this.fastFrames = 0;
      if (this.slowFrames >= 8 && this.maxW > 640) {
        this.maxW = 640;
        this.maxH = 480;
        this.slowFrames = 0;
      }
    } else if (dtMs < 14 && STATE.liveFps >= 40) {
      this.fastFrames++;
      this.slowFrames = 0;
      if (this.fastFrames >= 30 && this.maxW < 960) {
        this.maxW = 960;
        this.maxH = 640;
        this.fastFrames = 0;
      }
    } else {
      this.slowFrames = Math.max(0, this.slowFrames - 1);
    }
  }

  dispatchFrame(video, fovDeg) {
    if (!video || video.readyState < 2 || !video.videoWidth) return;
    if (this.ensureWorker()) {
      if (this.workerInFlight) return;
      const sc = Math.min(1, this.maxW / video.videoWidth, this.maxH / video.videoHeight);
      const W = Math.max(240, Math.round(video.videoWidth * sc));
      const H = Math.max(180, Math.round(video.videoHeight * sc));
      if (this.cv.width !== W || this.cv.height !== H) {
        this.cv.width = W;
        this.cv.height = H;
      }
      this.ctx.drawImage(video, 0, 0, W, H);
      const imgData = this.ctx.getImageData(0, 0, W, H);
      this.workerInFlight = true;
      this.frameSeq++;
      this.worker.postMessage(
        { type: 'frame', id: this.frameSeq, w: W, h: H, fovDeg, buffer: imgData.data.buffer },
        [imgData.data.buffer]
      );
      return;
    }

    // Automatic main-thread fallback if Web Worker is unavailable
    this.latestResult = this.processFrame(video, fovDeg);
    this.hasNewResult = true;
  }

  consumeResult() {
    if (!this.hasNewResult) return null;
    this.hasNewResult = false;
    return this.latestResult;
  }

  resetROI() {
    this.roi = null;
    this.roiFrames = 0;
    if (this.worker) this.worker.postMessage({ type: 'reset_roi' });
  }

  ensure(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h; this.cv.width = w; this.cv.height = h;
    this.gray = new Uint8Array(w * h);
    this.integ = new Int32Array((w + 1) * (h + 1));
    this.bin = new Uint8Array(w * h);
    this.vis = new Uint8Array(w * h);
    this.stk = new Int32Array(w * h);
    this.roi = null;
    this.roiFrames = 0;
  }
  sampleGrayBilinear(x, y, W, H) {
    if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) return -1;
    const x0 = x | 0, y0 = y | 0;
    const fx = x - x0, fy = y - y0;
    const row0 = y0 * W + x0, row1 = row0 + W;
    const g = this.gray;
    const top = g[row0] + (g[row0 + 1] - g[row0]) * fx;
    const bot = g[row1] + (g[row1 + 1] - g[row1]) * fx;
    return top + (bot - top) * fy;
  }
  refineQuadSubpixel(quad, W, H) {
    const prof = this._prof;
    const grad = this._grad;
    const lines = new Array(4);
    const step = 0.5;

    for (let e = 0; e < 4; e++) {
      const A = quad[e];
      const B = quad[(e + 1) % 4];
      const dx = B[0] - A[0], dy = B[1] - A[1];
      const L = Math.hypot(dx, dy);
      if (L < 11) {
        lines[e] = [A, B];
        continue;
      }
      const nx = -dy / L, ny = dx / L;
      const us = [], ss = [];

      for (let k = 0; k < 7; k++) {
        const u = 0.18 + (k / 6) * 0.64;
        const bx = A[0] + dx * u;
        const by = A[1] + dy * u;

        let valid = true;
        for (let j = 0; j < 11; j++) {
          const s = (j - 5) * step;
          const v = this.sampleGrayBilinear(bx + nx * s, by + ny * s, W, H);
          if (v < 0) { valid = false; break; }
          prof[j] = v;
        }
        if (!valid) continue;

        let bestIdx = -1, bestG = 0;
        for (let j = 0; j < 9; j++) {
          const gVal = Math.abs(prof[j + 2] - prof[j]);
          grad[j] = gVal;
          if (gVal > bestG) { bestG = gVal; bestIdx = j; }
        }
        if (bestIdx < 0 || bestG < 22) continue;

        let subShift = 0;
        if (bestIdx > 0 && bestIdx < 8) {
          const gL = grad[bestIdx - 1], gC = grad[bestIdx], gR = grad[bestIdx + 1];
          const den = gL - 2 * gC + gR;
          if (Math.abs(den) > 1e-4) {
            subShift = clamp(0.5 * (gL - gR) / den, -0.5, 0.5);
          }
        }
        const sPeak = ((bestIdx + 1 - 5) + subShift) * step;
        if (Math.abs(sPeak) <= 2.15) {
          us.push(u - 0.5);
          ss.push(sPeak);
        }
      }

      if (ss.length < 3) {
        lines[e] = [A, B];
        continue;
      }

      const sortedS = [...ss].sort((a, b) => a - b);
      const medS = sortedS[sortedS.length >> 1];
      let sumU = 0, sumS = 0, sumUU = 0, sumUS = 0, nIn = 0;
      for (let i = 0; i < ss.length; i++) {
        if (Math.abs(ss[i] - medS) <= 0.85) {
          sumU += us[i];
          sumS += ss[i];
          sumUU += us[i] * us[i];
          sumUS += us[i] * ss[i];
          nIn++;
        }
      }
      if (nIn < 2) {
        lines[e] = [A, B];
        continue;
      }
      const meanU = sumU / nIn;
      const meanS = sumS / nIn;
      const varU = sumUU - nIn * meanU * meanU;
      const slope = varU > 1e-5 ? (sumUS - nIn * meanU * meanS) / varU : 0;
      const s0 = meanS - slope * meanU;
      const sA = s0 - 0.5 * slope;
      const sB = s0 + 0.5 * slope;

      lines[e] = [
        [A[0] + nx * sA, A[1] + ny * sA],
        [B[0] + nx * sB, B[1] + ny * sB]
      ];
    }

    const out = new Array(4);
    for (let i = 0; i < 4; i++) {
      const prevL = lines[(i + 3) % 4];
      const currL = lines[i];
      const pt = intersectLines2D(prevL[0], prevL[1], currL[0], currL[1]);
      if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1]) &&
          Math.hypot(pt[0] - quad[i][0], pt[1] - quad[i][1]) <= 2.4 &&
          pt[0] >= 0 && pt[0] < W && pt[1] >= 0 && pt[1] < H) {
        out[i] = pt;
      } else {
        out[i] = quad[i];
      }
    }
    return out;
  }
  scanRGBA(rgba, rx, ry, rw, rh, fullW, fullH, flipY = false) {
    const { gray, integ, bin } = this, st = rw + 1;
    integ.fill(0, 0, st);
    for (let y = 0; y < rh; y++) {
      const srcY = flipY ? (rh - 1 - y) : y;
      let rs = 0, ro = y * rw, srcRow = srcY * rw, ir = (y + 1) * st, pr = y * st;
      integ[ir] = 0;
      for (let x = 0; x < rw; x++) {
        const p = (srcRow + x) * 4;
        const g = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
        gray[ro + x] = g; rs += g;
        integ[ir + x + 1] = integ[pr + x + 1] + rs;
      }
    }
    const hw = Math.max(7, Math.min(12, Math.round(Math.min(fullW, fullH) * 0.016))), C = 7;
    for (let y = 0; y < rh; y++) {
      const y1 = Math.max(0, y - hw), y2 = Math.min(rh - 1, y + hw), r1 = y1 * st, r2 = (y2 + 1) * st, ro = y * rw;
      for (let x = 0; x < rw; x++) {
        const x1 = Math.max(0, x - hw), x2 = Math.min(rw - 1, x + hw);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum = integ[r2 + x2 + 1] - integ[r1 + x2 + 1] - integ[r2 + x1] + integ[r1 + x1];
        bin[ro + x] = (gray[ro + x] * area < sum - C * area) ? 1 : 0;
      }
    }
    const quads = this.findQuads(rw, rh, fullW, fullH);
    const detected = [], seen = new Set();
    for (const q of quads) {
      const m = this.decodeQuad(q, rw, rh);
      if (m && m.id < STATE.boardConfig.markerCount && !seen.has(m.id)) {
        seen.add(m.id);
        detected.push({ id: m.id, corners: m.corners.map(([cx, cy]) => [cx + rx, cy + ry]) });
      }
    }
    return detected;
  }
  scanRegion(rx, ry, rw, rh, fullW, fullH) {
    const rgba = this.ctx.getImageData(rx, ry, rw, rh).data;
    return this.scanRGBA(rgba, rx, ry, rw, rh, fullW, fullH, false);
  }
  processRGBA(rgba, W, H, fovDeg, { flipY = false, fxOverride = 0, fyOverride = 0 } = {}) {
    if (!rgba || !W || !H) return { detected: [], pose: null, w: 0, h: 0, usedRoi: false, roi: null };
    this.ensure(W, H);
    const detected = this.scanRGBA(rgba, 0, 0, W, H, W, H, flipY);
    const pose = detected.length ? this.estimatePose(detected, W, H, fovDeg, fxOverride, fyOverride) : null;
    return { detected, pose, w: W, h: H, usedRoi: false, roi: null };
  }
  processFrame(video, fovDeg) {
    if (!video || video.readyState < 2 || !video.videoWidth) return { detected: [], pose: null, w: 0, h: 0, usedRoi: false, roi: null };
    const t0 = performance.now();
    const sc = Math.min(1, this.maxW / video.videoWidth, this.maxH / video.videoHeight);
    const W = Math.max(240, Math.round(video.videoWidth * sc));
    const H = Math.max(180, Math.round(video.videoHeight * sc));
    this.ensure(W, H);
    this.ctx.drawImage(video, 0, 0, W, H);

    let detected = [], usedRoi = false;
    const doFullRefresh = !this.roi || this.roiFrames >= 15;
    if (!doFullRefresh) {
      const r = this.roi;
      detected = this.scanRegion(r.x, r.y, r.w, r.h, W, H);
      if (detected.length >= 2) {
        usedRoi = true;
        this.roiFrames++;
      } else {
        this.roi = null;
        this.roiFrames = 0;
        detected = this.scanRegion(0, 0, W, H, W, H);
      }
    } else {
      this.roiFrames = 0;
      detected = this.scanRegion(0, 0, W, H, W, H);
    }

    if (detected.length >= 2) {
      let minX = W, minY = H, maxX = 0, maxY = 0;
      for (const m of detected) for (const [cx, cy] of m.corners) {
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      }
      const padX = Math.round(Math.max(56, maxX - minX) * 0.30);
      const padY = Math.round(Math.max(56, maxY - minY) * 0.30);
      const rx = Math.max(0, Math.floor(minX - padX)), ry = Math.max(0, Math.floor(minY - padY));
      const rw = Math.min(W - rx, Math.ceil((maxX + padX) - rx)), rh = Math.min(H - ry, Math.ceil((maxY + padY) - ry));
      this.roi = (rw * rh < W * H * 0.78 && rw >= 72 && rh >= 72) ? { x: rx, y: ry, w: rw, h: rh } : null;
    } else {
      this.roi = null;
      this.roiFrames = 0;
    }
    const pose = detected.length ? this.estimatePose(detected, W, H, fovDeg) : null;
    this._tuneResolution(performance.now() - t0);

    return { detected, pose, w: W, h: H, usedRoi, roi: this.roi };
  }
  findQuads(W, H, fullW, fullH) {
    const { bin, vis, stk } = this;
    vis.fill(0, 0, W * H);
    const quads = [], fullArea = fullW * fullH;
    const minPx = Math.max(70, Math.floor(fullArea * 0.00025)), maxPx = Math.floor(fullArea * 0.24);
    for (let y = 2; y < H - 2; y += 2) {
      for (let x = 2; x < W - 2; x += 2) {
        const idx = y * W + x;
        if (bin[idx] !== 1 || vis[idx]) continue;
        let sp = 0, cnt = 0, minX = x, maxX = x, minY = y, maxY = y;
        const bnd = [];
        stk[sp++] = idx; vis[idx] = 1;
        while (sp > 0) {
          const cur = stk[--sp], cx = cur % W, cy = (cur / W) | 0;
          cnt++;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          let edge = false;
          const chk = (n) => { if (bin[n] === 1) { if (!vis[n]) { vis[n] = 1; stk[sp++] = n; } } else edge = true; };
          if (cx > 0) chk(cur - 1); if (cx < W - 1) chk(cur + 1);
          if (cy > 0) chk(cur - W); if (cy < H - 1) chk(cur + W);
          if (edge && cnt < maxPx) bnd.push(cx, cy);
        }
        if (cnt < minPx || cnt > maxPx || maxX - minX < 12 || maxY - minY < 12) continue;
        if (minX <= 1 || minY <= 1 || maxX >= W - 2 || maxY >= H - 2) continue;
        const q = this.fitQuad(bnd);
        if (q) quads.push(q);
      }
    }
    return quads;
  }
  fitQuad(b) {
    const n = b.length >> 1;
    if (n < 16) return null;
    let cx = 0, cy = 0;
    for (let i = 0; i < b.length; i += 2) { cx += b[i]; cy += b[i + 1]; }
    cx /= n; cy /= n;
    let p0x = 0, p0y = 0, md = -1;
    for (let i = 0; i < b.length; i += 2) { const d = (b[i] - cx) ** 2 + (b[i + 1] - cy) ** 2; if (d > md) { md = d; p0x = b[i]; p0y = b[i + 1]; } }
    let p2x = 0, p2y = 0; md = -1;
    for (let i = 0; i < b.length; i += 2) { const d = (b[i] - p0x) ** 2 + (b[i + 1] - p0y) ** 2; if (d > md) { md = d; p2x = b[i]; p2y = b[i + 1]; } }
    const vx = p2x - p0x, vy = p2y - p0y;
    let mp = -1, mn = -1, p1x = 0, p1y = 0, p3x = 0, p3y = 0;
    for (let i = 0; i < b.length; i += 2) {
      const cr = vx * (b[i + 1] - p0y) - vy * (b[i] - p0x);
      if (cr > mp) { mp = cr; p1x = b[i]; p1y = b[i + 1]; }
      if (-cr > mn) { mn = -cr; p3x = b[i]; p3y = b[i + 1]; }
    }
    if (mp <= 0 || mn <= 0) return null;
    const pts = [[p0x, p0y], [p1x, p1y], [p2x, p2y], [p3x, p3y]];
    const sides = [0, 1, 2, 3].map((i) => Math.hypot(pts[(i + 1) % 4][0] - pts[i][0], pts[(i + 1) % 4][1] - pts[i][1]));
    if (Math.min(...sides) < 12 || Math.max(...sides) / Math.min(...sides) > 3.2) return null;
    let a2 = 0;
    for (let i = 0; i < 4; i++) a2 += pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1];
    if (Math.abs(a2) < 260) return null;
    if (a2 < 0) [pts[1], pts[3]] = [pts[3], pts[1]];
    return pts;
  }
  decodeQuad(quad, W, H) {
    const Hm = hom4([[0, 0], [6, 0], [6, 6], [0, 6]], quad);
    if (!Hm) return null;
    const { gray, _cells: cells } = this;
    let minV = 255, maxV = 0;
    for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) {
      const u = c + 0.5, v = r + 0.5, d = Hm[6] * u + Hm[7] * v + Hm[8];
      if (Math.abs(d) < 1e-6) return null;
      const ix = Math.round((Hm[0] * u + Hm[1] * v + Hm[2]) / d);
      const iy = Math.round((Hm[3] * u + Hm[4] * v + Hm[5]) / d);
      if (ix < 1 || ix >= W - 1 || iy < 1 || iy >= H - 1) return null;
      const i = iy * W + ix;
      const mean = (gray[i - W - 1] + gray[i - W] + gray[i - W + 1] + gray[i - 1] + gray[i] + gray[i + 1] + gray[i + W - 1] + gray[i + W] + gray[i + W + 1]) / 9;
      cells[r * 6 + c] = mean;
      if (mean < minV) minV = mean; if (mean > maxV) maxV = mean;
    }
    if (maxV - minV < 34) return null;
    const th = (minV + maxV) * 0.5;
    let bErr = 0;
    for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) {
      if ((r === 0 || r === 5 || c === 0 || c === 5) && cells[r * 6 + c] > th) bErr++;
    }
    if (bErr > 1) return null;
    let code = 0;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) code = (code << 1) | (cells[(r + 1) * 6 + (c + 1)] > th ? 1 : 0);
    let bestId = -1, bestRot = 0, bestD = 2;
    const lim = Math.min(DICT_ROTATIONS.length, STATE.boardConfig.markerCount);
    for (let id = 0; id < lim; id++) {
      const rots = DICT_ROTATIONS[id];
      for (let rot = 0; rot < 4; rot++) {
        const dist = popcount16(code ^ rots[rot]);
        if (dist < bestD) { bestD = dist; bestId = id; bestRot = rot; }
      }
    }
    if (bestId === -1) return null;
    const sh = (4 - bestRot) % 4;
    const ordered = [quad[sh], quad[(1 + sh) % 4], quad[(2 + sh) % 4], quad[(3 + sh) % 4]];
    const refined = this.refineQuadSubpixel(ordered, W, H);
    return { id: bestId, corners: refined };
  }
  estimatePose(detected, W, H, fovDeg, fxOverride = 0, fyOverride = 0) {
    const buildPairs = (ms) => {
      const obj = [], img = [];
      for (const m of ms) {
        const bc = MARKER_CORNERS_M.get(m.id);
        if (bc) for (let k = 0; k < 4; k++) { obj.push(bc[k]); img.push(m.corners[k]); }
      }
      return { obj, img };
    };

    const pAll = buildPairs(detected);
    let Hom = pAll.obj.length >= 4 ? homDLT(pAll.obj, pAll.img) : null;
    if (!Hom) return null;

    if (detected.length >= 2) {
      const thresh = Math.max(8.0, Math.min(W, H) * 0.016);
      const inliers = detected.filter((m) => markerReprojErr(Hom, m) < thresh);

      if (inliers.length >= 2 && inliers.length < detected.length) {
        const pIn = buildPairs(inliers);
        const H2 = homDLT(pIn.obj, pIn.img);
        if (H2) Hom = H2;
      } else if (inliers.length < detected.length && detected.length >= 3) {
        let bestSet = null;
        const step = Math.max(1, Math.floor(detected.length / 8));
        for (let i = 0; i < detected.length; i += step) {
          const seedM = detected[i];
          const bc = MARKER_CORNERS_M.get(seedM.id);
          if (!bc) continue;
          const Hc = hom4(bc, seedM.corners);
          if (!Hc) continue;
          const set = detected.filter((m) => markerReprojErr(Hc, m) < thresh * 1.4);
          if (!bestSet || set.length > bestSet.length) bestSet = set;
        }
        if (bestSet && bestSet.length >= 2) {
          const pBest = buildPairs(bestSet);
          const HBest = homDLT(pBest.obj, pBest.img);
          if (HBest) Hom = HBest;
        }
      }
    }

    const fy = fyOverride > 10 ? fyOverride : (H * 0.5) / Math.tan((fovDeg * Math.PI) / 360);
    const fx = fxOverride > 10 ? fxOverride : fy;
    const cx = W * 0.5, cy = H * 0.5;
    const m1 = [(Hom[0] - cx * Hom[6]) / fx, (Hom[3] - cy * Hom[6]) / fy, Hom[6]];
    const m2 = [(Hom[1] - cx * Hom[7]) / fx, (Hom[4] - cy * Hom[7]) / fy, Hom[7]];
    const m3 = [(Hom[2] - cx * Hom[8]) / fx, (Hom[5] - cy * Hom[8]) / fy, Hom[8]];
    const n1 = Math.hypot(...m1), n2 = Math.hypot(...m2);
    if (n1 < 1e-7 || n2 < 1e-7) return null;
    let sc = 2.0 / (n1 + n2);
    if (m3[2] * sc < 0) sc = -sc;
    let r1 = m1.map((v) => v * sc), r2 = m2.map((v) => v * sc), t = m3.map((v) => v * sc);
    if (t[2] < 0.08 || t[2] > 5.0 || !Number.isFinite(t[2])) return null;
    const r1L = Math.hypot(...r1); r1 = r1.map((v) => v / r1L);
    const dot = r1[0] * r2[0] + r1[1] * r2[1] + r1[2] * r2[2];
    r2 = r2.map((v, i) => v - dot * r1[i]);
    const r2L = Math.hypot(...r2); if (r2L < 1e-7) return null;
    r2 = r2.map((v) => v / r2L);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const mat = new THREE.Matrix4().set(
       r1[0],  r3[0], -r2[0],  t[0],
      -r1[1], -r3[1],  r2[1], -t[1],
      -r1[2], -r3[2],  r2[2], -t[2],
       0,      0,      0,      1
    );
    const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scl = new THREE.Vector3();
    mat.decompose(position, quaternion, scl);
    return { position, quaternion };
  }
}

export const tracker = new CharucoTracker();

export function applyBoardConfig(rawCfg, { broadcast = true } = {}) {
  const layout = computeBoardLayout(rawCfg.sheetW_mm, rawCfg.sheetH_mm, rawCfg.squareMM || 40.0, rawCfg.markerMM || 30.0);
  if (layout.markerCount > MAX_ARUCO_IDS) {
    toast(`Sheet requires ${layout.markerCount} markers (max ${MAX_ARUCO_IDS})`, 'warn');
    return false;
  }
  STATE.boardConfig = { ...layout, updatedAt: rawCfg.updatedAt || Date.now() };
  STATE.hasSmoothPose = false;
  STATE.arLocked = false;

  MARKER_CORNERS_M.clear();
  let id = 0;
  const hw = layout.sheetW_mm * 0.5, hh = layout.sheetH_mm * 0.5, ins = (layout.squareMM - layout.markerMM) * 0.5;
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      if ((r + c) % 2 === 1 && id < DICT_CODES.length) {
        const xL = (layout.marginXMM + c * layout.squareMM + ins - hw) * 0.001;
        const xR = xL + layout.markerMM * 0.001;
        const yT = (hh - (layout.marginYMM + r * layout.squareMM + ins)) * 0.001;
        const yB = yT - layout.markerMM * 0.001;
        MARKER_CORNERS_M.set(id++, [[xL, yT], [xR, yT], [xR, yB], [xL, yB]]);
      }
    }
  }

  renderMasterBoardCanvas(STATE.boardConfig);
  if ($('spec-sheet')) $('spec-sheet').textContent = `${layout.sheetW_mm.toFixed(1)} × ${layout.sheetH_mm.toFixed(1)} mm`;
  if ($('spec-grid')) $('spec-grid').textContent = `${layout.cols} × ${layout.rows} (${layout.cols * 40}×${layout.rows * 40} mm)`;
  if ($('spec-margins')) $('spec-margins').textContent = `${layout.marginXMM.toFixed(1)} / ${layout.marginYMM.toFixed(1)} mm`;
  if ($('spec-markers')) $('spec-markers').textContent = `${layout.markerCount} / ${MAX_ARUCO_IDS}`;
  if ($('inp-bw')) $('inp-bw').value = (layout.sheetW_mm / 10).toFixed(1);
  if ($('inp-bh')) $('inp-bh').value = (layout.sheetH_mm / 10).toFixed(1);

  if ($('fullscreen-board-modal')?.style.display === 'flex') refreshFullscreenSVG();
  tracker.syncWorkerConfig(STATE.boardConfig);
  tracker.resetROI();
  hooks.rebuildBoardVisuals();
  if (broadcast) hooks.syncRoomState();
  return true;
}
