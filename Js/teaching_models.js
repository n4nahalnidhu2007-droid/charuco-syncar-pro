import * as THREE from 'three';

export const TEACHING_MODELS_META = {
  motor: {
    id: 'motor',
    name: '2-Stroke Engine',
    domain: 'Engineering',
    unit: 'rpm',
    minSpeed: 1000,
    maxSpeed: 12000,
    defaultSpeed: 6000,
    step: 250,
    phases: ['Intake', 'Compression', 'Power', 'Blowdown']
  },
  heart: {
    id: 'heart',
    name: 'Beating Heart',
    domain: 'Medical',
    unit: 'bpm',
    minSpeed: 40,
    maxSpeed: 160,
    defaultSpeed: 72,
    step: 2,
    phases: ['Atrial Systole', 'Ventricular Systole', 'Diastole']
  },
  building: {
    id: 'building',
    name: 'Smart Tower',
    domain: 'Architecture',
    unit: '% flow',
    minSpeed: 20,
    maxSpeed: 200,
    defaultSpeed: 100,
    step: 10,
    phases: ['Structural Core', 'Vertical Transit', 'HVAC Airflow', 'Solar Load']
  }
};

export function isTeachingModelId(id) {
  return id === 'motor' || id === 'heart' || id === 'building';
}

/* =========================================================================
   CUSTOM GLSL X-RAY BLUEPRINT FRESNEL + SCANLINE SHADER
   ========================================================================= */
function createXRayMaterial(hexColor = 0x38bdf8, opacity = 0.34, wf = false) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(hexColor) },
      uOpacity: { value: opacity },
      uTime: { value: 0 }
    },
    vertexShader: `
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalW = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      void main() {
        float ndv = abs(dot(normalize(vNormalW), normalize(vViewDir)));
        float fresnel = pow(1.0 - clamp(ndv, 0.0, 1.0), 2.1);
        float scan = 0.86 + 0.14 * sin(vLocalPos.y * 260.0 - uTime * 3.2);
        float alpha = clamp((uOpacity * 0.42 + fresnel * 0.78) * scan, 0.06, 0.92);
        vec3 col = uColor * (0.72 + fresnel * 0.95) * scan;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    wireframe: Boolean(wf)
  });
}

function makeEmitterBase(accentHex = 0x38bdf8) {
  const grp = new THREE.Group();
  const ring1 = new THREE.Mesh(
    new THREE.RingGeometry(0.044, 0.047, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
  );
  ring1.position.y = 0.0008;
  const ring2 = new THREE.Mesh(
    new THREE.RingGeometry(0.052, 0.0535, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })
  );
  ring2.position.y = 0.0008;
  grp.add(ring1, ring2);
  return grp;
}

function createAnchorNode(parent, id, num, label, x, y, z) {
  const n = new THREE.Object3D();
  n.position.set(x, y, z);
  n.userData = { id, num, label };
  parent.add(n);
  return n;
}

/* =========================================================================
   1. WORKING CUTAWAY 2-STROKE ENGINE / MOTOR (DEFAULT)
   ========================================================================= */
function buildCutawayEngine({ color = '#38bdf8', wf = false }) {
  const root = new THREE.Group();
  const exp = [];
  const anchors = [];
  const xrayMats = [];
  const shellNodes = [];

  const registerExp = (obj, ev) => {
    obj.userData.rest = obj.position.clone();
    obj.userData.exp = new THREE.Vector3(...ev);
    exp.push(obj);
    return obj;
  };

  const acc = new THREE.Color(color || '#38bdf8');
  const xrayBlue = createXRayMaterial(acc.getHex(), 0.36, wf);
  xrayMats.push(xrayBlue);

  const alloyMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.24, metalness: 0.86, wireframe: wf });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.34, metalness: 0.78, wireframe: wf });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.25, metalness: 0.82, wireframe: wf });
  const chamberMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 0.65,
    transparent: true, opacity: 0.55, roughness: 0.2, depthWrite: false
  });
  const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0 });

  root.add(makeEmitterBase(acc.getHex()));

  // Crankcase + Cylinder Barrel (X-Ray Shell)
  const shellGroup = registerExp(new THREE.Group(), [0, 0.025, 0]);
  shellNodes.push(shellGroup);
  root.add(shellGroup);

  const crankcase = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.028, 28), xrayBlue);
  crankcase.rotation.z = Math.PI / 2;
  crankcase.position.set(0, 0.032, 0);
  shellGroup.add(crankcase);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.044, 28, 1, true), xrayBlue);
  barrel.position.set(0, 0.068, 0);
  shellGroup.add(barrel);

  // Cooling head fins
  for (let i = 0; i < 6; i++) {
    const fin = new THREE.Mesh(new THREE.CylinderGeometry(0.0245, 0.0245, 0.0016, 28), xrayBlue);
    fin.position.set(0, 0.054 + i * 0.0062, 0);
    shellGroup.add(fin);
  }
  const headCap = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.022, 0.009, 24), xrayBlue);
  headCap.position.set(0, 0.094, 0);
  shellGroup.add(headCap);

  // Spark Plug
  const plugGroup = registerExp(new THREE.Group(), [0, 0.042, 0]);
  plugGroup.position.set(0, 0.101, 0);
  const plugBody = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0032, 0.013, 12), alloyMat);
  const plugTip = new THREE.Mesh(new THREE.SphereGeometry(0.0034, 10, 10), sparkMat);
  plugTip.position.y = -0.009;
  plugGroup.add(plugBody, plugTip);
  root.add(plugGroup);

  // Combustion Chamber Volume (color shifts Cyan <-> Orange)
  const chamberMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0145, 0.0145, 0.016, 20), chamberMat);
  chamberMesh.position.set(0, 0.082, 0);
  root.add(chamberMesh);

  // Crankshaft & Flywheel Assembly
  const crankPivot = registerExp(new THREE.Group(), [0, -0.012, 0.022]);
  crankPivot.position.set(0, 0.032, 0);
  root.add(crankPivot);

  const webL = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.005, 24), darkMetal);
  webL.rotation.x = Math.PI / 2; webL.position.z = -0.008;
  const webR = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.005, 24), darkMetal);
  webR.rotation.x = Math.PI / 2; webR.position.z = 0.008;
  const crankPin = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.018, 12), brassMat);
  crankPin.rotation.x = Math.PI / 2; crankPin.position.set(0, 0.010, 0);
  const flywheel = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.007, 24), alloyMat);
  flywheel.rotation.x = Math.PI / 2; flywheel.position.z = 0.019;
  crankPivot.add(webL, webR, crankPin, flywheel);

  // Reciprocating Piston + Pegged Rings
  const pistonGroup = registerExp(new THREE.Group(), [0, 0.018, 0]);
  pistonGroup.position.set(0, 0.068, 0);
  const pistonBody = new THREE.Mesh(new THREE.CylinderGeometry(0.0148, 0.0148, 0.018, 22), alloyMat);
  const ringTop = new THREE.Mesh(new THREE.TorusGeometry(0.0151, 0.0009, 8, 24).rotateX(Math.PI / 2), brassMat);
  ringTop.position.y = 0.0055;
  const ringBot = new THREE.Mesh(new THREE.TorusGeometry(0.0151, 0.0009, 8, 24).rotateX(Math.PI / 2), brassMat);
  ringBot.position.y = 0.0022;
  pistonGroup.add(pistonBody, ringTop, ringBot);
  root.add(pistonGroup);

  // Connecting Rod
  const rodGeo = new THREE.BoxGeometry(0.0042, 0.036, 0.0042);
  const rodMesh = new THREE.Mesh(rodGeo, alloyMat);
  root.add(rodMesh);

  // Reed Valve & Carburetor Intake (Right side)
  const intakeGroup = registerExp(new THREE.Group(), [0.035, 0.008, 0]);
  intakeGroup.position.set(0.032, 0.044, 0);
  const reedBody = new THREE.Mesh(new THREE.ConeGeometry(0.009, 0.016, 4).rotateZ(Math.PI / 2), alloyMat);
  const carbCyl = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.022, 16).rotateZ(Math.PI / 2), darkMetal);
  carbCyl.position.x = 0.018;
  intakeGroup.add(reedBody, carbCyl);
  root.add(intakeGroup);

  // Curved Expansion Chamber Exhaust (Left side)
  const exhaustCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.016, 0.068, 0),
    new THREE.Vector3(-0.038, 0.060, 0.006),
    new THREE.Vector3(-0.048, 0.034, 0.008),
    new THREE.Vector3(-0.024, 0.012, 0.010),
    new THREE.Vector3(0.026, 0.012, 0.010)
  ]);
  const exhaustMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b, roughness: 0.45, metalness: 0.55,
    transparent: true, opacity: 0.78, wireframe: wf
  });
  const exhaustMesh = registerExp(new THREE.Mesh(new THREE.TubeGeometry(exhaustCurve, 28, 0.0085, 14, false), exhaustMat), [-0.03, -0.008, 0]);
  root.add(exhaustMesh);

  // Animated Dotted Pressure-Wave Flow Particles along Exhaust
  const flowGroup = new THREE.Group();
  root.add(flowGroup);
  const dotGeo = new THREE.SphereGeometry(0.0017, 6, 6);
  const dotMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
  const flowDots = [];
  for (let i = 0; i < 18; i++) {
    const d = new THREE.Mesh(dotGeo, dotMat);
    d.userData.t = i / 18;
    flowGroup.add(d);
    flowDots.push(d);
  }

  // Exact 3D Anchors for Viewpoint-Aware Callouts
  anchors.push(
    createAnchorNode(plugGroup, 'spark', 1, 'Spark plug', 0, 0.005, 0),
    createAnchorNode(shellGroup, 'fins', 2, 'Head fins', 0.023, 0.078, 0),
    createAnchorNode(root, 'exhaust_port', 3, 'Exhaust port', -0.019, 0.068, 0),
    createAnchorNode(root, 'transfer', 4, 'Transfer port', 0.017, 0.060, 0),
    createAnchorNode(pistonGroup, 'piston', 5, 'Piston (valve)', 0, 0.002, 0.014),
    createAnchorNode(crankPivot, 'crank', 6, 'Crank webs', 0, -0.008, 0.012),
    createAnchorNode(intakeGroup, 'reed', 7, 'Reed valve', 0.004, 0, 0),
    createAnchorNode(exhaustMesh, 'chamber', 8, 'Expansion chamber', -0.044, 0.028, 0.008)
  );

  let angle = 0;
  let phaseName = 'Intake';
  const _colFresh = new THREE.Color(0x38bdf8);
  const _colBurn = new THREE.Color(0xf97316);
  const _tmpCol = new THREE.Color();

  const teaching = {
    modelId: 'motor',
    getPhase: () => phaseName,
    getAnchors: () => anchors,
    setLayers({ shell = true, flow = true } = {}) {
      shellNodes.forEach((n) => { n.visible = Boolean(shell); });
      flowGroup.visible = Boolean(flow);
    },
    update(dt, sim = {}) {
      const playing = sim.playing !== false;
      const slowMo = sim.slowMo || 0.25;
      const rpm = sim.speed || 6000;
      const stepDelta = sim.stepDelta || 0;

      for (const m of xrayMats) m.uniforms.uTime.value += dt;

      if (playing) {
        angle = (angle + dt * (rpm / 6000) * Math.PI * 3.2 * slowMo) % (Math.PI * 2);
      } else if (stepDelta) {
        angle = (angle + stepDelta + Math.PI * 2) % (Math.PI * 2);
      }

      crankPivot.rotation.z = -angle;

      // Exact slider-crank kinematics
      const r = 0.010;
      const L = 0.036;
      const cx = Math.sin(angle) * r;
      const cy = Math.cos(angle) * r;
      const py = 0.032 + cy + Math.sqrt(Math.max(0.0001, L * L - cx * cx));
      pistonGroup.position.y = py + (pistonGroup.userData.exp.y * (sim.explode || 0));

      // Connecting rod midpoint & tilt
      const pinX = cx, pinY = 0.032 + cy;
      rodMesh.position.set(pinX * 0.5, (pinY + py) * 0.5, 0);
      rodMesh.rotation.z = Math.atan2(pinX, py - pinY);

      // Phase & Combustion Chamber color
      const deg = ((angle * 180) / Math.PI + 360) % 360;
      if (deg < 90) {
        phaseName = 'Power';
        _tmpCol.copy(_colBurn);
        sparkMat.opacity = deg < 22 ? 0.95 : 0.0;
      } else if (deg < 170) {
        phaseName = 'Blowdown';
        _tmpCol.copy(_colBurn).lerp(_colFresh, (deg - 90) / 80);
        sparkMat.opacity = 0.0;
      } else if (deg < 260) {
        phaseName = 'Intake';
        _tmpCol.copy(_colFresh);
        sparkMat.opacity = 0.0;
      } else {
        phaseName = 'Compression';
        _tmpCol.copy(_colFresh).lerp(_colBurn, ((deg - 260) / 100) * 0.35);
        sparkMat.opacity = deg > 348 ? 0.95 : 0.0;
      }

      chamberMat.color.copy(_tmpCol);
      chamberMat.emissive.copy(_tmpCol);
      const topY = 0.090;
      const h = Math.max(0.004, topY - (py + 0.009));
      chamberMesh.scale.y = h / 0.016;
      chamberMesh.position.y = (py + 0.009) + h * 0.5;

      // Animate pressure-wave flow particles along exhaust
      if (flowGroup.visible) {
        const flowStep = playing ? dt * 0.55 * slowMo * (rpm / 6000) : 0;
        for (const d of flowDots) {
          d.userData.t = (d.userData.t + flowStep) % 1;
          exhaustCurve.getPointAt(d.userData.t, d.position);
        }
      }
    }
  };

  return { root, anim: [], exp, teaching };
}

/* =========================================================================
   2. BEATING HUMAN HEART (MEDICAL TEACHING MODE)
   ========================================================================= */
function buildBeatingHeart({ color = '#fb7185', wf = false }) {
  const root = new THREE.Group();
  const exp = [];
  const anchors = [];
  const xrayMats = [];
  const shellNodes = [];

  const registerExp = (obj, ev) => {
    obj.userData.rest = obj.position.clone();
    obj.userData.exp = new THREE.Vector3(...ev);
    exp.push(obj);
    return obj;
  };

  const xrayHeart = createXRayMaterial(0x38bdf8, 0.30, wf);
  xrayMats.push(xrayHeart);

  const arterialMat = new THREE.MeshStandardMaterial({
    color: 0xf43f5e, emissive: 0xbe123c, emissiveIntensity: 0.38, roughness: 0.32, metalness: 0.15, wireframe: wf
  });
  const venousMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9, emissive: 0x0369a1, emissiveIntensity: 0.35, roughness: 0.34, metalness: 0.15, wireframe: wf
  });

  root.add(makeEmitterBase(0xf43f5e));

  const heartCore = new THREE.Group();
  heartCore.position.set(0, 0.052, 0);
  root.add(heartCore);

  // Outer translucent X-Ray Pericardium Shell
  const outerShell = registerExp(new THREE.Mesh(new THREE.SphereGeometry(0.032, 26, 22), xrayHeart), [0, 0.012, 0.025]);
  outerShell.scale.set(0.95, 1.18, 0.85);
  shellNodes.push(outerShell);
  heartCore.add(outerShell);

  // Chambers
  const lv = registerExp(new THREE.Mesh(new THREE.SphereGeometry(0.017, 20, 18), arterialMat), [-0.018, -0.010, 0.008]);
  lv.position.set(-0.009, -0.008, 0.003); lv.scale.set(0.95, 1.25, 0.9);
  const rv = registerExp(new THREE.Mesh(new THREE.SphereGeometry(0.015, 20, 18), venousMat), [0.018, -0.010, 0.008]);
  rv.position.set(0.010, -0.007, 0.005); rv.scale.set(0.9, 1.18, 0.85);
  const la = registerExp(new THREE.Mesh(new THREE.SphereGeometry(0.012, 18, 16), arterialMat), [-0.018, 0.018, -0.008]);
  la.position.set(-0.011, 0.014, -0.004);
  const ra = registerExp(new THREE.Mesh(new THREE.SphereGeometry(0.012, 18, 16), venousMat), [0.018, 0.018, -0.008]);
  ra.position.set(0.012, 0.014, -0.002);
  heartCore.add(lv, rv, la, ra);

  // Aortic Arch
  const aortaCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.004, 0.006, 0),
    new THREE.Vector3(-0.006, 0.034, 0.002),
    new THREE.Vector3(-0.018, 0.038, -0.006),
    new THREE.Vector3(-0.020, 0.010, -0.012)
  ]);
  const aortaMesh = registerExp(new THREE.Mesh(new THREE.TubeGeometry(aortaCurve, 24, 0.0055, 12, false), arterialMat), [-0.012, 0.028, 0]);
  heartCore.add(aortaMesh);

  // Pulmonary Trunk
  const pulmCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.008, 0.004, 0.006),
    new THREE.Vector3(0.004, 0.024, 0.008),
    new THREE.Vector3(-0.012, 0.026, 0.004)
  ]);
  const pulmMesh = registerExp(new THREE.Mesh(new THREE.TubeGeometry(pulmCurve, 18, 0.0045, 10, false), venousMat), [0.012, 0.022, 0.015]);
  heartCore.add(pulmMesh);

  // Vena Cava
  const venaMesh = registerExp(new THREE.Mesh(new THREE.CylinderGeometry(0.0048, 0.0048, 0.044, 14), venousMat), [0.024, 0.012, -0.01]);
  venaMesh.position.set(0.016, 0.018, -0.006);
  heartCore.add(venaMesh);

  // Animated Blood-Flow Particles
  const flowGroup = new THREE.Group();
  heartCore.add(flowGroup);
  const artDotGeo = new THREE.SphereGeometry(0.0018, 6, 6);
  const artDotMat = new THREE.MeshBasicMaterial({ color: 0xfda4af });
  const venDotMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
  const artDots = [], venDots = [];
  for (let i = 0; i < 10; i++) {
    const a = new THREE.Mesh(artDotGeo, artDotMat); a.userData.t = i / 10; flowGroup.add(a); artDots.push(a);
    const v = new THREE.Mesh(artDotGeo, venDotMat); v.userData.t = i / 10; flowGroup.add(v); venDots.push(v);
  }

  anchors.push(
    createAnchorNode(aortaMesh, 'aorta', 1, 'Aortic arch', -0.012, 0.038, -0.002),
    createAnchorNode(pulmMesh, 'pulm', 2, 'Pulmonary trunk', 0.002, 0.025, 0.008),
    createAnchorNode(lv, 'lv', 3, 'Left ventricle', -0.012, -0.004, 0.008),
    createAnchorNode(rv, 'rv', 4, 'Right ventricle', 0.012, -0.004, 0.008),
    createAnchorNode(ra, 'ra', 5, 'Right atrium', 0.012, 0.004, 0),
    createAnchorNode(venaMesh, 'vena', 6, 'Superior vena cava', 0, 0.016, 0)
  );

  let beatPhase = 0;
  let phaseName = 'Diastole';

  const teaching = {
    modelId: 'heart',
    getPhase: () => phaseName,
    getAnchors: () => anchors,
    setLayers({ shell = true, flow = true } = {}) {
      shellNodes.forEach((n) => { n.visible = Boolean(shell); });
      flowGroup.visible = Boolean(flow);
    },
    update(dt, sim = {}) {
      const playing = sim.playing !== false;
      const slowMo = sim.slowMo || 1.0;
      const bpm = sim.speed || 72;
      const stepDelta = sim.stepDelta || 0;

      for (const m of xrayMats) m.uniforms.uTime.value += dt;

      if (playing) {
        beatPhase = (beatPhase + dt * (bpm / 60) * slowMo) % 1.0;
      } else if (stepDelta) {
        beatPhase = (beatPhase + stepDelta / (Math.PI * 2) + 1) % 1.0;
      }

      // Realistic lub-dub systolic/diastolic curve
      let ventScale = 1.0;
      let atriaScale = 1.0;
      if (beatPhase < 0.18) {
        phaseName = 'Atrial Systole';
        atriaScale = 1.0 - Math.sin((beatPhase / 0.18) * Math.PI) * 0.14;
      } else if (beatPhase < 0.45) {
        phaseName = 'Ventricular Systole';
        const p = (beatPhase - 0.18) / 0.27;
        ventScale = 1.0 + Math.sin(p * Math.PI) * 0.16;
      } else {
        phaseName = 'Diastole';
        const p = (beatPhase - 0.45) / 0.55;
        ventScale = 1.0 - Math.sin(p * Math.PI) * 0.04;
      }

      lv.scale.set(0.95 * ventScale, 1.25 * ventScale, 0.9 * ventScale);
      rv.scale.set(0.9 * ventScale, 1.18 * ventScale, 0.85 * ventScale);
      la.scale.setScalar(atriaScale);
      ra.scale.setScalar(atriaScale);
      outerShell.scale.set(0.95 * (0.98 + (ventScale - 1) * 0.4), 1.18 * (0.98 + (ventScale - 1) * 0.4), 0.85);

      if (flowGroup.visible) {
        const fStep = playing ? dt * 0.6 * slowMo * (bpm / 72) : 0;
        for (const a of artDots) { a.userData.t = (a.userData.t + fStep) % 1; aortaCurve.getPointAt(a.userData.t, a.position); }
        for (const v of venDots) { v.userData.t = (v.userData.t + fStep) % 1; pulmCurve.getPointAt(v.userData.t, v.position); }
      }
    }
  };

  return { root, anim: [], exp, teaching };
}

/* =========================================================================
   3. SMART CUTAWAY ARCHITECTURAL TOWER (ARCHITECTURE TEACHING MODE)
   ========================================================================= */
function buildSmartBuilding({ color = '#22d3ee', wf = false }) {
  const root = new THREE.Group();
  const exp = [];
  const anchors = [];
  const xrayMats = [];
  const shellNodes = [];

  const registerExp = (obj, ev) => {
    obj.userData.rest = obj.position.clone();
    obj.userData.exp = new THREE.Vector3(...ev);
    exp.push(obj);
    return obj;
  };

  const xrayGlass = createXRayMaterial(0x38bdf8, 0.28, wf);
  xrayMats.push(xrayGlass);

  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.42, metalness: 0.28, wireframe: wf });
  const slabMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.55, wireframe: wf });
  const elevMat = new THREE.MeshStandardMaterial({ color: 0x34d399, emissive: 0x10b981, emissiveIntensity: 0.65, roughness: 0.2 });
  const solarMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xd97706, emissiveIntensity: 0.4, roughness: 0.25, metalness: 0.7 });

  root.add(makeEmitterBase(0x22d3ee));

  // Podium Base
  const podium = registerExp(new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.007, 0.056), slabMat), [0, -0.01, 0]);
  podium.position.y = 0.0035;
  root.add(podium);

  // Central Structural Core
  const core = registerExp(new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.092, 0.016), concreteMat), [0, 0, -0.025]);
  core.position.y = 0.052;
  root.add(core);

  // 6 Explodable Floor Plates
  const floors = [];
  for (let i = 0; i < 6; i++) {
    const fl = registerExp(
      new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.0028, 0.042), slabMat),
      [0, i * 0.011, 0]
    );
    fl.position.y = 0.016 + i * 0.0145;
    root.add(fl);
    floors.push(fl);
  }

  // Translucent X-Ray Curtain Wall
  const curtain = registerExp(new THREE.Mesh(new THREE.BoxGeometry(0.059, 0.092, 0.045), xrayGlass), [0, 0.015, 0.032]);
  curtain.position.y = 0.054;
  shellNodes.push(curtain);
  root.add(curtain);

  // Rooftop Solar Crown
  const crown = registerExp(new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.005, 0.034), solarMat), [0, 0.068, 0]);
  crown.position.y = 0.103;
  root.add(crown);

  // Dual Animated Elevator Cars
  const elev1 = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.006), elevMat);
  elev1.position.set(0.013, 0.03, 0.006);
  const elev2 = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.006), elevMat);
  elev2.position.set(-0.013, 0.07, 0.006);
  root.add(elev1, elev2);

  // Animated HVAC Airflow Stream
  const hvacCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.026, 0.018, 0.018),
    new THREE.Vector3(-0.026, 0.052, 0.018),
    new THREE.Vector3(0.024, 0.068, -0.016),
    new THREE.Vector3(0.024, 0.096, -0.016)
  ]);
  const flowGroup = new THREE.Group();
  root.add(flowGroup);
  const airGeo = new THREE.SphereGeometry(0.0017, 6, 6);
  const airMat = new THREE.MeshBasicMaterial({ color: 0x67e8f9 });
  const airDots = [];
  for (let i = 0; i < 14; i++) {
    const d = new THREE.Mesh(airGeo, airMat);
    d.userData.t = i / 14;
    flowGroup.add(d);
    airDots.push(d);
  }

  anchors.push(
    createAnchorNode(crown, 'solar', 1, 'Solar crown', 0, 0.004, 0),
    createAnchorNode(curtain, 'curtain', 2, 'X-Ray curtain wall', 0.029, 0.015, 0.022),
    createAnchorNode(core, 'core', 3, 'Structural core', 0, 0.01, -0.008),
    createAnchorNode(floors[3], 'floor', 4, 'Floor plate (L4)', -0.028, 0, 0),
    createAnchorNode(elev1, 'elev', 5, 'Vertical transit', 0, 0, 0.004),
    createAnchorNode(root, 'hvac', 6, 'HVAC airflow', 0.024, 0.082, -0.016)
  );

  let cycleT = 0;
  let phaseName = 'Structural Core';

  const teaching = {
    modelId: 'building',
    getPhase: () => phaseName,
    getAnchors: () => anchors,
    setLayers({ shell = true, flow = true } = {}) {
      shellNodes.forEach((n) => { n.visible = Boolean(shell); });
      flowGroup.visible = Boolean(flow);
    },
    update(dt, sim = {}) {
      const playing = sim.playing !== false;
      const slowMo = sim.slowMo || 1.0;
      const spd = (sim.speed || 100) / 100;
      const stepDelta = sim.stepDelta || 0;

      for (const m of xrayMats) m.uniforms.uTime.value += dt;

      if (playing) {
        cycleT = (cycleT + dt * 0.35 * slowMo * spd) % 1.0;
      } else if (stepDelta) {
        cycleT = (cycleT + stepDelta / (Math.PI * 2) + 1) % 1.0;
      }

      elev1.position.y = 0.018 + (0.5 + 0.5 * Math.sin(cycleT * Math.PI * 2)) * 0.072;
      elev2.position.y = 0.018 + (0.5 - 0.5 * Math.sin(cycleT * Math.PI * 2)) * 0.072;

      if (cycleT < 0.25) phaseName = 'Structural Core';
      else if (cycleT < 0.50) phaseName = 'Vertical Transit';
      else if (cycleT < 0.75) phaseName = 'HVAC Airflow';
      else phaseName = 'Solar Load';

      if (flowGroup.visible) {
        const fStep = playing ? dt * 0.45 * slowMo * spd : 0;
        for (const d of airDots) {
          d.userData.t = (d.userData.t + fStep) % 1;
          hvacCurve.getPointAt(d.userData.t, d.position);
        }
      }
    }
  };

  return { root, anim: [], exp, teaching };
}

export function buildTeachingModel(modelId, opts = {}) {
  if (modelId === 'heart') return buildBeatingHeart(opts);
  if (modelId === 'building') return buildSmartBuilding(opts);
  return buildCutawayEngine(opts);
}
