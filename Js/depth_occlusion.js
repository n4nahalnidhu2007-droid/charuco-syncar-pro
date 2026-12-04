import * as THREE from 'three';
import { clamp, STATE } from './state.js';

const MAX_DEPTH_M = 8.0;

// Accurate 256-entry Inferno colormap LUT (dark purple -> magenta -> orange -> bright yellow)
const INFERNO_STOPS = [
  [0.00, 0,   0,   4  ],
  [0.14, 31,  12,  72 ],
  [0.29, 85,  15,  109],
  [0.43, 136, 34,  106],
  [0.57, 186, 54,  85 ],
  [0.71, 227, 89,  51 ],
  [0.86, 249, 140, 10 ],
  [1.00, 252, 255, 164]
];

const INFERNO_LUT = new Uint8Array(256 * 3);
for (let i = 0; i < 256; i++) {
  const t = i / 255;
  let k = 0;
  while (k < INFERNO_STOPS.length - 2 && t > INFERNO_STOPS[k + 1][0]) k++;
  const a = INFERNO_STOPS[k], b = INFERNO_STOPS[k + 1];
  const f = (t - a[0]) / Math.max(1e-5, b[0] - a[0]);
  INFERNO_LUT[i * 3]     = Math.round(a[1] + (b[1] - a[1]) * f);
  INFERNO_LUT[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
  INFERNO_LUT[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
}

const VERT_SHADER = /* glsl */ `
  in vec3 position;
  in vec2 uv;
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG_SHADER = /* glsl */ `
  precision highp float;
  uniform sampler2D uDepthTex;
  uniform vec4 uUvTransform; // (scaleX, scaleY, offsetX, offsetY) for object-fit: cover
  uniform float uMirror;
  uniform float uNear;
  uniform float uFar;
  uniform float uBias;
  uniform vec2 uTexelSize;

  in vec2 vUv;
  out vec4 outColor;

  float decodeMeters(vec2 uvCoord) {
    vec4 texel = texture(uDepthTex, clamp(uvCoord, vec2(0.002), vec2(0.998)));
    float packed = (texel.r * 255.0 * 256.0 + texel.g * 255.0) / 65535.0;
    return packed * 8.0;
  }

  void main() {
    vec2 camUv = vec2(
      vUv.x * uUvTransform.x + uUvTransform.z,
      vUv.y * uUvTransform.y + uUvTransform.w
    );
    if (uMirror > 0.5) camUv.x = 1.0 - camUv.x;
    // Flip Y cleanly in shader (avoids UNPACK_FLIP_Y mobile GPU quirks)
    vec2 texUv = vec2(camUv.x, 1.0 - camUv.y);

    // Lightweight 5-tap edge-preserving smoothing to stop table flicker
    float c  = decodeMeters(texUv);
    float l  = decodeMeters(texUv + vec2(-uTexelSize.x, 0.0));
    float r  = decodeMeters(texUv + vec2( uTexelSize.x, 0.0));
    float u  = decodeMeters(texUv + vec2(0.0,  uTexelSize.y));
    float d  = decodeMeters(texUv + vec2(0.0, -uTexelSize.y));

    // Favor slight min-clamped blend so foreground hands/mugs stay crisp
    float avg = (c * 2.0 + l + r + u + d) / 6.0;
    float zMeters = mix(c, avg, 0.45);

    // Invalid or far-infinity pixels should not occlude holograms
    if (zMeters <= 0.03 || zMeters >= 7.85) {
      discard;
    }

    float zSafe = clamp(zMeters + uBias, uNear + 0.001, uFar - 0.001);
    float zNdc = ((uFar + uNear) - (2.0 * uFar * uNear) / zSafe) / (uFar - uNear);
    gl_FragDepth = clamp(zNdc * 0.5 + 0.5, 0.0, 1.0);
    outColor = vec4(0.0);
  }
`;

export const DepthOcclusion = (() => {
  let width = 0;
  let height = 0;
  let rgbaData = null;
  let depthTex = null;
  let quadMesh = null;
  let material = null;
  let activeSource = 'none'; // 'none' | 'ai' | 'webxr'
  let occlusionEnabled = false;
  let biasMeters = 0.022;    // +2.2 cm surface bias prevents flat tables from swallowing model bases

  // Inferno Heatmap Visualizer ('off' | 'pip' | 'split' | 'overlay')
  let infernoMode = 'off';
  let infernoCanvas = null;
  let infernoCtx = null;
  let infernoBufCanvas = null;
  let infernoBufCtx = null;
  let infernoImgData = null;

  function ensureInfernoCanvas() {
    if (infernoCanvas) return;
    infernoCanvas = document.createElement('canvas');
    infernoCanvas.id = 'inferno-depth-canvas';
    infernoCanvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:4;display:none;';
    document.getElementById('app-root')?.appendChild(infernoCanvas);
    infernoCtx = infernoCanvas.getContext('2d');
    infernoBufCanvas = document.createElement('canvas');
    infernoBufCtx = infernoBufCanvas.getContext('2d');
  }

  function init(scene) {
    if (quadMesh) return;
    rgbaData = new Uint8Array(4 * 4 * 4);
    depthTex = new THREE.DataTexture(rgbaData, 4, 4, THREE.RGBAFormat, THREE.UnsignedByteType);
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    depthTex.flipY = false;
    depthTex.needsUpdate = true;

    material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT_SHADER,
      fragmentShader: FRAG_SHADER,
      uniforms: {
        uDepthTex: { value: depthTex },
        uUvTransform: { value: new THREE.Vector4(1, 1, 0, 0) },
        uMirror: { value: 0.0 },
        uNear: { value: 0.01 },
        uFar: { value: 25.0 },
        uBias: { value: biasMeters },
        uTexelSize: { value: new THREE.Vector2(1 / 4, 1 / 4) }
      },
      colorWrite: false,
      depthWrite: true,
      depthTest: false,
      transparent: false
    });

    quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quadMesh.frustumCulled = false;
    quadMesh.renderOrder = -1000;
    quadMesh.visible = false;
    scene.add(quadMesh);
    ensureInfernoCanvas();
  }

  function ensureTextureSize(w, h) {
    if (width === w && height === h && depthTex) return;
    width = w;
    height = h;
    rgbaData = new Uint8Array(w * h * 4);
    if (depthTex) depthTex.dispose();
    depthTex = new THREE.DataTexture(rgbaData, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    depthTex.flipY = false;
    if (material) {
      material.uniforms.uDepthTex.value = depthTex;
      material.uniforms.uTexelSize.value.set(1 / w, 1 / h);
    }
    if (infernoBufCanvas) {
      infernoBufCanvas.width = w;
      infernoBufCanvas.height = h;
      infernoImgData = infernoBufCtx.createImageData(w, h);
    }
  }

  // Feed calibrated metric depth (Float32Array in meters) + normalized 0..255 closeness (Uint8Array)
  function updateDepthFrame(metersArr, norm255Arr, w, h, source = 'ai') {
    if (!quadMesh || !w || !h) return;
    ensureTextureSize(w, h);
    activeSource = source;

    const len = w * h;
    for (let i = 0; i < len; i++) {
      const m = metersArr[i];
      const packed = m > 0.02 && m < MAX_DEPTH_M
        ? Math.round((m / MAX_DEPTH_M) * 65535)
        : 65535;
      const o = i * 4;
      rgbaData[o]     = (packed >> 8) & 255;
      rgbaData[o + 1] = packed & 255;
      rgbaData[o + 2] = norm255Arr ? norm255Arr[i] : clamp(Math.round((1 - m / 3.5) * 255), 0, 255);
      rgbaData[o + 3] = 255;
    }
    depthTex.needsUpdate = true;

    // Update Inferno offscreen buffer if visualization is active
    if (infernoMode !== 'off' && infernoImgData) {
      const dst = infernoImgData.data;
      for (let i = 0; i < len; i++) {
        const v = rgbaData[i * 4 + 2];
        const l = v * 3;
        const o = i * 4;
        dst[o]     = INFERNO_LUT[l];
        dst[o + 1] = INFERNO_LUT[l + 1];
        dst[o + 2] = INFERNO_LUT[l + 2];
        dst[o + 3] = 255;
      }
      infernoBufCtx.putImageData(infernoImgData, 0, 0);
    }
  }

  // Compute object-fit: cover UV transform so depth aligns cleanly to Mono AR or Split Stereo VR
  function syncForViewport(viewW, viewH, camVideo, camera) {
    if (!quadMesh || !material) return;
    const showQuad = occlusionEnabled && activeSource !== 'none' && (STATE.mode === 'ar' || STATE.mode === 'vr');
    quadMesh.visible = showQuad;
    if (!showQuad) return;

    const vw = camVideo?.videoWidth || width || viewW;
    const vh = camVideo?.videoHeight || height || viewH;
    const vAsp = vw / Math.max(1, vh);
    const sAsp = viewW / Math.max(1, viewH);
    let sx = 1, sy = 1, ox = 0, oy = 0;
    if (sAsp > vAsp) {
      sy = vAsp / sAsp;
      oy = (1 - sy) * 0.5;
    } else {
      sx = sAsp / vAsp;
      ox = (1 - sx) * 0.5;
    }

    material.uniforms.uUvTransform.value.set(sx, sy, ox, oy);
    material.uniforms.uMirror.value = STATE.facing === 'user' ? 1.0 : 0.0;
    material.uniforms.uNear.value = camera.near;
    material.uniforms.uFar.value = camera.far;
    material.uniforms.uBias.value = biasMeters;
  }

  function renderInfernoOverlay(camVideo) {
    if (!infernoCanvas || !infernoCtx) return;
    const active = infernoMode !== 'off' && activeSource !== 'none' && (STATE.mode === 'ar' || STATE.mode === 'sim');
    if (!active || !width || !height) {
      infernoCanvas.style.display = 'none';
      return;
    }

    infernoCanvas.style.display = 'block';
    const sw = window.innerWidth, sh = window.innerHeight;
    if (infernoCanvas.width !== sw || infernoCanvas.height !== sh) {
      infernoCanvas.width = sw;
      infernoCanvas.height = sh;
    }
    infernoCtx.clearRect(0, 0, sw, sh);

    const mir = STATE.facing === 'user';
    const drawCover = (src, dx, dy, dw, dh, alpha = 1.0) => {
      const srcW = src.videoWidth || src.width, srcH = src.videoHeight || src.height;
      if (!srcW || !srcH || !dw || !dh) return;
      const sAsp = srcW / srcH, dAsp = dw / dh;
      let sx = 0, sy = 0, ssw = srcW, ssh = srcH;
      if (sAsp > dAsp) { ssw = srcH * dAsp; sx = (srcW - ssw) * 0.5; }
      else { ssh = srcW / dAsp; sy = (srcH - ssh) * 0.5; }
      infernoCtx.save();
      infernoCtx.globalAlpha = alpha;
      if (mir) {
        infernoCtx.translate(dx + dw, dy);
        infernoCtx.scale(-1, 1);
        infernoCtx.drawImage(src, sx, sy, ssw, ssh, 0, 0, dw, dh);
      } else {
        infernoCtx.drawImage(src, sx, sy, ssw, ssh, dx, dy, dw, dh);
      }
      infernoCtx.restore();
    };

    if (infernoMode === 'overlay') {
      drawCover(infernoBufCanvas, 0, 0, sw, sh, 0.56);
    } else if (infernoMode === 'split') {
      // Side-by-side Original | White Divider | Inferno Depth Map (just like the video!)
      const half = Math.floor(sw * 0.5);
      if (camVideo && camVideo.readyState >= 2) drawCover(camVideo, 0, 0, half - 2, sh, 1.0);
      infernoCtx.fillStyle = '#ffffff';
      infernoCtx.fillRect(half - 2, 0, 4, sh);
      drawCover(infernoBufCanvas, half + 2, 0, sw - half - 2, sh, 1.0);
    } else if (infernoMode === 'pip') {
      const pw = Math.min(184, Math.round(sw * 0.38));
      const ph = Math.round(pw * (height / Math.max(1, width)));
      const px = 10, py = 104;
      infernoCtx.save();
      infernoCtx.fillStyle = 'rgba(6, 10, 20, 0.9)';
      infernoCtx.fillRect(px - 3, py - 3, pw + 6, ph + 24);
      drawCover(infernoBufCanvas, px, py, pw, ph, 1.0);
      infernoCtx.strokeStyle = 'rgba(249, 140, 10, 0.9)';
      infernoCtx.lineWidth = 2;
      infernoCtx.strokeRect(px, py, pw, ph);
      infernoCtx.fillStyle = '#fcffa4';
      infernoCtx.font = '700 10px "JetBrains Mono", monospace';
      infernoCtx.fillText(`INFERNO DEPTH (${activeSource.toUpperCase()})`, px + 4, py + ph + 14);
      infernoCtx.restore();
    }
  }

  return {
    init,
    updateDepthFrame,
    syncForViewport,
    renderInfernoOverlay,
    setEnabled(on) {
      occlusionEnabled = Boolean(on);
      if (!occlusionEnabled && quadMesh) quadMesh.visible = false;
    },
    isEnabled: () => occlusionEnabled,
    setBiasCm(cm) {
      biasMeters = clamp(Number(cm) * 0.01, -0.06, 0.12);
    },
    getBiasCm: () => Math.round(biasMeters * 1000) / 10,
    setInfernoMode(m) {
      infernoMode = m;
      if (m === 'off' && infernoCanvas) infernoCanvas.style.display = 'none';
    },
    getInfernoMode: () => infernoMode,
    cycleInfernoMode() {
      const order = ['off', 'pip', 'split', 'overlay'];
      infernoMode = order[(order.indexOf(infernoMode) + 1) % order.length];
      if (infernoMode === 'off' && infernoCanvas) infernoCanvas.style.display = 'none';
      return infernoMode;
    },
    clear() {
      activeSource = 'none';
      if (quadMesh) quadMesh.visible = false;
      if (infernoCanvas) infernoCanvas.style.display = 'none';
    },
    getSource: () => activeSource
  };
})();
