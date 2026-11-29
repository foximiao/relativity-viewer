// tests/geo.test.mjs — Web-Mercator <-> local metric projection.
// Run: node --test tests/   (Node >= 18, built-in test runner, zero dependencies)

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  R_EARTH,
  DEG,
  lonLatToMerc,
  mercToLonLat,
  mercScale,
  mercMetres,
  makeProjector,
  tileRectToLocal,
} from '../src/geo.js';

/** Absolute-tolerance closeness assertion with a readable message. */
function closeTo(actual, expected, tol, what = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${what || 'value'}: expected ${expected} (±${tol}), got ${actual} (diff ${Math.abs(actual - expected)})`
  );
}

// Reference point: the dataset centre used by data/meta.json (Shibuya, Tokyo).
const SHIBUYA = { lat: 35.6595, lon: 139.70055 };
// A rounder nearby point for the pure-projection arithmetic tests.
const ORIGIN = { lat: 35.66, lon: 139.70 };

const INVERSE_SAMPLES = [
  [0, 0],
  [SHIBUYA.lon, SHIBUYA.lat],
  [139.696, 35.656],       // dataset south-west corner
  [139.705, 35.663],       // dataset north-east corner
  [-179.9, 80.5],
  [180, -85],
  [-73.9857, 40.7484],
];

// ---------------------------------------------------------------------------
// raw Mercator transforms
// ---------------------------------------------------------------------------

test('lonLatToMerc(0, 0) === [0.5, 0.5]', () => {
  assert.deepEqual(lonLatToMerc(0, 0), [0.5, 0.5]);
});

test('lonLatToMerc puts the antimeridian at x = 0 and x = 1', () => {
  closeTo(lonLatToMerc(-180, 0)[0], 0, 1e-15, 'x at -180');
  closeTo(lonLatToMerc(180, 0)[0], 1, 1e-15, 'x at +180');
});

test('lonLatToMerc inverts the Web-Mercator latitude formula', () => {
  for (const lat of [-80, -35.66, 0, 35.66, 60, 80]) {
    const s = Math.sin(lat * DEG);
    const y = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    closeTo(lonLatToMerc(0, lat)[1], y, 1e-15, `y at ${lat} deg`);
  }
});

test('mercToLonLat is the exact inverse of lonLatToMerc within 1e-9', () => {
  for (const [lon, lat] of INVERSE_SAMPLES) {
    const [x, y] = lonLatToMerc(lon, lat);
    const [lon2, lat2] = mercToLonLat(x, y);
    closeTo(lon2, lon, 1e-9, `inverse longitude of (${lon}, ${lat})`);
    closeTo(lat2, lat, 1e-9, `inverse latitude of (${lon}, ${lat})`);
  }
});

test('lonLatToMerc is the inverse of mercToLonLat too (both directions)', () => {
  for (const [x, y] of [[0.5, 0.5], [0, 0], [1, 1], [0.25, 0.4], [0.8883, 0.3957]]) {
    const [lon, lat] = mercToLonLat(x, y);
    const [x2, y2] = lonLatToMerc(lon, lat);
    closeTo(x2, x, 1e-12, `round-trip x for (${x}, ${y})`);
    closeTo(y2, y, 1e-12, `round-trip y for (${x}, ${y})`);
  }
});

test('the Mercator plane is square-normalised: y = 0.5 is the equator, y = 0 is ~85.05 deg N', () => {
  closeTo(mercToLonLat(0.5, 0.5)[1], 0, 1e-12, 'equator at y = 0.5');
  closeTo(mercToLonLat(0.5, 0)[1], 85.0511287798066, 1e-9, 'top of the Mercator square');
  closeTo(mercToLonLat(0.5, 1)[1], -85.0511287798066, 1e-9, 'bottom of the Mercator square');
});

test('mercScale is cos(lat) and mercMetres is the equatorial circumference times it', () => {
  closeTo(mercScale(0), 1, 1e-15, 'scale at the equator');
  closeTo(mercScale(60), 0.5, 1e-15, 'scale at 60 deg');
  closeTo(mercMetres(0), 2 * Math.PI * R_EARTH, 1e-6, 'full Mercator width in metres');
  closeTo(mercMetres(60), Math.PI * R_EARTH, 1e-6, 'half width at 60 deg');
  closeTo(mercMetres(SHIBUYA.lat) / mercMetres(0), mercScale(SHIBUYA.lat), 1e-15, 'ratio is the scale');
});

test('R_EARTH is the WGS84 equatorial radius', () => {
  assert.equal(R_EARTH, 6378137);
});

// ---------------------------------------------------------------------------
// projector
// ---------------------------------------------------------------------------

test('makeProjector returns its own centre at (0, 0)', () => {
  for (const c of [SHIBUYA, ORIGIN, { lat: 0, lon: 0 }, { lat: -33.86, lon: 151.21 }]) {
    const project = makeProjector(c.lat, c.lon);
    const { x, z } = project(c.lon, c.lat);
    // Exactly zero: the centre is subtracted from itself before scaling.
    assert.equal(x, 0, `x offset at the centre of (${c.lat}, ${c.lon})`);
    assert.equal(z, 0, `z offset at the centre of (${c.lat}, ${c.lon})`);
  }
});

test('makeProjector exposes centreMerc and the metres-per-Mercator-unit scale', () => {
  const project = makeProjector(ORIGIN.lat, ORIGIN.lon);
  assert.deepEqual(project.centerMerc, lonLatToMerc(ORIGIN.lon, ORIGIN.lat));
  closeTo(project.k, 2 * Math.PI * R_EARTH * Math.cos(ORIGIN.lat * DEG), 1e-6, 'k');
});

test('the projected frame is metric: 0.001 deg of latitude is about 111 m (±1 m)', () => {
  const project = makeProjector(ORIGIN.lat, ORIGIN.lon);
  const a = project(ORIGIN.lon, ORIGIN.lat);
  const b = project(ORIGIN.lon, ORIGIN.lat + 0.001);
  const metres = Math.hypot(b.x - a.x, b.z - a.z);
  closeTo(metres, 111, 1, '0.001 deg of latitude in metres');
  assert.ok(metres > 110 && metres < 112.5, `latitude step must be ~111.3 m, got ${metres}`);
});

test('the projected frame is metric: 0.001 deg of longitude at 35.66 N is about 90.5 m (±2 m)', () => {
  const project = makeProjector(ORIGIN.lat, ORIGIN.lon);
  const a = project(139.7, 35.66);
  const b = project(139.701, 35.66);
  const metres = Math.hypot(b.x - a.x, b.z - a.z);
  closeTo(metres, 90.5, 2, 'east-west distance for 0.001 deg of longitude');
});

test('a small grid step matches the textbook local metric at this latitude', () => {
  // Web Mercator is a SPHERE of radius 6378137 m, so one degree of latitude is
  // exactly (pi/180) * R = 111319.49 m, and one degree of longitude is that times
  // cos(lat). The projection is only locally conformal: the cos(lat) correction is
  // a single constant, so the step must be small (here 0.01 deg ~ 1.1 km) for the
  // ellipsoid-vs-sphere difference to stay below a metre.
  const project = makeProjector(ORIGIN.lat, ORIGIN.lon);
  const o = project(ORIGIN.lon, ORIGIN.lat);
  const STEP = 0.01;
  const north = project(ORIGIN.lon, ORIGIN.lat + STEP);
  const east = project(ORIGIN.lon + STEP, ORIGIN.lat);
  const PER_DEG = (Math.PI / 180) * 6378137;
  closeTo(Math.abs(north.z - o.z), PER_DEG * STEP, 1, '0.01 deg of latitude');
  closeTo(Math.abs(east.x - o.x), PER_DEG * STEP * Math.cos(ORIGIN.lat * DEG), 1, '0.01 deg of longitude');
});

test('the projector axes are east = +X and south = +Z', () => {
  const project = makeProjector(ORIGIN.lat, ORIGIN.lon);
  const o = project(ORIGIN.lon, ORIGIN.lat);
  const east = project(ORIGIN.lon + 0.001, ORIGIN.lat);
  const south = project(ORIGIN.lon, ORIGIN.lat - 0.001);
  assert.ok(east.x > 0, 'more east must mean larger x');
  closeTo(east.z, 0, 1e-9, 'a pure eastward step must not change z');
  assert.ok(south.z > 0, 'further south must mean larger z (Mercator y grows southward)');
  closeTo(south.x, 0, 1e-9, 'a pure southward step must not change x');
});

test('the projector is equirectangular-corrected: a degree of longitude and a degree of latitude differ by exactly cos(lat)', () => {
  // The projector scales Mercator units by cos(centre lat), which turns the map
  // into a local equirectangular frame whose east axis is already stretched to
  // true metres. Therefore a 1e-4 deg step east and north must satisfy
  //   dx_east / dx_north = cos(ORIGIN.lat)   -- NOT 1.
  const project = makeProjector(ORIGIN.lat, ORIGIN.lon);
  const o = project(ORIGIN.lon, ORIGIN.lat);
  const dLon = Math.hypot(project(ORIGIN.lon + 1e-4, ORIGIN.lat).x - o.x,
                          project(ORIGIN.lon + 1e-4, ORIGIN.lat).z - o.z);
  const dLat = Math.hypot(project(ORIGIN.lon, ORIGIN.lat + 1e-4).x - o.x,
                          project(ORIGIN.lon, ORIGIN.lat + 1e-4).z - o.z);
  closeTo(dLon / dLat, Math.cos(ORIGIN.lat * Math.PI / 180), 2e-4,
          'east/north scale ratio must equal cos(latitude)');
});

test('projecting back through mercToLonLat recovers the original coordinates', () => {
  const project = makeProjector(SHIBUYA.lat, SHIBUYA.lon);
  for (const [lon, lat] of INVERSE_SAMPLES) {
    const { x, z } = project(lon, lat);
    const mx = project.centerMerc[0] + x / project.k;
    const my = project.centerMerc[1] + z / project.k;
    const [lon2, lat2] = mercToLonLat(mx, my);
    closeTo(lon2, lon, 1e-9, 'longitude round-trip through metres');
    closeTo(lat2, lat, 1e-9, 'latitude round-trip through metres');
  }
});

// ---------------------------------------------------------------------------
// tile rects
// ---------------------------------------------------------------------------

test('tileRectToLocal returns a positive-size rect whose origin is a tile corner', () => {
  const project = makeProjector(SHIBUYA.lat, SHIBUYA.lon);
  const z = 18;
  const n = 2 ** z;
  const r = tileRectToLocal(project, 232797, 103246, 232798, 103247, z);
  assert.ok(r.w > 0 && r.d > 0, 'width and depth must be positive');
  // One tile must be the Mercator metre scale divided by 2^z.
  closeTo(r.w, project.k / n, 1e-6, 'one tile wide');
  closeTo(r.d, project.k / n, 1e-6, 'one tile tall');
  // The rect's top-left corner is the (x0, y0) tile corner.
  const cornerX = (232797 / n - project.centerMerc[0]) * project.k;
  const cornerZ = (103246 / n - project.centerMerc[1]) * project.k;
  closeTo(r.x, cornerX, 1e-6, 'rect x');
  closeTo(r.z, cornerZ, 1e-6, 'rect z');
});

test('the assembled tile mosaic covers the projection origin', () => {
  // data/meta.json: z = 18, tiles x 232795..232801, y 103243..103249.
  const project = makeProjector(SHIBUYA.lat, SHIBUYA.lon);
  const r = tileRectToLocal(project, 232795, 103243, 232802, 103250, 18);
  assert.ok(r.x <= 0 && r.x + r.w >= 0, 'mosaic must span x = 0');
  assert.ok(r.z <= 0 && r.z + r.d >= 0, 'mosaic must span z = 0');
  const tile = project.k / 2 ** 18;
  closeTo(r.w / tile, 7, 1e-9, 'mosaic is 7 tiles wide');
  closeTo(r.d / tile, 7, 1e-9, 'mosaic is 7 tiles tall');
  // ~870 m across, which is what the scene builds.
  assert.ok(r.w > 850 && r.w < 890, `mosaic should span ~870 m, got ${r.w.toFixed(1)} m`);
});

test('adjacent tiles share an edge exactly (no seams)', () => {
  const project = makeProjector(SHIBUYA.lat, SHIBUYA.lon);
  const a = tileRectToLocal(project, 232797, 103246, 232798, 103247, 18);
  const b = tileRectToLocal(project, 232798, 103246, 232799, 103247, 18);
  closeTo(a.x + a.w, b.x, 1e-9, 'horizontal seam');
  const c = tileRectToLocal(project, 232797, 103247, 232798, 103248, 18);
  closeTo(a.z + a.d, c.z, 1e-9, 'vertical seam');
});
