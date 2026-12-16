/* =========================================================================
   SpatialSync — Palm-Anchored 4-Slice Radial Quick Wheel (HCI 2.0)
   Isolated ES Module: Zero external dependencies, zero per-frame DOM writes.
   ========================================================================= */

const OPEN_GATE_MS        = 380;  // Open-palm hold to summon wheel
const SLICE_DWELL_MS      = 320;  // Hands-free dwell to confirm slice
const DEADZONE_PX         = 34;   // Hand shift from anchor to highlight slice
const COOLDOWN_MS         = 650;  // Post-fire cooldown
const DISMISS_GRACE_MS    = 260;  // Brief tracking drop grace

const SLICES = [
  { id: 'voice',   label: 'Voice AI', icon: '🎤', angle: -Math.PI * 0.5, color: '#38bdf8' }, // Top
  { id: 'explode', label: 'Explode',  icon: '💥', angle: 0,              color: '#34d399' }, // Right
  { id: 'panel',   label: 'AR Panel', icon: '🪟', angle: Math.PI * 0.5,  color: '#a78bfa' }, // Bottom
  { id: 'model',   label: 'Model',    icon: '⚙️', angle: Math.PI,        color: '#fbbf24' }  // Left
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

class OneEuro1D {
  constructor(minCutoff = 2.0, beta = 0.06, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = 0;
  }
  reset(val = null, t = 0) {
    this.xPrev = val;
    this.dxPrev = 0;
    this.tPrev = t;
  }
  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(1e-4, dt));
  }
  filter(x, tMs) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      this.tPrev = tMs;
      return x;
    }
    const dt = clamp((tMs - this.tPrev) / 1000, 0.004, 0.12);
    this.tPrev = tMs;
    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const aX = this.alpha(cutoff, dt);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

let wheelAudioCtx = null;
function playWheelChime(freq = 1040, duration = 0.075) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(18);
    }
  } catch (_) {}
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!wheelAudioCtx) wheelAudioCtx = new Ctx();
    if (wheelAudioCtx.state === 'suspended') wheelAudioCtx.resume().catch(() => {});
    const now = wheelAudioCtx.currentTime;
    const osc = wheelAudioCtx.createOscillator();
    const gain = wheelAudioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.38, now + duration * 0.65);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(wheelAudioCtx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  } catch (_) {}
}

/**
 * Checks whether the open palm is genuinely facing the camera using
 * the 3D cross product of (indexMCP - wrist) x (pinkyMCP - wrist).
 */
function isPalmFacingCamera(lm, handedness, mirrored) {
  if (!lm || lm.length < 21) return false;
  const w = lm[0], i = lm[5], p = lm[17];
  const v1x = i.x - w.x, v1y = i.y - w.y, v1z = (i.z || 0) - (w.z || 0);
  const v2x = p.x - w.x, v2y = p.y - w.y, v2z = (p.z || 0) - (w.z || 0);

  // Z component of 2D/3D cross product indicates palm orientation toward/away from camera
  const nz = v1x * v2y - v1y * v2x;
  const mag = Math.hypot(v1x, v1y, v1z) * Math.hypot(v2x, v2y, v2z);
  if (mag < 1e-5) return false;

  const normZ = nz / mag;
  const label = String(handedness || '').toLowerCase();

  // If handedness is known, verify correct sign; otherwise accept strong flat palm presentation
  if (label.includes('right')) {
    return mirrored ? normZ > 0.22 : normZ < -0.22;
  }
  if (label.includes('left')) {
    return mirrored ? normZ < -0.22 : normZ > 0.22;
  }
  return Math.abs(normZ) > 0.26;
}

class PalmWheelEngine {
  constructor() {
    this.active = false;
    this.gateMs = 0;
    this.gateLastTs = 0;
    this.lastSeenTs = 0;
    this.cooldownUntil = 0;

    this.anchorX = 0;
    this.anchorY = 0;
    this.handX = 0;
    this.handY = 0;
    this.fx = new OneEuro1D(2.2, 0.06, 1.0);
    this.fy = new OneEuro1D(2.2, 0.06, 1.0);

    this.openAnim = 0;
    this.hoveredIdx = -1;
    this.dwellMs = 0;
    this.dwellLastTs = 0;

    this.burst = { active: false, x: 0, y: 0, startTs: 0, label: '', color: '#34d399' };
  }

  isActive() {
    return this.active;
  }

  reset() {
    this.active = false;
    this.gateMs = 0;
    this.hoveredIdx = -1;
    this.dwellMs = 0;
    this.openAnim = 0;
    this.fx.reset();
    this.fy.reset();
  }

  _fireSlice(slice, now, onTrigger) {
    playWheelChime(1180, 0.09);
    this.burst = {
      active: true,
      x: this.anchorX,
      y: this.anchorY,
      startTs: now,
      label: `${slice.icon} ${slice.label}`,
      color: slice.color || '#34d399'
    };
    this.cooldownUntil = now + COOLDOWN_MS;
    this.reset();
    try { onTrigger?.(slice.id, slice); } catch (_) {}
  }

  update({ lm, handedness, pose, justPinched, mirrored, enabled, mapNorm, now, onTrigger }) {
    if (!enabled) {
      if (this.active || this.gateMs > 0) this.reset();
      return { active: false, charging: false, statusText: '', progress: 0 };
    }

    if (!lm || lm.length < 21) {
      if (this.active && (now - this.lastSeenTs) > DISMISS_GRACE_MS) this.reset();
      else if (!this.active) this.gateMs = 0;
      return { active: this.active, charging: false, statusText: '', progress: 0 };
    }

    this.lastSeenTs = now;
    const [rawSx, rawSy] = mapNorm(lm[9].x, lm[9].y);

    // Dismiss immediately on Fist
    if (pose === 'FIST') {
      if (this.active) {
        playWheelChime(520, 0.05);
        this.reset();
      } else {
        this.gateMs = 0;
      }
      return { active: false, charging: false, statusText: '', progress: 0 };
    }

    // 1. Not active yet → check 3D open-palm facing camera gate
    if (!this.active) {
      if (now < this.cooldownUntil) {
        this.gateMs = 0;
        return { active: false, charging: false, statusText: '', progress: 0 };
      }

      if (pose === 'OPEN_PALM' && isPalmFacingCamera(lm, handedness, mirrored)) {
        const dt = clamp(now - (this.gateLastTs || now), 0, 100);
        this.gateLastTs = now;
        this.gateMs += dt;
        const prog = clamp(this.gateMs / OPEN_GATE_MS, 0, 1);

        if (this.gateMs >= OPEN_GATE_MS) {
          this.active = true;
          this.gateMs = 0;
          this.openAnim = 0.05;
          this.hoveredIdx = -1;
          this.dwellMs = 0;
          this.dwellLastTs = now;
          this.fx.reset(rawSx, now);
          this.fy.reset(rawSy, now);
          this.anchorX = rawSx;
          this.anchorY = rawSy;
          this.handX = rawSx;
          this.handY = rawSy;
          playWheelChime(880, 0.065);
          return { active: true, charging: false, statusText: '🖐️ PALM WHEEL — TILT TO SLICE', progress: 0 };
        }

        return {
          active: false,
          charging: this.gateMs > 120,
          statusText: '🖐️ OPENING PALM WHEEL…',
          progress: Math.round(prog * 100)
        };
      }

      this.gateMs = Math.max(0, this.gateMs - 40);
      this.gateLastTs = now;
      return { active: false, charging: false, statusText: '', progress: 0 };
    }

    // 2. Wheel is ACTIVE → smooth hand position & evaluate 4 directional slices
    this.openAnim = Math.min(1, this.openAnim + 0.18);
    this.handX = this.fx.filter(rawSx, now);
    this.handY = this.fy.filter(rawSy, now);

    const dx = this.handX - this.anchorX;
    const dy = this.handY - this.anchorY;
    const dist = Math.hypot(dx, dy);

    let nextIdx = -1;
    if (dist >= DEADZONE_PX) {
      // Determine nearest cardinal slice
      if (Math.abs(dx) > Math.abs(dy)) {
        nextIdx = dx > 0 ? 1 : 3; // Right (Explode) or Left (Model)
      } else {
        nextIdx = dy < 0 ? 0 : 2; // Top (Voice AI) or Bottom (AR Panel)
      }
    }

    if (nextIdx !== this.hoveredIdx) {
      this.hoveredIdx = nextIdx;
      this.dwellMs = 0;
      this.dwellLastTs = now;
    }

    if (this.hoveredIdx >= 0) {
      const slice = SLICES[this.hoveredIdx];

      // Instant confirm on quick-pinch
      if (justPinched) {
        this._fireSlice(slice, now, onTrigger);
        return { active: false, charging: false, statusText: `✓ ${slice.icon} ${slice.label}`, progress: 0 };
      }

      // Hands-free 320ms dwell confirm
      const dt = clamp(now - (this.dwellLastTs || now), 0, 100);
      this.dwellLastTs = now;
      this.dwellMs += dt;
      const prog = clamp(this.dwellMs / SLICE_DWELL_MS, 0, 1);

      if (this.dwellMs >= SLICE_DWELL_MS) {
        this._fireSlice(slice, now, onTrigger);
        return { active: false, charging: false, statusText: `✓ ${slice.icon} ${slice.label}`, progress: 0 };
      }

      return {
        active: true,
        charging: true,
        statusText: `WHEEL: ${slice.icon} ${slice.label} (Pinch or Hold)`,
        progress: Math.round(prog * 100)
      };
    }

    return {
      active: true,
      charging: false,
      statusText: '🖐️ PALM WHEEL — NUDGE TO SELECT · ✊ CLOSE',
      progress: 0
    };
  }

  draw(ctx, now = performance.now()) {
    if (!ctx) return;

    // Draw emerald confirmation burst even after wheel closes
    if (this.burst.active) {
      const age = now - this.burst.startTs;
      if (age > 550) {
        this.burst.active = false;
      } else {
        const t = age / 550;
        const r = 46 + t * 68;
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.beginPath();
        ctx.arc(this.burst.x, this.burst.y, r, 0, Math.PI * 2);
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 4 * (1 - t) + 1;
        ctx.stroke();

        ctx.fillStyle = '#ecfdf5';
        ctx.font = '700 15px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.burst.label, this.burst.x, this.burst.y - t * 24);
        ctx.restore();
      }
    }

    if (!this.active) return;

    // Spring pop-in scale
    const s = 0.72 + 0.28 * (1 - Math.pow(1 - this.openAnim, 3));
    const cx = this.anchorX;
    const cy = this.anchorY;
    const outerR = 104 * s;
    const innerR = 36 * s;

    ctx.save();

    // Smoked-glass outer halo
    const halo = ctx.createRadialGradient(cx, cy, innerR * 0.6, cx, cy, outerR + 18);
    halo.addColorStop(0, 'rgba(15, 23, 42, 0.25)');
    halo.addColorStop(0.85, 'rgba(15, 23, 42, 0.62)');
    halo.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR + 18, 0, Math.PI * 2);
    ctx.fill();

    // 4 Radial Slices
    const halfArc = Math.PI * 0.235;
    SLICES.forEach((sl, idx) => {
      const isHov = idx === this.hoveredIdx;
      const a0 = sl.angle - halfArc;
      const a1 = sl.angle + halfArc;
      const rOut = isHov ? outerR + 8 : outerR;

      ctx.beginPath();
      ctx.arc(cx, cy, rOut, a0, a1);
      ctx.arc(cx, cy, innerR, a1, a0, true);
      ctx.closePath();

      ctx.fillStyle = isHov ? 'rgba(56, 189, 248, 0.42)' : 'rgba(22, 24, 30, 0.72)';
      ctx.fill();

      ctx.strokeStyle = isHov ? sl.color : 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = isHov ? 2.8 : 1.4;
      ctx.stroke();

      // Dwell progress arc on hovered slice
      if (isHov && this.dwellMs > 0) {
        const prog = clamp(this.dwellMs / SLICE_DWELL_MS, 0, 1);
        ctx.beginPath();
        ctx.arc(cx, cy, rOut + 4, a0, a0 + (a1 - a0) * prog);
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Slice Icon + Label
      const midR = (innerR + rOut) * 0.52;
      const lx = cx + Math.cos(sl.angle) * midR;
      const ly = cy + Math.sin(sl.angle) * midR;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `${isHov ? 22 : 19}px Inter, sans-serif`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(sl.icon, lx, ly - 9);

      ctx.font = `700 ${isHov ? 12 : 11}px Inter, sans-serif`;
      ctx.fillStyle = isHov ? '#ffffff' : 'rgba(226, 232, 240, 0.88)';
      ctx.fillText(sl.label, lx, ly + 11);
    });

    // Center hub + live hand pointer dot
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Clamp visual joystick dot inside outerR
    const jdx = this.handX - cx;
    const jdy = this.handY - cy;
    const jDist = Math.hypot(jdx, jdy);
    const maxJ = outerR * 0.62;
    const scaleJ = jDist > maxJ ? (maxJ / jDist) : 1;
    const jx = cx + jdx * scaleJ;
    const jy = cy + jdy * scaleJ;

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(jx, jy);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(jx, jy, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = this.hoveredIdx >= 0 ? '#34d399' : '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#07080c';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.restore();
  }
}

export const palmWheel = new PalmWheelEngine();
