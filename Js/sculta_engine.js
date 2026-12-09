import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clamp, toast } from './state.js';

// Self-hosted zero-import WASM binary in Js/wasm/
const LOCAL_WASM_URL = new URL('./wasm/sculta.wasm', import.meta.url).href;

const gltfLoader = new GLTFLoader();
const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder();

let wasmExports = null;
let initPromise = null;
let loadSource = 'unloaded'; // 'local-wasm' | 'failed'
let lastScultaError = '';

/**
 * Lazy-loads and instantiates your self-hosted Js/wasm/sculta.wasm directly.
 * Zero external CDN glue required.
 */
export async function initSculta() {
  if (wasmExports) return wasmExports;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      let instance = null;
      const res = await fetch(LOCAL_WASM_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching Js/wasm/sculta.wasm`);

      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          const streamed = await WebAssembly.instantiateStreaming(res.clone(), {});
          instance = streamed.instance;
        } catch (_) {
          // Fallback if server MIME type is not application/wasm
          const buf = await res.arrayBuffer();
          const inst = await WebAssembly.instantiate(buf, {});
          instance = inst.instance;
        }
      } else {
        const buf = await res.arrayBuffer();
        const inst = await WebAssembly.instantiate(buf, {});
        instance = inst.instance;
      }

      if (!instance || !instance.exports || !instance.exports.memory) {
        throw new Error('WASM loaded but missing linear memory export');
      }

      wasmExports = instance.exports;
      loadSource = 'local-wasm';
      lastScultaError = '';
      console.log('[Sculta] Native WASM ready:', Object.keys(wasmExports).filter((k) => k.startsWith('sculta_')));
      return wasmExports;
    } catch (err) {
      lastScultaError = err?.message || String(err);
      console.warn('[Sculta] Native WASM init failed:', lastScultaError);
      loadSource = 'failed';
      initPromise = null;
      return null;
    }
  })();

  return initPromise;
}

export const isScultaReady = () => Boolean(wasmExports);
export const getScultaSource = () => loadSource;
export const getLastScultaError = () => lastScultaError;

function writeUtf8(exp, str) {
  const bytes = utf8Enc.encode(str);
  const alloc = exp.sculta_alloc;
  if (typeof alloc !== 'function') throw new Error('Missing sculta_alloc export');
  const ptr = alloc(bytes.length || 1);
  if (!ptr) throw new Error('WASM allocation failed');
  new Uint8Array(exp.memory.buffer, ptr, bytes.length).set(bytes);
  return { ptr, len: bytes.length };
}

function freeUtf8(exp, ptr, len) {
  if (!ptr) return;
  try {
    if (typeof exp.sculta_dealloc === 'function') {
      exp.sculta_dealloc(ptr, len || 1);
    }
  } catch (_) {}
}

function consumeResult(exp, resHandle) {
  if (!resHandle) {
    return { isErr: true, bytes: new Uint8Array(0), text: 'WASM returned null result handle' };
  }
  try {
    const isErr = typeof exp.sculta_result_is_err === 'function'
      ? Boolean(exp.sculta_result_is_err(resHandle))
      : false;
    const ptr = typeof exp.sculta_result_ptr === 'function' ? exp.sculta_result_ptr(resHandle) : 0;
    const len = typeof exp.sculta_result_len === 'function' ? exp.sculta_result_len(resHandle) : 0;
    const bytes = (ptr && len > 0)
      ? new Uint8Array(exp.memory.buffer, ptr, len).slice()
      : new Uint8Array(0);
    const text = isErr ? utf8Dec.decode(bytes) : '';
    return { isErr, bytes, text };
  } finally {
    if (typeof exp.sculta_result_free === 'function') {
      try { exp.sculta_result_free(resHandle); } catch (_) {}
    }
  }
}

/**
 * Evaluates a Sculta-Pipe script inside an isolated WASM session and exports
 * the resulting scene in the requested format ('glb', 'step', '3mf', 'stl').
 */
async function evalAndExportBytes(script, format = 'glb') {
  const exp = await initSculta();
  if (!exp) throw new Error(lastScultaError || 'Sculta WASM not loaded');

  if (typeof exp.sculta_session_new !== 'function' || typeof exp.sculta_session_eval !== 'function') {
    throw new Error('WASM missing sculta_session_new / sculta_session_eval exports');
  }

  const session = exp.sculta_session_new();
  if (!session) throw new Error('Failed to create Sculta WASM session');

  try {
    // 1. Evaluate pipe script
    const sBuf = writeUtf8(exp, script);
    let evalRes;
    try {
      evalRes = consumeResult(exp, exp.sculta_session_eval(session, sBuf.ptr, sBuf.len));
    } finally {
      freeUtf8(exp, sBuf.ptr, sBuf.len);
    }
    if (evalRes.isErr) {
      throw new Error(evalRes.text || 'Sculta script syntax error');
    }

    // 2. Export scene bytes
    const fmt = String(format || 'glb').toLowerCase();
    const fBuf = writeUtf8(exp, fmt);
    let exportRes;
    try {
      const exportFn = exp.sculta_session_export_scene || exp.sculta_session_export;
      if (typeof exportFn !== 'function') {
        throw new Error('WASM missing sculta_session_export_scene / sculta_session_export');
      }
      exportRes = consumeResult(exp, exportFn(session, fBuf.ptr, fBuf.len));
    } finally {
      freeUtf8(exp, fBuf.ptr, fBuf.len);
    }

    if (exportRes.isErr) {
      throw new Error(exportRes.text || `Sculta export (${fmt}) failed`);
    }
    if (!exportRes.bytes || exportRes.bytes.byteLength === 0) {
      throw new Error(`Sculta export (${fmt}) returned 0 bytes`);
    }

    lastScultaError = '';
    return exportRes.bytes;
  } finally {
    if (typeof exp.sculta_session_free === 'function') {
      try { exp.sculta_session_free(session); } catch (_) {}
    }
  }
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
 * Compiles a Sculta-Pipe script into a Three.js Group ready for SpatialSync.
 * Returns { root, anim: [], exp: [] } or null if compilation fails.
 */
export async function compileScultaToThree(script, { color = '#22d3ee', mat = 'matte', wf = false, unitScale = 0.001 } = {}) {
  const cleanScript = String(script || '').trim();
  if (!cleanScript) {
    lastScultaError = 'Empty Sculta script';
    return null;
  }

  try {
    const glbBytes = await evalAndExportBytes(cleanScript, 'glb');
    const buf = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);

    const rawScene = await new Promise((resolve, reject) => {
      gltfLoader.parse(buf, '', (gltf) => resolve(gltf.scene || gltf.scenes[0]), reject);
    });

    const root = groundAndCenter(rawScene, { color, mat, wf, unitScale });
    return { root, anim: [], exp: [] };
  } catch (err) {
    lastScultaError = err?.message || String(err);
    console.warn('[Sculta] Pipe compile error:', lastScultaError);
    return null;
  }
}

/**
 * Exports a Sculta-Pipe script directly to real CAD / 3D-printing formats:
 * 'step' (.step), '3mf' (.3mf), 'stl' (.stl), or 'glb' (.glb).
 */
export async function exportScultaCAD(script, format = 'step', name = 'SpatialSync_CAD') {
  const cleanScript = String(script || '').trim();
  const fmt = String(format || 'step').toLowerCase();
  if (!cleanScript) {
    toast('No Sculta script on this object to export', 'warn');
    return false;
  }

  try {
    const out = await evalAndExportBytes(cleanScript, fmt);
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
    lastScultaError = err?.message || String(err);
    toast(`Sculta .${fmt} export failed: ` + lastScultaError.slice(0, 90), 'err');
    return false;
  }
}
