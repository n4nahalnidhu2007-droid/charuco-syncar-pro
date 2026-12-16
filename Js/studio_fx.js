/* =========================================================================
   SpatialSync — Futuristic 3D Studio Holographic Lab & Camera Presets
   Auto-visible ONLY in 3D Studio View (STATE.mode === 'sim').
   ========================================================================= */

import * as THREE from 'three';
import { $, STATE } from './state.js';

const CAM_PRESETS = {
  iso:   { pos: [0.34, 0.28, 0.38], target: [0, 0.06, 0] },
  front: { pos: [0.00, 0.14, 0.44], target: [0, 0.06, 0] },
  top:   { pos: [0.00, 0.56, 0.04], target: [0, 0.00, 0] },
  reset: { pos: [0.28, 0.24, 0.34], target: [0, 0.05, 0] }
};

class StudioFXEngine {
  constructor() {
    this.initialized = false;
    this.scene = null;
    this.camera = null;
    this.controls = null;
    this.selectionRing = null;

    this.root = new THREE.Group();
    this.root.name = 'StudioFXRoot';

    this.outerCompassRing = null;
    this.innerPulseRing = null;
    this.dustPoints = null;
    this.dustBaseY = null;
    this.reticleOuter = null;

    this.simFog = new THREE.FogExp2(0x050814, 0.55);
    this.presetsEl = null;

    // Smooth camera glide state
    this.glide = {
      active: false,
      startPos: new THREE.Vector3(),
      endPos: new THREE.Vector3(),
      startTgt: new THREE.Vector3(),
      endTgt: new THREE.Vector3(),
      t: 0,
      dur: 0.48
    };
  }

  init({ scene, camera, controls, selectionRing } = {}) {
    if (this.initialized || !scene) return;
    this.initialized = true;
    this.scene = scene;
    this.camera = camera;
    this.controls = controls;
    this.selectionRing = selectionRing;

    this._buildPedestalAndCompass();
    this._buildFloatingDust();
    this._enhanceSelectionReticle();
    this._mountCamPresetsUI();

    this.scene.add(this.root);

    // Cancel smooth camera glide if user grabs OrbitControls
    if (this.controls) {
      this.controls.addEventListener('start', () => {
        this.glide.active = false;
      });
    }
  }

  _buildPedestalAndCompass() {
    // 1. Sleek obsidian-titanium circular base under board
    const baseGeo = new THREE.CylinderGeometry(0.24, 0.26, 0.008, 64);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x0b101d,
      metalness: 0.72,
      roughness: 0.32,
      transparent: true,
      opacity: 0.88
    });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = -0.006;
    this.root.add(baseMesh);

    // 2. Glowing cyan bevel rim
    const rimGeo = new THREE.RingGeometry(0.238, 0.245, 72);
    rimGeo.rotateX(-Math.PI * 0.5);
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.58,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const rimMesh = new THREE.Mesh(rimGeo, rimMat);
    rimMesh.position.y = -0.0015;
    this.root.add(rimMesh);

    // 3. Liquid Compass Telemetry Ring (36 ticks + 4 cardinal markers)
    const compassGroup = new THREE.Group();
    compassGroup.position.y = -0.001;

    const tickPositions = [];
    const tickCount = 36;
    for (let i = 0; i < tickCount; i++) {
      const a = (i / tickCount) * Math.PI * 2;
      const isCardinal = i % 9 === 0;
      const r0 = isCardinal ? 0.258 : 0.268;
      const r1 = isCardinal ? 0.292 : 0.282;
      tickPositions.push(
        Math.cos(a) * r0, 0, Math.sin(a) * r0,
        Math.cos(a) * r1, 0, Math.sin(a) * r1
      );
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(tickPositions, 3));
    const tickMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42
    });
    compassGroup.add(new THREE.LineSegments(tickGeo, tickMat));

    // Outer thin orbital ring
    const orbGeo = new THREE.RingGeometry(0.296, 0.299, 72);
    orbGeo.rotateX(-Math.PI * 0.5);
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0x818cf8,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    compassGroup.add(new THREE.Mesh(orbGeo, orbMat));

    this.outerCompassRing = compassGroup;
    this.root.add(compassGroup);

    // 4. Inner subtle cyan pulse ring
    const pulseGeo = new THREE.RingGeometry(0.18, 0.184, 64);
    pulseGeo.rotateX(-Math.PI * 0.5);
    const pulseMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.26,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.innerPulseRing = new THREE.Mesh(pulseGeo, pulseMat);
    this.innerPulseRing.position.y = -0.0012;
    this.root.add(this.innerPulseRing);
  }

  _buildFloatingDust() {
    const count = 120;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    this.dustBaseY = new Float32Array(count);

    const cCyan = new THREE.Color(0x38bdf8);
    const cIndigo = new THREE.Color(0x818cf8);

    for (let i = 0; i < count; i++) {
      const r = 0.18 + Math.random() * 0.72;
      const theta = Math.random() * Math.PI * 2;
      const y = 0.02 + Math.random() * 0.52;
      positions[i * 3] = Math.cos(theta) * r;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = Math.sin(theta) * r;
      this.dustBaseY[i] = y;

      const col = i % 3 === 0 ? cIndigo : cCyan;
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.PointsMaterial({
      size: 0.006,
      vertexColors: true,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    this.dustPoints = new THREE.Points(geo, mat);
    this.root.add(this.dustPoints);
  }

  _enhanceSelectionReticle() {
    if (!this.selectionRing) return;
    const segGeo = new THREE.RingGeometry(0.058, 0.062, 32, 1, 0, Math.PI * 1.45);
    segGeo.rotateX(-Math.PI * 0.5);
    const segMat = new THREE.MeshBasicMaterial({
      color: 0x818cf8,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.reticleOuter = new THREE.Mesh(segGeo, segMat);
    this.reticleOuter.position.y = 0.0005;
    this.selectionRing.add(this.reticleOuter);
  }

  _mountCamPresetsUI() {
    if ($('sim-cam-presets')) {
      this.presetsEl = $('sim-cam-presets');
      return;
    }
    const bar = document.createElement('div');
    bar.id = 'sim-cam-presets';
    bar.innerHTML = `
      <button type="button" data-cam="iso" class="active">Iso</button>
      <button type="button" data-cam="front">Front</button>
      <button type="button" data-cam="top">Top</button>
      <button type="button" data-cam="reset">Reset</button>
    `;
    $('app-root')?.appendChild(bar);
    this.presetsEl = bar;

    bar.querySelectorAll('button[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.cam;
        this.glideToPreset(key);
        bar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
  }

  glideToPreset(key) {
    const p = CAM_PRESETS[key];
    if (!p || !this.camera || !this.controls || STATE.mode !== 'sim') return;
    this.glide.startPos.copy(this.camera.position);
    this.glide.endPos.set(p.pos[0], p.pos[1], p.pos[2]);
    this.glide.startTgt.copy(this.controls.target);
    this.glide.endTgt.set(p.target[0], p.target[1], p.target[2]);
    this.glide.t = 0;
    this.glide.active = true;
  }

  update(dt = 0.016, now = performance.now()) {
    if (!this.initialized) return;
    const isSim = STATE.mode === 'sim';

    // Toggle 3D Studio Lab visibility & fog strictly for 'sim' mode
    this.root.visible = isSim;
    if (this.scene) {
      if (isSim && this.scene.fog !== this.simFog) this.scene.fog = this.simFog;
      else if (!isSim && this.scene.fog === this.simFog) this.scene.fog = null;
    }
    if (this.presetsEl) {
      this.presetsEl.style.display = isSim ? 'flex' : 'none';
    }

    if (this.reticleOuter && this.selectionRing?.visible) {
      this.reticleOuter.rotation.y -= dt * 1.1;
    }

    if (!isSim) {
      this.glide.active = false;
      return;
    }

    // Subtle holographic lab animations
    if (this.outerCompassRing) {
      this.outerCompassRing.rotation.y += dt * 0.08;
    }
    if (this.innerPulseRing) {
      const pulse = 1 + Math.sin(now * 0.0022) * 0.025;
      this.innerPulseRing.scale.setScalar(pulse);
    }
    if (this.dustPoints && this.dustBaseY) {
      this.dustPoints.rotation.y += dt * 0.035;
      const posAttr = this.dustPoints.geometry.getAttribute('position');
      for (let i = 0; i < this.dustBaseY.length; i++) {
        posAttr.setY(i, this.dustBaseY[i] + Math.sin(now * 0.001 + i) * 0.012);
      }
      posAttr.needsUpdate = true;
    }

    // Smooth camera preset glide
    if (this.glide.active && this.camera && this.controls) {
      this.glide.t = Math.min(1, this.glide.t + dt / this.glide.dur);
      const ease = 1 - Math.pow(1 - this.glide.t, 3);
      this.camera.position.lerpVectors(this.glide.startPos, this.glide.endPos, ease);
      this.controls.target.lerpVectors(this.glide.startTgt, this.glide.endTgt, ease);
      this.controls.update();
      if (this.glide.t >= 1) this.glide.active = false;
    }
  }
}

export const StudioFX = new StudioFXEngine();
