// Fetch real Shibuya data: GSI orthophoto tiles + OSM building footprints.
// Output: data/tiles/*.jpg, data/osm_buildings.json, data/meta.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TILES = path.join(ROOT, 'data', 'tiles');

const CENTER = { lat: 35.65950, lon: 139.70055 };
const Z = 18;
const HALF = 3; // 7x7 tiles -> ~870m
const BBOX = {
  south: 35.6560, west: 139.6960,
  north: 35.6630, east: 139.7050,
};

const UA = 'relativity-viewer/0.1 (static site, one-off data build)';

async function fetchRetry(url, opts = {}, tries = 5) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res;
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastErr;
}

function lonLatToTile(lat, lon, z) {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return { x, y, n };
}

function tileToLon(x, n) { return (x / n) * 360 - 180; }
function tileToLat(y, n) {
  const n2 = Math.PI - (2 * Math.PI * y) / n;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n2) - Math.exp(-n2)));
}

async function main() {
  fs.mkdirSync(TILES, { recursive: true });
  const c = lonLatToTile(CENTER.lat, CENTER.lon, Z);
  const x0 = c.x - HALF, x1 = c.x + HALF, y0 = c.y - HALF, y1 = c.y + HALF;

  // ---- 1. orthophoto tiles ----
  const meta = [];
  let ok = 0, fail = 0;
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const url = `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${Z}/${x}/${y}.jpg`;
      const file = path.join(TILES, `${Z}_${x}_${y}.jpg`);
      if (fs.existsSync(file) && fs.statSync(file).size > 1000) { meta.push({ x, y, ok: true }); ok++; continue; }
      try {
        const res = await fetchRetry(url);
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(file, buf);
        meta.push({ x, y, ok: true, bytes: buf.length });
        ok++;
      } catch (e) {
        meta.push({ x, y, ok: false, err: String(e.message) });
        fail++;
      }
      await new Promise(r => setTimeout(r, 120));
    }
  }
  console.log(`tiles ok=${ok} fail=${fail}`);

  // ---- 2. OSM buildings ----
  const q = `[out:json][timeout:180];
(
  way["building"](${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east});
);
out geom;`;
  let elements = [];
  for (let attempt = 0; attempt < 4 && elements.length === 0; attempt++) {
    try {
      const res = await fetchRetry('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      }, 3);
      const json = await res.json();
      elements = json.elements || [];
      console.log('overpass elements:', elements.length);
    } catch (e) {
      console.log('overpass attempt failed:', String(e.message));
      await new Promise(r => setTimeout(r, 3000));
    }
  }

  const buildings = [];
  for (const el of elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const tags = el.tags || {};
    let h = null;
    if (tags.height) h = parseFloat(String(tags.height).replace(/[^0-9.]/g, ''));
    if ((!h || !isFinite(h)) && tags['building:levels']) {
      const lv = parseFloat(String(tags['building:levels']).replace(/[^0-9.]/g, ''));
      if (isFinite(lv)) h = lv * 3.2;
    }
    if (!h || !isFinite(h) || h <= 1) h = 8 + ((el.id * 37) % 22);
    if (h > 260) h = 260;
    const ring = el.geometry.map(g => [Math.round(g.lat * 1e6) / 1e6, Math.round(g.lon * 1e6) / 1e6]);
    buildings.push({ id: el.id, h: Math.round(h * 10) / 10, p: ring, t: tags.building || 'yes' });
  }
  console.log('buildings kept:', buildings.length);

  const out = {
    center: CENTER,
    z: Z,
    bbox: BBOX,
    tileRange: { x0, x1, y0, y1 },
    tiles: meta,
    counts: { ok, fail, buildings: buildings.length },
    osmTimestamp: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(ROOT, 'data', 'meta.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(ROOT, 'data', 'osm_buildings.json'), JSON.stringify({
    center: CENTER, z: Z, tileRange: { x0, x1, y0, y1 }, buildings,
  }));
  console.log('done');
}

main().catch(e => { console.error(e); process.exit(1); });
