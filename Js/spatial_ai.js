import * as THREE from 'three';
import {
  $, clamp, wrapDeg, toast,
  STATE, isHost, isARTrackingMode, getSelectedObj, highlightGestureCard, hooks
} from './state.js';
import {
  glCanvas, ovCanvas, ovCtx, camVideo, camera,
  handOcclGroup, handJointMeshes,
  parseText3D, addSceneObject, syncSlidersFromSelected,
  ensureCameraRunning, stopCameraStream, applySimCameraPip,
  rotateObjectCameraRelative, bakeAutoSpinIfNeeded, updateEditHintPill
} from './scene3d.js';

const PAGE_TITLES = ['1/3 Controls', '2/3 Quick Spawn', '3/3 3D Keyboard'];

// Update Tab 5 Visual Gesture Guide labels to match Index Laser Cursor + 3D Hand Edit
(function syncGuideLabels() {
  const clickCard = document.querySelector('.gest-card[data-gest="PANEL_CLICK"]');
  if (clickCard) {
    clickCard.innerHTML = '<div class="gest-ico">👆🎯</div><div><b>Index Laser Cursor + Pinch / Hover</b><div class="muted">Point index finger to steer cursor across panel; quick-pinch (anti-slip) or hold 0.65s to click.</div></div>';
  }
  const dragCard = document.querySelector('.gest-card[data-gest="PANEL_DRAG"]');
  if (dragCard) {
    dragCard.innerHTML = '<div class="gest-ico">🤏🪟</div><div><b>Titlebar Pinch-Drag</b><div class="muted">Point cursor at top titlebar, pinch &amp; hold, and glide panel smoothly in 3D space.</div></div>';
  }
  const pinchCard = document.querySelector('.gest-card[data-gest="PINCH"]');
  if (pinchCard) {
    pinchCard.innerHTML = '<div class="gest-ico">🤏🔄</div><div><b>Pinch (3D Rotate / AR Move)</b><div class="muted">In 3D View: pinch &amp; move hand to rotate in full 3D. In AR View: slides object across board (X/Z).</div></div>';
  }
})();

/* =========================================================================
   1. 3-PAGE EASY-CLICK AR SPATIAL PANELS + INDEX-FINGER LASER CURSOR
   ========================================================================= */
export const SpatialOS = (() => {
  const root = new THREE.Group();
  root.visible = false;
  camera.add(root);

  const panelGroup = new THREE.Group();
  panelGroup.position.set(0, 0.01, -0.56);
  root.add(panelGroup);

  const targetPos = new THREE.Vector3(0, 0.01, -0.56);
  let targetScale = 1.0;

  const raycaster = new THREE.Raycaster();
  const ptrNdc = new THREE.Vector2();
  const cv = document.createElement('canvas');
  cv.width = 700;
  cv.height = 460;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;

  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.305),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true })
  );
  panelGroup.add(mesh);

  let buttons = [];
  const titlebarRect = { x: 16, y: 12, w: 468, h: 66 };
  let hoveredBtn = null;
  let hoveringTitlebar = false;
  let downPos = null;

  const cursor = {
    visible: false,
    x: 350, y: 230, tx: 350, ty: 230,
    locked: false, dragging: false,
    hoverProg: 0, hoverBtnId: null, hoverStartTs: 0, hoverCooldownUntil: 0,
    rippleX: 350, rippleY: 230, rippleUntil: 0,
    lastDrawTs: 0, dirty: true
  };

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }

  function drawButton(b, hovId) {
    buttons.push(b);
    const hot = hovId === b.id;
    ctx.fillStyle = b.danger
      ? (hot ? '#f43f5e' : 'rgba(244,63,94,0.32)')
      : b.primary
        ? (hot ? '#67e8f9' : '#22d3ee')
        : (hot ? '#22d3ee' : 'rgba(30,41,59,0.95)');
    roundRect(b.x, b.y, b.w, b.h, b.r || 14);
    ctx.fill();
    ctx.strokeStyle = hot ? '#ffffff' : 'rgba(148,163,184,0.45)';
    ctx.lineWidth = hot ? 3.5 : 1.8;
    ctx.stroke();
    ctx.fillStyle = (hot || b.primary) ? '#04131c' : '#f8fafc';
    ctx.font = `700 ${b.fs || 19}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.label, b.x + b.w * 0.5, b.y + b.h * 0.5);
  }

  function hitTestPixels(px, py, magnetic = true) {
    const pad = 10;
    for (const b of buttons) {
      if (px >= b.x - pad && px <= b.x + b.w + pad && py >= b.y - pad && py <= b.y + b.h + pad) {
        return { btn: b, titlebar: false };
      }
    }
    const tr = titlebarRect;
    if (px >= tr.x && px <= tr.x + tr.w && py >= tr.y && py <= tr.y + tr.h) {
      return { btn: null, titlebar: true };
    }
    if (magnetic && buttons.length) {
      let best = null, bestD = 36;
      for (const b of buttons) {
        const cx = clamp(px, b.x, b.x + b.w);
        const cy = clamp(py, b.y, b.y + b.h);
        const d = Math.hypot(px - cx, py - cy);
        if (d < bestD) { bestD = d; best = b; }
      }
      if (best) return { btn: best, titlebar: false };
    }
    return { btn: null, titlebar: false };
  }

  function redraw(hovId = hoveredBtn?.id || null, now = performance.now()) {
    buttons = [];
    ctx.clearRect(0, 0, cv.width, cv.height);

    ctx.fillStyle = 'rgba(7, 13, 26, 0.93)';
    roundRect(4, 4, cv.width - 8, cv.height - 8, 24);
    ctx.fill();
    ctx.strokeStyle = (cursor.dragging || hoveringTitlebar) ? '#34d399' : 'rgba(34, 211, 238, 0.75)';
    ctx.lineWidth = (cursor.dragging || hoveringTitlebar) ? 5 : 3.5;
    ctx.stroke();

    ctx.fillStyle = (cursor.dragging || hoveringTitlebar) ? 'rgba(52, 211, 153, 0.28)' : 'rgba(30, 41, 59, 0.78)';
    roundRect(titlebarRect.x, titlebarRect.y, titlebarRect.w, titlebarRect.h, 16);
    ctx.fill();
    ctx.fillStyle = '#67e8f9';
    ctx.font = '700 20px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`≡  AR Panel  •  ${PAGE_TITLES[STATE.arPanelPage]}`, 32, 34);
    const sel = getSelectedObj();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 14px "JetBrains Mono", monospace';
    ctx.fillText(
      cursor.dragging
        ? 'Moving AR Panel — Release Pinch to Drop'
        : hoveringTitlebar
          ? 'Pinch & Hold Here to Drag Panel'
          : (sel ? `Selected: ${sel.name} | ${sel.sc.toFixed(2)}x | ${Math.round(sel.ry)}°` : 'No object selected'),
      32, 59
    );

    drawButton({ id: 'pgPrev', label: '◀', x: 492, y: 21, w: 54, h: 46, fs: 18 }, hovId);
    drawButton({ id: 'pgNext', label: '▶', x: 554, y: 21, w: 54, h: 46, fs: 18 }, hovId);
    drawButton({ id: 'close',  label: '✕', x: 616, y: 21, w: 54, h: 46, fs: 18, danger: true }, hovId);

    if (STATE.arPanelPage === 0) {
      [
        { id: 'rotL',  label: '↺ Rot -20°', x: 24,  y: 98,  w: 206, h: 72 },
        { id: 'rotR',  label: '↻ Rot +20°', x: 247, y: 98,  w: 206, h: 72 },
        { id: 'spin',  label: sel?.spin ? '⏸ Pause Spin' : '▶ Auto-Spin', x: 470, y: 98, w: 206, h: 72 },
        { id: 'scDn',  label: '− Smaller',  x: 24,  y: 188, w: 206, h: 72 },
        { id: 'scUp',  label: '+ Bigger',   x: 247, y: 188, w: 206, h: 72 },
        { id: 'exp',   label: sel?.ex > 0.5 ? 'Assemble' : '💥 Explode', x: 470, y: 188, w: 206, h: 72 },
        { id: 'wire',  label: sel?.wf ? 'Solid View' : '🕸 Wireframe', x: 24, y: 278, w: 206, h: 72 },
        { id: 'reset', label: '⟲ Reset Obj', x: 247, y: 278, w: 206, h: 72 },
        { id: 'goKb',  label: '⌨️ Keyboard', x: 470, y: 278, w: 206, h: 72, primary: true }
      ].forEach((b) => drawButton(b, hovId));
    } else if (STATE.arPanelPage === 1) {
      [
        { id: 'sp_gyro',     label: '+ Gyro-Core',  x: 24,  y: 98,  w: 206, h: 76 },
        { id: 'sp_pavilion', label: '+ Pavilion',   x: 247, y: 98,  w: 206, h: 76 },
        { id: 'sp_atom',     label: '+ Solar Atom', x: 470, y: 98,  w: 206, h: 76 },
        { id: 'sp_drone',    label: '+ Cyber Drone', x: 24, y: 192, w: 206, h: 76 },
        { id: 'sp_sphere',   label: '+ Red Sphere', x: 247, y: 192, w: 206, h: 76 },
        { id: 'sp_cube',     label: '+ Glass Cube', x: 470, y: 192, w: 206, h: 76 },
        { id: 'sp_rocket',   label: '+ Gold Rocket', x: 24, y: 286, w: 316, h: 66, primary: true },
        { id: 'sp_tree',     label: '+ Pine Tree',   x: 360, y: 286, w: 316, h: 66 }
      ].forEach((b) => drawButton(b, hovId));
    } else {
      ctx.fillStyle = 'rgba(6, 10, 20, 0.92)';
      roundRect(22, 92, 524, 48, 12);
      ctx.fill();
      ctx.strokeStyle = 'rgba(148,163,184,0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 18px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText((STATE.arTypedText || 'Type shape (e.g. red cube)...') + '|', 34, 116);

      drawButton({ id: 'kb_go', label: '✨ Create', x: 556, y: 92, w: 120, h: 48, fs: 17, primary: true }, hovId);

      const rows = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
      rows.forEach((row, ri) => {
        const kw = 58, kh = 54, gap = 7;
        const rowW = row.length * (kw + gap) - gap;
        const sx = (cv.width - rowW) * 0.5, sy = 152 + ri * 62;
        for (let ci = 0; ci < row.length; ci++) {
          const ch = row[ci];
          drawButton({ id: 'k_' + ch, key: ch, label: ch, x: sx + ci * (kw + gap), y: sy, w: kw, h: kh, fs: 20, r: 10 }, hovId);
        }
      });
      drawButton({ id: 'k_SPC', label: 'SPACE', x: 112, y: 340, w: 260, h: 48, fs: 16, r: 10 }, hovId);
      drawButton({ id: 'k_DEL', label: '⌫ DEL', x: 384, y: 340, w: 120, h: 48, fs: 16, r: 10 }, hovId);
      drawButton({ id: 'k_CLR', label: 'CLEAR', x: 516, y: 340, w: 112, h: 48, fs: 16, r: 10, danger: true }, hovId);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 14px Inter, sans-serif';
    ctx.fillText('👆 Point to Aim  •  🤏 Pinch or Hold 0.65s to Click  •  🖐️ Depth / Swipe Page', cv.width * 0.5, 424);

    if (now < cursor.rippleUntil) {
      const t = 1 - (cursor.rippleUntil - now) / 260;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cursor.rippleX, cursor.rippleY, 14 + t * 36, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(52, 211, 153, ${(1 - t).toFixed(2)})`;
      ctx.lineWidth = 4 * (1 - t) + 1;
      ctx.stroke();
      ctx.restore();
    }

    if (cursor.visible && STATE.gazePinchOn) {
      const cx = cursor.x, cy = cursor.y;
      const accent = cursor.dragging ? '#34d399' : (cursor.locked ? '#fbbf24' : (hoveredBtn ? '#34d399' : '#22d3ee'));
      ctx.save();
      const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 28);
      grad.addColorStop(0, 'rgba(34, 211, 238, 0.55)');
      grad.addColorStop(1, 'rgba(34, 211, 238, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(cx, cy, 28, 0, Math.PI * 2); ctx.fill();

      ctx.beginPath(); ctx.arc(cx, cy, 17, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'; ctx.lineWidth = 2.2; ctx.stroke();

      if (cursor.hoverProg > 0.02 && hoveredBtn && STATE.gazeDwellOn) {
        ctx.beginPath();
        ctx.arc(cx, cy, 17, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * cursor.hoverProg);
        ctx.strokeStyle = '#34d399'; ctx.lineWidth = 4.5; ctx.lineCap = 'round'; ctx.stroke();
      }

      ctx.beginPath(); ctx.arc(cx, cy, cursor.locked ? 8.5 : 7, 0, Math.PI * 2);
      ctx.fillStyle = accent; ctx.fill();
      ctx.strokeStyle = '#04131c'; ctx.lineWidth = 2; ctx.stroke();
      ctx.restore();
    }

    if ($('ar-page-badge')) $('ar-page-badge').textContent = `Page ${STATE.arPanelPage + 1}/3`;
    tex.needsUpdate = true;
    cursor.dirty = false;
    cursor.lastDrawTs = now;
  }

  function hitTestNDC(nx, ny) {
    if (!STATE.arScreenOn) return { btn: null, titlebar: false, px: 350, py: 230 };
    ptrNdc.set(nx, ny);
    raycaster.setFromCamera(ptrNdc, camera);
    const hits = raycaster.intersectObject(mesh, false);
    if (!hits.length || !hits[0].uv) return { btn: null, titlebar: false, px: 350, py: 230 };
    const px = hits[0].uv.x * cv.width;
    const py = (1 - hits[0].uv.y) * cv.height;
    return { ...hitTestPixels(px, py, true), px, py };
  }

  function setPage(idx) {
    STATE.arPanelPage = ((idx % 3) + 3) % 3;
    hoveredBtn = null; cursor.hoverBtnId = null; cursor.hoverProg = 0;
    redraw(null);
  }

  function triggerButton(b, rx = cursor.x, ry = cursor.y) {
    if (!b || !isHost()) return;
    const now = performance.now();
    cursor.rippleX = rx; cursor.rippleY = ry; cursor.rippleUntil = now + 260;

    const sel = getSelectedObj();
    if (b.id === 'pgPrev') setPage(STATE.arPanelPage - 1);
    else if (b.id === 'pgNext') setPage(STATE.arPanelPage + 1);
    else if (b.id === 'goKb') setPage(2);
    else if (b.id === 'close') { toggleARScreen(); return; }
    else if (b.id === 'rotL' && sel) { sel.ry = wrapDeg(sel.ry - 20); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'rotR' && sel) { sel.ry = wrapDeg(sel.ry + 20); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'spin' && sel) { sel.spin = !sel.spin; syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'scDn' && sel) { sel.sc = clamp(+(sel.sc - 0.15).toFixed(2), 0.3, 2.5); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'scUp' && sel) { sel.sc = clamp(+(sel.sc + 0.15).toFixed(2), 0.3, 2.5); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'exp' && sel) { sel.ex = sel.ex > 0.5 ? 0 : 1; syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'wire' && sel) { sel.wf = !sel.wf; $('btn-wire')?.click(); }
    else if (b.id === 'reset' && sel) { Object.assign(sel, { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, sc: 1, ex: 0 }); syncSlidersFromSelected(); hooks.syncRoomState(); }
    else if (b.id === 'sp_gyro') addSceneObject({ kind: 'preset', modelId: 'gyro', name: 'Gyro-Core' });
    else if (b.id === 'sp_pavilion') addSceneObject({ kind: 'preset', modelId: 'pavilion', name: 'Pavilion' });
    else if (b.id === 'sp_atom') addSceneObject({ kind: 'preset', modelId: 'atom', name: 'Solar Atom' });
    else if (b.id === 'sp_drone') addSceneObject({ kind: 'preset', modelId: 'drone', name: 'Cyber Drone' });
    else if (b.id === 'sp_sphere') addSceneObject({ kind: 'text3d', name: 'Red Sphere', modelId: 'sphere', spec: { shape: 'sphere', mat: 'matte' }, color: '#ef4444', spin: false });
    else if (b.id === 'sp_cube') addSceneObject({ kind: 'text3d', name: 'Glass Cube', modelId: 'cube', spec: { shape: 'cube', mat: 'glass' }, color: '#22d3ee', spin: false });
    else if (b.id === 'sp_rocket') addSceneObject({ kind: 'text3d', name: 'Gold Rocket', modelId: 'rocket', spec: { shape: 'rocket', mat: 'metal' }, color: '#fbbf24', spin: false });
    else if (b.id === 'sp_tree') addSceneObject({ kind: 'text3d', name: 'Pine Tree', modelId: 'tree', spec: { shape: 'tree', mat: 'matte' }, color: '#10b981', spin: false });
    else if (b.id === 'k_SPC') STATE.arTypedText += ' ';
    else if (b.id === 'k_DEL') STATE.arTypedText = STATE.arTypedText.slice(0, -1);
    else if (b.id === 'k_CLR') STATE.arTypedText = '';
    else if (b.id === 'kb_go') {
      const parsed = parseText3D(STATE.arTypedText);
      if (parsed) {
        addSceneObject({ kind: 'text3d', name: parsed.label, modelId: parsed.shape, spec: parsed, color: parsed.color, sc: parsed.sc, wf: parsed.wf, spin: false });
        STATE.arTypedText = '';
      } else toast('Try: red sphere, glass cube, rocket, table', 'warn');
    } else if (b.key) {
      STATE.arTypedText = (STATE.arTypedText + b.key.toLowerCase()).slice(0, 28);
    }
    redraw(hoveredBtn?.id || null, now);
  }

  glCanvas.addEventListener('pointerdown', (e) => {
    if (!STATE.arScreenOn) return;
    downPos = { x: e.clientX, y: e.clientY };
  });
  glCanvas.addEventListener('pointerup', (e) => {
    if (!STATE.arScreenOn || !downPos) return;
    const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
    downPos = null;
    if (moved < 14) {
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -(e.clientY / window.innerHeight) * 2 + 1;
      const hit = hitTestNDC(nx, ny);
      if (hit.btn) triggerButton(hit.btn, hit.px, hit.py);
    }
  });

  function setFingerCursor(normX, normY, { freeze = false, dragging = false } = {}) {
    cursor.visible = true; cursor.locked = freeze; cursor.dragging = dragging;
    if (!freeze) {
      const u = clamp((normX - 0.16) / 0.68, 0, 1);
      const v = clamp((normY - 0.16) / 0.68, 0, 1);
      cursor.tx = u * cv.width; cursor.ty = v * cv.height;
    }
    cursor.dirty = true;
  }

  function hideFingerCursor() {
    if (!cursor.visible) return;
    cursor.visible = false; cursor.locked = false; cursor.dragging = false;
    cursor.hoverProg = 0; cursor.hoverBtnId = null; hoveredBtn = null; hoveringTitlebar = false;
    redraw(null);
  }

  function updateGaze(now) {
    if (!STATE.arScreenOn) return;
    if (cursor.visible && STATE.gazePinchOn) {
      const dist = Math.hypot(cursor.tx - cursor.x, cursor.ty - cursor.y);
      const alpha = cursor.locked ? 0 : (dist > 45 ? 0.42 : 0.24);
      if (alpha > 0) {
        cursor.x += (cursor.tx - cursor.x) * alpha;
        cursor.y += (cursor.ty - cursor.y) * alpha;
        cursor.dirty = true;
      }

      if (!cursor.locked && !cursor.dragging) {
        const hit = hitTestPixels(cursor.x, cursor.y, true);
        if ((hit.btn?.id || null) !== (hoveredBtn?.id || null) || hit.titlebar !== hoveringTitlebar) {
          hoveredBtn = hit.btn; hoveringTitlebar = hit.titlebar;
          cursor.hoverBtnId = hit.btn?.id || null;
          cursor.hoverStartTs = now; cursor.hoverProg = 0; cursor.dirty = true;
        }
      }

      if (hoveredBtn && STATE.gazeDwellOn && !cursor.locked && !cursor.dragging && now > cursor.hoverCooldownUntil) {
        const elapsed = now - cursor.hoverStartTs;
        cursor.hoverProg = clamp(elapsed / 650, 0, 1);
        cursor.dirty = true;
        if (cursor.hoverProg >= 1) {
          const clickedLabel = hoveredBtn.label;
          triggerButton(hoveredBtn, cursor.x, cursor.y);
          cursor.hoverProg = 0; cursor.hoverStartTs = now; cursor.hoverCooldownUntil = now + 780;
          highlightGestureCard('PANEL_CLICK');
          setGestHUD(`HOVER CLICK: ${clickedLabel}`, 0, false);
        }
      } else if (cursor.hoverProg !== 0) {
        cursor.hoverProg = 0; cursor.dirty = true;
      }
    }

    if ((cursor.dirty || now < cursor.rippleUntil) && now - cursor.lastDrawTs >= 28) {
      redraw(hoveredBtn?.id || null, now);
    }
  }

  function updateSmooth() {
    if (!root.visible) return;
    panelGroup.position.lerp(targetPos, 0.22);
    panelGroup.scale.setScalar(panelGroup.scale.x + (targetScale - panelGroup.scale.x) * 0.22);
  }

  return {
    setVisible(on) { root.visible = on; if (on) redraw(null); else hideFingerCursor(); },
    setPage, nextPage(dir = 1) { setPage(STATE.arPanelPage + dir); },
    toggleKeyboard() { setPage(STATE.arPanelPage === 2 ? 0 : 2); },
    resetPanelTransform() { targetPos.set(0, 0.01, -0.52); targetScale = 1.0; toast('AR Panel recentered', 'ok'); },
    setFingerCursor, hideFingerCursor,
    isHoveringTitlebar: () => hoveringTitlebar,
    hasHoverButton: () => Boolean(hoveredBtn),
    getHoveredButtonLabel: () => hoveredBtn?.label || '',
    clickCursorTarget() {
      if (!hoveredBtn) return false;
      const lbl = hoveredBtn.label;
      triggerButton(hoveredBtn, cursor.x, cursor.y);
      cursor.hoverProg = 0; cursor.hoverCooldownUntil = performance.now() + 650;
      return lbl;
    },
    getPanelPos: () => targetPos.clone(),
    setPanelXY(x, y) { targetPos.x = clamp(x, -0.28, 0.28); targetPos.y = clamp(y, -0.18, 0.18); },
    getPanelDepth: () => targetPos.z,
    setPanelDepth(z) { targetPos.z = clamp(z, -0.88, -0.36); },
    getPanelScale: () => targetScale,
    setPanelScale(s) { targetScale = clamp(s, 0.65, 1.55); },
    updateGaze, updateSmooth, redraw
  };
})();

export function updateGazeDotsUI() {
  ['gaze-center', 'gaze-left', 'gaze-right'].forEach((id) => {
    const el = $(id);
    if (el) el.style.display = 'none';
  });
}

export function toggleARScreen() {
  if (!isHost()) return;
  STATE.arScreenOn = !STATE.arScreenOn;
  SpatialOS.setVisible(STATE.arScreenOn);
  updateGazeDotsUI();
  $('btn-ar-screen')?.classList.toggle('active', STATE.arScreenOn);
  if ($('btn-panel-arscreen')) $('btn-panel-arscreen').textContent = `AR Panels: ${STATE.arScreenOn ? 'ON' : 'OFF'}`;
}

hooks.updateGazeDotsUI = updateGazeDotsUI;
hooks.toggleARScreen = toggleARScreen;

/* =========================================================================
   2. 21-JOINT HAND SKELETON + 3D VIEW HAND EDIT + AR PANEL GESTURES
   ========================================================================= */
const HAND_CONNS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]
];

export function setGestHUD(txt, pct, showProg) {
  if ($('gest-txt')) $('gest-txt').textContent = txt;
  if ($('gest-prog-wrap')) $('gest-prog-wrap').style.display = showProg ? 'block' : 'none';
  if ($('gest-prog')) $('gest-prog').style.width = `${pct}%`;
}

export function updateHandAIUI() {
  const b = $('hand-ai-badge');
  if (b) {
    b.textContent = STATE.handLoading ? 'Loading…' : (STATE.gesturesOn ? STATE.handAiState : 'Off');
    b.className = STATE.gesturesOn ? (STATE.handAiState.includes('Nap') ? 'badge warn' : 'badge ok') : 'badge';
  }
  $('btn-gestures')?.classList.toggle('active', STATE.gesturesOn);
  if ($('gest-hud')) $('gest-hud').style.display = (STATE.gesturesOn && (STATE.mode === 'ar' || STATE.mode === 'sim')) ? 'flex' : 'none';
  if ($('btn-panel-gestures')) $('btn-panel-gestures').textContent = STATE.handLoading ? 'Loading AI…' : (STATE.gesturesOn ? 'Disable Hand Gestures' : 'Enable Hand Gestures');
  updateEditHintPill();
}

class HandGestureEngine {
  constructor() {
    this.lm = null;
    this.lastTs = -1;
    this.HOLD_MS = 180;
    this.cand = 'NONE';
    this.candSince = 0;
    this.engaged = 'IDLE';

    this.ax = 0; this.ay = 0; this.ad = 0;
    this.sx = 0; this.sy = 0; this.sd = 0;
    this.prevSx = 0; this.prevSy = 0;
    this.startObj = null;

    this.pinchLatched = false;
    this.panelDragging = false;
    this.panelDragStartHand = { x: 0, y: 0 };
    this.panelDragStartPos = new THREE.Vector3();

    this.panelResizing = false;
    this.panelResizeStartDist = 0.2;
    this.panelResizeStartScale = 1.0;

    this.palmStartTs = 0;
    this.palmStartWidth = 0.12;
    this.palmStartDepth = -0.56;
    this.palmDepthMoved = false;
    this.summonCooldownUntil = 0;

    this.swipeTrail = [];
    this.swipeCooldownUntil = 0;
  }

  async load() {
    if (this.lm) return true;
    STATE.handLoading = true;
    updateHandAIUI();
    toast('Loading MediaPipe Hand AI…', 'info');
    try {
      const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const fs = await vision.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
      const url = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
      try {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, {
          baseOptions: { modelAssetPath: url, delegate: 'GPU' },
          runningMode: 'VIDEO', numHands: 2,
          minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55, minTrackingConfidence: 0.55
        });
      } catch (_) {
        this.lm = await vision.HandLandmarker.createFromOptions(fs, {
          baseOptions: { modelAssetPath: url, delegate: 'CPU' },
          runningMode: 'VIDEO', numHands: 2,
          minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55, minTrackingConfidence: 0.55
        });
      }
      STATE.handLoading = false;
      toast('Hand AI Ready!', 'ok');
      return true;
    } catch (_) {
      STATE.handLoading = false;
      STATE.gesturesOn = false;
      updateHandAIUI();
      toast('Hand AI failed to load', 'err');
      return false;
    }
  }

  reset() {
    this.cand = 'NONE'; this.engaged = 'IDLE'; this.startObj = null;
    this.pinchLatched = false; this.panelDragging = false; this.panelResizing = false;
    this.palmStartTs = 0; this.swipeTrail = [];
    STATE.poseSoftLocked = false; STATE.lastHandLandmarks = [];
    handOcclGroup.visible = false;
    SpatialOS.hideFingerCursor();
    highlightGestureCard(null);
    setGestHUD('SHOW HAND TO CAMERA', 0, false);
  }

  d2(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  classify(lm) {
    const w = lm[0];
    const palmSize = Math.max(0.04, this.d2(w, lm[9]));
    const pinchRatio = this.d2(lm[4], lm[8]) / palmSize;
    const ext = (t, p) => this.d2(lm[t], w) > this.d2(lm[p], w) * 1.12;
    const curl = (t, p) => this.d2(lm[t], w) < this.d2(lm[p], w) * 1.06;
    const iE = ext(8, 6), mE = ext(12, 10), rE = ext(16, 14), pE = ext(20, 18);
    const tE = this.d2(lm[4], lm[17]) > this.d2(lm[3], lm[17]) * 1.05 && this.d2(lm[4], lm[5]) > palmSize * 0.42;

    const base = { ix: lm[8].x, iy: lm[8].y, px: lm[9].x, py: lm[9].y, palmSize, pinchRatio };
    if (pinchRatio < 0.44) return { ...base, g: 'PINCH', cx: (lm[4].x + lm[8].x) * 0.5, cy: (lm[4].y + lm[8].y) * 0.5 };
    if (iE && mE && rE && pE && tE) return { ...base, g: 'PALM', cx: lm[9].x, cy: lm[9].y };
    if (iE && mE && curl(16, 14) && curl(20, 18)) return { ...base, g: 'PEACE', cx: (lm[8].x + lm[12].x) * 0.5, cy: (lm[8].y + lm[12].y) * 0.5 };
    if (curl(8, 6) && curl(12, 10) && curl(16, 14) && curl(20, 18)) return { ...base, g: 'FIST', cx: lm[9].x, cy: lm[9].y };
    if (iE && curl(12, 10) && curl(16, 14)) return { ...base, g: 'POINT', cx: lm[8].x, cy: lm[8].y };
    return { ...base, g: 'NONE', cx: lm[9].x, cy: lm[9].y };
  }

  checkAirSwipe(rx, now) {
    if (now < this.swipeCooldownUntil) return 0;
    this.swipeTrail.push({ x: rx, t: now });
    while (this.swipeTrail.length && now - this.swipeTrail[0].t > 170) this.swipeTrail.shift();
    if (this.swipeTrail.length < 3) return 0;
    const first = this.swipeTrail[0], dt = (now - first.t) / 1000;
    if (dt < 0.05) return 0;
    const dx = rx - first.x;
    if (Math.abs(dx) > 0.22 && Math.abs(dx / dt) > 1.15) {
      this.swipeTrail = []; this.swipeCooldownUntil = now + 700;
      return dx > 0 ? 1 : -1;
    }
    return 0;
  }

  run(video, now) {
    if (!this.lm || !video || video.readyState < 2 || !isHost()) return;

    const napping = (now - STATE.lastHandSeenTs) > 2000;
    const throttled = STATE.liveFps < 24;
    const interval = napping ? 330 : (throttled ? 85 : 44);
    const nextBadge = napping ? 'Nap (3 FPS)' : (throttled ? 'Throttled' : 'Active');
    if (STATE.handAiState !== nextBadge) { STATE.handAiState = nextBadge; updateHandAIUI(); }
    if (now - STATE.lastHandRunTs < interval) return;
    STATE.lastHandRunTs = now;

    let ts = Math.round(now); if (ts <= this.lastTs) ts = this.lastTs + 1; this.lastTs = ts;
    let res;
    try { res = this.lm.detectForVideo(video, ts); } catch (_) { return; }
    const hands = res?.landmarks || [];
    STATE.lastHandLandmarks = hands;

    // Phase 1 Hand Occlusion spheres (AR/VR only)
    if (STATE.handOcclOn && isARTrackingMode() && hands.length) {
      handOcclGroup.visible = true;
      const lm0 = hands[0], mir = STATE.facing === 'user', depth = 0.42;
      const vH = 2 * depth * Math.tan((camera.fov * Math.PI) / 360), vW = vH * camera.aspect;
      for (let i = 0; i < 21; i++) {
        const nx = mir ? 1 - lm0[i].x : lm0[i].x;
        handJointMeshes[i].position.set((nx - 0.5) * vW, (0.5 - lm0[i].y) * vH, -depth - (lm0[i].z || 0) * 0.25);
        handJointMeshes[i].visible = true;
      }
    } else {
      handOcclGroup.visible = false;
    }

    if (!hands.length) {
      this.cand = 'NONE'; this.engaged = 'IDLE'; this.startObj = null;
      this.pinchLatched = false; this.panelDragging = false; this.panelResizing = false;
      this.palmStartTs = 0; this.swipeTrail = [];
      STATE.poseSoftLocked = false;
      SpatialOS.hideFingerCursor();
      highlightGestureCard(null);
      setGestHUD('SHOW HAND TO CAMERA', 0, false);
      return;
    }
    STATE.lastHandSeenTs = now;

    const mir = STATE.facing === 'user';
    const h0 = this.classify(hands[0]);
    let det = h0.g, rx = h0.cx, ry = h0.cy, rd = 0, palmSize = h0.palmSize;
    let tipX = h0.ix, tipY = h0.iy, palmX = h0.px, palmY = h0.py, pinchRatio = h0.pinchRatio;

    if (hands.length >= 2) {
      const h1 = this.classify(hands[1]);
      if (h0.g === 'PINCH' && h1.g === 'PINCH') {
        det = 'TWO_HAND_PINCH';
        rx = (h0.cx + h1.cx) * 0.5; ry = (h0.cy + h1.cy) * 0.5;
        rd = Math.hypot(h0.cx - h1.cx, h0.cy - h1.cy);
        palmSize = (h0.palmSize + h1.palmSize) * 0.5;
      } else {
        const p = h0.g !== 'NONE' ? h0 : h1;
        det = p.g; rx = p.cx; ry = p.cy; palmSize = p.palmSize;
        tipX = p.ix; tipY = p.iy; palmX = p.px; palmY = p.py; pinchRatio = p.pinchRatio;
      }
    }
    if (mir) { rx = 1 - rx; tipX = 1 - tipX; palmX = 1 - palmX; }

    /* =======================================================================
       ROUTE A: AR PANELS OPEN -> INDEX-FINGER LASER CURSOR + ALL 5 GESTURES
       ======================================================================= */
    if (STATE.arScreenOn) {
      if (det === 'TWO_HAND_PINCH') {
        this.panelDragging = false; this.palmStartTs = 0;
        SpatialOS.hideFingerCursor();
        if (!this.panelResizing) {
          this.panelResizing = true;
          this.panelResizeStartDist = Math.max(0.06, rd);
          this.panelResizeStartScale = SpatialOS.getPanelScale();
        } else {
          SpatialOS.setPanelScale(this.panelResizeStartScale * (rd / this.panelResizeStartDist));
        }
        highlightGestureCard('PANEL_RESIZE');
        setGestHUD(`PANEL RESIZE: ${SpatialOS.getPanelScale().toFixed(2)}x`, 0, false);
        return;
      }
      this.panelResizing = false;

      if (det === 'PALM' && !this.panelDragging) {
        this.pinchLatched = false;
        SpatialOS.hideFingerCursor();
        const dir = this.checkAirSwipe(palmX, now);
        if (dir !== 0) {
          this.palmStartTs = 0;
          SpatialOS.nextPage(dir > 0 ? 1 : -1);
          highlightGestureCard('PANEL_SWIPE');
          setGestHUD(dir > 0 ? 'AIR SWIPE ▶ NEXT PAGE' : 'AIR SWIPE ◀ PREV PAGE', 0, false);
          toast(`AR Panel: ${PAGE_TITLES[STATE.arPanelPage]}`, 'ok');
          return;
        }
        if (!this.palmStartTs) {
          this.palmStartTs = now; this.palmStartWidth = palmSize;
          this.palmStartDepth = SpatialOS.getPanelDepth(); this.palmDepthMoved = false;
        }
        const sizeDelta = palmSize - this.palmStartWidth;
        if (Math.abs(sizeDelta) > 0.022) {
          this.palmDepthMoved = true;
          SpatialOS.setPanelDepth(this.palmStartDepth + sizeDelta * 2.2);
          highlightGestureCard('PANEL_DEPTH');
          setGestHUD(`PALM DEPTH: ${Math.abs(SpatialOS.getPanelDepth()).toFixed(2)} m`, 0, false);
          return;
        }
        if (!this.palmDepthMoved && now > this.summonCooldownUntil) {
          const hold = now - this.palmStartTs;
          const pct = clamp(Math.round((hold / 850) * 100), 0, 100);
          highlightGestureCard('PANEL_SUMMON');
          setGestHUD('HOLD PALM TO HIDE PANELS…', pct, true);
          if (hold >= 850) {
            this.summonCooldownUntil = now + 1400; this.palmStartTs = 0;
            toggleARScreen(); setGestHUD('AR PANELS HIDDEN', 0, false);
          }
          return;
        }
        return;
      }
      this.palmStartTs = 0; this.swipeTrail = [];

      if (STATE.gazePinchOn) {
        if (this.pinchLatched && pinchRatio > 0.55) { this.pinchLatched = false; this.panelDragging = false; }
        const prePinchFreeze = !this.panelDragging && pinchRatio < 0.60 && SpatialOS.hasHoverButton();
        SpatialOS.setFingerCursor(tipX, tipY, { freeze: prePinchFreeze, dragging: this.panelDragging });

        if (pinchRatio < 0.43) {
          if (!this.pinchLatched) {
            this.pinchLatched = true;
            if (SpatialOS.isHoveringTitlebar()) {
              this.panelDragging = true;
              this.panelDragStartHand = { x: palmX, y: palmY };
              this.panelDragStartPos = SpatialOS.getPanelPos();
            } else {
              const clicked = SpatialOS.clickCursorTarget();
              if (clicked) { highlightGestureCard('PANEL_CLICK'); setGestHUD(`PINCH CLICK: ${clicked}`, 0, false); }
            }
          } else if (this.panelDragging) {
            const dx = (palmX - this.panelDragStartHand.x) * 0.68;
            const dy = -(palmY - this.panelDragStartHand.y) * 0.50;
            SpatialOS.setPanelXY(this.panelDragStartPos.x + dx, this.panelDragStartPos.y + dy);
            highlightGestureCard('PANEL_DRAG');
            setGestHUD('PINCH-DRAGGING AR PANEL', 0, false);
          }
          return;
        }
        if (SpatialOS.hasHoverButton()) { highlightGestureCard('PANEL_CLICK'); setGestHUD(`AIM: ${SpatialOS.getHoveredButtonLabel()} (Pinch or Hold)`, 0, false); }
        else if (SpatialOS.isHoveringTitlebar()) { highlightGestureCard('PANEL_DRAG'); setGestHUD('TITLEBAR — PINCH & HOLD TO MOVE', 0, false); }
        else { highlightGestureCard(null); setGestHUD('POINT INDEX FINGER AT BUTTON', 0, false); }
        return;
      }
      SpatialOS.hideFingerCursor();
      return;
    }

    /* =======================================================================
       ROUTE B: AR PANELS CLOSED -> 3D VIEW HAND ROTATE/SCALE OR AR OBJECT EDIT
       ======================================================================= */
    this.pinchLatched = false; this.panelDragging = false; this.panelResizing = false;
    SpatialOS.hideFingerCursor();

    if (det === 'PALM') {
      this.cand = 'PALM'; this.engaged = 'IDLE'; this.startObj = null;
      STATE.poseSoftLocked = false;
      if (!this.palmStartTs) this.palmStartTs = now;
      if (now > this.summonCooldownUntil) {
        const hold = now - this.palmStartTs;
        if (hold > 240) {
          const pct = clamp(Math.round(((hold - 240) / 680) * 100), 0, 100);
          highlightGestureCard('PANEL_SUMMON');
          setGestHUD('HOLD PALM TO SUMMON AR PANELS…', pct, true);
          if (hold >= 920) {
            this.summonCooldownUntil = now + 1400; this.palmStartTs = 0;
            toggleARScreen(); toast('AR Panels summoned!', 'ok');
          }
          return;
        }
      }
      highlightGestureCard('PALM');
      setGestHUD('PALM: RELEASED', 0, false);
      return;
    }
    this.palmStartTs = 0;

    const sel = getSelectedObj();
    if (!sel) return;

    if (det === 'NONE' || det === 'POINT') {
      this.cand = 'NONE';
      if (this.engaged !== 'IDLE') { this.engaged = 'IDLE'; this.startObj = null; STATE.poseSoftLocked = false; }
      highlightGestureCard(null);
      setGestHUD(STATE.mode === 'sim' ? '3D HAND READY — PINCH ROTATE / 2-HAND SCALE' : 'HAND READY — HOLD GESTURE', 0, false);
      return;
    }

    if (det !== this.engaged) {
      if (det !== this.cand) { this.cand = det; this.candSince = now; }
      const el = now - this.candSince;
      if (el < this.HOLD_MS) {
        setGestHUD(`HOLDING ${det.replace(/_/g, ' ')}…`, Math.round((el / this.HOLD_MS) * 100), true);
        return;
      }
      this.engaged = det;
      this.ax = rx; this.ay = ry; this.ad = Math.max(0.05, rd);
      this.sx = rx; this.sy = ry; this.sd = this.ad;
      this.prevSx = rx; this.prevSy = ry;
      if (STATE.mode === 'sim') bakeAutoSpinIfNeeded(sel);
      this.startObj = { ...sel };
      STATE.poseSoftLocked = isARTrackingMode() && STATE.hasSmoothPose;
    }

    this.sx += (rx - this.sx) * 0.36;
    this.sy += (ry - this.sy) * 0.36;
    if (rd > 0) this.sd += (rd - this.sd) * 0.36;
    const stepX = this.sx - this.prevSx;
    const stepY = this.sy - this.prevSy;
    this.prevSx = this.sx;
    this.prevSy = this.sy;

    const dx = this.sx - this.ax, dy = this.sy - this.ay, s0 = this.startObj;
    let chg = false;

    if (STATE.mode === 'sim') {
      // 3D VIEW HAND EDITING: Natural full-3D rotation & zoom around the board
      if (this.engaged === 'PINCH') {
        rotateObjectCameraRelative(sel, stepX * 5.2, stepY * 4.6, 0);
        highlightGestureCard('PINCH');
        setGestHUD(`3D ROTATE (${Math.round(sel.rx)}°, ${Math.round(sel.ry)}°)`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`3D 2-HAND ZOOM: ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.4).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`3D PEACE ZOOM: ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.px = clamp(Math.round(s0.px + dx * 220), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('FIST');
        setGestHUD(`3D MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      }
    } else {
      // AR VIEW OBJECT EDITING
      if (this.engaged === 'PINCH') {
        sel.px = clamp(Math.round(s0.px + dx * 240), -150, 150);
        sel.pz = clamp(Math.round(s0.pz + dy * 170), -120, 120);
        highlightGestureCard('PINCH');
        setGestHUD(`PINCH MOVE (${sel.px}, ${sel.pz} mm)`, 0, false);
        chg = true;
      } else if (this.engaged === 'FIST') {
        sel.ry = wrapDeg(s0.ry + dx * 360);
        sel.py = clamp(Math.round(s0.py - dy * 180), 0, 160);
        highlightGestureCard('FIST');
        setGestHUD(`FIST ROT ${sel.ry}° / H ${sel.py} mm`, 0, false);
        chg = true;
      } else if (this.engaged === 'PEACE') {
        sel.sc = clamp(+(s0.sc - dy * 2.3).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`PEACE SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      } else if (this.engaged === 'TWO_HAND_PINCH') {
        sel.sc = clamp(+(s0.sc * (this.sd / this.ad)).toFixed(2), 0.3, 2.5);
        highlightGestureCard('PEACE');
        setGestHUD(`2-HAND SCALE ${sel.sc.toFixed(2)}x`, 0, false);
        chg = true;
      }
    }

    if (chg) { syncSlidersFromSelected(); hooks.syncRoomState(); }
  }
}

export const handEngine = new HandGestureEngine();

export async function toggleGestures() {
  if (!isHost() || STATE.handLoading) return;
  if (STATE.gesturesOn) {
    STATE.gesturesOn = false;
    handEngine.reset();
    if (STATE.mode === 'sim') {
      stopCameraStream();
      ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
    }
    updateHandAIUI();
    return;
  }

  // In 3D View, start camera in PiP (preferring front camera for natural hand control!) without leaving 3D View
  if (STATE.mode === 'sim') {
    STATE.facing = 'user';
    const ok = await ensureCameraRunning();
    if (!ok) return;
    applySimCameraPip(true);
    toast('3D Hand Edit ON (Front Cam — tap 🔄 Flip for Rear)', 'ok');
  } else {
    const ok = await ensureCameraRunning();
    if (!ok) return;
  }

  if (await handEngine.load()) {
    STATE.gesturesOn = true;
    STATE.lastHandSeenTs = performance.now();
    handEngine.reset();
    updateHandAIUI();
  } else if (STATE.mode === 'sim') {
    stopCameraStream();
  }
}

/* =========================================================================
   3. 2D OVERLAY DRAWING (MARKERS IN AR + 21-JOINT HAND SKELETON IN AR & 3D)
   ========================================================================= */
export function drawOverlay2D() {
  ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
  if (STATE.mode === 'vr') return;

  const cw = ovCanvas.width, ch = ovCanvas.height;
  const mir = STATE.facing === 'user';

  if (STATE.mode === 'ar') {
    const vw = STATE.lastTrackerRes.w || camVideo.videoWidth || cw;
    const vh = STATE.lastTrackerRes.h || camVideo.videoHeight || ch;
    const cs = Math.max(cw / vw, ch / vh), ox = (cw - vw * cs) * 0.5, oy = (ch - vh * cs) * 0.5;

    if (STATE.overlayOn) {
      const mp = (x, y) => [(mir ? vw - x : x) * cs + ox, y * cs + oy];
      STATE.lastTrackerRes.detected.forEach((m) => {
        ovCtx.beginPath();
        m.corners.forEach(([x, y], i) => { const [sx, sy] = mp(x, y); i ? ovCtx.lineTo(sx, sy) : ovCtx.moveTo(sx, sy); });
        ovCtx.closePath(); ovCtx.strokeStyle = '#22d3ee'; ovCtx.lineWidth = 2; ovCtx.stroke();
        const [bx, by] = mp((m.corners[0][0] + m.corners[2][0]) * 0.5, (m.corners[0][1] + m.corners[2][1]) * 0.5);
        ovCtx.fillStyle = 'rgba(11,18,33,0.86)'; ovCtx.fillRect(bx - 13, by - 8, 26, 16);
        ovCtx.fillStyle = '#67e8f9'; ovCtx.font = 'bold 10px "JetBrains Mono",monospace';
        ovCtx.textAlign = 'center'; ovCtx.textBaseline = 'middle'; ovCtx.fillText(`#${m.id}`, bx, by);
      });
    }

    if (STATE.gesturesOn && STATE.lastHandLandmarks.length) {
      const mn = (nx, ny) => [(mir ? 1 - nx : nx) * vw * cs + ox, ny * vh * cs + oy];
      drawSkeletons(mn, 0.85);
    }
  } else if (STATE.mode === 'sim' && STATE.gesturesOn && STATE.lastHandLandmarks.length) {
    // Translucent full-viewport 21-joint hand skeleton overlay in 3D View
    const mn = (nx, ny) => [(mir ? 1 - nx : nx) * cw, ny * ch];
    drawSkeletons(mn, 0.65);
  }
}

function drawSkeletons(mapNorm, alpha) {
  const col = (handEngine.engaged !== 'IDLE' || handEngine.panelDragging || handEngine.panelResizing) ? '#34d399' : '#22d3ee';
  STATE.lastHandLandmarks.forEach((lm) => {
    ovCtx.strokeStyle = col; ovCtx.lineWidth = 2.4; ovCtx.globalAlpha = alpha;
    ovCtx.beginPath();
    HAND_CONNS.forEach(([a, b]) => {
      const [ax, ay] = mapNorm(lm[a].x, lm[a].y), [bx, by] = mapNorm(lm[b].x, lm[b].y);
      ovCtx.moveTo(ax, ay); ovCtx.lineTo(bx, by);
    });
    ovCtx.stroke(); ovCtx.globalAlpha = Math.min(1, alpha + 0.15);
    [0, 4, 8, 12, 16, 20].forEach((i) => {
      const [px, py] = mapNorm(lm[i].x, lm[i].y);
      ovCtx.beginPath(); ovCtx.arc(px, py, (i === 8 && STATE.arScreenOn) ? 7 : (i === 4 || i === 8) ? 5.5 : 4, 0, Math.PI * 2);
      ovCtx.fillStyle = (i === 8 && STATE.arScreenOn) ? '#34d399' : (i === 4 || i === 8) ? '#ffffff' : col;
      ovCtx.fill();
      ovCtx.strokeStyle = '#060a14'; ovCtx.lineWidth = 1.5; ovCtx.stroke();
    });
    ovCtx.globalAlpha = 1;
  });
}
