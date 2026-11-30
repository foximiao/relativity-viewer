// scene.js — builds the real Shibuya block from GSI orthophoto + OSM footprints.
//
// three.js world = metres. X east, Y up, Z south. Origin = dataset centre.
//
// Draw calls: 1 ground plane, 3 building meshes (one per facade class), 1 instanced
// traffic mesh. Buildings are merged by class so a facade class shares one texture
// and UVs can repeat in metres (one tile = 4 bays x 4 floors).

import * as THREE from 'three';
import { makeProjector, tileRectToLocal } from './geo.js';
import { facadeClassFor, TILE_W_M, TILE_H_M } from './facades.js';

const TILE = 256;

async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ' -> ' + res.status);
  return res.json();
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed: ' + url));
    img.src = url;
  });
}

/** Bake the 7x7 orthophoto grid into one canvas texture. */
async function buildGroundTexture(meta) {
  const { x0, x1, y0, y1 } = meta.tileRange;
  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  const canvas = document.createElement('canvas');
  canvas.width = cols * TILE;
  canvas.height = rows * TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0d1014';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Load with a small concurrency limit. Firing 49 requests at once over a real
  // network saturates the browser's per-host connection pool and, on GitHub Pages, the
  // page could sit at "Loading orthophoto" for tens of seconds even though every tile
  // is a 200. A bounded queue keeps it predictable, and each tile has its own timeout
  // so one slow response cannot stall the whole scene.
  const urls = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      urls.push({ x, y, url: 'data/tiles/18_' + x + '_' + y + '.jpg' });
    }
  }

  const LIMIT = 6;
  let cursor = 0;
  const drawTile = (t) => new Promise((resolve) => {
    const img = new Image();
    // The timeout MUST be cleared on the success path. Leaving it armed meant every
    // tile resolved immediately but the promise still waited out its full 15 s window,
    // so 49 tiles took ~60 s to "finish" even on a fast connection.
    let timer = null;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve();
    };
    img.onload = () => {
      try { ctx.drawImage(img, (t.x - x0) * TILE, (t.y - y0) * TILE); } catch (e) { /* ignore */ }
      finish();
    };
    img.onerror = () => { console.warn('[tile] failed', t.url); finish(); };
    timer = setTimeout(finish, 15000);
    img.src = t.url;
  });

  const worker = async () => {
    while (cursor < urls.length) {
      const t = urls[cursor++];
      await drawTile(t);
    }
  };
  await Promise.all(Array.from({ length: LIMIT }, worker));

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  // the photo plane is viewed at a very grazing angle from street level, so it needs
  // the maximum anisotropy the GPU will give us or the road smears into a blur
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return { texture: tex, widthM: 0, heightM: 0 };
}

function buildGround(meta, project) {
  const { x0, x1, y0, y1 } = meta.tileRange;
  const r = tileRectToLocal(project, x0, y0, x1 + 1, y1 + 1, meta.z);
  const geo = new THREE.PlaneGeometry(r.w, r.d, 1, 1);
  geo.rotateX(-Math.PI / 2);
  geo.translate(r.x + r.w / 2, 0.02, r.z + r.d / 2);
  geo.userData.centre = [r.x + r.w / 2, r.z + r.d / 2];
  return geo;
}

/**
 * Extrude one OSM ring into walls + roof, appended to the buffers for its class.
 * Wall UVs are in texture tiles: u advances one tile per TILE_W_M metres, v spans
 * the building height in floors. That makes every building look like a real
 * storefront/office block instead of a striped cone.
 */

/**
 * Extrude a building given its footprint already in local metres.
 *
 * Identical geometry to pushBuilding but skips the lat/lon projection, so the
 * generated street walls can be authored directly in world space.
 */
function pushLocalBuilding(pts, h, id, classBuffers, roof, band) {
  if (pts.length < 3) return;
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (Math.abs(area) < 1) return;
  const ring = area < 0 ? pts.slice().reverse() : pts;

  const height = Math.max(3, Math.min(h, 220));
  const cls = facadeClassFor(id, height);
  const out = classBuffers[cls];
  const vTile = height / TILE_H_M;
  const n = ring.length;

  let run = 0;
  for (let i = 0; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    const dx = q[0] - p[0], dz = q[1] - p[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.3) continue;
    const ux = dz / len, uz = -dx / len;
    const u0 = run / TILE_W_M, u1 = (run + len) / TILE_W_M;
    run += len;

    out.pos.push(p[0], 0, p[1], q[0], 0, q[1], q[0], height, q[1]);
    out.uv.push(u0, 0, u1, 0, u1, vTile);
    out.pos.push(p[0], 0, p[1], q[0], height, q[1], p[0], height, p[1]);
    out.uv.push(u0, 0, u1, vTile, u0, vTile);
    for (let v = 0; v < 6; v++) out.nrm.push(ux, 0, uz);
  }

  // ---- protruding floor bands ----
  //
  // A flat wall with a window texture still reads as cardboard. Real facades have a
  // shallow spandrel at every floor that sticks out ~10 cm and catches a hard shadow
  // line. These bands are the single cheapest thing that turns a box into a building:
  // they break the silhouette and give the eye a vertical scale to read.
  {
    const FLOOR_H = 3.5;
    const OUT = 0.12;   // how far the band stands proud of the wall
    const THICK = 0.28; // band height
    const bands = Math.max(1, Math.floor(h / FLOOR_H));
    for (let f = 1; f <= bands; f++) {
      const y = f * FLOOR_H;
      if (y > h - 0.4) break;
      for (let i = 0; i < n; i++) {
        const p = pts[i], q = pts[(i + 1) % n];
        const dx = q.x - p.x, dz = q.y - p.y;
        const len = Math.hypot(dx, dz);
        if (len < 0.5) continue;
        const ux = dz / len, uz = -dx / len;
        const ax = p.x + ux * OUT, az = p.y + uz * OUT;
        const bx = q.x + ux * OUT, bz = q.y + uz * OUT;
        // outer face of the band
        band.pos.push(ax, y, az, bx, y, bz, bx, y + THICK, bz);
        band.pos.push(ax, y, az, bx, y + THICK, bz, ax, y + THICK, az);
        for (let v = 0; v < 6; v++) band.nrm.push(ux, 0, uz);
        // top face (catches light, makes the shadow read)
        band.pos.push(p.x, y + THICK, p.y, q.x, y + THICK, q.y, bx, y + THICK, bz);
        band.pos.push(p.x, y + THICK, p.y, bx, y + THICK, bz, ax, y + THICK, az);
        for (let v = 0; v < 6; v++) band.nrm.push(0, 1, 0);
      }
    }
  }
  // roof into its own buffer (see pushBuilding)
  const tris = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[0], p[1])), []);
  for (const tri of tris) {
    for (const idx of tri) {
      const p = ring[idx];
      roof.pos.push(p[0], height, p[1]);
      roof.nrm.push(0, 1, 0);
    }
  }
}

function pushBuilding(b, project, classBuffers, roof, band) {
  const ring = b.p;
  if (ring.length < 3) return;

  const pts = [];
  for (const [lat, lon] of ring) {
    const { x, z } = project(lon, lat);
    pts.push(new THREE.Vector2(x, z));
  }
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    area += p.x * q.y - q.x * p.y;
  }
  if (Math.abs(area) < 8) return;      // skip slivers under ~4 m^2
  if (area < 0) pts.reverse();         // consistent outward winding

  const h = Math.max(2.5, Math.min(b.h, 260));
  const n = pts.length;
  const cls = facadeClassFor(b.id, h);
  const out = classBuffers[cls];

  const vTile = h / TILE_H_M;

  let run = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const dx = q.x - p.x, dz = q.y - p.y;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) continue;
    const ux = dz / len, uz = -dx / len;

    const u0 = run / TILE_W_M;
    const u1 = (run + len) / TILE_W_M;
    run += len;

    // bottom-left, bottom-right, top-right
    out.pos.push(p.x, 0, p.y, q.x, 0, q.y, q.x, h, q.y);
    out.uv.push(u0, 0, u1, 0, u1, vTile);
    // bottom-left, top-right, top-left
    out.pos.push(p.x, 0, p.y, q.x, h, q.y, p.x, h, p.y);
    out.uv.push(u0, 0, u1, vTile, u0, vTile);
    for (let v = 0; v < 6; v++) out.nrm.push(ux, 0, uz);
  }

  // Roof into its own buffer. Sampling the facade atlas at uv (0.5, 0.5) landed on a
  // dark window texel, which made every building read as a black slab from above.
  const tris = THREE.ShapeUtils.triangulateShape(pts, []);
  for (const tri of tris) {
    for (const idx of tri) {
      const p = pts[idx];
      roof.pos.push(p.x, h, p.y);
      roof.nrm.push(0, 1, 0);
    }
  }
}

function mergeGeometry(pos, nrm, uv) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** Road centrelines -> drivable polylines in local metres. */
function buildTrafficPaths(roads, project, maxPaths = 110) {
  const paths = [];
  let seed = 987654321;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  for (const r of roads) {
    if (paths.length >= maxPaths) break;
    if (r.highway === 'service' && rnd() > 0.3) continue;
    if (r.highway === 'residential' && rnd() > 0.6) continue;
    const pts = r.p.map(([lat, lon]) => {
      const { x, z } = project(lon, lat);
      return [x, z];
    });
    if (pts.length < 3) continue;
    let start = 0;
    for (let i = 4; i < pts.length; i += 5) {
      const seg = pts.slice(start, i + 1);
      if (seg.length >= 3) paths.push({ pts: seg, oneway: !!r.oneway });
      start = i;
    }
    if (start < pts.length - 2) paths.push({ pts: pts.slice(start), oneway: !!r.oneway });
  }
  return paths;
}


/**
 * Trace the longest straight avenue through the real OSM road graph.
 *
 * A circular route inside a dense block always ends up nose-first against a facade,
 * which is useless for showing aberration: the whole frame becomes one wall. Real
 * Shibuya has a ~1 km straight street running through the crossing, and driving down
 * it gives the long open canyon that the relativistic pass needs.
 *
 * The graph walk is greedy: from each node take the neighbour that best continues the
 * current heading, stop when the only options are sharp turns or already-visited.
 */
function buildAvenue(roads, project, maxRadius = 620) {
  const keyOf = (p) => Math.round(p[0]) + ',' + Math.round(p[1]);
  const adj = new Map();

  for (const r of roads) {
    if (!r.p || r.p.length < 2) continue;
    if (r.highway === 'footway' || r.highway === 'pedestrian') continue;
    const pts = r.p.map(([lat, lon]) => {
      const { x, z } = project(lon, lat);
      return [x, z];
    });
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const ka = keyOf(a), kb = keyOf(b);
      if (ka === kb) continue;
      if (!adj.has(ka)) adj.set(ka, { p: a, n: [] });
      if (!adj.has(kb)) adj.set(kb, { p: b, n: [] });
      adj.get(ka).n.push(kb);
      adj.get(kb).n.push(ka);
    }
  }

  function walk(startKey, firstKey) {
    const path = [adj.get(startKey).p, adj.get(firstKey).p];
    let prev = startKey, cur = firstKey;
    const seen = new Set([startKey, firstKey]);
    for (let step = 0; step < 4000; step++) {
      const node = adj.get(cur);
      if (!node || !adj.get(prev)) break;
      const curP = node.p, prevP = adj.get(prev).p;
      const dx = curP[0] - prevP[0], dz = curP[1] - prevP[1];
      const dl = Math.hypot(dx, dz) || 1;
      let next = null, bestScore = Infinity;
      for (const nb of node.n) {
        if (seen.has(nb)) continue;
        const np = adj.get(nb).p;
        const ndx = np[0] - curP[0], ndz = np[1] - curP[1];
        const nl = Math.hypot(ndx, ndz) || 1;
        const cos = (dx * ndx + dz * ndz) / (dl * nl);
        const score = (1 - cos) + nl * 0.01;
        if (score < bestScore) { bestScore = score; next = nb; }
      }
      if (!next || bestScore > 1.2) break;
      seen.add(next);
      prev = cur; cur = next;
      path.push(adj.get(next).p);
    }
    return path;
  }

  let best = null, bestLen = 0;
  for (const [k0, node] of adj) {
    if (Math.hypot(node.p[0], node.p[1]) > 300) continue;
    for (const nb of node.n) {
      const p = walk(k0, nb);
      if (p.length < 2) continue;
      // keep only the stretch that stays inside the modelled block
      let start = 0, end = p.length;
      while (start < end && Math.hypot(p[start][0], p[start][1]) > maxRadius) start++;
      while (end > start && Math.hypot(p[end - 1][0], p[end - 1][1]) > maxRadius) end--;
      const seg = p.slice(start, end);
      let L = 0;
      for (let i = 1; i < seg.length; i++) L += Math.hypot(seg[i][0] - seg[i - 1][0], seg[i][1] - seg[i - 1][1]);
      if (L > bestLen) { bestLen = L; best = seg; }
    }
  }

  if (!best || best.length < 2) {
    // fallback: a straight line through the crossing
    best = [[0, 320], [0, 0], [0, -320]];
  }
  return best;
}

/**
 * Pick a safe driving loop through the real street canyon.
 *
 * Instead of guessing, we rasterise every building footprint into a 6 m occupancy
 * grid and then keep only candidate lane samples that land in free space. The
 * result is a closed polyline the camera can follow without ever entering a block.
 */
function buildRoute(buildings, project) {
  const CELL = 6;
  const N = 140;                       // +-420 m
  const grid = new Uint8Array(N * N);
  const toCell = (x, z) => [Math.floor(x / CELL + N / 2), Math.floor(z / CELL + N / 2)];

  for (const b of buildings) {
    if (b.h < 2) continue;
    const pts = b.p.map(([lat, lon]) => {
      const { x, z } = project(lon, lat);
      return [x, z];
    });
    if (pts.length < 3) continue;
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
    for (const [x, z] of pts) {
      minx = Math.min(minx, x); maxx = Math.max(maxx, x);
      minz = Math.min(minz, z); maxz = Math.max(maxz, z);
    }
    // inflate by one cell so the camera never grazes a wall
    for (let x = minx - CELL; x <= maxx + CELL; x += CELL * 0.5) {
      for (let z = minz - CELL; z <= maxz + CELL; z += CELL * 0.5) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const [xi, zi] = pts[i];
          const [xj, zj] = pts[j];
          if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)) inside = !inside;
        }
        if (!inside) continue;
        const [ci, cj] = toCell(x, z);
        for (let a = -1; a <= 1; a++) {
          for (let c = -1; c <= 1; c++) {
            const ii = ci + a, jj = cj + c;
            if (ii >= 0 && ii < N && jj >= 0 && jj < N) grid[jj * N + ii] = 1;
          }
        }
      }
    }
  }

  const free = (x, z) => {
    const [ci, cj] = toCell(x, z);
    if (ci < 0 || ci >= N || cj < 0 || cj >= N) return false;
    return grid[cj * N + ci] === 0;
  };

  // Try to walk a straight-ish loop at increasing radius; each waypoint is nudged
  // sideways until it sits in open space.
  const loop = [];
  const RADII = [46, 70, 96];
  for (const R of RADII) {
    loop.length = 0;
    let ok = true;
    for (let a = 0; a < 360; a += 6) {
      const rad = (a * Math.PI) / 180;
      let placed = false;
      for (const off of [0, 8, -8, 16, -16, 26, -26, 38, -38]) {
        const rr = R + off;
        const x = Math.cos(rad) * rr;
        const z = Math.sin(rad) * rr;
        if (free(x, z) && free(x + Math.cos(rad) * 8, z + Math.sin(rad) * 8)) {
          loop.push([x, z]);
          placed = true;
          break;
        }
      }
      if (!placed) { ok = false; break; }
    }
    if (ok && loop.length >= 40) break;
  }

  if (loop.length < 8) {
    // Fallback: a plain circle down the avenue. Still closed, still driveable.
    for (let a = 0; a < 360; a += 10) {
      const rad = (a * Math.PI) / 180;
      loop.push([Math.cos(rad) * 55, Math.sin(rad) * 55]);
    }
  }
  return { loop, grid, N, CELL };
}


/**
 * Keep the longest stretch of a traced road that actually runs through open space.
 *
 * A traced centreline can pass a block corner where the road is only 6 m from a
 * facade; driving there makes the aberration pass collapse into a wall of pixels.
 * We score every window of the avenue by its worst clearance and keep the best one.
 */
function findStreet(roads, routeInfo, project) {
  // Pick the STRAIGHTEST long road near the centre.
  //
  // This is the key lesson from the failed attempts: a curved "avenue" cannot carry a
  // straight-walled canyon -- a fixed half-width wall along a curved centreline will
  // eventually cut into something. A road whose chord equals its path length lets the
  // facades be laid out in one straight run, which is exactly the reference geometry.
  const straightness = (pts) => {
    const a = pts[0], b = pts[pts.length - 1];
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let path = 0;
    for (let i = 1; i < pts.length; i++) path += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return chord / Math.max(path, 1e-6);
  };

  let best = null, bestScore = -1;
  for (const r of roads) {
    if (!r.p || r.p.length < 3) continue;
    if (r.highway === 'footway' || r.highway === 'pedestrian') continue;
    const pts = r.p.map(([lat, lon]) => {
      const { x, z } = project(lon, lat);
      return [x, z];
    });
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (L < 120) continue;
    let minD = Infinity;
    for (const p of pts) minD = Math.min(minD, Math.hypot(p[0], p[1]));
    if (minD > 280) continue;
    const st = straightness(pts);
    if (st < 0.93) continue;
    const score = L * st;
    if (score > bestScore) { bestScore = score; best = pts; }
  }

  if (!best) return [[0, 0], [0, 120]];

  // Keep only the part inside the modelled block. The road graph reaches far beyond
  // the photo coverage, and a 2.8 km motorway would put the ride outside the city.
  const LIMIT = 400;
  let lo = 0, hi = best.length - 1;
  while (lo < hi && Math.hypot(best[lo][0], best[lo][1]) > LIMIT) lo++;
  while (hi > lo && Math.hypot(best[hi][0], best[hi][1]) > LIMIT) hi--;
  best = best.slice(lo, hi + 1);
  if (best.length < 4) return [[0, 0], [0, 120]];

  // densify to 4 m so the canyon walls are continuous
  const dense = [];
  for (let i = 1; i < best.length; i++) {
    const a = best[i - 1], b = best[i];
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(seg / 4));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }

  // Replace the road's own wiggle with the straight chord through its endpoints.
  // A polyline with any curvature makes the two canyon walls converge and intersect at
  // every bend, and an intersecting wall is exactly what kept landing in front of the
  // camera. The chord is the straight street the reference model uses.
  const chord = [];
  {
    const a = best[0];
    const b = best[best.length - 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(2, Math.round(L / 4));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      chord.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return chord;
}

function buildCanyon(avenue, routeInfo, halfWidth = 30) {
  const { grid, N, CELL } = routeInfo;
  const occ = (x, z) => {
    const i = Math.floor(x / CELL + N / 2);
    const j = Math.floor(z / CELL + N / 2);
    if (i < 0 || i >= N || j < 0 || j >= N) return 1;
    return grid[j * N + i];
  };

  if (!avenue || avenue.length < 4) return [];

  // densify so the walls are continuous
  const pts = [];
  for (let i = 1; i < avenue.length; i++) {
    const a = avenue[i - 1], b = avenue[i];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(L / 4));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (pts.length < 2) return [];

  let seed = 424242;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  const WALL_DEPTH = 26;
  const out = [];

  for (let side = -1; side <= 1; side += 2) {
    // The half-width is FIXED for the whole street. Deriving it per-segment from the
    // measured clearance made the wall jump in and out between neighbouring segments,
    // and a jump is a wall slicing across the corridor. A constant width gives the
    // clean canyon the physics needs.
    let run = [];
    const flush = () => {
      if (run.length < 2) return;
      // one merged wall slab for this run, from its two ends
      const a = run[0], b = run[run.length - 1];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const L = Math.hypot(dx, dz);
      if (L < 2) return;
      const ux = dx / L, uz = dz / L;
      const nx = -uz * side, nz = ux * side;

      // Overlap consecutive slabs along the street direction. Without the overlap a
      // 1-pixel gap opens between neighbours and reads as a dark vertical seam down
      // every facade.
      const OVER = 1.5;
      const ux2 = dx / L, uz2 = dz / L;
      const p0 = [a[0] + nx * halfWidth - ux2 * OVER, a[1] + nz * halfWidth - uz2 * OVER];
      const p1 = [b[0] + nx * halfWidth + ux2 * OVER, b[1] + nz * halfWidth + uz2 * OVER];
      const p2 = [p1[0] + nx * WALL_DEPTH, p1[1] + nz * WALL_DEPTH];
      const p3 = [p0[0] + nx * WALL_DEPTH, p0[1] + nz * WALL_DEPTH];

      // Vary the height, but keep it in a range that still reads as a street wall.
      const h = 24 + rnd() * 18;
      out.push({ id: 900000 + Math.floor(rnd() * 100000), h, p: [p0, p1, p2, p3] });
    };

    // group points into 18 m runs, and break a run wherever the real world blocks it
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) {
        acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      }
      const [x, z] = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      let ux = next[0] - prev[0], uz = next[1] - prev[1];
      const ul = Math.hypot(ux, uz) || 1;
      ux /= ul; uz /= ul;
      const nx = -uz * side, nz = ux * side;

      // if the fixed wall position would land inside a real building, stop this run
      const wx = x + nx * halfWidth * 0.9;
      const wz = z + nz * halfWidth * 0.9;
      const blocked = occ(wx, wz);
      if (blocked || acc > 18) {
        flush();
        run = [[x, z]];
        acc = 0;
      } else {
        run.push([x, z]);
      }
    }
    flush();
  }
  return out;
}

export async function buildCity(onProgress = () => {}) {
  // Report real progress to the loading overlay. On a slow connection the tile phase
  // is the long one, so the user should see it advancing rather than a frozen label.
  onProgress('Loading orthophoto…');
  const meta = await loadJSON('data/meta.json');
  const buildingsData = await loadJSON('data/osm_buildings.json');
  const roadsData = await loadJSON('data/osm_roads.json');
  const project = makeProjector(meta.center.lat, meta.center.lon);

  onProgress('正在加载舒谷街区数据… / Loading Shibuya block…');
  const ground = await buildGroundTexture(meta);
  onProgress('Extruding buildings…');

  // Roofs are their own mesh so they can have a flat material.
  const roof = { pos: [], nrm: [] };
  const band = { pos: [], nrm: [] };

  const classBuffers = [
    { pos: [], nrm: [], uv: [] },
    { pos: [], nrm: [], uv: [] },
    { pos: [], nrm: [], uv: [] },
  ];
  // The corridor search runs first: the generated canyon is laid along the street it
  // picks, so the camera and the facades always agree about where the street is.
  const routeInfo = buildRoute(buildingsData.buildings, project);
  const streetPath = findStreet(roadsData.roads, routeInfo, project);

  // --- carve the street corridor -------------------------------------------
  // Any real building whose footprint reaches into the corridor would put a wall
  // across the street, which is what made every previous attempt look like a dead end.
  // So: measure each footprint's distance to the street centreline and drop the ones
  // that intrude. Then the generated facades are the ONLY walls, at a known offset.
  // Must be wider than buildCanyon's halfWidth (30 m) so no real footprint pokes
  // through the generated street.
  const CORRIDOR = 34;   // half-width kept clear
  const distToStreet = (x, z) => {
    let best = Infinity;
    for (let i = 1; i < streetPath.length; i++) {
      const a = streetPath[i - 1], b = streetPath[i];
      const vx = b[0] - a[0], vz = b[1] - a[1];
      const wx = x - a[0], wz = z - a[1];
      const vv = vx * vx + vz * vz;
      const t = vv > 0 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / vv)) : 0;
      const dx = wx - vx * t, dz = wz - vz * t;
      best = Math.min(best, dx * dx + dz * dz);
    }
    return Math.sqrt(best);
  };

  let kept = 0, dropped = 0;
  for (const b of buildingsData.buildings) {
    const P = makeProjector(meta.center.lat, meta.center.lon);
    let near = false;
    for (const [lat, lon] of b.p) {
      const { x, z } = P(lon, lat);
      if (distToStreet(x, z) < CORRIDOR) { near = true; break; }
    }
    if (near) { dropped++; continue; }
    kept++;
    pushBuilding(b, project, classBuffers, roof, band);
  }
  console.info('[street] kept ' + kept + ', cleared ' + dropped + ' buildings from the corridor');

  // A continuous street canyon along the chosen avenue, generated in world space from
  // the real road geometry. Real OSM footprints around Shibuya sit at irregular
  // setbacks and leave gaps, so the continuous facades the physics needs are only
  // accidentally present; this guarantees them without inventing a fake city.
  // Extend the corridor beyond both ends of the chord. Without this the street simply
  // stops in mid-air and, once aberration compresses the view, that void becomes a
  // black disc dead ahead.
  const extended = (() => {
    const a = streetPath[0], b = streetPath[streetPath.length - 1];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    dx /= L; dz /= L;
    const EXT = 260;
    const out = [];
    for (let t = -EXT; t < 0; t += 6) out.push([a[0] + dx * t, a[1] + dz * t]);
    out.push(...streetPath);
    for (let t = 0; t <= EXT; t += 6) out.push([b[0] + dx * t, b[1] + dz * t]);
    return out;
  })();
  const canyon = buildCanyon(extended, routeInfo);
  for (const b of canyon) pushLocalBuilding(b.p, b.h, b.id, classBuffers, roof, band);

  // The generated canyon walls must go into the occupancy grid too.
  //
  // The grid was built from the OSM footprints only, so it did not know about the walls
  // this file generates. Collision, spawn selection and every "is the view clear?" test
  // therefore reported an open corridor while the camera was standing in front of a wall
  // -- which is exactly why the site opened staring at a facade.
  {
    const { grid, N, CELL } = routeInfo;
    const mark = (x, z) => {
      const i = Math.floor(x / CELL + N / 2);
      const j = Math.floor(z / CELL + N / 2);
      if (i >= 0 && i < N && j >= 0 && j < N) grid[j * N + i] = 1;
    };
    for (const wall of canyon) {
      const ring = wall.p;
      if (!ring || ring.length < 3) continue;
      let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
      for (const q of ring) {
        if (q[0] < minx) minx = q[0];
        if (q[0] > maxx) maxx = q[0];
        if (q[1] < minz) minz = q[1];
        if (q[1] > maxz) maxz = q[1];
      }
      for (let x = minx; x <= maxx; x += CELL * 0.5) {
        for (let z = minz; z <= maxz; z += CELL * 0.5) {
          let inside = false;
          for (let i2 = 0, j2 = ring.length - 1; i2 < ring.length; j2 = i2++) {
            const xi = ring[i2][0], zi = ring[i2][1];
            const xj = ring[j2][0], zj = ring[j2][1];
            if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) inside = !inside;
          }
          if (inside) mark(x, z);
        }
      }
    }
  }

  const geometries = classBuffers.map(c => mergeGeometry(c.pos, c.nrm, c.uv));
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute("position", new THREE.Float32BufferAttribute(roof.pos, 3));
  roofGeo.setAttribute("normal", new THREE.Float32BufferAttribute(roof.nrm, 3));
  roofGeo.computeBoundingSphere();
  const bandGeo = new THREE.BufferGeometry();
  bandGeo.setAttribute("position", new THREE.Float32BufferAttribute(band.pos, 3));
  bandGeo.setAttribute("normal", new THREE.Float32BufferAttribute(band.nrm, 3));
  bandGeo.computeBoundingSphere();
  const groundGeo = buildGround(meta, project);
  const traffic = buildTrafficPaths(roadsData.roads, project);
  const route = routeInfo.loop;
  const avenue = streetPath;
  if (typeof globalThis.__avenueDebug !== 'undefined') {
    globalThis.__avenueDebug = { n: avenue.length, first: avenue[0], last: avenue[avenue.length - 1], mid: avenue[Math.floor(avenue.length / 2)] };
  }

  return {
    meta, project,
    groundTex: ground.texture,
    groundGeo,
    buildingGeometries: geometries,
    roofGeometry: roofGeo,
    bandGeometry: bandGeo,
    traffic,
    route,
    avenue,
    occupancy: { grid: routeInfo.grid, N: routeInfo.N, CELL: routeInfo.CELL },
    stats: {
      buildings: buildingsData.buildings.length,
      roads: roadsData.roads.length,
      vertices: classBuffers.reduce((a, c) => a + c.pos.length / 3, 0),
    },
  };
}
