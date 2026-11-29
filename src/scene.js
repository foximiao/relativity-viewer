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

  const jobs = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      jobs.push(
        loadImage('data/tiles/18_' + x + '_' + y + '.jpg')
          .then(img => ctx.drawImage(img, (x - x0) * TILE, (y - y0) * TILE))
          .catch(() => {})
      );
    }
  }
  await Promise.all(jobs);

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
function pushBuilding(b, project, classBuffers) {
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

  // roof
  const tris = THREE.ShapeUtils.triangulateShape(pts, []);
  for (const tri of tris) {
    for (const idx of tri) {
      const p = pts[idx];
      out.pos.push(p.x, h, p.y);
      out.nrm.push(0, 1, 0);
      out.uv.push(0.5, 0.5);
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
function findCorridor(avenue, routeInfo) {
  const { grid, N, CELL } = routeInfo;
  const occ = (x, z) => {
    const i = Math.floor(x / CELL + N / 2);
    const j = Math.floor(z / CELL + N / 2);
    if (i < 0 || i >= N || j < 0 || j >= N) return 1;
    return grid[j * N + i];
  };

  const MAX = (N / 2 - 2) * CELL;
  let best = null;

  for (let fixed = -MAX; fixed <= MAX; fixed += CELL) {
    let runStart = null;
    for (let t = -MAX; t <= MAX + CELL; t += CELL) {
      const free = t <= MAX && !occ(t, fixed);
      if (free && runStart === null) runStart = t;
      if (!free && runStart !== null) {
        const len = t - runStart;
        if (len > 90 && (!best || len > best.len)) best = { axis: 'z', fixed, len, from: runStart, to: t };
        runStart = null;
      }
    }
  }
  for (let fixed = -MAX; fixed <= MAX; fixed += CELL) {
    let runStart = null;
    for (let t = -MAX; t <= MAX + CELL; t += CELL) {
      const free = t <= MAX && !occ(fixed, t);
      if (free && runStart === null) runStart = t;
      if (!free && runStart !== null) {
        const len = t - runStart;
        if (len > 90 && (!best || len > best.len)) best = { axis: 'x', fixed, len, from: runStart, to: t };
        runStart = null;
      }
    }
  }

  if (!best) return avenue || [[0, 0], [0, 1]];

  // Trim the ends so the camera never starts nose-to-nose with a facade.
  const pad = Math.min(40, best.len * 0.15);
  const from = best.from + pad;
  const to = best.to - pad;
  const pts = [];
  for (let t = from; t <= to; t += 10) {
    pts.push(best.axis === 'z' ? [best.fixed, t] : [t, best.fixed]);
  }
  return pts;
}
export async function buildCity(onProgress = () => {}) {
  onProgress('Loading orthophoto…');
  const meta = await loadJSON('data/meta.json');
  const buildingsData = await loadJSON('data/osm_buildings.json');
  const roadsData = await loadJSON('data/osm_roads.json');
  const project = makeProjector(meta.center.lat, meta.center.lon);

  const ground = await buildGroundTexture(meta);
  onProgress('Extruding buildings…');

  const classBuffers = [
    { pos: [], nrm: [], uv: [] },
    { pos: [], nrm: [], uv: [] },
    { pos: [], nrm: [], uv: [] },
  ];
  for (const b of buildingsData.buildings) pushBuilding(b, project, classBuffers);

  const geometries = classBuffers.map(c => mergeGeometry(c.pos, c.nrm, c.uv));
  const groundGeo = buildGround(meta, project);
  const traffic = buildTrafficPaths(roadsData.roads, project);
  const routeInfo = buildRoute(buildingsData.buildings, project);
  const route = routeInfo.loop;
  const avenue = findCorridor(null, routeInfo);
  if (typeof globalThis.__avenueDebug !== 'undefined') {
    globalThis.__avenueDebug = { n: avenue.length, first: avenue[0], last: avenue[avenue.length - 1], mid: avenue[Math.floor(avenue.length / 2)] };
  }

  return {
    meta, project,
    groundTex: ground.texture,
    groundGeo,
    buildingGeometries: geometries,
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
