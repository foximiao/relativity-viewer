// facades.js 鈥?tileable building facades.
//
// OSM gives footprints and heights but no appearance. Each building gets a facade
// class derived deterministically from its OSM id, so the same building always looks
// the same. Each class is ONE seamless, tileable texture; UVs then repeat it in
// metres (one bay, one floor), which keeps every building to the same 3 draw calls.

import * as THREE from 'three';

function hash(n) {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export const FACADE_CLASSES = ['glass', 'residential', 'commercial'];

/** One tileable cell: 4 bays x 4 floors, seamless at the edges. */
const CELL = 512;
const BAYS = 4;
const FLOORS = 5;

function drawTile(canvas, kind) {
  const ctx = canvas.getContext('2d');
  const S = CELL;
  const bayW = S / BAYS;
  const floorH = S / FLOORS;

  let wall, winW, winH, litP, warm;
  if (kind === 0) {           // glass office tower
    wall = '#d6d9dc'; winW = bayW * 0.40; winH = floorH * 0.34; litP = 0.16; warm = 0.55;
  } else if (kind === 1) {    // residential / low-rise
    wall = '#ddd3c4'; winW = bayW * 0.28; winH = floorH * 0.34; litP = 0.20; warm = 0.75;
  } else {                    // commercial / retail, busier and brighter
    wall = '#d2ccd6'; winW = bayW * 0.44; winH = floorH * 0.28; litP = 0.22; warm = 0.35;
  }

  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, S, S);

  // concrete / panel grain
  ctx.globalAlpha = 0.05;
  for (let i = 0; i < 220; i++) {
    const r = hash(i * 7 + kind * 331);
    ctx.fillStyle = r > 0.5 ? '#ffffff' : '#000000';
    ctx.fillRect(hash(i * 13 + 1) * S, hash(i * 17 + 2) * S, 2, 2);
  }
  ctx.globalAlpha = 1;

  // floor slabs
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  for (let f = 0; f < FLOORS; f++) ctx.fillRect(0, f * floorH, S, Math.max(2, floorH * 0.14));

  for (let f = 0; f < FLOORS; f++) {
    for (let b = 0; b < BAYS; b++) {
      const id = f * BAYS + b + kind * 97;
      const lit = hash(id * 3 + 11) < litP;
      const x = b * bayW + (bayW - winW) / 2;
      const y = f * floorH + floorH * 0.16;
      if (lit) {
        // Warm interior, but close to neutral: an ember-orange window reads as a
        // light leak in daylight and, multiplied over a facade, turned the whole city
        // yellow.
        const w = hash(id * 5 + 23) * (1 - warm) + warm * 0.3;
        const rr = Math.round(234 + w * 10);
        const gg = Math.round(230 + (1 - w) * 8);
        const bb = Math.round(218 + (1 - w) * 12);
        ctx.fillStyle = 'rgb(' + rr + ',' + gg + ',' + bb + ')';
      } else {
        // Neutral glass. The previous (d, d+10, d+22) had a strong blue lift which is
        // what gave the city its lavender cast from the air.
        const d = 150 + Math.round(hash(id * 7 + 31) * 40);
        ctx.fillStyle = 'rgb(' + d + ',' + (d + 4) + ',' + (d + 9) + ')';
      }
      ctx.fillRect(x, y, winW, winH);

      // glass reflection band
      if (kind === 0) {
        ctx.fillStyle = lit ? 'rgba(205,224,240,0.14)' : 'rgba(176,198,218,0.09)';
        ctx.fillRect(x, y, winW, winH * 0.30);
      }
      // mullion
      if (kind !== 1) {
        ctx.fillStyle = 'rgba(0,0,0,0.16)';
        ctx.fillRect(x + winW * 0.5 - 1, y, 2, winH);
      }
    }
  }

  // vertical seams on the wall between bays (kept inside the tile so it repeats)
  ctx.fillStyle = 'rgba(0,0,0,0.05)';
  for (let b = 0; b < BAYS; b++) ctx.fillRect(b * bayW, 0, 1, S);
}

export function buildFacadeTextures() {
  return FACADE_CLASSES.map((name, kind) => {
    const canvas = document.createElement('canvas');
    canvas.width = CELL;
    canvas.height = CELL;
    drawTile(canvas, kind);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return { name, texture: tex };
  });
}

/** Deterministic facade class index for a building. */
export function facadeClassFor(id, height) {
  const h = hash(id);
  if (height > 70) return 0;                    // towers read as glass
  if (height > 24) return h < 0.62 ? 0 : 2;     // mid-rise: glass or retail
  return h < 0.55 ? 1 : 2;                      // low-rise: homes or shops
}

/** Metres per texture tile. One tile = BAYS bays wide, FLOORS floors tall. */
export const BAY_M = 3.2;
export const FLOOR_M = 3.5;
export const TILE_W_M = BAYS * BAY_M;
export const TILE_H_M = FLOORS * FLOOR_M;
