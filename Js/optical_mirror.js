/* =========================================================================
   SpatialSync — 1-Tap Pure-Black Optical Mirror Mode (45° Combiner Engine)
   Outputs pure #000000 OLED void + flipped, luminance-boosted holograms
   while keeping ChArUco AR & MediaPipe Hand Tracking alive in background.
   ========================================================================= */

import * as THREE from 'three';
import { $, toast } from './state.js';

const FLIP_MODES = [
  { id: 'flipY',  label: 'Flip Y',  sx: 1,  sy: -1 },
  { id: 'flipX',  label: 'Flip X',  sx: -1, sy: 1  },
  { id: 'flipXY', label: 'Flip XY', sx: -1, sy: -1 },
  { id: 'normal', label: 'Normal',  sx: 1,  sy: 1  }
];

const BOOST_MODES = [
  { id: 'std',  label: 'Boost: Std',  filter: 'contrast(1.12) saturate(1.18)' },
  { id: 'high', label: 'Boost: +45%', filter: 'brightness(1.45) contrast(1.28) saturate(1.32)' },
  { id: 'max',  label: 'Boost: +85%', filter: 'brightness(1.85) contrast(1.42) saturate(1.45)' }
];

const ZOOM_STEPS = [0.6, 0.8, 1.0, 1.2, 1.4];

class OpticalMirrorEngine {
  constructor() {
    this.active = false;
    this.flipIdx = 0;   // Default: Flip Y (45° tabletop / forehead visor)
    this.boostIdx = 2;  // Default: Max +85% for clear acrylic reflection
    this.zoomIdx = 2;   // Default: 100%

    this.scene = null;
    this.renderer = null;
    this.anchorGroup = null;
    this.onToggle = null;

    this.savedSceneBg = null;
    this.savedSceneFog = null;
    this.savedClearColor = new THREE.Color(0x000000);
    this.savedClearAlpha = 0;
    this.hiddenObjects = new Map();

    this.hudEl = null;
    this.dimTimer = null;
    this.cssInjected = false;
  }

  init({ scene, renderer, anchorGroup, onToggle } = {}) {
    if (scene) this.scene = scene;
    if (renderer) this.renderer = renderer;
    if (anchorGroup) this.anchorGroup = anchorGroup;
    if (onToggle) this.onToggle = onToggle;

    this._injectCSS();
    this._mountTriggers();
  }

  isActive() {
    return this.active;
  }

  _injectCSS() {
    if (this.cssInjected || $('optical-mirror-css')) return;
    this.cssInjected = true;
    const style = document.createElement('style');
    style.id = 'optical-mirror-css';
    style.textContent = `
      body.optical-mirror-on,
      body.optical-mirror-on #app-root {
        background: #000000 !important;
      }
      /* Keep #ar-video decoding invisibly so ChArUco + Hand AI stay live */
      body.optical-mirror-on #ar-video,
      body.optical-mirror-on #stereo-video-canvas {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      /* Hide all UI chrome so zero glare reflects onto the 45° acrylic */
      body.optical-mirror-on #top-hud,
      body.optical-mirror-on #bottom-drawer,
      body.optical-mirror-on #hud-tools-popover,
      body.optical-mirror-on #sim-cam-presets,
      body.optical-mirror-on #teaching-bar,
      body.optical-mirror-on #xr-action-bar,
      body.optical-mirror-on #ios-spatial-bar,
      body.optical-mirror-on #ar-touch-bar,
      body.optical-mirror-on #scan-banner,
      body.optical-mirror-on #toast-wrap,
      body.optical-mirror-on #peer-cam-monitor,
      body.optical-mirror-on #peer-layout-bar {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      body.optical-mirror-on #gl-canvas,
      body.optical-mirror-on #overlay-canvas {
        transform-origin: center center;
        transform: var(--om-transform, scaleY(-1));
        filter: var(--om-filter, brightness(1.85) contrast(1.42) saturate(1.45));
        transition: transform 0.18s ease, filter 0.18s ease;
      }
      #optical-mirror-hud {
        position: fixed;
        right: calc(12px + env(safe-area-inset-right, 0px));
        bottom: calc(12px + env(safe-area-inset-bottom, 0px));
        z-index: 990;
        display: none;
        align-items: center;
        gap: 5px;
        padding: 5px 8px;
        border-radius: 999px;
        background: rgba(8, 10, 14, 0.84);
        border: 1px solid rgba(56, 189, 248, 0.35);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.8);
        font-family: Inter, sans-serif;
        transition: opacity 0.35s ease;
      }
      #optical-mirror-hud.dimmed {
        opacity: 0.14;
      }
      #optical-mirror-hud button {
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.08);
        color: #e2e8f0;
        border-radius: 999px;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }
      #optical-mirror-hud button.exit-btn {
        background: rgba(244, 63, 94, 0.28);
        border-color: rgba(251, 113, 133, 0.5);
        color: #fecdd3;
      }
    `;
    document.head.appendChild(style);
  }

  _mountTriggers() {
    // 1. Quick Tools Grid Tile
    const grid = document.querySelector('#hud-tools-popover .tools-grid');
    if (grid && !$('btn-optical-mirror-tool')) {
      const tile = document.createElement('button');
      tile.id = 'btn-optical-mirror-tool';
      tile.type = 'button';
      tile.className = 'tool-tile';
      tile.innerHTML = `
        <svg class="ic" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="10" rx="3"/><path d="M10 17a2 2 0 0 1 4 0"/></svg>
        <span class="lbl">Optical Mirror</span>
      `;
      tile.addEventListener('click', () => {
        window.setToolsPopover?.(false);
        this.toggle();
      });
      grid.appendChild(tile);
    }

    // 2. Interact -> XR & Optics Card Button
    const xrSub = $('sub-int-xr');
    if (xrSub && !$('btn-panel-optical-mirror')) {
      const firstCard = xrSub.querySelector('.card');
      if (firstCard) {
        const row = document.createElement('div');
        row.className = 'row';
        row.innerHTML = `
          <button id="btn-panel-optical-mirror" type="button" class="btn sm crystal-switch indigo" style="width:100%;">
            👓 Optical Mirror Mode (45° Combiner): OFF
          </button>
        `;
        firstCard.appendChild(row);
        $('btn-panel-optical-mirror')?.addEventListener('click', () => this.toggle());
      }
    }
  }

  _ensureHUD() {
    if (this.hudEl) return;
    const el = document.createElement('div');
    el.id = 'optical-mirror-hud';
    el.innerHTML = `
      <button id="om-btn-flip" type="button">Flip Y</button>
      <button id="om-btn-boost" type="button">Boost: +85%</button>
      <button id="om-btn-zoom" type="button">100%</button>
      <button id="om-btn-exit" type="button" class="exit-btn">Exit</button>
    `;
    document.body.appendChild(el);
    this.hudEl = el;

    const wake = () => this._wakeHUD();
    el.addEventListener('pointerdown', wake);
    el.querySelector('#om-btn-flip')?.addEventListener('click', () => { this.cycleFlip(); wake(); });
    el.querySelector('#om-btn-boost')?.addEventListener('click', () => { this.cycleBoost(); wake(); });
    el.querySelector('#om-btn-zoom')?.addEventListener('click', () => { this.cycleZoom(); wake(); });
    el.querySelector('#om-btn-exit')?.addEventListener('click', () => this.setActive(false));

    // Wake HUD on any screen tap while in Mirror Mode
    window.addEventListener('pointerdown', () => {
      if (this.active) this._wakeHUD();
    }, { passive: true });
  }

  _wakeHUD() {
    if (!this.hudEl) return;
    this.hudEl.classList.remove('dimmed');
    clearTimeout(this.dimTimer);
    if (this.active) {
      this.dimTimer = setTimeout(() => {
        if (this.active && this.hudEl) this.hudEl.classList.add('dimmed');
      }, 2500);
    }
  }

  _applyOpticalCSSVars() {
    const f = FLIP_MODES[this.flipIdx] || FLIP_MODES[0];
    const b = BOOST_MODES[this.boostIdx] || BOOST_MODES[2];
    const z = ZOOM_STEPS[this.zoomIdx] || 1.0;

    document.documentElement.style.setProperty('--om-transform', `scale(${(f.sx * z).toFixed(2)}, ${(f.sy * z).toFixed(2)})`);
    document.documentElement.style.setProperty('--om-filter', b.filter);

    if (this.hudEl) {
      const fBtn = this.hudEl.querySelector('#om-btn-flip');
      const bBtn = this.hudEl.querySelector('#om-btn-boost');
      const zBtn = this.hudEl.querySelector('#om-btn-zoom');
      if (fBtn) fBtn.textContent = f.label;
      if (bBtn) bBtn.textContent = b.label;
      if (zBtn) zBtn.textContent = `${Math.round(z * 100)}%`;
    }
  }

  _suppressNonHologramScene() {
    this.hiddenObjects.clear();
    if (this.scene) {
      this.savedSceneBg = this.scene.background;
      this.savedSceneFog = this.scene.fog;
      this.scene.background = null;
      this.scene.fog = null;

      this.scene.traverse((obj) => {
        if (!obj || obj === this.scene || obj === this.anchorGroup) return;
        const name = (obj.name || '').toLowerCase();
        const isHelper = obj.isGridHelper || name.includes('studiofx') || name.includes('simboard') || name.includes('boardmesh') || name.includes('selectionring');
        if (isHelper && obj.visible) {
          this.hiddenObjects.set(obj, true);
          obj.visible = false;
        }
      });
    }
    if (this.renderer) {
      this.renderer.getClearColor(this.savedClearColor);
      this.savedClearAlpha = this.renderer.getClearAlpha();
      this.renderer.setClearColor(0x000000, 1);
    }
  }

  _restoreScene() {
    if (this.scene) {
      this.scene.background = this.savedSceneBg;
      this.scene.fog = this.savedSceneFog;
    }
    for (const [obj, wasVis] of this.hiddenObjects.entries()) {
      if (obj) obj.visible = wasVis;
    }
    this.hiddenObjects.clear();
    if (this.renderer) {
      this.renderer.setClearColor(this.savedClearColor, this.savedClearAlpha);
    }
  }

  _syncExternalButtons() {
    const tile = $('btn-optical-mirror-tool');
    if (tile) tile.classList.toggle('active', this.active);

    const panelBtn = $('btn-panel-optical-mirror');
    if (panelBtn) {
      panelBtn.classList.toggle('active', this.active);
      panelBtn.textContent = `👓 Optical Mirror Mode (45° Combiner): ${this.active ? 'ON' : 'OFF'}`;
    }
  }

  setActive(on) {
    const next = Boolean(on);
    if (next === this.active) return;
    this.active = next;

    this._injectCSS();
    this._ensureHUD();

    if (this.active) {
      this._suppressNonHologramScene();
      this._applyOpticalCSSVars();
      document.body.classList.add('optical-mirror-on');
      if (this.hudEl) this.hudEl.style.display = 'flex';
      this._wakeHUD();
    } else {
      document.body.classList.remove('optical-mirror-on');
      if (this.hudEl) this.hudEl.style.display = 'none';
      clearTimeout(this.dimTimer);
      this._restoreScene();
      toast('Exited Optical Mirror Mode', 'info');
    }

    this._syncExternalButtons();
    this.onToggle?.(this.active);
  }

  toggle() {
    this.setActive(!this.active);
  }

  cycleFlip() {
    this.flipIdx = (this.flipIdx + 1) % FLIP_MODES.length;
    this._applyOpticalCSSVars();
  }

  cycleBoost() {
    this.boostIdx = (this.boostIdx + 1) % BOOST_MODES.length;
    this._applyOpticalCSSVars();
  }

  cycleZoom() {
    this.zoomIdx = (this.zoomIdx + 1) % ZOOM_STEPS.length;
    this._applyOpticalCSSVars();
  }
}

export const OpticalMirror = new OpticalMirrorEngine();
