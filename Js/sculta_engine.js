import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clamp, toast } from './state.js';

// Self-hosted WASM in Js/wasm/ with pinned CDN fallback
const LOCAL_WASM_URL = new URL('./wasm/sculta.wasm', import.meta.url).href;
const LOCAL_GLUE_URL = new URL('./wasm/sculta_edge.js', import.meta.url).href;
const PINNED_CDN_GLUES = [
  'https://esm.sh/sculta-3d@0.4.6/edge',
  'https://cdn.jsdelivr.net/npm/sculta-3d@0.4.6/dist/edge.js'
];
const PINNED_CDN_WASM = 'https://cdn.jsdelivr.net/npm/sculta-3d@0.4.6/wasm/sculta.wasm';

const gltfLoader = new GLTFLoader();

let scultaInstance = null;
let initPromise = null;
let loadSource = 'unloaded'; // 'local' | 'cdn' | 'failed'

async function resolveWasmUrl() {
  try {
    const res = await fetch(LOCAL_WASM_URL, { method: 'HEAD' });
    if (res.ok) {
      loadSource = 'local';
      return LOCAL_WASM_URL;
    }
  } catch (_) {}
  loadSource = 'cdn';
  return PINNED_CDN_WASM;
}

async function importScultaGlue() {
  try {
    const res = await fetch(LOCAL_GLUE_URL, { method: 'HEAD' });
    if (res.ok) return await import(LOCAL_GLUE_URL);
  } catch (_) {}

  let lastErr = null;
  for (const url of PINNED_CDN_GLUES) {
    try {
      return await import(url);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Unable to load Sculta edge glue');
}

/**
 * Lazy-loads and initializes Sculta WASM once.
 * Returns the initialized Sculta API object or null on failure (never crashes app boot).
 */
export async function initSculta() {
  if (scultaInstance) return scultaInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const [mod, wasmUrl] = await Promise.all([importScultaGlue(), resolveWasmUrl()]);

      // Path A: sculta-3d/edge API -> loadSculta(fetch(wasmUrl))
      if (typeof mod.loadSculta === 'function') {
        scultaInstance = await mod.loadSculta(fetch(wasmUrl));
        return scultaInstance;
      }

      // Path B: standard wasm-bindgen default/init(wasmUrl)
      const initFn = mod.default || mod.init;
      if (typeof initFn === 'function') {
        await initFn(wasmUrl);
      }
      scultaInstance = mod;
      return scultaInstance;
    } catch (err) {
      console.warn('[Sculta] WASM init failed, fallback will be used:', err);
      loadSource = 'failed';
      initPromise = null;
      return null;
    }
  })();

  return initPromise;
}

export const isScultaReady = () => Boolean(scultaInstance);
export const getScultaSource = () => loadSource;

function evalScultaScript(api, cleanScript) {
  const evalFn = api.evalPipe || api.evaluate || api.eval;
  if (typeof evalFn !== 'function') {
    throw new Error('Incompatible Sculta WASM exports (no eval function)');
  }
  return evalFn.call(api, cleanScript, { strict: true });
}

function exportScultaBytes(api, handle, fmt) {
  const f = String(fmt || 'glb').toLowerCase();
  const exportFn = api.exportMesh || api.exportBytes || api.export;
  if (typeof exportFn === 'function') {
    return exportFn.call(api, handle, f);
  }
  const methodMap = { glb: 'toGlb', step: 'toStep', stl: 'toStl', '3mf': 'to3mf' };
  const mName = methodMap[f];
  if (handle && mName && typeof handle[mName] === 'function') {
    return handle[mName]();
  }
  throw new Error(`Sculta export format "${f}" not supported by this WASM build`);
}

function makeScultaMaterial(colorHex, matType = 'matte', wf = false) {
  const col = new THREE.Color(colorHex || '#22d3ee');
  if (matType === 'glass') {
    return new THREE.MeshStandardMaterial({
      color: col, transparent: true, opacity: 0.42,
      roughness: 0.06, metalness: 0.15, envMapIntensity: 1.4, wireframe: wf
    });
  }
  if (matType === 'metal') {
    return new THREE.MeshStandardMaterial({
      color: col, roughness: 0.22, metalness: 0.88, envMapIntensity: 1.35, wireframe: wf
    });
  }
  return new THREE.MeshStandardMaterial({
    color: col, roughness: 0.40, metalness: 0.22, envMapIntensity: 1.05, wireframe: wf
  });
}

function groundAndCenter(rawScene, { color, mat, wf, unitScale }) {
  const wrap = new THREE.Group();
  const customMat = makeScultaMaterial(color, mat, Boolean(wf));

  rawScene.traverse((ch) => {
    if (ch.isMesh) {
      ch.material = customMat;
      ch.castShadow = true;
      ch.receiveShadow = true;
    }
  });

  // Scale millimeters -> Three.js meters (1:1 physical scale on ChArUco board)
  rawScene.scale.multiplyScalar(clamp(Number(unitScale) || 0.001, 0.0001, 1.0));
  wrap.add(rawScene);
  wrap.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(rawScene);
  if (!box.isEmpty()) {
    const ct = new THREE.Vector3();
    box.getCenter(ct);
    rawScene.position.x -= ct.x;
    rawScene.position.y -= box.min.y;
    rawScene.position.z -= ct.z;
  }

  return wrap;
}

/**
 * Compiles a Sculta pipe script into a Three.js Group ready for SpatialSync.
 * Returns { root, anim: [], exp: [] } or null if compilation fails.
 */
export async function compileScultaToThree(script, { color = '#22d3ee', mat = 'matte', wf = false, unitScale = 0.001 } = {}) {
  const cleanScript = String(script || '').trim();
  if (!cleanScript) return null;

  const api = await initSculta();
  if (!api) return null;

  let handle = null;
  try {
    handle = evalScultaScript(api, cleanScript);
    const glbBytes = exportScultaBytes(api, handle, 'glb');
    const buf = glbBytes instanceof ArrayBuffer
      ? glbBytes
      : glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);

    const rawScene = await new Promise((resolve, reject) => {
      gltfLoader.parse(buf, '', (gltf) => resolve(gltf.scene || gltf.scenes[0]), reject);
    });

    const root = groundAndCenter(rawScene, { color, mat, wf, unitScale });
    return { root, anim: [], exp: [] };
  } catch (err) {
    console.warn('[Sculta] Pipe compile error:', err);
    return null;
  } finally {
    if (handle && typeof handle.free === 'function') {
      try { handle.free(); } catch (_) {}
    }
  }
}

/**
 * Exports a Sculta pipe script directly to real CAD / 3D-printing formats:
 * 'step' (.step), '3mf' (.3mf), 'stl' (.stl), or 'glb' (.glb).
 */
export async function exportScultaCAD(script, format = 'step', name = 'SpatialSync_CAD') {
  const cleanScript = String(script || '').trim();
  const fmt = String(format || 'step').toLowerCase();
  if (!cleanScript) {
    toast('No Sculta script on this object to export', 'warn');
    return false;
  }

  const api = await initSculta();
  if (!api) {
    toast('Sculta WASM engine unavailable (check Js/wasm/sculta.wasm)', 'err');
    return false;
  }

  let handle = null;
  try {
    handle = evalScultaScript(api, cleanScript);
    const out = exportScultaBytes(api, handle, fmt);

    const mimeMap = {
      step: 'application/step',
      '3mf': 'model/3mf',
      stl: 'application/octet-stream',
      glb: 'model/gltf-binary'
    };
    const blob = new Blob([out], { type: mimeMap[fmt] || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const safeName = String(name || 'SpatialSync_CAD').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 28);

    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    toast(`Exported ${safeName}.${fmt} (1:1 mm B-rep CAD)!`, 'ok');
    return true;
  } catch (err) {
    toast(`Sculta .${fmt} export failed: ` + (err?.message || 'Unknown error'), 'err');
    return false;
  } finally {
    if (handle && typeof handle.free === 'function') {
      try { handle.free(); } catch (_) {}
    }
  }
}
