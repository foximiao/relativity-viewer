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
// mount:  'ground' sits on the pavement, 'wall' hangs on the building face.
// y:      metres above the street (0 for ground props; wall props align to a storey).
// face:   wall props are rotated to face INTO the street rather than at random.
//
// Without this every prop was dropped at y = 0 with a random Y rotation, so doors,
// windows, aircon units and cameras lay flat on the pavement like objects left on a
// table -- which is exactly what it looked like.
const KIT = [
  { id: 'rollershutter_door',      n: 22, mount: 'wall',   y: 0.0,  face: true },
  { id: 'rollershutter_window_01', n: 29, mount: 'wall',   y: 3.5,  face: true },
  { id: 'rollershutter_window_02', n: 22, mount: 'wall',   y: 3.5,  face: true },
  { id: 'exterior_aircon_unit',    n: 22, mount: 'wall',   y: 4.2,  face: true },
  { id: 'security_camera_01',      n:  8, mount: 'wall',   y: 3.0,  face: true },
  { id: 'modular_metal_gutter',    n:  6, mount: 'wall',   y: 2.6,  face: true },
  { id: 'modular_fire_escape',     n:  8, mount: 'wall',   y: 4.5,  face: true },
  { id: 'street_lamp_01',          n: 19, mount: 'ground', y: 0.0,  face: false },
  { id: 'street_lamp_02',          n:  8, mount: 'ground', y: 0.0,  face: false },
  { id: 'metal_trash_can',         n: 22, mount: 'ground', y: 0.0,  face: false },
  { id: 'utility_box_01',          n: 16, mount: 'ground', y: 0.0,  face: true },
  { id: 'utility_box_02',          n:  8, mount: 'ground', y: 0.0,  face: true },
  { id: 'concrete_road_barrier',   n: 16, mount: 'ground', y: 0.0,  face: false },
  { id: 'water_manhole_cover',     n: 19, mount: 'ground', y: 0.02, face: false },
  { id: 'modular_street_seating',  n:  5, mount: 'ground', y: 0.0,  face: true },
  { id: 'old_tyre',                n:  6, mount: 'ground', y: 0.0,  face: false },
  { id: 'barrel_stove',            n:  4, mount: 'ground', y: 0.0,  face: false },
  { id: 'covered_car',             n:  2, mount: 'ground', y: 0.0,  face: false },
];

let cached = null;

// One packed glTF instead of twenty separate ones.
//
// Twenty glTF files plus 81 texture files meant 133 HTTP requests. On a high-latency
// link that is minutes of waiting for a scene that is ready in four seconds locally.
// Everything is now embedded in a single file: one request.
async function loadPack(loader) {
  return new Promise((resolve) => {
    loader.load(
      'assets/props.gltf',
      (g) => resolve(g.scene || g.scenes[0]),
      undefined,
      (e) => { console.warn("[props] pack failed", e); resolve(null); }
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

  const packed = await loadPack(loader);
  if (onProgress) onProgress(1, 1);
  const loaded = {};
  if (packed) {
    for (const child of packed.children.slice()) {
      if (child.name) loaded[child.name] = child;
    }
  }
  console.info("[props] pack contains " + Object.keys(loaded).length + " kinds");
  // Deterministic scatter so the alley looks the same on every load.
  let seed = 1337;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  // Build the placement line in front of the spawn.
  let path;
  if (origin && forward) {
    // Start just in front of the camera. Extending the path 25 m behind the spawn put
    // most of the kit at the player's back, which is why the nearest prop sat 44 m away
    // and the street looked empty.
    const LEN = 220;
    const pts = [];
    for (let d = 2; d <= LEN; d += 8) {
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
      // Concentrate near the camera: a uniform spread over 220 m leaves the first 20 m
      // sparse and the whole street reads as bare.
      const t0 = rnd();
      const t = t0 * t0 * 0.8 + rnd() * 0.08;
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

      // Place against the building line, not in the middle of the road.
      //
      // The street is 30 m half-width. Wall-mounted props sit a few centimetres off the
      // facade; ground props sit on the pavement in front of it.
      // The generated street is 60 m wide (30 m half-width), which is far wider than a
      // real alley, so props parked at the facade were lost in the distance and hidden
      // behind the building band. They now sit where a pedestrian would actually meet
      // them: a pavement a few metres out from the camera's path, with wall-mounted
      // items on the nearest facade line rather than the far one.
      const side = rnd() < 0.5 ? 1 : -1;
      const pavement = 7 + rnd() * 5;                       // 7..12 m out: within the frame
      const wallOff = pavement + 1.2;
      const off = item.mount === 'wall' ? wallOff : pavement;

      const inst = src.clone(true);
      inst.position.set(px + nx * off * side, item.y || 0, pz + nz * off * side);

      // Wall props must face the street. src models are authored facing -Z, so rotating by
      // the outward normal's angle turns them toward the centre line. Ground props get a
      // free rotation because a bin has no meaningful front.
      if (item.face) {
        const outward = Math.atan2(nx * side, nz * side);
        inst.rotation.y = outward + Math.PI;
      } else {
        inst.rotation.y = rnd() * Math.PI * 2;
      }
      // item.scale is optional: the KIT entries that specify a mount type no longer carry
      // one, and multiplying by undefined produced NaN, which propagated through the
      // instance matrix into every vertex -- the props were there but had no valid geometry.
      const baseScale = typeof item.scale === 'number' ? item.scale : 1;
      const s = baseScale * (0.9 + rnd() * 0.25);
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
    // Force this instance's own transform to be composed.
    //
    // updateMatrixWorld(true) only descends to children; it composes the node's matrix from
    // position/quaternion/scale first, but it also needs the PARENT chain to be current.
    // group has not been added to the scene, so its matrixWorld is whatever it last was --
    // identity -- and every instance baked the SAME position, which is why all the props
    // collapsed into one pile at the origin.
    inst.updateMatrix();
    inst.matrixWorld.copy(inst.matrix);
    inst.updateMatrixWorld(true);

    // Each mesh inside the prop needs the TRANSFORM FROM ITS OWN PARENT, not from the
    // group root. A glTF prop is usually a small hierarchy (root -> mesh nodes), so using
    // inst.matrixWorld for every descendant applies the root transform again at every
    // level and the vertices explode to absurd or non-finite coordinates.
    inst.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;

      const local = new THREE.Matrix4();
      if (o.parent === inst) {
        local.copy(inst.matrixWorld);
      } else {
        // world of the mesh relative to the instance root
        local.copy(inst.matrixWorld).invert().multiply(o.matrixWorld);
        local.premultiply(inst.matrixWorld);
        // simplifies to o.matrixWorld, which is what we want
        local.copy(o.matrixWorld);
      }

      const key = o.material.uuid;
      let bucket = byMaterial.get(key);
      if (!bucket) { bucket = { material: o.material, geoms: [] }; byMaterial.set(key, bucket); }
      const g = o.geometry.clone();
      // bake the mesh's own world transform into the geometry
      g.applyMatrix4(local);
      // Every geometry in a merge must expose EXACTLY the same attribute set.
      //
      // mergeGeometries concatenates attribute arrays positionally. If one geometry has a
      // uv attribute and the next does not, the attribute lengths diverge from the vertex
      // count and the merged buffer is garbage -- which surfaced as NaN positions and an
      // empty bounding sphere, i.e. all the props disappearing.
      //
      // Snapshot the keys before deleting: mutating while iterating Object.keys() skips
      // entries.
      const keep = ['position', 'normal', 'uv'];
      for (const name of Object.keys(g.attributes).filter((k) => keep.indexOf(k) < 0)) {
        g.deleteAttribute(name);
      }

      const n = g.attributes.position.count;
      if (!g.attributes.normal) {
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n * 3; i += 3) { arr[i + 1] = 1; }
        g.setAttribute('normal', new THREE.Float32BufferAttribute(arr, 3));
      }
      if (!g.attributes.uv) {
        g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
      }

      // Every geometry must be indexed, with the SAME index type.
      //
      // This was the NaN. Some prop parts ship with a Uint16 index, others with Uint32;
      // mergeGeometries concatenates the index arrays and adds an offset per geometry, so
      // mixing widths rewrote the wrong bytes and produced coordinates like -3.4e38 and
      // NaN. Normalising everything to Uint32 fixed it.
      const srcIndex = g.getIndex();
      if (srcIndex) {
        if (!(srcIndex.array instanceof Uint32Array)) {
          g.setIndex(new THREE.BufferAttribute(new Uint32Array(srcIndex.array), 1));
        }
      } else {
        const arr = new Uint32Array(n);
        for (let i = 0; i < n; i++) arr[i] = i;
        g.setIndex(new THREE.BufferAttribute(arr, 1));
      }

      bucket.geoms.push(g);
    });
  }

  // clear the clones, add the merged meshes
  for (const c of children) group.remove(c);

  // diagnostic: report attribute/index shapes per bucket before merging
  {
    let bi = 0;
    for (const bucket of byMaterial.values()) {
      if (bi++ > 2) break;
      const g0 = bucket.geoms[0];
      const shapes = bucket.geoms.slice(0, 6).map((g) => {
        const idx = g.getIndex();
        return [
          Object.keys(g.attributes).sort().join('+'),
          g.attributes.position.count,
          idx ? idx.array.constructor.name + ':' + idx.count : 'none',
        ].join('/');
      });
      console.info('[props-dbg] bucket ' + bi + ' size=' + bucket.geoms.length + ' :: ' + shapes.join('  ||  '));
    }
  }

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
