// Background ES Module Web Worker for Quantized Depth Anything V2 Small
// Runs 100% off the main thread so Three.js & UI never freeze on mobile phones.

const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.6.3';
const MODEL_ID = 'onnx-community/depth-anything-v2-small';

let estimator = null;
let RawImageCtor = null;
let backendUsed = 'none';
let busy = false;

async function initModel() {
  if (estimator) {
    self.postMessage({ type: 'ready', backend: backendUsed });
    return;
  }

  try {
    self.postMessage({ type: 'status', text: 'Loading Transformers.js runtime…' });
    const tf = await import(TRANSFORMERS_CDN);
    const { pipeline, env, RawImage } = tf;
    RawImageCtor = RawImage;

    env.allowLocalModels = false;
    env.useBrowserCache = true;

    const progress_callback = (info) => {
      if (!info) return;
      if (info.status === 'progress' && typeof info.progress === 'number') {
        self.postMessage({
          type: 'progress',
          pct: Math.round(info.progress),
          file: info.file || 'model'
        });
      } else if (info.status === 'initiate' || info.status === 'done') {
        self.postMessage({ type: 'status', text: `Preparing ${info.file || 'AI weights'}…` });
      }
    };

    // Detect WebGPU + shader-f16 support for fast fp16 GPU inference; else use compact 27MB q8 WASM
    let tryWebGPU = false;
    try {
      if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter && adapter.features && adapter.features.has('shader-f16')) {
          tryWebGPU = true;
        }
      }
    } catch (_) {
      tryWebGPU = false;
    }

    if (tryWebGPU) {
      try {
        self.postMessage({ type: 'status', text: 'Loading Depth Anything V2 (WebGPU fp16)…' });
        estimator = await pipeline('depth-estimation', MODEL_ID, {
          device: 'webgpu',
          dtype: 'fp16',
          progress_callback
        });
        backendUsed = 'WebGPU fp16';
      } catch (gpuErr) {
        self.postMessage({ type: 'status', text: 'WebGPU fallback -> WASM q8…' });
        estimator = null;
      }
    }

    if (!estimator) {
      self.postMessage({ type: 'status', text: 'Loading Depth Anything V2 (WASM q8 ~27MB)…' });
      estimator = await pipeline('depth-estimation', MODEL_ID, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback
      });
      backendUsed = 'WASM q8';
    }

    self.postMessage({ type: 'ready', backend: backendUsed });
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  }
}

async function runInference(msg) {
  if (!estimator || !RawImageCtor || busy) return;
  busy = true;
  const t0 = performance.now();
  try {
    const rgba = new Uint8ClampedArray(msg.buffer);
    const rawImg = new RawImageCtor(rgba, msg.width, msg.height, 4);
    const out = await estimator(rawImg);

    const pred = out?.predicted_depth;
    let outW = msg.width;
    let outH = msg.height;
    let disp = null;

    if (pred && pred.data && pred.dims) {
      const dims = pred.dims;
      outH = dims[dims.length - 2];
      outW = dims[dims.length - 1];
      disp = new Float32Array(pred.data.length);
      disp.set(pred.data);
    } else if (out?.depth?.data) {
      outW = out.depth.width;
      outH = out.depth.height;
      disp = new Float32Array(outW * outH);
      for (let i = 0; i < disp.length; i++) disp[i] = out.depth.data[i];
    } else {
      throw new Error('Empty depth prediction');
    }

    // Min-Max normalize to 0..255 (brighter = closer) for Inferno colormap & robust scaling
    let minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < disp.length; i++) {
      const v = disp[i];
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const span = Math.max(1e-5, maxV - minV);
    const norm = new Uint8Array(disp.length);
    for (let i = 0; i < disp.length; i++) {
      norm[i] = Math.max(0, Math.min(255, Math.round(((disp[i] - minV) / span) * 255)));
    }

    const ms = Math.round(performance.now() - t0);
    self.postMessage(
      { type: 'result', id: msg.id, width: outW, height: outH, dispBuffer: disp.buffer, normBuffer: norm.buffer, ms },
      [disp.buffer, norm.buffer]
    );
  } catch (err) {
    self.postMessage({ type: 'infer_error', message: err?.message || String(err) });
  } finally {
    busy = false;
  }
}

self.onmessage = (e) => {
  const msg = e.data;
  if (!msg) return;
  if (msg.type === 'init') initModel();
  else if (msg.type === 'infer') runInference(msg);
};
