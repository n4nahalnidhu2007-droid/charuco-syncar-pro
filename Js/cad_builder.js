import * as THREE from 'three';
import { clamp, toast } from './state.js';
import { initSculta, compileScultaToThree, exportScultaCAD, getLastScultaError } from './sculta_engine.js';

let csgLibPromise = null;
let stlExporterPromise = null;

/**
 * Lazily initializes the Sculta WASM engine once.
 * Returns true if ready, false if unavailable.
 */
export async function ensureScultaReady() {
  const api = await initSculta();
  return Boolean(api);
}

/**
 * Builds a watertight B-rep 3D mesh from a Sculta pipe script (`kind: 'sculta'`).
 * Surfaces real compilation errors via toast before falling back to a placeholder box.
 */
export async function buildScultaMesh(spec, { color = '#22d3ee', wf = false } = {}) {
  const script = typeof spec === 'string' ? spec : (spec?.script || '');
  const mat = (typeof spec === 'object' && spec?.mat) ? spec.mat : 'matte';
  const unitScale = (typeof spec === 'object' && Number.isFinite(spec?.unitScale)) ? spec.unitScale : 0.001;

  const built = await compileScultaToThree(script, {
    color: color || spec?.color || '#22d3ee',
    mat,
    wf: Boolean(wf),
    unitScale
  });

  if (built && built.root) {
    built.root.userData.engine = 'sculta';
    return built;
  }

  const errMsg = getLastScultaError();
  if (errMsg) {
    toast(`Sculta compile error: ${errMsg.slice(0, 100)}`, 'warn');
  }

  // Safe fallback if script syntax failed or WASM unavailable
  const fbMat = makeCADMaterial(color || spec?.color || '#f59e0b', mat, Boolean(wf));
  const fb = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, 0.045), fbMat);
  fb.userData.engine = 'sculta-fallback';
  return { root: groundAndCenter(fb), anim: [], exp: [] };
}

export { exportScultaCAD };

async function getCSG() {
  if (!csgLibPromise) {
    csgLibPromise = import('https://esm.sh/three-bvh-csg@0.0.17?external=three')
      .then((m) => ({
        Brush: m.Brush,
        Evaluator: m.Evaluator,
        ADDITION: m.ADDITION,
        SUBTRACTION: m.SUBTRACTION,
        INTERSECTION: m.INTERSECTION
      }))
      .catch(() => null);
  }
  return csgLibPromise;
}

async function getSTLExporter() {
  if (!stlExporterPromise) {
    stlExporterPromise = import('three/addons/exporters/STLExporter.js')
      .then((m) => m.STLExporter)
      .catch(() => null);
  }
  return stlExporterPromise;
}

function makeCADGeometry(op) {
  const shape = String(op?.shape || 'box').toLowerCase();
  const sz = Array.isArray(op?.size) ? op.size : [40, 40, 40];
  const w = clamp(Number(sz[0]) || 40, 2, 260) * 0.001;
  const h = clamp(Number(sz[1]) || 40, 2, 260) * 0.001;
  const d = clamp(Number(sz[2]) || (Number(sz[0]) || 40), 2, 260) * 0.001;

  if (shape === 'cylinder' || shape === 'hole' || shape === 'tube') {
    return new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, 24);
  }
  if (shape === 'sphere' || shape === 'ball') {
    return new THREE.SphereGeometry(w * 0.5, 22, 16);
  }
  if (shape === 'cone') {
    return new THREE.ConeGeometry(w * 0.5, h, 24);
  }
  if (shape === 'wedge' || shape === 'ramp') {
    const s = new THREE.Shape();
    s.moveTo(-w * 0.5, -h * 0.5);
    s.lineTo(w * 0.5, -h * 0.5);
    s.lineTo(w * 0.5, h * 0.5);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
    g.translate(0, 0, -d * 0.5);
    return g;
  }
  return new THREE.BoxGeometry(w, h, d);
}

function makeCADMaterial(colorHex, matType = 'matte', wf = false) {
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
    color: col, roughness: 0.44, metalness: 0.18, envMapIntensity: 1.0, wireframe: wf
  });
}

function applyOpTransform(obj3d, op) {
  const p = Array.isArray(op?.pos) ? op.pos : [0, 0, 0];
  const r = Array.isArray(op?.rot) ? op.rot : [0, 0, 0];
  obj3d.position.set(
    clamp(Number(p[0]) || 0, -250, 250) * 0.001,
    clamp(Number(p[1]) || 0, -250, 250) * 0.001,
    clamp(Number(p[2]) || 0, -250, 250) * 0.001
  );
  obj3d.rotation.set(
    THREE.MathUtils.degToRad(Number(r[0]) || 0),
    THREE.MathUtils.degToRad(Number(r[1]) || 0),
    THREE.MathUtils.degToRad(Number(r[2]) || 0)
  );
  obj3d.updateMatrixWorld(true);
}

function groundAndCenter(meshOrGroup) {
  const wrap = new THREE.Group();
  wrap.add(meshOrGroup);
  wrap.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(meshOrGroup);
  if (!box.isEmpty()) {
    const ct = new THREE.Vector3();
    box.getCenter(ct);
    meshOrGroup.position.x -= ct.x;
    meshOrGroup.position.y -= box.min.y;
    meshOrGroup.position.z -= ct.z;
  }

  wrap.traverse((ch) => {
    if (ch.isMesh) {
      ch.castShadow = true;
      ch.receiveShadow = true;
    }
  });
  return wrap;
}

export async function buildCADMesh(spec, { color = '#22d3ee', wf = false } = {}) {
  const mat = makeCADMaterial(color || spec?.color, spec?.mat || 'matte', Boolean(wf));

  const ops = Array.isArray(spec?.ops) && spec.ops.length
    ? spec.ops.slice(0, 14)
    : [{ op: 'base', shape: 'box', size: [50, 50, 50], pos: [0, 25, 0], rot: [0, 0, 0] }];

  const csg = await getCSG();

  // Fallback if offline / CDN unavailable: render positive shapes cleanly
  if (!csg) {
    const grp = new THREE.Group();
    for (const op of ops) {
      if (String(op?.op || 'add').toLowerCase() === 'cut') continue;
      const m = new THREE.Mesh(makeCADGeometry(op), mat);
      applyOpTransform(m, op);
      grp.add(m);
    }
    return { root: groundAndCenter(grp), anim: [], exp: [] };
  }

  const evaluator = new csg.Evaluator();
  evaluator.useGroups = false;
  let resultBrush = null;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const kind = String(op?.op || (i === 0 ? 'base' : 'add')).toLowerCase();
    const geom = makeCADGeometry(op);
    const brush = new csg.Brush(geom, mat);
    applyOpTransform(brush, op);

    if (!resultBrush) {
      resultBrush = brush;
      continue;
    }

    let mode = csg.ADDITION;
    if (kind === 'cut' || kind === 'subtract' || kind === 'sub') mode = csg.SUBTRACTION;
    else if (kind === 'intersect' || kind === 'and') mode = csg.INTERSECTION;

    try {
      const next = evaluator.evaluate(resultBrush, brush, mode);
      resultBrush.geometry.dispose();
      brush.geometry.dispose();
      resultBrush = next;
    } catch (_) {
      brush.geometry.dispose();
    }
  }

  if (!resultBrush) {
    const fb = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), mat);
    return { root: groundAndCenter(fb), anim: [], exp: [] };
  }

  resultBrush.geometry.computeVertexNormals();
  const finalMesh = new THREE.Mesh(resultBrush.geometry, mat);
  finalMesh.userData.engine = 'csg';
  return { root: groundAndCenter(finalMesh), anim: [], exp: [] };
}

export async function exportObjectToSTL(pivot, name = 'SpatialSync_Part') {
  if (!pivot) {
    toast('Select a 3D object first to export STL', 'warn');
    return false;
  }
  const STLExporter = await getSTLExporter();
  if (!STLExporter) {
    toast('STL Exporter failed to load (check network)', 'err');
    return false;
  }

  try {
    const exporter = new STLExporter();
    const exportWrap = new THREE.Group();
    const clone = pivot.clone(true);
    // Convert Three.js meters -> exact 1:1 millimeters for 3D printer slicers (Cura / Prusa / Bambu)
    clone.position.set(0, 0, 0);
    clone.rotation.set(0, 0, 0);
    clone.scale.multiplyScalar(1000);
    exportWrap.add(clone);
    exportWrap.updateMatrixWorld(true);

    const bin = exporter.parse(exportWrap, { binary: true });
    const blob = new Blob([bin], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const safeName = String(name || 'SpatialSync_Part').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 28);

    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.stl`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    toast(`Exported ${safeName}.stl (1:1 mm for 3D printing)!`, 'ok');
    return true;
  } catch (err) {
    toast('STL export failed: ' + (err?.message || 'Unknown error'), 'err');
    return false;
  }
}
