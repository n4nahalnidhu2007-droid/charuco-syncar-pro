import * as THREE from 'three';

const PARTICLE_COUNT = 140;
const MAX_CONSTELLATION_LINKS = 110;
const ORB_RADIUS = 0.022;

const REDUCED_MOTION = typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const STATE_HEX = {
  idle:      0xcbd5e1, // soft silver-slate
  listening: 0x38bdf8, // luminous ice-cyan
  thinking:  0xfbbf24, // warm starlight amber
  shaping:   0x2dd4bf, // precision CAD teal-emerald
  speaking:  0xa78bfa, // harmonic iris violet
  acting:    0x34d399  // confirmation emerald
};

const STATE_CSS = {
  idle:      '#cbd5e1',
  listening: '#38bdf8',
  thinking:  '#fbbf24',
  shaping:   '#2dd4bf',
  speaking:  '#a78bfa',
  acting:    '#34d399'
};

let sharedDotTexture = null;
function getSoftDotTexture() {
  if (sharedDotTexture) return sharedDotTexture;
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 64;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.35, 'rgba(255, 255, 255, 0.85)');
  g.addColorStop(0.7, 'rgba(255, 255, 255, 0.22)');
  g.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  sharedDotTexture = new THREE.CanvasTexture(cv);
  sharedDotTexture.colorSpace = THREE.SRGBColorSpace;
  return sharedDotTexture;
}

/**
 * Precomputes all 6 geometric 3D particle formations once (zero per-frame GC).
 */
function buildFormations(r = ORB_RADIUS) {
  const mk = () => new Float32Array(PARTICLE_COUNT * 3);
  const idle = mk();
  const listening = mk();
  const thinking = mk();
  const shaping = mk();
  const speaking = mk();
  const acting = mk();

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  // 12 edges of a unit cube for the 'shaping' CAD lattice
  const cubeEdges = [
    [[-1,-1,-1],[ 1,-1,-1]], [[ 1,-1,-1],[ 1, 1,-1]], [[ 1, 1,-1],[-1, 1,-1]], [[-1, 1,-1],[-1,-1,-1]],
    [[-1,-1, 1],[ 1,-1, 1]], [[ 1,-1, 1],[ 1, 1, 1]], [[ 1, 1, 1],[-1, 1, 1]], [[-1, 1, 1],[-1,-1, 1]],
    [[-1,-1,-1],[-1,-1, 1]], [[ 1,-1,-1],[ 1,-1, 1]], [[ 1, 1,-1],[ 1, 1, 1]], [[-1, 1,-1],[-1, 1, 1]]
  ];

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const i3 = i * 3;
    const t = i / PARTICLE_COUNT;

    // 1. IDLE: Breathing Halo (outer ring + quiet inner core)
    if (i < 96) {
      const a = (i / 96) * Math.PI * 2;
      idle[i3]     = Math.cos(a) * r * 0.92;
      idle[i3 + 1] = Math.sin(a * 2) * r * 0.10;
      idle[i3 + 2] = Math.sin(a) * r * 0.92;
    } else {
      const k = (i - 96) / (PARTICLE_COUNT - 96);
      const y = 1 - k * 2;
      const rad = Math.sqrt(Math.max(0, 1 - y * y)) * r * 0.36;
      const th = goldenAngle * i;
      idle[i3]     = Math.cos(th) * rad;
      idle[i3 + 1] = y * r * 0.36;
      idle[i3 + 2] = Math.sin(th) * rad;
    }

    // 2. LISTENING: Fibonacci Acoustic Dot Sphere
    const yL = 1 - (i / (PARTICLE_COUNT - 1)) * 2;
    const radL = Math.sqrt(Math.max(0, 1 - yL * yL));
    const thL = goldenAngle * i;
    listening[i3]     = Math.cos(thL) * radL * r;
    listening[i3 + 1] = yL * r;
    listening[i3 + 2] = Math.sin(thL) * radL * r;

    // 3. THINKING: Expanded Neural Constellation Cloud
    const shell = 0.62 + 0.56 * ((i * 0.6180339) % 1);
    const thT = goldenAngle * i * 1.37;
    const yT = 1 - ((i * 7) % PARTICLE_COUNT) / PARTICLE_COUNT * 2;
    const radT = Math.sqrt(Math.max(0, 1 - yT * yT)) * r * shell;
    thinking[i3]     = Math.cos(thT) * radT;
    thinking[i3 + 1] = yT * r * shell;
    thinking[i3 + 2] = Math.sin(thT) * radT;

    // 4. SHAPING (Sculta CAD): Precision 3D Cube Wireframe Lattice
    if (i < 120) {
      const edgeIdx = i % 12;
      const frac = Math.floor(i / 12) / 9;
      const [p0, p1] = cubeEdges[edgeIdx];
      const half = r * 0.78;
      shaping[i3]     = (p0[0] + (p1[0] - p0[0]) * frac) * half;
      shaping[i3 + 1] = (p0[1] + (p1[1] - p0[1]) * frac) * half;
      shaping[i3 + 2] = (p0[2] + (p1[2] - p0[2]) * frac) * half;
    } else {
      // Inner precision axis crosshairs
      const k = (i - 120) / 20;
      const axis = i % 3;
      const v = (k * 2 - 1) * r * 0.45;
      shaping[i3]     = axis === 0 ? v : 0;
      shaping[i3 + 1] = axis === 1 ? v : 0;
      shaping[i3 + 2] = axis === 2 ? v : 0;
    }

    // 5. SPEAKING: Weaving Harmonic Ribbons (3 interlacing meridian streams)
    const ribbon = i % 3;
    const u = Math.floor(i / 3) / Math.ceil(PARTICLE_COUNT / 3);
    const phi = u * Math.PI * 2;
    const tilt = (ribbon * Math.PI) / 3;
    const rx = Math.cos(phi) * r * 0.96;
    const ry = Math.sin(phi * 2 + ribbon) * r * 0.28;
    const rz = Math.sin(phi) * r * 0.96;
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    speaking[i3]     = rx;
    speaking[i3 + 1] = ry * ct - rz * st;
    speaking[i3 + 2] = ry * st + rz * ct;

    // 6. ACTING: Spatial Target Scanner Ring
    const aAct = t * Math.PI * 2;
    const ringR = (i % 5 === 0) ? r * 0.55 : r * 1.12;
    acting[i3]     = Math.cos(aAct) * ringR;
    acting[i3 + 1] = (i % 5 === 0) ? 0 : Math.sin(aAct * 4) * r * 0.08;
    acting[i3 + 2] = Math.sin(aAct) * ringR;
  }

  return { idle, listening, thinking, shaping, speaking, acting };
}

/**
 * Creates a true 3D volumetric Thinking Orb (Three.js Group).
 * Non-raycastable so it never blocks touch selection of 3D objects on the board.
 */
export function createThinkingOrb3D({ radius = ORB_RADIUS } = {}) {
  const group = new THREE.Group();
  const noRay = () => {};

  const formations = buildFormations(radius);
  const currentPos = new Float32Array(formations.idle);

  const ptsGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(currentPos, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  ptsGeo.setAttribute('position', posAttr);

  const ptsMat = new THREE.PointsMaterial({
    color: STATE_HEX.idle,
    map: getSoftDotTexture(),
    size: 0.0044,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  const points = new THREE.Points(ptsGeo, ptsMat);
  points.raycast = noRay;
  points.renderOrder = 25;
  group.add(points);

  // Dynamic constellation lines (visible during thinking / shaping / acting)
  const linePositions = new Float32Array(MAX_CONSTELLATION_LINKS * 6);
  const lineGeo = new THREE.BufferGeometry();
  const lineAttr = new THREE.BufferAttribute(linePositions, 3);
  lineAttr.setUsage(THREE.DynamicDrawUsage);
  lineGeo.setAttribute('position', lineAttr);
  lineGeo.setDrawRange(0, 0);

  const lineMat = new THREE.LineBasicMaterial({
    color: STATE_HEX.thinking,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  const lines = new THREE.LineSegments(lineGeo, lineMat);
  lines.raycast = noRay;
  lines.renderOrder = 24;
  group.add(lines);

  // Subtle translucent core glow halo
  const glowMat = new THREE.SpriteMaterial({
    map: getSoftDotTexture(),
    color: STATE_HEX.listening,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const glowSprite = new THREE.Sprite(glowMat);
  glowSprite.scale.setScalar(radius * 2.5);
  glowSprite.raycast = noRay;
  glowSprite.renderOrder = 23;
  group.add(glowSprite);

  const _targetColor = new THREE.Color(STATE_HEX.idle);
  let phase = 0;

  function update(dt = 0.016, now = performance.now(), state = 'idle', audioLevel = 0) {
    const effState = formations[state] ? state : 'idle';
    const targetArr = formations[effState];
    const motionMult = REDUCED_MOTION ? 0.28 : 1.0;

    const speedMap = {
      idle: 0.55,
      listening: 1.15,
      thinking: 1.85,
      shaping: 1.60,
      speaking: 2.10,
      acting: 2.50
    };
    phase += dt * (speedMap[effState] || 1.0) * motionMult;

    // Smooth color interpolation
    _targetColor.setHex(STATE_HEX[effState] || STATE_HEX.idle);
    ptsMat.color.lerp(_targetColor, 0.12);
    lineMat.color.lerp(_targetColor, 0.12);
    glowMat.color.lerp(_targetColor, 0.12);

    // Smooth 3D particle morph + state-specific organic motion
    const lerpK = 1 - Math.exp(-(effState === 'shaping' || effState === 'acting' ? 9.5 : 6.2) * dt);
    const amp = Math.min(1, Math.max(0, audioLevel));

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3;
      let tx = targetArr[i3];
      let ty = targetArr[i3 + 1];
      let tz = targetArr[i3 + 2];

      if (effState === 'listening') {
        const wave = 1.0 + Math.sin(phase * 3.0 + i * 0.25) * (0.06 + amp * 0.26) * motionMult;
        tx *= wave; ty *= wave; tz *= wave;
      } else if (effState === 'speaking') {
        const ripple = Math.sin(phase * 4.2 + i * 0.35) * radius * 0.16 * motionMult;
        ty += ripple;
      } else if (effState === 'idle') {
        const breath = 1.0 + Math.sin(phase * 1.8) * 0.06 * motionMult;
        tx *= breath; ty *= breath; tz *= breath;
      } else if (effState === 'thinking') {
        const jitter = Math.sin(phase * 2.6 + i * 1.1) * radius * 0.08 * motionMult;
        tx += jitter; ty -= jitter * 0.7;
      }

      currentPos[i3]     += (tx - currentPos[i3]) * lerpK;
      currentPos[i3 + 1] += (ty - currentPos[i3 + 1]) * lerpK;
      currentPos[i3 + 2] += (tz - currentPos[i3 + 2]) * lerpK;
    }
    posAttr.needsUpdate = true;

    // Rotational motion of the whole volumetric orb
    if (effState === 'shaping') {
      points.rotation.y += dt * 1.45 * motionMult;
      points.rotation.x = Math.sin(phase * 0.9) * 0.42;
      points.rotation.z = Math.cos(phase * 0.7) * 0.25;
    } else if (effState === 'acting') {
      points.rotation.y += dt * 2.4 * motionMult;
      points.rotation.x *= 0.9;
      points.rotation.z *= 0.9;
    } else {
      points.rotation.y += dt * (effState === 'thinking' ? 0.95 : 0.55) * motionMult;
      points.rotation.x = Math.sin(phase * 0.55) * 0.22;
      points.rotation.z = Math.cos(phase * 0.4) * 0.12;
    }
    lines.rotation.copy(points.rotation);

    // Dynamic constellation links for thinking / shaping / acting
    const wantLinks = effState === 'thinking' || effState === 'shaping' || effState === 'acting';
    const targetLineOp = effState === 'thinking' ? 0.34 : (effState === 'shaping' ? 0.42 : (effState === 'acting' ? 0.28 : 0.0));
    lineMat.opacity += (targetLineOp - lineMat.opacity) * 0.14;

    if (wantLinks && lineMat.opacity > 0.02) {
      const maxDistSq = (radius * (effState === 'shaping' ? 0.56 : 0.62)) ** 2;
      let linkIdx = 0;
      const step = effState === 'thinking' ? 2 : 3;
      for (let a = 0; a < PARTICLE_COUNT && linkIdx < MAX_CONSTELLATION_LINKS; a += step) {
        const a3 = a * 3;
        const ax = currentPos[a3], ay = currentPos[a3 + 1], az = currentPos[a3 + 2];
        for (let b = a + step; b < PARTICLE_COUNT && linkIdx < MAX_CONSTELLATION_LINKS; b += step) {
          const b3 = b * 3;
          const dx = ax - currentPos[b3];
          const dy = ay - currentPos[b3 + 1];
          const dz = az - currentPos[b3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > 1e-8 && d2 < maxDistSq) {
            const o = linkIdx * 6;
            linePositions[o]     = ax;
            linePositions[o + 1] = ay;
            linePositions[o + 2] = az;
            linePositions[o + 3] = currentPos[b3];
            linePositions[o + 4] = currentPos[b3 + 1];
            linePositions[o + 5] = currentPos[b3 + 2];
            linkIdx++;
          }
        }
      }
      lineGeo.setDrawRange(0, linkIdx * 2);
      lineAttr.needsUpdate = true;
    } else {
      lineGeo.setDrawRange(0, 0);
    }

    // Core glow pulse
    const glowScale = radius * (2.3 + Math.sin(phase * 2.5) * 0.25 + amp * 0.65);
    glowSprite.scale.setScalar(glowScale);
    glowMat.opacity = effState === 'idle' ? 0.14 : (0.24 + amp * 0.18);
  }

  function dispose() {
    ptsGeo.dispose();
    ptsMat.dispose();
    lineGeo.dispose();
    lineMat.dispose();
    glowMat.dispose();
  }

  return { group, update, dispose };
}

/**
 * Pure Canvas 2D renderer for a crisp Mini Thinking Orb at (cx, cy).
 * Used inside both the 2D Voice AI status pill and the 3D VoiceChat3D header.
 */
export function drawMiniOrb2D(ctx, cx, cy, r, state = 'idle', nowSec = performance.now() * 0.001) {
  const col = STATE_CSS[state] || STATE_CSS.idle;
  const t = REDUCED_MOTION ? nowSec * 0.25 : nowSec;
  const n = 22;

  ctx.save();
  ctx.fillStyle = col;
  ctx.strokeStyle = col;

  if (state === 'shaping') {
    // Rotating precision diamond/square dot lattice
    const rot = t * 1.4;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    for (let i = 0; i < 16; i++) {
      const side = Math.floor(i / 4);
      const frac = (i % 4) / 4;
      let lx = 0, ly = 0;
      if (side === 0) { lx = -1 + frac * 2; ly = -1; }
      else if (side === 1) { lx = 1; ly = -1 + frac * 2; }
      else if (side === 2) { lx = 1 - frac * 2; ly = 1; }
      else { lx = -1; ly = 1 - frac * 2; }
      const px = cx + (lx * cr - ly * sr) * r * 0.72;
      const py = cy + (lx * sr + ly * cr) * r * 0.72;
      ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t * 4 + i);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1.0, r * 0.11), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (state === 'thinking') {
    // Constellation dots with soft connecting lines
    const pts = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + t * (i % 2 === 0 ? 1.1 : -0.8);
      const rr = r * (0.42 + 0.48 * Math.abs(Math.sin(t * 1.3 + i * 1.7)));
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    ctx.lineWidth = Math.max(0.7, r * 0.06);
    ctx.globalAlpha = 0.32;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i], p2 = pts[(i + 2) % pts.length];
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p2[0], p2[1]);
    }
    ctx.stroke();
    for (let i = 0; i < pts.length; i++) {
      ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t * 3.5 + i);
      ctx.beginPath();
      ctx.arc(pts[i][0], pts[i][1], Math.max(1.0, r * 0.12), 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Spherical / breathing dot ring (idle, listening, speaking, acting)
    const spin = state === 'speaking' ? 2.4 : state === 'listening' ? 1.6 : 0.7;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + t * spin;
      const wave = state === 'speaking'
        ? Math.sin(t * 5 + i * 0.7) * r * 0.22
        : state === 'listening'
          ? Math.sin(t * 3.5 + i * 0.4) * r * 0.14
          : Math.sin(t * 1.8) * r * 0.08;
      const rr = r * 0.76 + wave;
      const px = cx + Math.cos(a) * rr;
      const py = cy + Math.sin(a) * rr * (state === 'speaking' ? 0.72 : 1.0);
      ctx.globalAlpha = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(a + t * 2));
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.95, r * 0.105), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

/**
 * Self-contained lightweight Canvas 2D Mini Orb widget (DPR <= 2, auto-pauses when hidden).
 */
export function createMiniOrb2D(canvas, { size = 22 } = {}) {
  if (!canvas) return { setState() {}, stop() {} };
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;

  const ctx = canvas.getContext('2d');
  let state = 'idle';
  let rafId = 0;
  let running = true;

  function tick(now) {
    if (!running) return;
    rafId = requestAnimationFrame(tick);
    if (document.hidden || canvas.offsetParent === null) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    drawMiniOrb2D(ctx, size * 0.5, size * 0.5, size * 0.46, state, now * 0.001);
  }
  rafId = requestAnimationFrame(tick);

  return {
    setState(next) { state = next || 'idle'; },
    stop() { running = false; cancelAnimationFrame(rafId); }
  };
}
