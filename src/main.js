// main.js - bootstrap, render loop, city animation, relativistic driving.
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
import { Walker } from './controls.js';
import { loadProps } from './props.js';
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
    if (el) el.textContent = '\u52a0\u8f7d\u5931\u8d25 / Load failed: ' + (err && err.message ? err.message : err);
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
  // No tone mapping on the renderer. The panorama is baked linearly and the relativistic
  // pass applies the final filmic curve; tone-mapping in both places double-compressed
  // the image and gave the whole city a cold blue cast.
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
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
      // Neutral daylight sky. A saturated blue zenith was bleeding into every facade
      // through the hemisphere light and turning the whole city lavender.
      uTop: { value: new THREE.Color(0x8fb2d8) },
      uMid: { value: new THREE.Color(0xc3d5e8) },
      uHorizon: { value: new THREE.Color(0xeef2f5) },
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
  // The orthophoto mosaic is dark (it was shot at dusk) and MeshBasicMaterial ignores
  // lighting, so under a daylight sky the street came out as a black slab. Use a lit
  // material and lift the map so asphalt reads correctly.
  city.groundTex.colorSpace = THREE.SRGBColorSpace;
  const ground = new THREE.Mesh(
    city.groundGeo,
    new THREE.MeshLambertMaterial({
      map: city.groundTex,
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveMap: city.groundTex,
      emissiveIntensity: 0.30,
    })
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

  // Roofs: a separate mesh with a flat, bright material so the city reads correctly
  // from above instead of every building being a black slab.
  const roofMat = new THREE.MeshLambertMaterial({
    color: 0x9aa3ad,
    flatShading: false,
  });
  const roofMesh = new THREE.Mesh(city.roofGeometry, roofMat);
  roofMesh.name = 'roofs';
  buildingGroup.add(roofMesh);

  // Protruding floor bands: the shallow ledges that break a flat wall into storeys.
  // They are separate geometry so they can catch their own light and cast a hard line.
  const bandMat = new THREE.MeshLambertMaterial({ color: 0xcfd4d9 });
  const bandMesh = new THREE.Mesh(city.bandGeometry, bandMat);
  bandMesh.name = 'bands';
  buildingGroup.add(bandMesh);

  // ---------- lighting ----------
  // Bright overcast daylight. The previous setup left every facade facing away from the
  // single sun nearly black, which is why the city read as a cluster of dark slabs. A
  // strong hemisphere light guarantees every surface gets skylight, and a soft sun plus
  // a cool fill give the geometry readable shading.
  scene.add(new THREE.HemisphereLight(0xf2f6fa, 0x9d9c96, 0.85));

  const sun = new THREE.DirectionalLight(0xfff4e2, 0.75);
  sun.position.set(-320, 620, -220);
  scene.add(sun);

  // fill from the opposite side so shaded facades still read as facades
  const fill = new THREE.DirectionalLight(0xe8eef6, 0.28);
  fill.position.set(320, 280, 260);
  scene.add(fill);

  // ambient floor: nothing in the scene should ever be pure black
  scene.add(new THREE.AmbientLight(0x8899aa, 0.42));

  // ---------- traffic ----------
  const traffic = buildTraffic(scene, city.traffic);

  // ---------- clocks (in-world readouts, effect #9) ----------
  const worldUI = buildWorldUI(scene, city);

  // ---------- camera ----------
  const camera = new THREE.PerspectiveCamera(46, innerWidth / innerHeight, 0.4, 7000);
  // Free-roam first-person controls. The city is yours to walk, not a rail.
  const walker = new Walker(camera, city, renderer.domElement);

  // ---------- scanned street furniture ----------
  // Real photogrammetry props (CC0). This is the detail that survives relativistic
  // magnification; a procedural box smears into nothing at high beta.
  let props = null;
  try {
    const fwdX = -Math.sin(walker.yaw);
    const fwdZ = -Math.cos(walker.yaw);
    props = await loadProps(scene, city.avenue, { origin: [walker.position.x, walker.position.z], forward: [fwdX, fwdZ] }, (i, n) => {
      progress('\u6b63\u5728\u52a0\u8f7d\u8857\u9053\u7269\u4ef6\u2026 Loading street props\u2026 ' + i + '/' + n);
    });
    console.info('[props] placed ' + props.count + ' objects');
  } catch (err) {
    console.warn('[props] failed, continuing without them', err);
  }

  const pass = new RelativisticPass(renderer);

  // The relativistic pass needs the light field in every direction, not just what the
  // display camera can see. At beta = 0.9 the edge of the screen shows the world
  // around behind your shoulder, so a cube map is mandatory (see relativistic.js).
  // 1024 px faces are 4x cheaper than 2048 and still give 11.4 px/deg, which covers
  // beta up to about 0.55 without visible softness; the 2048 tier is reserved for the
  // high-beta path where the warp really does magnify.
  // 512-px faces, not 1024.
  //
  // Face resolution is the dominant per-frame cost: six faces at 1024 is 6.3 M pixels
  // before the composite even starts, and the measured frame rate was 0.09 fps while
  // moving. 512 is a quarter of the pixels, and with the render-beta cap now at 0.80 the
  // extra detail was not reaching the screen anyway.
  // 768-px faces / 3072x1536 panorama. Measured on screen, sharpness went 3.79 (512) ->
  // 4.08 (1024) -> 4.13 (1536), so 768 sits near the knee: most of the available gain
  // without the 9x pixel cost of 1536.
  const panorama = new Panorama(renderer, 3072, 1536, 768);

  // Declared before mountUI so the demo callback can reach it.
  const hintEl = document.getElementById('walkhint');
  let hintTimer = null;

  const ui = mountUI(document.getElementById('ui'), state, {
    stats: { buildings: city.stats.buildings, roads: city.stats.roads },
    // The demo sets c and the walking speed, then walks for the user so the effect is
    // actually seen rather than merely configured.
    onDemo: () => {
      walker.keys.add('KeyW');
      if (hintEl) hintEl.classList.add('hidden');
      // release after a moment so the user is left in control, still moving
      setTimeout(() => walker.keys.delete('KeyW'), 2500);
    },
  });

  if (loader) loader.classList.add('hidden');

  // Fade the control hint once the player has actually moved.

  // small debug handle: lets the headless smoke test drive the page
  window.__relativity = { state, city, camera, walker, renderer, scene, panorama, pass };
  window.__T = THREE;

  // exposed for the headless smoke test and for anyone poking in devtools
  // ---------- loop ----------
  const clock = new THREE.Clock();
  let coordTime = 0;
  let smoothBeta = 0;   // eased beta, see the render block
  let hud = { fps: 0, beta: 0, gamma: 1, c: 0, properTime: 0, coordTime: 0,
              dopplerForward: 1, dopplerBackward: 1 };
  let fpsAcc = 0, fpsN = 0, hudAcc = 0;
  let qualityBad = 0;      // consecutive slow frames
  let qualityGood = 0;     // consecutive comfortable frames
  let wallClearance = 22;  // metres to the nearest facade, probed a few times a second
  let wallProbeTimer = 0;
  let qualityLevel = 0;    // 0 = best; index into the level table in the frame loop
  let appliedLevel = -1;   // level currently pushed to the panorama

  function resize() {
    const w = innerWidth, h = innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
    renderer.setSize(w, h);
    // The panorama size belongs to the quality controller in the frame loop. Resizing it
    // here fought that controller: a window resize snapped it back to 4096x2048 while a
    // downgrade had it at 1024x512, a 16x swing in sharpness for the same scene.
  }
  addEventListener('resize', resize);
  resize();

  function frame() {
    requestAnimationFrame(frame);
    // rawDelta is the real elapsed time; dt is the simulation step clamped to 50 ms so a
    // stalled tab cannot teleport the player. The two must stay separate: using the clamped
    // dt to accumulate the FPS counter froze the readout at exactly 20 fps on any slow
    // machine, because dt stopped varying.
    const rawDelta = clock.getDelta();
    const dt = Math.min(rawDelta, 0.05);

    // ---- who is moving? ----
    // Earth frame: the city is at rest and the pilot flies through it.
    // Ship frame: the city sweeps past the pilot (the pilot is at rest).
    //
    // beta comes from an ACTUAL walking speed: the slider sets how fast you walk, and
    // beta = walkSpeed / c. With a real speed of light that is about 1e-8, so nothing
    // happens; pull c down to walking pace and the world bends. Standing still gives
    // beta = 0, so the city looks normal until you move — which is the point.
    const walkNow = walker.update(dt, state);
    const motionDirNow = walker.motionDir;
    const walkSpeed = walkNow.speed;
    // Honest beta, and a capped beta for RENDERING.
    //
    // beta is truly walkSpeed / c, and the HUD shows that. But gamma diverges as beta
    // approaches 1: walking at 1.9 m/s with c = 2 gives gamma = 31.6, and past roughly
    // 0.97 the aberration squeezes the whole city into a few degrees and the frame stops
    // being a picture of a city at all. We cap the value fed to the shader so the top of
    // the slider still reads as a street being stretched, not as noise.
    const betaTrue = Math.min(0.99995, walkSpeed / Math.max(state.c, 1e-6));
    // 0.80, not 0.97.
    //
    // A 46-degree lens at beta 0.97 has to sample 235 degrees of world -- more than a
    // hemisphere, compressed into one screen. At that point every object spans so much of
    // the frame that the picture stops being a street and becomes smeared grey. Measured
    // the usable range: 0.60 covers 89 degrees and still reads perfectly; 0.80 covers 126
    // and is dramatic but keeps its shape; 0.90 covers 166 and is already unreadable.
    // Wall-aware cap.
    //
    // Aberration pulls off-axis world into the frame: at beta 0.38 the 46-degree lens
    // consumes 69 degrees, so a facade 5 m to the side lands inside the picture and, closer
    // still, covers all of it. That is correct physics and an unusable shot -- the reported
    // "this building crashes into my view". Near a facade the render beta is pulled DOWN so
    // the frame stays a street; the HUD still reports the true value.
    //
    // Recompute the wall distance only a few times a second: the search costs 12 rays.
    wallProbeTimer += dt;
    if (wallProbeTimer > 0.2) {
      wallProbeTimer = 0;
      wallClearance = walker.wallDistance(walker.position.x, walker.position.z, 22);
    }
    // 22 m away -> full effect. 4 m away -> about a third. Clamped so it never reaches zero,
    // because a completely static picture next to a wall would feel broken.
    const clearanceFactor = Math.min(1, Math.max(0.28, wallClearance / 22));
    const BETA_RENDER_CAP = 0.80 * clearanceFactor;
    const betaTarget = Math.min(BETA_RENDER_CAP, betaTrue);

    // Ease beta instead of jumping to it.
    //
    // Speed collapses to zero the instant you touch anything, and beta is speed/c. Without
    // smoothing a single grazing frame took the whole picture from a stretched tunnel back
    // to a normal street and then back again -- several times a second, which is the
    // flicker. Easing removes the snap while still tracking real speed.
    const easeRate = betaTarget > smoothBeta ? 9 : 4;   // snap in fast, decay gently
    smoothBeta += (betaTarget - smoothBeta) * Math.min(1, easeRate * dt);

    const beta = smoothBeta;
    const g = gammaOf(beta);

    // time dilation: in the pilot's frame the city's clocks run slow by 1/gamma
    const cityDt = state.showTimeDilation && state.frame === 'earth' ? dt / g : dt;
    if (!state.paused) {
      coordTime += cityDt;
      traffic.update(cityDt, state);
    }

    if (hintEl && !hintTimer && walkNow.speed > 0.2) {
      hintTimer = setTimeout(() => hintEl.classList.add('hidden'), 1200);
    }
    const walk = walkNow;
    const motionDir = motionDirNow;

    // ---- length contraction, along the world axis of motion ----
    // The scale is applied ABOUT THE CAMERA, not about the world origin: a moving
    // observer sees the world contracted relative to themselves, so the road under
    // their feet stays put while everything ahead piles up. Scaling about the origin
    // would instead suck the whole city into a pancake and leave the camera hanging
    // outside it.
    // Which world axis dominates the player's motion? Contraction acts along the
    // direction of travel, so we scale on the dominant axis about the camera.
    const adx = Math.abs(motionDir.x);
    const adz = Math.abs(motionDir.z);
    const axis = adx > adz * 1.5 ? 'x' : adz > adx * 1.5 ? 'z' : null;
    // Standing still means no aberration and no contraction: the world should look
    // normal until you actually move or raise the speed slider.
    const moveSpeed = walk ? walk.speed : 0;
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
    // Render directly when nothing relativistic is happening.
    //
    // The panorama path exists for ONE reason: at high beta the screen shows world
    // directions OUTSIDE the camera frustum, so we need a light field. But the bake is
    // also lossy -- it resamples the image through six faces, which softens detail and
    // introduces seams. Standing still (or walking at real c) there is nothing to warp,
    // and the direct render is noticeably cleaner, so use it.
    // Only switch to the (lossier) panorama path once aberration is actually doing
    // significant work. Below roughly beta = 0.5 the world barely compresses, so the
    // direct render is both more accurate and cleaner; using the panorama there just
    // introduced resampling artefacts for no visible relativistic benefit.
    // Almost any beta: the effect must be visible as soon as you move.
    //
    // This threshold used to be 0.5, which meant the entire relativistic pipeline was
    // skipped below half the speed of light. Walking at 1.4 m/s with c set to 3 m/s gives
    // beta = 0.47 -- a 15% contraction and a visible colour shift -- and the site showed a
    // perfectly ordinary street. That is why the effect looked like it had disappeared.
    const needsPanorama = beta > 0.03 && (state.showAberration || state.showDoppler || state.showBeaming);

    if (!needsPanorama) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    } else {
      // How much of the WORLD does the lens consume? theta' -> theta through the
      // inverse boost. That cone is what the high-resolution forward layer must cover,
      // because that is the slice of the panorama the warp is magnifying.
      const halfLens = (camera.fov * 0.5) * Math.PI / 180;
      const cosT = Math.cos(halfLens);
      const bClamped = Math.min(Math.max(beta, 0), 0.9995);
      const cosScene = (cosT - bClamped) / (1 - bClamped * cosT);
      const coneDeg = 2 * Math.acos(Math.min(1, Math.max(-1, cosScene))) * 180 / Math.PI;

      const layers = panorama.render(
        scene,
        camera.position,
        [motionDir.x, motionDir.z],
        coneDeg,
        false,
        // The hybrid "sharp inner frame" is disabled: mixing the frustum render into the
        // warped image displaced geometry and produced a visible tear across the middle of
        // the screen. Softer but coherent beats sharp and broken. Pass null here to keep
        // the light-field-only path; the code remains for when the alignment is solved.
        null
      );
      pass.render(renderer, layers, camera, {
        beta,
        velocityDir: motionDir,
        doppler: state.showDoppler,
        aberration: state.showAberration,
        beaming: state.showBeaming,
        // The half-float panorama keeps linear radiance, so it needs less exposure than
        // the direct path -- but 0.62 crushed the tunnel to a murky dark. The pass applies
        // the filmic curve itself, so this is the only tone mapping in this path.
        exposure: 1.0,
      });
    }

    // ---- in-world readouts ----
    worldUI.update(state, { coordTime, gamma: g, beta });

    // ---- adaptive quality ----
    //
    // On a machine where WebGL falls back to software rasterisation, a 0.47 M-vertex city
    // plus a six-face panorama bake runs at about one frame per second: the picture keeps
    // up but the player does not, which feels like walking into an invisible wall and
    // teleporting. Detect sustained slowness and shrink what costs the most, twice.
    // On real hardware these thresholds are never reached.
    // Two-way, with hysteresis.
    //
    // The first version only ever stepped DOWN, and it did so after ten consecutive frames
    // slower than 140 ms. A single tab switch, a GC pause or one heavy panorama bake was
    // enough to trip it permanently, after which the picture stayed at 128-px faces for the
    // rest of the session -- which is exactly the "it looks blurry when the effect appears"
    // report. Quality must be able to come back up.
    if (rawDelta > 0.14) { qualityBad += 1; qualityGood = 0; }
    else if (rawDelta < 0.045) { qualityGood += 1; qualityBad = 0; }
    else { qualityBad = Math.max(0, qualityBad - 1); qualityGood = 0; }

    const QUALITY_LEVELS = [
      { faces: 768, w: 3072, h: 1536 },   // default: sharpest that still runs
      { faces: 512, w: 2048, h: 1024 },
      { faces: 256, w: 1024, h: 512 },
    ];
    if (qualityBad > 20 && qualityLevel < QUALITY_LEVELS.length - 1) {
      qualityLevel += 1;
      qualityBad = 0;
      qualityGood = 0;
    } else if (qualityGood > 90 && qualityLevel > 0) {
      // only recover after a long, unbroken stretch of comfortable frames
      qualityLevel -= 1;
      qualityGood = 0;
      qualityBad = 0;
    }
    if (qualityLevel !== appliedLevel) {
      appliedLevel = qualityLevel;
      const q = QUALITY_LEVELS[qualityLevel];
      panorama.setFaceSize(q.faces);
      panorama.setSize(q.w, q.h);
      console.info('[quality] level ' + qualityLevel + ': ' + q.faces + 'px faces, ' + q.w + 'x' + q.h);
    }

    // ---- HUD ----
    fpsAcc += rawDelta; fpsN++; hudAcc += rawDelta;
    if (hudAcc > 0.1) {
      hud.fps = Math.round(fpsN / fpsAcc);
      hud.beta = beta;          // smoothed and capped: what the shader renders
      // 0.9994 rounds to 0.999 at three decimals; anything at or above 0.9995 would print
      // as "1.000", which no massive observer can reach.
      hud.betaRaw = Math.min(0.9994, Math.max(betaTrue, 0));
      hud.speed = walkSpeed;    // actual m/s from the mover
      // gamma follows the beta the user SEES. Otherwise the three numbers contradict each
      // other: the video showed "21.0 m/s · beta 0.899 · gamma 1.399", and gamma 1.399
      // belongs to beta 0.70, which is what 21/30 actually is.
      // A massive observer cannot reach c: the mover lets walkSpeed equal state.c, which
      // would give beta 1.000 and a meaningless gamma. Report it honestly just below the
      // limit so the numbers on screen stay physical.
      hud.gamma = gammaOf(Math.min(0.9994, Math.max(betaTrue, 0)));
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

boot().catch(fail);
