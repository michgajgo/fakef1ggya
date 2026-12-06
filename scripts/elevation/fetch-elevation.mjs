#!/usr/bin/env node
// Real elevation for every circuit, from public terrain models (no keys):
//   1. take the circuit's geographic outline (bacinger/f1-circuits, MIT; Korea from OpenStreetMap, ODbL)
//   2. fit it to the game's centre line (scale + rotation + offset, iterative closest point)
//   3. sample a terrain model every ~20 m of the lap through the OpenTopoData public API
//      (EU-DEM 25 m in Europe, USGS NED 10 m in the USA, SRTM 30 m elsewhere)
//   4. reject spikes (bridges, buildings, trees in a surface model), smooth over ~90 m, limit the
//      grade, and write `ground` (terrain under the road, metres, start line = 0) into the track file.
// The road height the game uses is `ground` plus any hand-built structure already in `elev`
// (the Suzuka crossover bridge); the result is written back as `elev`, with `elevSource`.
//
// Usage: node scripts/elevation/fetch-elevation.mjs [trackId ...]
// Cache: /tmp/opencode/elev-cache (re-runs do not hit the API again).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tracksDir = resolve(root, "src/game/tracks");
const cacheDir = process.env.ELEV_CACHE ?? "/tmp/opencode/elev-cache";
mkdirSync(cacheDir, { recursive: true });

// game track id -> [outline id, terrain dataset]
const MAP = {
  albert: ["au-1953", "srtm30m"], bahrain: ["bh-2002", "srtm30m"], shanghai: ["cn-2004", "srtm30m"],
  barcelona: ["es-1991", "eudem25m"], monaco: ["mc-1929", "srtm30m"], canada: ["ca-1978", "srtm30m"],
  austria: ["at-1969", "eudem25m"], silverstone: ["gb-1948", "eudem25m"], hungary: ["hu-1986", "eudem25m"],
  spa: ["be-1925", "eudem25m"], monza: ["it-1922", "eudem25m"], singapore: ["sg-2008", "srtm30m"],
  suzuka: ["jp-1962", "srtm30m"], cota: ["us-2012", "ned10m"], mexico: ["mx-1962", "srtm30m"],
  interlagos: ["br-1940", "srtm30m"], yas: ["ae-2009", "srtm30m"], sepang: ["my-1999", "srtm30m"],
  zandvoort: ["nl-1948", "eudem25m"], jeddah: ["sa-2021", "srtm30m"], miami: ["us-2022", "ned10m"],
  lusail: ["qa-2004", "srtm30m"], madrid: ["es-2026", "eudem25m"], baku: ["az-2016", "srtm30m"],
  vegas: ["us-2023", "ned10m"], korea: ["osm-korea", "aster30m"],
};
// Street circuits run on built-up land: a surface model sees roofs, so spikes are cut harder there.
const STREET = new Set(["monaco", "singapore", "baku", "vegas", "jeddah", "miami", "albert", "canada", "madrid", "mexico"]);
// Dense high-rise or a stadium right on the lap: a surface model is mostly roofs there, so the
// ground is taken as a low quantile over ~200 m before smoothing (buildings only ever add height).
const URBAN = new Set(["singapore", "mexico", "baku", "monaco"]);
// Marina Bay sits among towers on reclaimed land: a wider window (~400 m each way) is needed there.
const URBAN_WINDOW = { singapore: 16, mexico: 6 };
// Dense high-rise districts on a surface model (SRTM measures rooftops): Marina Bay is reclaimed,
// close-to-flat land, but the profile showed a 14 m plateau over the city blocks. Kept as a gentle
// trend rather than dropped, and labelled in elevSource.
const URBAN_DAMP = { singapore: 0.3 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cached(name, fetcher) {
  const file = resolve(cacheDir, name);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const value = await fetcher();
  writeFileSync(file, JSON.stringify(value));
  return value;
}

async function outlines() {
  return cached("f1-circuits.geojson", async () => {
    const r = await fetch("https://raw.githubusercontent.com/bacinger/f1-circuits/master/f1-circuits.geojson");
    if (!r.ok) throw new Error(`outline download ${r.status}`);
    return r.json();
  });
}

async function koreaOutline() {
  return cached("korea-osm.json", async () => {
    const q = `[out:json][timeout:60];way["highway"="raceway"](34.715,126.395,34.745,126.435);out geom;`;
    let j = null;
    for (const host of ["https://overpass-api.de", "https://overpass.private.coffee", "https://overpass.kumi.systems"]) {
      try {
        const r = await fetch(`${host}/api/interpreter?data=${encodeURIComponent(q)}`, { headers: { "User-Agent": "fakef1-elevation/1.0" } });
        if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) { j = await r.json(); break; }
      } catch { /* next mirror */ }
    }
    if (!j) throw new Error("overpass unavailable");
    // every raceway way as a separate polyline; the fit picks the points that match the lap
    return j.elements.filter((e) => e.geometry).map((e) => e.geometry.map((g) => [g.lon, g.lat]));
  });
}

// local metres around the outline's centre (equirectangular is exact enough over 3 km)
function project(coords) {
  const lat0 = coords.reduce((a, c) => a + c[1], 0) / coords.length;
  const lon0 = coords.reduce((a, c) => a + c[0], 0) / coords.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  return { lat0, lon0, kx, ky, pts: coords.map(([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky]) };
}

// dense polyline (every ~2 m) so the nearest point is never a coarse vertex
function densify(pts, closed, step = 2) {
  const out = [];
  const m = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < m; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(l / step));
    for (let j = 0; j < k; j++) out.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
  }
  return out;
}

function grid(pts, cell) {
  const map = new Map();
  pts.forEach((p, i) => {
    const key = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
    (map.get(key) ?? map.set(key, []).get(key)).push(i);
  });
  return (x, y, r = 1) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    let best = -1, bd = Infinity;
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      for (const i of map.get(`${cx + dx},${cy + dy}`) ?? []) {
        const d = (pts[i][0] - x) ** 2 + (pts[i][1] - y) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
    }
    return { i: best, d: Math.sqrt(bd) };
  };
}

// Fit the game line G (metres, x east / y north) onto the geographic line by similarity ICP.
function fit(game, geo) {
  const near = grid(geo, 40);
  const cg = mean(game), co = mean(geo);

  let s = 1, th = 0, tx = co[0] - cg[0] * s, ty = co[1] - cg[1] * s;
  const apply = (p) => [s * (Math.cos(th) * p[0] - Math.sin(th) * p[1]) + tx, s * (Math.sin(th) * p[0] + Math.cos(th) * p[1]) + ty];
  let err = Infinity;
  for (let it = 0; it < 40; it++) {
    const A = [], B = [];
    for (let i = 0; i < game.length; i += 3) {
      const q = apply(game[i]);
      const n = near(q[0], q[1], 4);
      if (n.i < 0) continue;
      A.push(game[i]); B.push(geo[n.i]);
    }
    // closed-form 2D similarity (Umeyama)
    const ma = mean(A), mb = mean(B);
    let sxx = 0, sxy = 0, va = 0;
    for (let i = 0; i < A.length; i++) {
      const ax = A[i][0] - ma[0], ay = A[i][1] - ma[1], bx = B[i][0] - mb[0], by = B[i][1] - mb[1];
      sxx += ax * bx + ay * by; sxy += ax * by - ay * bx; va += ax * ax + ay * ay;
    }
    th = Math.atan2(sxy, sxx);
    s = Math.hypot(sxx, sxy) / va;
    tx = mb[0] - s * (Math.cos(th) * ma[0] - Math.sin(th) * ma[1]);
    ty = mb[1] - s * (Math.sin(th) * ma[0] + Math.cos(th) * ma[1]);
    let e = 0;
    for (let i = 0; i < A.length; i++) { const q = apply(A[i]); e += Math.hypot(q[0] - B[i][0], q[1] - B[i][1]); }
    e /= A.length;
    if (Math.abs(err - e) < 1e-4) { err = e; break; }
    err = e;
  }
  return { apply, err, s, th };
}
function mean(p) { let x = 0, y = 0; for (const c of p) { x += c[0]; y += c[1]; } return [x / p.length, y / p.length]; }

async function elevations(id, dataset, latlon) {
  return cached(`${id}-${dataset}-${latlon.length}.json`, async () => {
    const out = [];
    for (let i = 0; i < latlon.length; i += 100) {
      const chunk = latlon.slice(i, i + 100);
      const url = `https://api.opentopodata.org/v1/${dataset}?locations=${chunk.map(([la, lo]) => `${la.toFixed(6)},${lo.toFixed(6)}`).join("|")}`;
      for (let attempt = 0; ; attempt++) {
        const r = await fetch(url);
        if (r.ok) {
          const j = await r.json();
          out.push(...j.results.map((x) => x.elevation));
          break;
        }
        if (attempt > 5) throw new Error(`${id}: elevation ${r.status}`);
        await sleep(2000 * (attempt + 1));
      }
      await sleep(1100); // public API: one request per second
    }
    return out;
  });
}

// circular helpers on a closed lap
function circMedian(a, half) {
  const n = a.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    const w = [];
    for (let k = -half; k <= half; k++) w.push(a[(i + k + n) % n]);
    w.sort((x, y) => x - y);
    out[i] = w[half];
  }
  return out;
}
function circQuantile(a, half, q) {
  const n = a.length;
  return a.map((_, i) => {
    const w = [];
    for (let k = -half; k <= half; k++) w.push(a[(i + k + n) % n]);
    w.sort((x, y) => x - y);
    return w[Math.round(q * (w.length - 1))];
  });
}
function circGauss(a, sigma) {
  const n = a.length, r = Math.ceil(sigma * 3), ker = [];
  for (let k = -r; k <= r; k++) ker.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
  const sum = ker.reduce((x, y) => x + y, 0);
  return a.map((_, i) => ker.reduce((acc, w, j) => acc + w * a[(i + j - r + n) % n], 0) / sum);
}

async function run(id) {
  const [outlineId, dataset] = MAP[id];
  const file = resolve(tracksDir, `${id}.json`);
  const track = JSON.parse(readFileSync(file, "utf8"));
  // the game stores x east, pts[1] north (the engine flips it into -z)
  const game = track.pts.map((p) => [p[0], p[1]]);
  let lines;
  if (outlineId === "osm-korea") lines = await koreaOutline();
  else {
    const f = (await outlines()).features.find((x) => x.properties.id === outlineId);
    lines = [f.geometry.coordinates];
  }
  const all = lines.flat();
  const proj = project(all);
  const geo = lines.flatMap((l) => densify(l.map(([lon, lat]) => [(lon - proj.lon0) * proj.kx, (lat - proj.lat0) * proj.ky]), lines.length === 1));
  const f = fit(game, geo);
  // one terrain sample every ~20 m of lap
  const n = game.length, step = track.official / n;
  const every = Math.max(1, Math.round(20 / step));
  const idx = [];
  for (let i = 0; i < n; i += every) idx.push(i);
  const latlon = idx.map((i) => {
    const q = f.apply(game[i]);
    return [proj.lat0 + q[1] / proj.ky, proj.lon0 + q[0] / proj.kx];
  });
  const raw = await elevations(id, dataset, latlon);
  if (raw.some((v) => v == null)) throw new Error(`${id}: terrain model has no data here`);
  // spikes: a roof, a bridge or a tree line in the surface model is a short bump, never the road
  let h = circMedian(raw, STREET.has(id) ? 4 : 2);
  // clip anything still standing above its neighbourhood (built-up land only)
  if (STREET.has(id)) {
    const low = circMedian(h, 8);
    h = h.map((v, i) => Math.min(v, low[i] + 1.5));
  }
  if (URBAN.has(id)) h = circQuantile(h, URBAN_WINDOW[id] ?? 5, id === "singapore" ? 0.05 : 0.15);
  // ~90 m smoothing: the terrain model's 25-30 m cells and its vertical noise vanish, the hills stay
  h = circGauss(h, Math.max(1.5, 45 / (every * step)));
  // back to every game point (linear, closed)
  const m = idx.length;
  const ground = new Array(n);
  for (let k = 0; k < m; k++) {
    const a = idx[k], b = k + 1 < m ? idx[k + 1] : n;
    for (let i = a; i < b; i++) {
      const t = (i - a) / (b - a);
      ground[i] = h[k] + (h[(k + 1) % m] - h[k]) * t;
    }
  }
  // a final light pass on the full-rate profile keeps the slope continuous between samples
  let g = circGauss(ground, Math.max(2, 12 / step));
  // grade limit: no public F1 track is steeper than ~18 % (Eau Rouge); anything steeper is noise
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, lim = 0.18 * step;
      const d = g[j] - g[i];
      if (Math.abs(d) > lim) { const fix = (Math.abs(d) - lim) / 2 * Math.sign(d); g[i] += fix; g[j] -= fix; }
    }
  }
  const base = g[0];
  const damp = URBAN_DAMP[id] ?? 1;
  g = g.map((v) => Math.round((v - base) * damp * 100) / 100);
  // keep hand-built structures (Suzuka's crossover bridge) on top of the terrain
  const prevStructure = track.elevSource ? track.structure : track.elev;
  const structure = prevStructure && prevStructure.length === n ? prevStructure : null;
  track.ground = g;
  track.elev = structure ? g.map((v, i) => Math.round((v + structure[i]) * 100) / 100) : g;
  if (structure) track.structure = structure;
  track.elevSource = `${dataset} via OpenTopoData; outline ${outlineId}; fit error ${f.err.toFixed(1)} m; sampled every ${(every * step).toFixed(0)} m${damp < 1 ? `; scaled x${damp} (urban surface-model bias)` : ""}`;
  writeFileSync(file, JSON.stringify(track));
  const lo = Math.min(...g), hi = Math.max(...g);
  let maxGrade = 0;
  for (let i = 0; i < n; i++) maxGrade = Math.max(maxGrade, Math.abs(g[(i + 1) % n] - g[i]) / step);
  console.log(`${id.padEnd(12)} fit ${f.err.toFixed(1).padStart(5)} m  scale ${f.s.toFixed(3)}  rot ${(f.th * 180 / Math.PI).toFixed(1).padStart(5)}°  range ${(hi - lo).toFixed(1).padStart(5)} m  max grade ${(maxGrade * 100).toFixed(1)}%  (${dataset})`);
}

const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MAP);
for (const id of ids) {
  try { await run(id); } catch (e) { console.error(`${id}: ${e.message}`); process.exitCode = 1; }
}
