// props.js — load and populate the alley with scanned street furniture.
//
// WHY THIS MATTERS FOR RELATIVITY
// -------------------------------
// At beta 0.85 the lens samples 142 degrees of world, magnifying the sky about 2.7x.
// A procedurally generated box carries almost no high-frequency detail, so magnification
// turns it into a featureless smear -- which is what made the effect look wrong no matter
// how correct the maths was.
//
// These are real photogrammetry scans (Poly Haven, CC0): a fire hydrant alone is 86k
// triangles. That density is what survives the magnification and keeps the warped view
// reading as a place instead of as noise.

import * as THREE from 'three';
import { GLTFLoader } from '../vendor/jsm/GLTFLoader.js';
import { mergeGeometries } from '../vendor/utils/BufferGeometryUtils.js';

const ROOT = 'assets/alley/';

// Which props to scatter, and how many of each.
// Counts are much higher than they look necessary because the alley is ~340 m long:
// 100 objects over that distance puts the nearest one 30 m away, which is outside the
// frame. Density is what makes a street read as inhabited.
const KIT = [
  { id: 'rollershutter_door', n: 18, scale: 1.0 },
  { id: 'rollershutter_window_01', n: 22, scale: 1.0 },
  { id: 'rollershutter_window_02', n: 16, scale: 1.0 },
  { id: 'exterior_aircon_unit', n: 16, scale: 1.0 },
  { id: 'modular_fire_escape', n: 8, scale: 1.0 },
  { id: 'street_lamp_01', n: 12, scale: 1.0 },
  { id: 'street_lamp_02', n: 8, scale: 1.0 },
  { id: 'metal_trash_can', n: 14, scale: 1.0 },
  { id: 'fire_hydrant', n: 3, scale: 1.0 },
  { id: 'utility_box_01', n: 10, scale: 1.0 },
  { id: 'utility_box_02', n: 8, scale: 1.0 },
  { id: 'modular_chainlink_fence', n: 6, scale: 1.0 },
  { id: 'concrete_road_barrier', n: 10, scale: 1.0 },
  { id: 'water_manhole_cover', n: 12, scale: 1.0 },
  { id: 'security_camera_01', n: 8, scale: 1.0 },
  { id: 'modular_metal_gutter', n: 6, scale: 1.0 },
  { id: 'modular_street_seating', n: 5, scale: 1.0 },
  { id: 'old_tyre', n: 6, scale: 1.0 },
  { id: 'barrel_stove', n: 4, scale: 1.0 },
  { id: 'covered_car', n: 2, scale: 1.0 },
];

let cached = null;

async function loadOne(loader, id) {
  return new Promise((resolve) => {
    loader.load(
      ROOT + id + '.gltf',
      (g) => resolve({ id, scene: g.scene }),
      undefined,
      () => resolve(null)   // a missing prop must not kill the scene
    );
  });
}

/**
 * Load the kit and scatter it along the alley.
 * Returns { group, dispose }.
 */
export async function loadProps(root, walkPath, opts = {}, onProgress = () => {}) {
  // opts: { origin: [x,z], forward: [dx,dz] }
  // Props are placed along the line the player actually looks down. The avenue array is
  // stored head-first, and the walker's spawn yaw did not agree with that ordering, so
  // 393 of 406 props ended up BEHIND the camera and the alley looked empty. Anchoring to
  // the spawn point and facing removes the ambiguity entirely.
  const origin = (opts && opts.origin) || null;
  const forward = (opts && opts.forward) || null;

  const loader = new GLTFLoader();
  const group = new THREE.Group();
  group.name = 'props';
  root.add(group);

  // Load in parallel.
  //
  // Sequentially awaiting 20 glTF files meant the loading screen sat there for minutes on
  // a high-latency link, because each fetch only starts after the previous one finishes.
  // The batch size is bounded so we do not open 20 sockets at once either.
  const loaded = {};
  let done = 0;
  const BATCH = 6;
  for (let i = 0; i < KIT.length; i += BATCH) {
    const slice = KIT.slice(i, i + BATCH);
    const results = await Promise.all(slice.map((item) => loadOne(loader, item.id)));
    for (const res of results) {
      if (res) loaded[res.id] = res.scene;
      done++;
      if (onProgress) onProgress(done, KIT.length);
    }
  }

  // Deterministic scatter so the alley looks the same on every load.
  let seed = 1337;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  // Build the placement line in front of the spawn.
  let path;
  if (origin && forward) {
    const LEN = 260;
    const pts = [];
    for (let d = -25; d <= LEN; d += 10) {
      pts.push([origin[0] + forward[0] * d, origin[1] + forward[1] * d]);
    }
    path = pts;
  } else {
    path = (walkPath && walkPath.length > 1) ? walkPath : [[0, 0], [0, -100]];
  }

  for (const item of KIT) {
    const src = loaded[item.id];
    if (!src) continue;
    for (let k = 0; k < item.n; k++) {
      // Bias placement toward the spawn end.
      //
      // The avenue is 445 m long and the player starts at its head, so a uniform spread
      // left the first 50 m almost empty and the nearest prop 32 m away -- outside the
      // frame. Squaring the random value concentrates ~60% of the kit in the first third,
      // which is where the player actually walks.
      const t0 = rnd();
      const t = t0 * t0 * 0.85 + rnd() * 0.15;
      const segF = t * (path.length - 1);
      const i0 = Math.floor(segF);
      const i1 = Math.min(path.length - 1, i0 + 1);
      const f = segF - i0;
      const ax = path[i0][0], az = path[i0][1];
      const bx = path[i1][0], bz = path[i1][1];
      const px = ax + (bx - ax) * f;
      const pz = az + (bz - az) * f;

      let dx = bx - ax, dz = bz - az;
      const L = Math.hypot(dx, dz) || 1;
      dx /= L; dz /= L;
      const nx = -dz, nz = dx;

      // Hug the walls of the generated street. buildCanyon uses a 30 m half-width, so
      // props at 6..15 m from the centreline sat in the middle of the road and were
      // invisible from a camera looking straight down it.
      const side = rnd() < 0.5 ? 1 : -1;
      const off = 20 + rnd() * 9;

      const inst = src.clone(true);
      inst.position.set(px + nx * off * side, 0, pz + nz * off * side);
      inst.rotation.y = rnd() * Math.PI * 2;
      const s = item.scale * (0.9 + rnd() * 0.25);
      inst.scale.setScalar(s);
      inst.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = false;
          o.receiveShadow = false;
          o.frustumCulled = true;
        }
      });
      group.add(inst);
    }
  }

  // Collapse the scattered clones into one mesh per material.
  //
  // Placing 406 separate clones produced 1383 draw calls and 4.6 M triangles, which is
  // far too heavy. The props never move, so their transformed geometry can be baked into
  // a handful of merged meshes grouped by material.
  const byMaterial = new Map();
  const world = new THREE.Matrix4();
  const children = group.children.slice();

  for (const inst of children) {
    inst.updateMatrixWorld(true);
    world.copy(inst.matrixWorld);
    inst.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const key = o.material.uuid;
      let bucket = byMaterial.get(key);
      if (!bucket) { bucket = { material: o.material, geoms: [] }; byMaterial.set(key, bucket); }
      const g = o.geometry.clone();
      // bake this instance's transform into the geometry
      g.applyMatrix4(world);
      // only position/normal/uv survive a merge
      for (const name of Object.keys(g.attributes)) {
        if (['position', 'normal', 'uv'].indexOf(name) < 0) g.deleteAttribute(name);
      }
      if (!g.attributes.uv) {
        const n = g.attributes.position.count;
        g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
      }
      if (!g.index) {
        const n = g.attributes.position.count;
        g.setIndex(Array.from({ length: n }, (_, i) => i));
      }
      bucket.geoms.push(g);
    });
  }

  // clear the clones, add the merged meshes
  for (const c of children) group.remove(c);

  let merged = 0, dropped = 0;
  for (const bucket of byMaterial.values()) {
    if (!bucket.geoms.length) continue;
    try {
      const geo = mergeGeometries(bucket.geoms, false);
      if (!geo) { dropped++; continue; }
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, bucket.material);
      mesh.frustumCulled = true;
      group.add(mesh);
      merged++;
    } catch (e) {
      dropped++;
    }
    for (const g of bucket.geoms) g.dispose();
  }
  console.info('[props] merged into ' + merged + ' meshes (' + dropped + ' skipped)');

  return {
    group,
    count: children.length,
    dispose() { root.remove(group); },
  };
}
