// geo.js — Web-Mercator <-> local metric projection.
//
// Local frame: metres, X = east, Y = up, Z = south. Origin = dataset centre.
// At a fixed latitude a Mercator unit is a metre times cos(lat); we unproject
// with the exact inverse Mercator formula so the model is dimensionally honest.

export const R_EARTH = 6378137;
export const DEG = Math.PI / 180;

export function lonLatToMerc(lon, lat) {
  const x = (lon + 180) / 360;
  const s = Math.sin(lat * DEG);
  const y = 0.5 - (Math.log((1 + s) / (1 - s)) / (4 * Math.PI));
  return [x, y];
}

export function mercToLonLat(x, y) {
  const lon = x * 360 - 180;
  const n = Math.PI - 2 * Math.PI * y;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return [lon, lat];
}

export function mercScale(lat) {
  return Math.cos(lat * DEG);
}

/** Metres per Web-Mercator unit at this latitude. */
export function mercMetres(lat) {
  return 2 * Math.PI * R_EARTH * mercScale(lat);
}

/**
 * Projector: lat/lon -> local metres {x, z}.
 * Mercator y grows southward, so +Z matches +y.
 */
export function makeProjector(centerLat, centerLon) {
  const [cx, cy] = lonLatToMerc(centerLon, centerLat);
  const k = mercMetres(centerLat);
  const project = (lon, lat) => {
    const [x, y] = lonLatToMerc(lon, lat);
    return { x: (x - cx) * k, z: (y - cy) * k };
  };
  project.centerMerc = [cx, cy];
  project.k = k;
  return project;
}

/** Mercator-normalised [0,1] tile bounds -> local metres rect. */
export function tileRectToLocal(project, x0, y0, x1, y1, z) {
  const n = 2 ** z;
  const k = project.k;
  const cx = project.centerMerc[0];
  const cy = project.centerMerc[1];
  const ax = (x0 / n - cx) * k;
  const az = (y0 / n - cy) * k;
  const bx = (x1 / n - cx) * k;
  const bz = (y1 / n - cy) * k;
  return { x: ax, z: az, w: bx - ax, d: bz - az };
}
