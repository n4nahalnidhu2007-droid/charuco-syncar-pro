/* =========================================================================
   SpatialSync — Liquid Glass Physics, Magnetic Lens & Stage Cinema Mode
   Lightweight, GPU-friendly UI controller (zero impact on 60 FPS WebGL).
   ========================================================================= */

import { $, toast } from './state.js';

function initMagneticDock(container, itemSelector) {
  if (!container || container.dataset.lensInit) return;
  container.dataset.lensInit = '1';
  container.classList.add('has-lens');

  const lens = document.createElement('div');
  lens.className = 'magnetic-lens';
  container.insertBefore(lens, container.firstChild);

  const sync = () => {
    const active = container.querySelector(`${itemSelector}.active`);
    if (!active || active.offsetWidth === 0) {
      lens.style.opacity = '0';
      return;
    }
    lens.style.opacity = '1';
    lens.style.width = `${active.offsetWidth}px`;
    lens.style.transform = `translateX(${active.offsetLeft}px)`;
  };

  container.addEventListener('click', () => requestAnimationFrame(sync));
  window.addEventListener('resize', sync);
  window.addEventListener('spatialsync:ui-change', () => requestAnimationFrame(sync));

  const mo = new MutationObserver(() => requestAnimationFrame(sync));
  mo.observe(container, { attributes: true, subtree: true, attributeFilter: ['class'] });

  requestAnimationFrame(sync);
}

function initLiquidSliders() {
  let tip = $('liquid-range-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'liquid-range-tip';
    document.body.appendChild(tip);
  }

  let hideTimer = null;

  const updateSliderFill = (inp) => {
    const min = parseFloat(inp.min || '0');
    const max = parseFloat(inp.max || '100');
    const val = parseFloat(inp.value || '0');
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    inp.style.setProperty('--val-pct', `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
  };

  const showTip = (inp) => {
    const rect = inp.getBoundingClientRect();
    const min = parseFloat(inp.min || '0');
    const max = parseFloat(inp.max || '100');
    const val = parseFloat(inp.value || '0');
    const ratio = max > min ? (val - min) / (max - min) : 0;
    const x = rect.left + 9 + ratio * Math.max(0, rect.width - 18);
    const valSpan = inp.parentElement?.querySelector('.sl-val');
    tip.textContent = valSpan ? valSpan.textContent : inp.value;
    tip.style.left = `${x}px`;
    tip.style.top = `${rect.top}px`;
    tip.classList.add('show');

    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => tip.classList.remove('show'), 750);
  };

  const bindAll = () => {
    document.querySelectorAll('input[type="range"]').forEach((inp) => {
      updateSliderFill(inp);
      if (inp.dataset.liquidBound) return;
      inp.dataset.liquidBound = '1';
      inp.addEventListener('input', () => {
        updateSliderFill(inp);
        showTip(inp);
      });
      inp.addEventListener('pointerdown', () => showTip(inp));
    });
  };

  bindAll();
  window.addEventListener('spatialsync:ui-change', bindAll);
}

function initPointerSpecularSheen() {
  let rafPending = false;
  let lastX = 0;
  let lastY = 0;

  window.addEventListener('pointermove', (e) => {
    lastX = e.clientX;
    lastY = e.clientY;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const box = document.querySelector('#drawer-body:not(.hidden)') || document.querySelector('.drawer-box');
      if (!box) return;
      const r = box.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const mx = ((lastX - r.left) / r.width) * 100;
      const my = ((lastY - r.top) / r.height) * 100;
      document.documentElement.style.setProperty('--mx', `${mx.toFixed(1)}%`);
      document.documentElement.style.setProperty('--my', `${my.toFixed(1)}%`);
    });
  }, { passive: true });
}

function mountCinemaModeButton() {
  const hudRight = document.querySelector('.hud-right');
  if (!hudRight || $('btn-cinema-mode')) return;

  const btn = document.createElement('button');
  btn.id = 'btn-cinema-mode';
  btn.type = 'button';
  btn.className = 'hud-pill';
  btn.title = 'Stage Cinema Mode (Hide UI for Demos)';
  btn.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  btn.addEventListener('beforexrselect', (e) => e.preventDefault());

  btn.addEventListener('click', () => {
    const on = document.body.classList.toggle('cinema-mode');
    btn.classList.toggle('active', on);
    if (on) toast('Cinema Mode ON — tap the Eye icon to restore UI', 'info');
  });

  hudRight.insertBefore(btn, $('btn-tools-menu') || null);
}

function initSmartARAutoCollapse() {
  const collapseDrawer = () => {
    const body = $('drawer-body');
    const toggle = $('btn-drawer-toggle');
    if (body && !body.classList.contains('hidden')) {
      body.classList.add('hidden');
      toggle?.classList.add('collapsed');
    }
  };
  ['btn-mode-ar', 'btn-mode-vr', 'btn-mode-xr'].forEach((id) => {
    $(id)?.addEventListener('click', () => setTimeout(collapseDrawer, 140));
  });
}

function bootLiquidUI() {
  document.querySelectorAll('.seg').forEach((seg) => initMagneticDock(seg, 'button'));
  const tabDock = $('drawer-tabs');
  if (tabDock) initMagneticDock(tabDock, '.tab-btn');
  document.querySelectorAll('.sub-pills').forEach((bar) => initMagneticDock(bar, '.sub-pill'));

  initLiquidSliders();
  initPointerSpecularSheen();
  mountCinemaModeButton();
  initSmartARAutoCollapse();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootLiquidUI);
} else {
  bootLiquidUI();
}
