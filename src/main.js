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
import { Panorama } from './panorama.js';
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
      // Daylight. At high beta the display compresses onto a few degrees of sky, so
      // whatever fills that patch IS the picture; a night sky made it black and the
      // whole simulation looked broken.
      uTop: { value: new THREE.Color(0x3f6fae) },
      uMid: { value: new THREE.Color(0x8fb4dc) },
      uHorizon: { value: new THREE.Color(0xd8e4ef) },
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
      emissiveIntensity: 0.06,   // daylight: the windows are no longer the light source
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'buildings-' + spec.name;
    buildingGroup.add(mesh);
    return mesh;
  });
  scene.add(buildingGroup);

  // ---------- lighting ----------
  scene.add(new THREE.HemisphereLight(0xdcecff, 0x6a6f75, 2.4));
  const sun = new THREE.DirectionalLight(0xfff6e8, 2.9);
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
  const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.4, 7000);
  const rig = new CameraRig(camera, city);

  const pass = new RelativisticPass(renderer);

  // The relativistic pass needs the light field in every direction, not just what the
  // display camera can see. At beta = 0.9 the edge of the screen shows the world
  // around behind your shoulder, so a cube map is mandatory (see relativistic.js).
  const panorama = new Panorama(renderer);

  const ui = mountUI(document.getElementById('ui'), state, {
    stats: { buildings: city.stats.buildings, roads: city.stats.roads },
  });

  if (loader) loader.classList.add('hidden');

  // small debug handle: lets the headless smoke test drive the page
  window.__relativity = { state, city, camera, rig, renderer, scene, panorama, pass };

  // exposed for the headless smoke test and for anyone poking in devtools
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
    panorama.setSize(
      state.quality === 'high' ? 4096 : 2048,
      state.quality === 'high' ? 2048 : 1024
    );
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
    // 1. bake the light field from the observer's position into a cube map
    // 2. let the relativistic pass pick, per screen pixel, which part of that light
    //    field the boosted observer actually sees
    // How much of the WORLD does the display actually cover? The screen's half-angle
    // theta' maps to world angle theta = acos((cos theta' + beta) / (1 + beta cos theta')).
    // That sets the detail patch's field of view.
    const cube = panorama.render(scene, camera.position);
    pass.render(renderer, cube, camera, {
      beta,
      velocityDir: rig.velocityDir,
      doppler: state.showDoppler,
      aberration: state.showAberration,
      beaming: state.showBeaming,
      exposure: 1.15,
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

    // Follow the street the corridor search picked. The camera travels ALONG it,
    // looking straight down the direction of motion, which is how Spacetime Travel's
    // Tuebingen ride is framed: the street stretches away, the facades on both sides
    // sweep into the forward view, and at high beta the road behind comes into sight.
    const path = (city.avenue && city.avenue.length > 1) ? city.avenue : [[0, 0], [0, -1]];
    this.path = path;
    this.pathLen = 0;
    this.cum = [0];
    for (let i = 1; i < path.length; i++) {
      this.pathLen += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
      this.cum.push(this.pathLen);
    }
    this.dist = 0;
    this.speed = 12;
    this.height = 3.4;

    // Which stretch of this road is actually inside the carved corridor? Measure it
    // from the occupancy grid instead of guessing a fraction: the ends of a real
    // road run out of the cleared zone and put a facade in front of the camera.
    {
      const occ = city.occupancy;
      const free = (x, z) => {
        const i = Math.floor(x / occ.CELL + occ.N / 2);
        const j = Math.floor(z / occ.CELL + occ.N / 2);
        if (i < 0 || i >= occ.N || j < 0 || j >= occ.N) return false;
        return occ.grid[j * occ.N + i] === 0;
      };
      const isOpen = (d) => {
        const p = this.sampleAt(d);
        // require the point and both shoulders to be clear
        const nx = -p.tz, nz = p.tx;
        return free(p.x, p.z) &&
               free(p.x + nx * 10, p.z + nz * 10) &&
               free(p.x - nx * 10, p.z - nz * 10);
      };
      // Score every candidate position by forward visibility over a +-30 deg fan.
      // Counting clear sightlines is what makes a street "read": a point can be in the
      // open and still face a corner, and that is what the earlier heuristics missed.
      const axisX = this.axisX, axisZ = this.axisZ;
      let bestD = 0, bestScore = -1;
      for (let d = 4; d < this.pathLen - 4; d += 4) {
        const p = this.sampleAt(d);
        let score = 0;
        for (let k = -3; k <= 3; k++) {
          const a = k * (Math.PI / 24);            // -22.5 .. +22.5 deg
          const ca = Math.cos(a), sa = Math.sin(a);
          const dx = axisX * ca - axisZ * sa;
          const dz = axisX * sa + axisZ * ca;
          for (let t = 6; t <= 200; t += 6) {
            if (!free(p.x + dx * t, p.z + dz * t)) break;
            score += 1;
          }
        }
        if (score > bestScore) { bestScore = score; bestD = d; }
      }
      // ride a window centred on the best point
      const WIN = 60;
      this.rideLo = Math.max(0, bestD - WIN);
      this.rideHi = Math.min(this.pathLen, bestD + WIN);
      if (this.rideHi - this.rideLo < 20) { this.rideLo = 0; this.rideHi = this.pathLen; }
    }

    // One dominant axis for the whole street, from its endpoints. Deriving the heading
    // from local tangents is unstable on a densely sampled OSM polyline: at a kink the
    // baseline straddles the corner and the camera ends up facing a facade.
    {
      // Direction of INCREASING arc length, which is the direction the ride actually
      // travels. Taking it from the endpoints is not the same thing: the polyline may be
      // stored in the opposite order, and then the camera would drive backwards while
      // looking forwards, so half of every cycle would face the wrong way down the street.
      const a = path[0];
      const b = path[path.length - 1];
      let ax = b[0] - a[0];
      let az = b[1] - a[1];
      const l = Math.hypot(ax, az) || 1;
      this.axisX = ax / l;
      this.axisZ = az / l;
    }
  }

  sampleAt(d) {
    const total = this.pathLen || 1;
    const t = ((d % total) + total) % total;
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < t) i++;
    const a = this.path[i - 1];
    const b = this.path[Math.min(i, this.path.length - 1)];
    const segLen = Math.max(this.cum[i] - this.cum[i - 1], 1e-6);
    const k = Math.min(1, Math.max(0, (t - this.cum[i - 1]) / segLen));
    return {
      x: a[0] + (b[0] - a[0]) * k,
      z: a[1] + (b[1] - a[1]) * k,
      tx: (b[0] - a[0]) / segLen,
      tz: (b[1] - a[1]) / segLen,
    };
  }

  update(dt, state) {
    this.t += dt;

    if (state.viewMode === 'aerial') {
      const R = 520;
      this.aerialPhase += dt * 0.045;
      const a = this.aerialPhase;
      this.camera.position.set(Math.cos(a) * R, 360, Math.sin(a) * R);
      this.camera.lookAt(0, 30, 0);
      this.velocityDir.set(-Math.sin(a), 0, Math.cos(a)).normalize();
      this.motionAxis = null;
      this.camera.updateMatrixWorld();
      return;
    }

    // Ride the middle of the street, always in the same direction, wrapping at the
    // ends. Deriving the heading from the raw per-segment tangent is unstable: at a
    // vertex where the polyline turns, the tangent can flip and the camera would face
    // backwards down the street. Instead take a heading smoothed over a 40 m baseline,
    // which is also what the real "camera looks down the road" framing needs.
    // Only the middle half: the ends of a real road run out of the cleared corridor,
    // and stepping outside it puts a building in front of the camera again.
    const LO = this.rideLo;
    const HI = this.rideHi;
    // Travel one way only, wrapping at the end. A ping-pong reverses the gaze too, and
    // half the cycle the camera then looks up a street the corridor was not carved for.
    const span = Math.max(HI - LO, 1);
    if (!state.paused) this.dist += this.speed * dt;
    const d = LO + (((this.dist % span) + span) % span);
    const p = this.sampleAt(d);

    // The reference ride looks straight down the road; a single axis is both more
    // stable than local tangents and more faithful to that framing.
    let hx = this.axisX;
    let hz = this.axisZ;

    this.camera.position.set(p.x, this.height, p.z);
    // Keep the gaze level: a pitched-up look-at drops the horizon and lets empty sky
    // fill the frame, which is the last thing you want when the forward cone is about
    // to be compressed to a sliver.
    const lookAhead = 160;
    this.camera.lookAt(p.x + hx * lookAhead, this.height, p.z + hz * lookAhead);

    this.velocityDir.set(hx, 0, hz).normalize();
    const adx = Math.abs(p.tx);
    const adz = Math.abs(p.tz);
    this.motionAxis = adx > adz * 2 ? 'x' : adz > adx * 2 ? 'z' : null;

    if (state.autopilot) {
      const period = 24;
      const phase = (this.t % period) / period;
      const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
      state.set({ beta: Math.min(0.999, tri * 0.995) }, true);
    }

    this.camera.updateMatrixWorld();
  }
}

boot().catch(fail);
