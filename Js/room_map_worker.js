// Background Web Worker: Fast Keypoint Extraction, 64-bit Binary Descriptors & Hamming Matcher
// Keeps main thread 60 FPS while building compact (<30 KB) multi-keyframe room maps.

const MAX_KEYPOINTS = 100;
const GRID_COLS = 10;
const GRID_ROWS = 8;

// Deterministic 64-pair BRIEF sampling pattern within a [-11, 11] patch
const BRIEF_PAIRS = (() => {
  const arr = new Int8Array(64 * 4);
  let seed = 133791;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };
  for (let i = 0; i < 64; i++) {
    arr[i * 4 + 0] = Math.round(rnd() * 11);
    arr[i * 4 + 1] = Math.round(rnd() * 11);
    arr[i * 4 + 2] = Math.round(rnd() * 11);
    arr[i * 4 + 3] = Math.round(rnd() * 11);
  }
  return arr;
})();

function rgbaToGray(rgba, w, h) {
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }
  return gray;
}

function extractKeypointsAndDescriptors(gray, w, h) {
  const margin = 14;
  const cellW = Math.max(8, Math.floor((w - margin * 2) / GRID_COLS));
  const cellH = Math.max(8, Math.floor((h - margin * 2) / GRID_ROWS));
  const candidates = [];

  for (let gy = 0; gy < GRID_ROWS; gy++) {
    const y0 = margin + gy * cellH;
    const y1 = Math.min(h - margin, y0 + cellH);
    for (let gx = 0; gx < GRID_COLS; gx++) {
      const x0 = margin + gx * cellW;
      const x1 = Math.min(w - margin, x0 + cellW);

      let bestScore = 18;
      let bestX = -1;
      let bestY = -1;

      for (let y = y0; y < y1; y += 2) {
        const row = y * w;
        for (let x = x0; x < x1; x += 2) {
          const idx = row + x;
          const c = gray[idx];
          // Fast 8-point ring contrast + diagonal cornerness
          const d1 = Math.abs(c - gray[idx - 3]);
          const d2 = Math.abs(c - gray[idx + 3]);
          const d3 = Math.abs(c - gray[idx - 3 * w]);
          const d4 = Math.abs(c - gray[idx + 3 * w]);
          const minHV = Math.min(Math.max(d1, d2), Math.max(d3, d4));
          if (minHV < 16) continue;

          const d5 = Math.abs(c - gray[idx - 2 * w - 2]);
          const d6 = Math.abs(c - gray[idx - 2 * w + 2]);
          const d7 = Math.abs(c - gray[idx + 2 * w - 2]);
          const d8 = Math.abs(c - gray[idx + 2 * w + 2]);
          const score = minHV + ((d5 + d6 + d7 + d8) >> 3);
          if (score > bestScore) {
            bestScore = score;
            bestX = x;
            bestY = y;
          }
        }
      }

      if (bestX >= 0) {
        candidates.push({ x: bestX, y: bestY, s: bestScore });
      }
    }
  }

  candidates.sort((a, b) => b.s - a.s);
  const picked = candidates.slice(0, MAX_KEYPOINTS);

  // Compute 64-bit BRIEF descriptor (2 x Uint32) per keypoint
  const kps = [];
  for (let i = 0; i < picked.length; i++) {
    const kp = picked[i];
    let hi = 0;
    let lo = 0;
    for (let b = 0; b < 32; b++) {
      const o = b * 4;
      const p1 = gray[(kp.y + BRIEF_PAIRS[o + 1]) * w + (kp.x + BRIEF_PAIRS[o])];
      const p2 = gray[(kp.y + BRIEF_PAIRS[o + 3]) * w + (kp.x + BRIEF_PAIRS[o + 2])];
      if (p1 < p2) lo |= (1 << b);
    }
    for (let b = 0; b < 32; b++) {
      const o = (b + 32) * 4;
      const p1 = gray[(kp.y + BRIEF_PAIRS[o + 1]) * w + (kp.x + BRIEF_PAIRS[o])];
      const p2 = gray[(kp.y + BRIEF_PAIRS[o + 3]) * w + (kp.x + BRIEF_PAIRS[o + 2])];
      if (p1 < p2) hi |= (1 << b);
    }
    kps.push({
      u: +(kp.x / w).toFixed(4),
      v: +(kp.y / h).toFixed(4),
      lo: lo >>> 0,
      hi: hi >>> 0
    });
  }

  const quality = Math.min(100, Math.round((kps.length / 72) * 100));
  return { kps, quality };
}

function popcnt32(v) {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function matchAgainstKeyframes(liveKps, keyframes) {
  if (!liveKps?.length || !keyframes?.length) return null;
  let bestKf = null;
  let bestMatches = [];

  for (let k = 0; k < keyframes.length; k++) {
    const kf = keyframes[k];
    const kfKps = kf.kps || [];
    if (kfKps.length < 12) continue;

    const matches = [];
    for (let i = 0; i < liveKps.length; i++) {
      const a = liveKps[i];
      let bestDist = 64;
      let secondDist = 64;
      let bestIdx = -1;

      for (let j = 0; j < kfKps.length; j++) {
        const b = kfKps[j];
        const dist = popcnt32(a.lo ^ b.lo) + popcnt32(a.hi ^ b.hi);
        if (dist < bestDist) {
          secondDist = bestDist;
          bestDist = dist;
          bestIdx = j;
        } else if (dist < secondDist) {
          secondDist = dist;
        }
      }

      if (bestIdx >= 0 && bestDist <= 14 && bestDist < secondDist * 0.78) {
        matches.push({ live: a, ref: kfKps[bestIdx], dist: bestDist });
      }
    }

    if (matches.length > bestMatches.length) {
      bestMatches = matches;
      bestKf = kf;
    }
  }

  if (!bestKf || bestMatches.length < 10) return null;
  return {
    kfId: bestKf.id,
    pose: bestKf.pose,
    matchCount: bestMatches.length,
    matches: bestMatches.slice(0, 32)
  };
}

self.onmessage = (e) => {
  const msg = e.data;
  if (!msg) return;

  if (msg.type === 'extract') {
    const rgba = new Uint8ClampedArray(msg.buffer);
    const gray = rgbaToGray(rgba, msg.w, msg.h);
    const { kps, quality } = extractKeypointsAndDescriptors(gray, msg.w, msg.h);
    self.postMessage({ type: 'extracted', reqId: msg.reqId, kps, quality });
  } else if (msg.type === 'match') {
    const rgba = new Uint8ClampedArray(msg.buffer);
    const gray = rgbaToGray(rgba, msg.w, msg.h);
    const { kps, quality } = extractKeypointsAndDescriptors(gray, msg.w, msg.h);
    const hit = matchAgainstKeyframes(kps, msg.keyframes || []);
    self.postMessage({ type: 'matched', reqId: msg.reqId, quality, hit });
  }
};
