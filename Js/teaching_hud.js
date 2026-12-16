import * as THREE from 'three';
import { $, clamp, STATE, isHost, hooks } from './state.js';
import { TEACHING_MODELS_META, isTeachingModelId } from './teaching_models.js';

export const TeachingHUD = (() => {
  const sim = {
    playing: true,
    slowMo: 0.25,
    speed: 6000,
    showShell: true,
    showFlow: true,
    showLabels: true,
    activeModelId: 'motor',
    phase: 'Intake',
    stepDelta: 0
  };

  let barEl = null;
  let phaseEl = null;
  let domainEl = null;
  let speedValEl = null;
  let speedSlider = null;
  let btnPlay = null;
  let btnShell = null;
  let btnFlow = null;
  let btnLabels = null;
  let lastPhaseTxt = '';

  const _v3 = new THREE.Vector3();

  function injectStyles() {
    if ($('teaching-hud-styles')) return;
    const st = document.createElement('style');
    st.id = 'teaching-hud-styles';
    st.textContent = `
      #teaching-bar {
        position: fixed;
        top: 84px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 36;
        display: none;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 6px;
        max-width: min(94vw, 680px);
        padding: 6px 10px;
        border-radius: 16px;
        background: rgba(20, 23, 30, 0.80);
        border: 1px solid rgba(255, 255, 255, 0.16);
        backdrop-filter: blur(24px) saturate(165%);
        -webkit-backdrop-filter: blur(24px) saturate(165%);
        box-shadow: 0 14px 34px rgba(0, 0, 0, 0.50), inset 0 1px 0 rgba(255, 255, 255, 0.18);
        pointer-events: auto;
      }
      #teaching-bar .t-phase {
        padding: 3px 9px;
        border-radius: 8px;
        border: 1px solid rgba(56, 189, 248, 0.45);
        background: rgba(14, 165, 233, 0.16);
        color: #bae6fd;
        font-family: 'JetBrains Mono', monospace;
        font-size: 10.5px;
        font-weight: 700;
        min-width: 82px;
        text-align: center;
      }
      #teaching-bar .t-sep {
        width: 1px;
        height: 16px;
        background: rgba(255, 255, 255, 0.14);
      }
      #teaching-bar .t-slider {
        width: 84px;
        accent-color: #38bdf8;
        cursor: pointer;
      }
      #teaching-bar .t-speed-lbl {
        font-family: 'JetBrains Mono', monospace;
        font-size: 10.5px;
        color: #e2e8f0;
        min-width: 58px;
        text-align: right;
      }
      @media (max-width: 600px) {
        #teaching-bar { top: 76px; padding: 5px 8px; gap: 4px; }
        #teaching-bar .t-slider { width: 64px; }
      }
    `;
    document.head.appendChild(st);
  }

  function mountUI() {
    injectStyles();
    if ($('teaching-bar')) return;

    barEl = document.createElement('div');
    barEl.id = 'teaching-bar';
    barEl.innerHTML = `
      <span id="teach-domain" class="badge cyan" style="font-size:9.5px;">Engineering</span>
      <span id="teach-phase" class="t-phase">Intake</span>
      <span class="t-sep"></span>
      <button id="btn-teach-prev" class="btn sm host-only" type="button" title="Step Back" style="padding:4px 7px;">⏮</button>
      <button id="btn-teach-play" class="btn sm primary host-only" type="button" style="padding:4px 9px;">⏸</button>
      <button id="btn-teach-next" class="btn sm host-only" type="button" title="Step Forward" style="padding:4px 7px;">⏭</button>
      <span class="t-sep host-only"></span>
      <button class="btn sm teach-slow host-only" data-slow="0.1" type="button" style="padding:4px 7px;">1/10</button>
      <button class="btn sm teach-slow active host-only" data-slow="0.25" type="button" style="padding:4px 7px;">1/4</button>
      <button class="btn sm teach-slow host-only" data-slow="1" type="button" style="padding:4px 7px;">1x</button>
      <input id="sl-teach-speed" class="t-slider host-only" type="range" min="1000" max="12000" step="250" value="6000" />
      <span id="val-teach-speed" class="t-speed-lbl">6000 rpm</span>
      <span class="t-sep"></span>
      <button id="btn-teach-shell" class="btn sm active host-only" type="button" style="padding:4px 8px;">X-Ray</button>
      <button id="btn-teach-flow" class="btn sm active host-only" type="button" style="padding:4px 8px;">Flow</button>
      <button id="btn-teach-labels" class="btn sm active" type="button" style="padding:4px 8px;">Labels</button>
    `;

    barEl.addEventListener('beforexrselect', (e) => e.preventDefault());
    $('app-root')?.appendChild(barEl);

    phaseEl = $('teach-phase');
    domainEl = $('teach-domain');
    speedValEl = $('val-teach-speed');
    speedSlider = $('sl-teach-speed');
    btnPlay = $('btn-teach-play');
    btnShell = $('btn-teach-shell');
    btnFlow = $('btn-teach-flow');
    btnLabels = $('btn-teach-labels');

    btnPlay?.addEventListener('click', () => {
      if (!isHost()) return;
      sim.playing = !sim.playing;
      updateUI();
      hooks.syncRoomState?.();
    });

    $('btn-teach-prev')?.addEventListener('click', () => {
      if (!isHost()) return;
      sim.playing = false;
      sim.stepDelta -= 0.35;
      updateUI();
      hooks.syncRoomState?.();
    });

    $('btn-teach-next')?.addEventListener('click', () => {
      if (!isHost()) return;
      sim.playing = false;
      sim.stepDelta += 0.35;
      updateUI();
      hooks.syncRoomState?.();
    });

    barEl.querySelectorAll('.teach-slow').forEach((b) => {
      b.addEventListener('click', () => {
        if (!isHost()) return;
        sim.slowMo = parseFloat(b.dataset.slow) || 0.25;
        updateUI();
        hooks.syncRoomState?.();
      });
    });

    speedSlider?.addEventListener('input', (e) => {
      if (!isHost()) return;
      sim.speed = parseFloat(e.target.value);
      updateUI();
      hooks.syncRoomState?.();
    });

    btnShell?.addEventListener('click', () => {
      if (!isHost()) return;
      sim.showShell = !sim.showShell;
      updateUI();
      hooks.syncRoomState?.();
    });

    btnFlow?.addEventListener('click', () => {
      if (!isHost()) return;
      sim.showFlow = !sim.showFlow;
      updateUI();
      hooks.syncRoomState?.();
    });

    btnLabels?.addEventListener('click', () => {
      sim.showLabels = !sim.showLabels;
      updateUI();
      if (isHost()) hooks.syncRoomState?.();
    });

    updateUI();
  }

  function syncFromSelected(selObj) {
    const isTeach = Boolean(selObj && selObj.kind === 'preset' && isTeachingModelId(selObj.modelId));
    const show = isTeach && !STATE.inLobby && STATE.mode !== 'vr';
    if (barEl) barEl.style.display = show ? 'flex' : 'none';
    if (!isTeach) return;

    if (sim.activeModelId !== selObj.modelId) {
      sim.activeModelId = selObj.modelId;
      const meta = TEACHING_MODELS_META[selObj.modelId];
      if (meta) {
        sim.speed = meta.defaultSpeed;
        if (speedSlider) {
          speedSlider.min = meta.minSpeed;
          speedSlider.max = meta.maxSpeed;
          speedSlider.step = meta.step;
          speedSlider.value = sim.speed;
        }
      }
      updateUI();
    }
  }

  function setPhaseText(phase) {
    sim.phase = phase || '';
    if (phaseEl && phase !== lastPhaseTxt) {
      lastPhaseTxt = phase;
      phaseEl.textContent = phase;
    }
  }

  function updateUI() {
    const meta = TEACHING_MODELS_META[sim.activeModelId] || TEACHING_MODELS_META.motor;
    if (domainEl) domainEl.textContent = meta.domain;
    if (btnPlay) {
      btnPlay.textContent = sim.playing ? '⏸' : '▶';
      btnPlay.classList.toggle('primary', sim.playing);
      btnPlay.classList.toggle('emerald', !sim.playing);
    }
    if (speedSlider) {
      speedSlider.min = meta.minSpeed;
      speedSlider.max = meta.maxSpeed;
      speedSlider.step = meta.step;
      speedSlider.value = clamp(sim.speed, meta.minSpeed, meta.maxSpeed);
    }
    if (speedValEl) speedValEl.textContent = `${Math.round(sim.speed)} ${meta.unit}`;
    barEl?.querySelectorAll('.teach-slow').forEach((b) => {
      b.classList.toggle('active', Math.abs(parseFloat(b.dataset.slow) - sim.slowMo) < 0.02);
    });
    btnShell?.classList.toggle('active', sim.showShell);
    btnFlow?.classList.toggle('active', sim.showFlow);
    btnLabels?.classList.toggle('active', sim.showLabels);
  }

  function relaxVerticalPositions(items, minY, maxY, minGap = 24) {
    items.sort((a, b) => a.sy - b.sy);
    for (let i = 0; i < items.length; i++) {
      items[i].ly = clamp(items[i].sy, minY, maxY);
      if (i > 0 && items[i].ly - items[i - 1].ly < minGap) {
        items[i].ly = items[i - 1].ly + minGap;
      }
    }
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].ly > maxY) items[i].ly = maxY;
      if (i < items.length - 1 && items[i + 1].ly - items[i].ly < minGap) {
        items[i].ly = items[i + 1].ly - minGap;
      }
    }
  }

  function drawCallouts2D(ctx, canvas, teachingRuntime, activeCam, anchorVisible) {
    if (!sim.showLabels || !teachingRuntime || !anchorVisible || STATE.mode === 'vr' || STATE.inLobby) return;
    const anchors = teachingRuntime.getAnchors?.();
    if (!anchors || !anchors.length || !activeCam) return;

    const cw = canvas.width;
    const ch = canvas.height;
    if (!cw || !ch) return;

    const cx = cw * 0.5;
    const leftItems = [];
    const rightItems = [];

    for (let i = 0; i < anchors.length; i++) {
      const node = anchors[i];
      node.getWorldPosition(_v3);
      _v3.project(activeCam);
      if (_v3.z < -1 || _v3.z > 1) continue;

      const sx = (_v3.x * 0.5 + 0.5) * cw;
      const sy = (-_v3.y * 0.5 + 0.5) * ch;
      if (sx < 10 || sx > cw - 10 || sy < 70 || sy > ch - 80) continue;

      const entry = {
        sx, sy, ly: sy,
        num: node.userData?.num || (i + 1),
        label: node.userData?.label || ''
      };
      if (sx < cx) leftItems.push(entry);
      else rightItems.push(entry);
    }

    const minY = Math.max(132, ch * 0.19);
    const maxY = Math.min(ch - 104, ch * 0.80);
    relaxVerticalPositions(leftItems, minY, maxY, 24);
    relaxVerticalPositions(rightItems, minY, maxY, 24);

    const padX = Math.max(16, Math.min(48, cw * 0.045));
    const badgeR = 9;

    ctx.save();
    ctx.font = '600 11.5px Inter, sans-serif';
    ctx.textBaseline = 'middle';

    const drawSide = (items, isLeft) => {
      for (const it of items) {
        const textW = ctx.measureText(it.label).width;
        const badgeX = isLeft
          ? Math.min(it.sx - 28, padX + textW + 18)
          : Math.max(it.sx + 28, cw - padX - textW - 18);
        const elbowX = isLeft ? Math.max(badgeX + 16, it.sx - 14) : Math.min(badgeX - 16, it.sx + 14);

        // Leader line
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.58)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(it.sx, it.sy);
        ctx.lineTo(elbowX, it.ly);
        ctx.lineTo(isLeft ? badgeX + badgeR : badgeX - badgeR, it.ly);
        ctx.stroke();

        // Anchor dot on 3D part
        ctx.beginPath();
        ctx.arc(it.sx, it.sy, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fill();

        // Numbered badge circle
        ctx.beginPath();
        ctx.arc(badgeX, it.ly, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
        ctx.lineWidth = 1.1;
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(it.num), badgeX, it.ly + 0.5);

        // Label text with subtle dark pill backing for AR readability
        ctx.font = '600 11.5px Inter, sans-serif';
        const tx = isLeft ? badgeX - badgeR - 7 : badgeX + badgeR + 7;
        ctx.textAlign = isLeft ? 'right' : 'left';
        const bgX = isLeft ? tx - textW - 6 : tx - 4;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.68)';
        ctx.fillRect(bgX, it.ly - 9, textW + 10, 18);
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(it.label, tx, it.ly + 0.5);
      }
    };

    drawSide(leftItems, true);
    drawSide(rightItems, false);
    ctx.restore();
  }

  function consumeStepDelta() {
    const d = sim.stepDelta;
    sim.stepDelta = 0;
    return d;
  }

  function exportSyncState() {
    return {
      playing: sim.playing,
      slowMo: sim.slowMo,
      speed: sim.speed,
      showShell: sim.showShell,
      showFlow: sim.showFlow,
      showLabels: sim.showLabels
    };
  }

  function applyRemoteState(r) {
    if (!r) return;
    if (typeof r.playing === 'boolean') sim.playing = r.playing;
    if (Number.isFinite(r.slowMo)) sim.slowMo = r.slowMo;
    if (Number.isFinite(r.speed)) sim.speed = r.speed;
    if (typeof r.showShell === 'boolean') sim.showShell = r.showShell;
    if (typeof r.showFlow === 'boolean') sim.showFlow = r.showFlow;
    updateUI();
  }

  function setControl(patch = {}) {
    Object.assign(sim, patch);
    updateUI();
    if (isHost()) hooks.syncRoomState?.();
  }

  return {
    mountUI,
    syncFromSelected,
    setPhaseText,
    drawCallouts2D,
    consumeStepDelta,
    exportSyncState,
    applyRemoteState,
    setControl,
    getState: () => sim
  };
})();
