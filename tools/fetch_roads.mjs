// Fetch OSM road centrelines around Shibuya crossing for car traffic paths.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BBOX = { south: 35.6560, west: 139.6960, north: 35.6630, east: 139.7050 };
const UA = 'relativity-viewer/0.1 (static site, one-off data build)';

async function fetchRetry(url, opts = {}, tries = 5) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res;
    } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 900 * (i + 1))); }
  }
  throw lastErr;
}

const q = `[out:json][timeout:180];
way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|pedestrian|living_street|footway)$"](${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east});
out geom;`;

let elements = [];
for (let attempt = 0; attempt < 4 && elements.length === 0; attempt++) {
  try {
    const res = await fetchRetry('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(q),
    }, 3);
    elements = (await res.json()).elements || [];
  } catch (e) { console.log('retry:', e.message); await new Promise(r => setTimeout(r, 3000)); }
}

const roads = [];
for (const el of elements) {
  if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
  const tags = el.tags || {};
  const highway = tags.highway;
  if (highway === 'footway' || highway === 'pedestrian') continue;
  roads.push({
    highway,
    lanes: tags.lanes ? parseInt(tags.lanes, 10) || 2 : 2,
    oneway: tags.oneway === 'yes',
    p: el.geometry.map(g => [Math.round(g.lat * 1e6) / 1e6, Math.round(g.lon * 1e6) / 1e6]),
  });
}
console.log('roads:', roads.length, 'elements:', elements.length);
fs.writeFileSync(path.join(ROOT, 'data', 'osm_roads.json'), JSON.stringify({ roads }));
console.log('done');
