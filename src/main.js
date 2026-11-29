// main.js 鈥?bootstrap, render loop, city animation, relativistic driving.
//
// Frame order:
//   1. advance the city (traffic at RETARDED positions, clocks at the dilated rate)
//   2. apply length contraction / Terrell yaw to the world
//   3. render the scene into the post target
//   4. run the aberration + Doppler + beaming pass to the screen
//   5. update the HUD at ~10 Hz
//
// Every toggle in state.js is consumed here; nothing in the panel is decorative.

import * as THREE from 'three';
import { createState } from './state.js';
import { buildCity } from './scene.js';
import { RelativisticPass } from './relativistic.js';
import { gamma as gammaOf, properTime, dopplerFactor } from './physics.js';
import { buildFacadeTextures } from './facades.js';
import { mountUI } from './ui.js';

const state = createState();
const loader = document.getElementById('loading');

function progress(text) {
  if (!loader) return;
  const el = loader.querySelector('.loading-text');
  if (el) el.textContent = text;
}

function fail(err) {
  console.error(err);
  if (loader) {
    loader.classList.remove('hidden');
    const el = loader.querySelector('.loading-text');
    if (el) el.textContent = '鍔犺浇澶辫触 / Load failed: ' + (err && err.message ? err.message : err);
  }
}

async function boot() {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, state.quality === 'high' ? 2 : 1));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  document.getElementById('app').appendChild(renderer.domElement);

  progress('正在加载涩谷街区数据… / Loading Shibuya block…');
  const city = await buildCity(progress);

  const scene = new THREE.Scene();
  // No fog: the city block is only ~900 m across, and atmospheric fog would wash out
  // exactly the structure the Doppler/aberration pass needs to show. Depth is instead
  // conveyed by the facade lighting and the sky gradient.

  // Night sky: a vertical gradient dome, so the horizon reads as a city at night
  // rather than a black void.
  const skyGeo = new THREE.SphereGeometry(4200, 24, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color(0x05070c) },
      uMid: { value: new THREE.Color(0x16233a) },
      uHorizon: { value: new THREE.Color(0x2b3a52) },
    },
    vertexShader: 'varying vec3 vPos; void main(){ vPos = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: [
      'varying vec3 vPos;',
      'uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHorizon;',
      'void main(){',
      '  float h = clamp(vPos.y * 0.5 + 0.5, 0.0, 1.0);',
      '  vec3 c = mix(uHorizon, uMid, smoothstep(0.45, 0.62, h));',
      '  c = mix(c, uTop, smoothstep(0.62, 1.0, h));',
      '  gl_FragColor = vec4(c, 1.0);',
      '}',
    ].join('\n'),
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.frustumCulled = false;
  scene.add(sky);

  // ---------- ground ----------
  const ground = new THREE.Mesh(
    city.groundGeo,
    new THREE.MeshBasicMaterial({ map: city.groundTex, toneMapped: false })
  );
  ground.name = 'ground';
  scene.add(ground);

  // ---------- buildings (one mesh per facade class) ----------
  const facade = buildFacadeTextures();
  const buildingGroup = new THREE.Group();
  const buildingMeshes = city.buildingGeometries.map((geo, i) => {
    const spec = facade[i] || facade[0];
    const mat = new THREE.MeshLambertMaterial({
      map: spec.texture,
      emissive: 0xffffff,
      emissiveMap: spec.texture,
      emissiveIntensity: 0.30,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'buildings-' + spec.name;
    buildingGroup.add(mesh);
    return mesh;
  });
  scene.add(buildingGroup);

  // ---------- lighting ----------
  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x222a33, 2.0));
  const sun = new THREE.DirectionalLight(0xfff3e0, 2.6);
  sun.position.set(-320, 520, -220);
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x4de3ff, 0.55);
  rim.position.set(280, 160, 340);
  scene.add(rim);

  // ---------- traffic ----------
  const traffic = buildTraffic(scene, city.traffic);

  // ---------- clocks (in-world readouts, effect #9) ----------
  const worldUI = buildWorldUI(scene, city);

  // ---------- camera ----------
  const camera = new THREE.PerspectiveCamera(64, innerWidth / innerHeight, 0.4, 7000);
  const rig = new CameraRig(camera, city);

  const pass = new RelativisticPass(renderer);

  const ui = mountUI(document.getElementById('ui'), state, {
    stats: { buildings: city.stats.buildings, roads: city.stats.roads },
  });

  if (loader) loader.classList.add('hidden');

  // exposed for the headless smoke test and for anyone poking in devtools
  window.__relativity = { state, city, camera, rig, renderer, scene };
  window.__avenue = city.avenue;
  // telemetry used by the headless smoke test to prove the camera is framed on an
  // open street rather than nose-first against a facade
  window.__dbgRig = () => {
    const p = camera.position;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const occ = city.occupancy;
    const blocked = (x, z) => {
      const i = Math.floor(x / occ.CELL + occ.N / 2);
      const j = Math.floor(z / occ.CELL + occ.N / 2);
      if (i < 0 || i >= occ.N || j < 0 || j >= occ.N) return false;
      return occ.grid[j * occ.N + i] === 1;
    };
    let forward = 0;
    for (let d = 6; d <= 400; d += 6) { if (blocked(p.x + dir.x * d, p.z + dir.z * d)) break; forward = d; }
    let nearest = 0;
    for (let d = 2; d <= 400; d += 2) {
      let hit = false;
      for (let a = 0; a < 24; a++) {
        const t = a / 24 * Math.PI * 2;
        if (blocked(p.x + Math.cos(t) * d, p.z + Math.sin(t) * d)) { hit = true; break; }
      }
      if (hit) { nearest = d; break; }
    }
    return JSON.stringify({
      pos: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)],
      dir: [+dir.x.toFixed(2), +dir.z.toFixed(2)],
      forwardClearM: forward,
      nearestBuildingM: nearest,
      avenueLen: city.avenue ? city.avenue.length : 0,
      dist: +rig.dist.toFixed(1),
    });
  };

  // ---------- loop ----------
  const clock = new THREE.Clock();
  let coordTime = 0;
  let hud = { fps: 0, beta: 0, gamma: 1, c: 0, properTime: 0, coordTime: 0,
              dopplerForward: 1, dopplerBackward: 1 };
  let fpsAcc = 0, fpsN = 0, hudAcc = 0;

  function resize() {
    const w = innerWidth, h = innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, state.quality === 'high' ? 2 : 1));
    renderer.setSize(w, h);
    pass.setSize(w, h, renderer.getPixelRatio());
  }
  addEventListener('resize', resize);
  resize();

  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.05);

    // ---- who is moving? ----
    // Earth frame: the city is at rest and the pilot flies through it.
    // Ship frame: the city sweeps past the pilot (the pilot is at rest).
    const beta = state.beta;
    const g = gammaOf(beta);

    // time dilation: in the pilot's frame the city's clocks run slow by 1/gamma
    const cityDt = state.showTimeDilation && state.frame === 'earth' ? dt / g : dt;
    if (!state.paused) {
      coordTime += cityDt;
      traffic.update(cityDt, state);
    }

    rig.update(dt, state, city);

    // ---- length contraction, along the world axis of motion ----
    // The scale is applied ABOUT THE CAMERA, not about the world origin: a moving
    // observer sees the world contracted relative to themselves, so the road under
    // their feet stays put while everything ahead piles up. Scaling about the origin
    // would instead suck the whole city into a pancake and leave the camera hanging
    // outside it.
    const axis = rig.motionAxis;
    const k = state.showContraction && beta > 1e-4 ? 1 / g : 1;
    const cam = camera.position;
    if (axis === 'x') {
      buildingGroup.scale.set(k, 1, 1);
      buildingGroup.position.set(cam.x * (1 - k), 0, 0);
    } else if (axis === 'z') {
      buildingGroup.scale.set(1, 1, k);
      buildingGroup.position.set(0, 0, cam.z * (1 - k));
    } else {
      buildingGroup.scale.setScalar(1);
      buildingGroup.position.set(0, 0, 0);
    }
    // The orthophoto ground is a texture on a flat plane and cannot honestly contract
    // without distorting the photo, so only the buildings deform. The README says so.

    // ---- Terrell rotation / Terrell-Penrose effect ----
    // Exact Terrell rotation is a per-object apparent rotation: a sphere stays
    // circular and a cube looks turned, because light from its far side arrives at
    // the same instant as light from its near side. Reproducing it exactly needs an
    // off-axis ray march, so we approximate it with a bounded world yaw, which is
    // what makes objects visibly "swing round" instead of merely flattening.
    // It is capped on purpose: an uncapped beta-driven roll reaches tens of degrees
    // and stops reading as physics and starts reading as a fallen-over camera.
    let roll = 0;
    if (state.showTerrell && beta > 1e-3) roll = Math.min(0.20, beta * (1 - 1 / g) * 1.1);
    buildingGroup.rotation.y = roll;

    // ---- render ----
    const size = renderer.getSize(new THREE.Vector2());
    pass.setSize(size.x, size.y, renderer.getPixelRatio());
    pass.render(renderer, scene, camera, {
      beta,
      velocityDir: rig.velocityDir,
      doppler: state.showDoppler ? 1 : 0,
      aberration: state.showAberration ? 1 : 0,
      beaming: state.showBeaming ? 1 : 0,
      exposure: 1.0,
    });

    // ---- in-world readouts ----
    worldUI.update(state, { coordTime, gamma: g, beta });

    // ---- HUD ----
    fpsAcc += dt; fpsN++; hudAcc += dt;
    if (hudAcc > 0.1) {
      hud.fps = Math.round(fpsN / fpsAcc);
      hud.beta = beta;
      hud.gamma = g;
      hud.c = state.c;
      hud.coordTime = coordTime;
      hud.properTime = properTime(coordTime, beta);
      hud.dopplerForward = dopplerFactor(beta, 1);
      hud.dopplerBackward = dopplerFactor(beta, -1);
      ui.update(hudAcc, hud);
      fpsAcc = 0; fpsN = 0; hudAcc = 0;
    }
  }

  frame();
}

// ---------------------------------------------------------------------------
// traffic
// ---------------------------------------------------------------------------
function buildTraffic(scene, paths) {
  const MAX = 240;
  const geo = new THREE.BoxGeometry(1.9, 1.45, 4.4);
  geo.translate(0, 0.75, 0);
  const mat = new THREE.MeshLambertMaterial({ color: 0xe8eef6, emissive: 0x223344 });
  const mesh = new THREE.InstancedMesh(geo, mat, MAX);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  scene.add(mesh);

  const cars = [];
  let seed = 20261129;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  for (let i = 0; i < MAX && paths.length; i++) {
    const p = paths[i % paths.length];
    if (!p || p.pts.length < 2) continue;
    cars.push({
      path: p,
      t: rnd(),
      speed: 7 + rnd() * 11,
      dir: p.oneway ? 1 : (rnd() < 0.5 ? 1 : -1),
    });
  }

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3(1, 1, 1);
  const eul = new THREE.Euler();

  function sample(path, t) {
    const pts = path.pts;
    const f = Math.max(0, Math.min(0.9999, t)) * (pts.length - 1);
    const i = Math.floor(f);
    const a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)];
    const k = f - i;
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k,
            Math.atan2(b[0] - a[0], b[1] - a[1])];
  }

  for (let i = 0; i < MAX; i++) {
    const car = cars[i] || { t: 0 };
    m.compose(pos.set(0, -999, 0), q.identity(), scl.setScalar(0.0001));
    mesh.setMatrixAt(i, m);
  }

  return {
    update(dt, st) {
      const c = Math.max(st.c, 1);
      const lagOn = st.showLightDelay;
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        const len = pathLength(car.path);
        car.t += (car.speed * car.dir * dt) / len;
        if (car.t > 1) car.t -= 1;
        if (car.t < 0) car.t += 1;

        const [x, z, ang] = sample(car.path, car.t);
        let rx = x, rz = z;
        if (lagOn) {
          // retarded position: where the car was when the light we see left it
          const d = Math.hypot(x, z);
          const lagT = (d / c) * car.speed / len;
          const [px, pz] = sample(car.path, car.t - lagT * car.dir);
          rx = px; rz = pz;
        }
        pos.set(rx, 0, rz);
        q.setFromEuler(eul.set(0, ang, 0));
        m.compose(pos, q, scl.setScalar(1));
        mesh.setMatrixAt(i, m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

const lengthCache = new WeakMap();
function pathLength(path) {
  if (lengthCache.has(path)) return lengthCache.get(path);
  let L = 0;
  for (let i = 1; i < path.pts.length; i++) {
    L += Math.hypot(path.pts[i][0] - path.pts[i - 1][0], path.pts[i][1] - path.pts[i - 1][1]);
  }
  L = Math.max(L, 10);
  lengthCache.set(path, L);
  return L;
}

// ---------------------------------------------------------------------------
// in-world readouts
// ---------------------------------------------------------------------------
function buildWorldUI(scene, city) {
  const group = new THREE.Group();
  scene.add(group);

  // Marker posts at the four corners of the crossing. They pulse on the CITY's
  // clock, so at high beta they visibly slow down relative to the pilot.
  const POSTS = [
    [-26, -26], [26, -26], [-26, 26], [26, 26],
    [-26, 120], [26, 120], [-26, -120], [26, -120],
  ];
  const capGeo = new THREE.SphereGeometry(0.42, 10, 8);
  const capMat = new THREE.MeshBasicMaterial({ color: 0x4de3ff, toneMapped: false });
  const caps = new THREE.InstancedMesh(capGeo, capMat, POSTS.length);
  caps.frustumCulled = false;
  group.add(caps);

  const poleGeo = new THREE.CylinderGeometry(0.09, 0.09, 1, 6);
  poleGeo.translate(0, 0.5, 0);
  const poleMat = new THREE.MeshBasicMaterial({ color: 0x1b3946, toneMapped: false });
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, POSTS.length);
  poles.frustumCulled = false;
  group.add(poles);

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  POSTS.forEach(([x, z], i) => {
    m.compose(p.set(x, 4.2, z), q, s.setScalar(1));
    caps.setMatrixAt(i, m);
    m.compose(p.set(x, 0, z), q, s.set(1, 4.2, 1));
    poles.setMatrixAt(i, m);
  });
  caps.instanceMatrix.needsUpdate = true;
  poles.instanceMatrix.needsUpdate = true;

  return {
    update(state, metrics) {
      const on = state.showWorldUI;
      group.visible = on;
      if (!on) return;
      // city clock pulse: dilated, so the blink rate drops as gamma rises
      const phase = metrics.coordTime * 2.4;
      const bright = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(phase));
      capMat.color.setRGB(0.30 * bright, 0.89 * bright, 1.0 * bright);
    },
  };
}

// ---------------------------------------------------------------------------
// camera rig
// ---------------------------------------------------------------------------
class CameraRig {
  constructor(camera, city) {
    this.camera = camera;
    this.city = city;
    this.t = 0;
    this.velocityDir = new THREE.Vector3(0, 0, -1);
    this.motionAxis = 'z';
    this.aerialPhase = 0;
    // The route is a survey line down the open avenue, in local metres. The camera
    // advances along it; the terrain itself never moves, so the retarded-light and
    // contraction effects stay honest.
    this.route = city.route;
    this.avenue = city.avenue;
    this.dist = 0;

    // Fit the chosen street: origin at its middle, axis along its dominant direction,
    // half-length bounded by where the corridor is actually free.
    const av = city.avenue || [[0, 0], [0, 1]];
    const mid = av[Math.floor(av.length / 2)];
    const first = av[0], last = av[av.length - 1];
    let ax = last[0] - first[0], az = last[1] - first[1];
    const al = Math.hypot(ax, az) || 1;
    ax /= al; az /= al;
    this.streetOrigin = [mid[0], mid[1]];
    this.panCentre = [0, 0];
    this.streetAxis = [ax, az];
    this.streetHalf = Math.max(40, al / 2);
    this.lane = new THREE.Vector2(0, 0);
  }

  /**
   * Heading with the longest clear run ahead.
   *
   * Inside a dense block every direction hits a facade eventually, so the useful
   * question is not "is it clear for 70 m" but "which way stays open furthest" —
   * that is the street canyon, and it is also the backdrop where aberration and
   * Doppler actually read as physics rather than as a wall filling the screen.
   */
  pickHeading(x, z, tangent) {
    let best = tangent;
    let bestScore = -1;
    const STEP = 8;
    const MAX = 400;

    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const dx = Math.sin(a), dz = Math.cos(a);
      let reach = 0;
      for (let d = STEP; d <= MAX; d += STEP) {
        if (!this.routeClearance(x + dx * d, z + dz * d)) break;
        reach = d;
      }
      // reward a long open run, and mildly prefer carrying on the way we were going
      const score = reach + 55 * Math.cos(a - tangent);
      if (score > bestScore) { bestScore = score; best = a; }
    }
    return best;
  }

  /** 1 when a point is out in the open, 0 when it lands on a building footprint. */
  routeClearance(px, pz) {
    if (!this.occ) return 1;
    const { grid, N, CELL } = this.occ;
    const i = Math.floor(px / CELL + N / 2);
    const j = Math.floor(pz / CELL + N / 2);
    if (i < 0 || i >= N || j < 0 || j >= N) return 1;
    return grid[j * N + i] ? 0 : 1;
  }

  update(dt, state, city) {
    this.t += dt;
    if (!this.occ && city.occupancy) this.occ = city.occupancy;

    if (state.viewMode === 'aerial') {
      const R = 520;
      this.aerialPhase += dt * 0.045;
      const a = this.aerialPhase;
      this.camera.position.set(Math.cos(a) * R, 360, Math.sin(a) * R);
      this.camera.lookAt(0, 30, 0);
      this.velocityDir.set(-Math.sin(a), 0, Math.cos(a)).normalize();
      this.motionAxis = null;
    } else {
      // Travel down the widest street in the block, anchored on its centreline and
      // reversed at the ends. The look-at target sits 160 m out so the aberration
      // pass always has a deep canyon to compress, rather than a near facade.
      // Stand at the scramble crossing and pan slowly through the streets that radiate
      // from it. The crossing is the only genuinely open ground in this block, and
      // every heading from it looks down a real street, so the aberration pass always
      // has depth in front of it instead of a facade 2 m away.
      const yaw = this.t * 0.16;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const bob = Math.sin(this.t * 0.7) * 0.35;

      this.camera.position.set(this.panCentre[0], 4.6 + bob, this.panCentre[1]);
      this.camera.lookAt(
        this.panCentre[0] + fx * 200,
        6.5,
        this.panCentre[1] + fz * 200
      );
      this.velocityDir.set(fx, 0, fz).normalize();
      const adx = Math.abs(fx);
      const adz = Math.abs(fz);
      this.motionAxis = adx > adz * 2 ? 'x' : adz > adx * 2 ? 'z' : null;
    }

    if (state.autopilot) {
      const period = 24;
      const phase = (this.t % period) / period;
      const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
      state.set({ beta: Math.min(0.999, tri * 0.995) }, true);
    }

    this.camera.updateMatrixWorld();
  }
}

/** Total length of the closed route, in metres. */
function routeLength(route) {
  let total = 0;
  for (let i = 0; i < route.length; i++) {
    const a = route[i];
    const b = route[(i + 1) % route.length];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return Math.max(total, 1);
}

/** Position + heading at arc length d along a closed polyline of [x, z]. */
function sampleRoute(route, d) {
  let total = 0;
  const segs = [];
  for (let i = 0; i < route.length; i++) {
    const a = route[i];
    const b = route[(i + 1) % route.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push({ a, b, L, start: total });
    total += L;
  }
  let t = d % total;
  for (const s of segs) {
    if (t <= s.L) {
      const k = s.L > 0 ? t / s.L : 0;
      const x = s.a[0] + (s.b[0] - s.a[0]) * k;
      const z = s.a[1] + (s.b[1] - s.a[1]) * k;
      const ang = Math.atan2(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      return [x, z, ang];
    }
    t -= s.L;
  }
  return [route[0][0], route[0][1], 0];
}

boot().catch(fail);
