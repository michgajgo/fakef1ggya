import type { Group } from "three";
import { loadSilverstoneModel } from "./silverstoneAsset";
import { findCircuit, TEAMS, type CircuitMeta } from "./circuits";

export const BOXES = TEAMS.length; // one garage per team

// The road is drawn wider than the real circuit's quoted width: the camera wheel needs room to
// work with, and a wider ribbon reads better from the chase camera.
export const ROAD_SCALE = 1.34;

export type RawTrack = {
  official: number;
  pts: number[][];
  elev?: number[];
  // terrain under the road (metres, start line = 0) from a public elevation model; `elev` is
  // this plus any hand-built structure (a bridge deck), see scripts/elevation
  ground?: number[];
  structure?: number[];
  elevSource?: string;
  barriers?: number[][];
  edges?: number[][];
  surfaceCm?: number[][];
  surfaceKinds?: number[][];
  modelGroup?: Group;
  // optional hand-placed pit lane and DRS zones, in lap metres (used by the Imola model)
  pit?: { side?: 1 | -1; wall?: number; fast?: number; box?: number; outer?: number; sIn?: number; sOut?: number; boxA?: number; boxB?: number };
  drs?: [number, number][];
};

// each circuit's centre line is its own file, fetched only when that race starts
const files = import.meta.glob<RawTrack>("./tracks/*.json", { import: "default" });
const trackLoads = new Map<string, Promise<RawTrack>>();
export function loadTrack(id: string) {
  if(id === "silverstone-2024" || id === "silverstone-movie") return fetch(`${import.meta.env.BASE_URL}models/silverstone-2024/physics.json`).then(async r=>{if(!r.ok)throw Error("Silverstone physics unavailable");const raw=await r.json() as RawTrack;raw.modelGroup=await loadSilverstoneModel();return raw;});
  const alias = findCircuit(id).trackId;
  const key = files[`./tracks/${id}.json`] ? id : alias && files[`./tracks/${alias}.json`] ? alias : "singapore";
  let pending = trackLoads.get(key);
  if (!pending) {
    pending = files[`./tracks/${key}.json`]().catch(error => { trackLoads.delete(key); throw error; });
    trackLoads.set(key, pending);
    if (trackLoads.size > 4) { const first = trackLoads.keys().next().value; if (first !== undefined) trackLoads.delete(first); }
  }
  return pending;
}

// Grip and power model shared by the AI speed profile and the player car.
export const PHYS = {
  top: 360 / 3.6, // m/s ≈ 360 km/h: the fastest straight-line speed in the game
  latBase: 31, // a little more corner grip than before: the camera steering needs to bite
  latAero: 0.0052,
  brakeBase: 14,
  brakeAero: 0.0038,
  power: 900, // W/kg-ish
  tractionMax: 11,
  drag: 0.0009,
};
export const latLimit = (v: number) => PHYS.latBase + PHYS.latAero * v * v;
export const brakeLimit = (v: number) => PHYS.brakeBase + PHYS.brakeAero * v * v;
// dragMul < 1 is the DRS flap: the same car pushes a little less air on a straight
export const GRAVITY = 9.81;
// Load on the tyres over a crest or through a dip: a compression (the bottom of Eau Rouge) presses
// the car into the road, a crest lightens it. vc is the road's vertical curvature (1/m).
export const verticalLoad = (v: number, vc: number) => Math.min(1.3, Math.max(0.7, 1 + 0.6 * (v * v * vc) / GRAVITY));
export const accelLimit = (v: number, dragMul = 1) => Math.min(PHYS.tractionMax, PHYS.power / Math.max(v, 1)) - PHYS.drag * v * v * dragMul - 0.12;

// Hard speed ceilings, in m/s. A modern F1 car tops out around 330–360 km/h on a long straight
// (lap averages are far lower: 160–260 km/h depending on the circuit), and the DRS flap is worth
// about 15 km/h at the end of a straight. The Apex car sits at the top of that window, the rest
// of the grid a little below it.
export const TOP_SPEED = 345 / 3.6;
export const TOP_SPEED_DRS = 360 / 3.6; // +15 km/h with the flap open
export const RIVAL_TOP = 335 / 3.6;
export const RIVAL_TOP_DRS = 350 / 3.6; // +15 km/h

export class Track {
  n: number;
  step: number;
  length: number;
  hw: number;
  px: Float32Array;
  pz: Float32Array;
  py: Float32Array;
  tx: Float32Array;
  tz: Float32Array;
  nx: Float32Array; // left normal
  nz: Float32Array;
  kappa: Float32Array;
  private surfaceCm?: number[][];
  private surfaceKinds?: number[][];
  readonly modelGroup?: Group;
  surfaceKind(s:number,d:number){if(!this.surfaceKinds)return 0;return this.surfaceKinds[this.idx(s).i]?.[Math.max(0,Math.min(16,Math.round((d+32)/4)))]??0;}
  private edges?: Float32Array[];
  roadWidth(s: number, d: number) {
    return this.edges ? this.sample(this.edges[d >= 0 ? 0 : 1], s) : this.hw;
  }
  wallL!: Float32Array;
  wallR!: Float32Array;
  raceD: Float32Array;
  raceK: Float32Array;
  vProfile: Float32Array;
  slope: Float32Array;
  // the land the road is built on: equals py except on a bridge deck
  gy: Float32Array;
  // vertical curvature of the road (1/m, positive in a dip), smoothed over ~40 m
  vcurv: Float32Array;
  private terrain?: { x0: number; z0: number; cell: number; w: number; h: number; y: Float32Array };
  minX = Infinity; maxX = -Infinity; minZ = Infinity; maxZ = -Infinity;
  corners: { i: number; v: number; dir: number }[] = [];
  // DRS zones: start distance on the lap and length, found from the speed profile
  drsZones: { a: number; len: number }[] = [];
  // pit lane beside the main straight, in lap distance (negative = before the line) and lateral offset on `side`
  pit!: { side: 1 | -1; sIn: number; sOut: number; wallA: number; wallB: number; dWall: number; dFast: number; dBox: number; dOuter: number; boxes: number[] };

  constructor(public meta: CircuitMeta, r: RawTrack) {
    const pts = r.pts;
    const n = (this.n = pts.length);
    this.length = r.official;
    this.step = r.official / n;
    // The 3D-model circuits are drawn at their real width: the model's own tarmac, kerbs and
    // barriers are the picture, so the road must not be widened under them.
    this.hw = (meta.width / 2) * (meta.model || meta.id === "yas" ? 1 : ROAD_SCALE);
    this.px = new Float32Array(n); this.pz = new Float32Array(n); this.py = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.px[i] = pts[i][0];
      this.pz[i] = -pts[i][1];
      this.py[i] = r.elev ? r.elev[i] : 0;
      this.minX = Math.min(this.minX, this.px[i]); this.maxX = Math.max(this.maxX, this.px[i]);
      this.minZ = Math.min(this.minZ, this.pz[i]); this.maxZ = Math.max(this.maxZ, this.pz[i]);
    }
    this.gy = r.ground?.length === n ? Float32Array.from(r.ground) : Float32Array.from(this.py);
    // a bridge deck is not land: where only `elev` is known, the hand-built rise stays off the terrain
    if (!r.ground) for (let i = 0; i < n; i++) this.gy[i] = Math.min(this.gy[i], 0);
    this.tx = new Float32Array(n); this.tz = new Float32Array(n);
    this.nx = new Float32Array(n); this.nz = new Float32Array(n);
    this.slope = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i - 1 + n) % n, b = (i + 1) % n;
      let dx = this.px[b] - this.px[a], dz = this.pz[b] - this.pz[a];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      this.tx[i] = dx; this.tz[i] = dz;
      this.nx[i] = dz; this.nz[i] = -dx;
      this.slope[i] = (this.py[b] - this.py[a]) / (2 * this.step);
    }
    this.vcurv = new Float32Array(n);
    {
      const h = Math.max(1, Math.round(20 / this.step));
      for (let i = 0; i < n; i++) {
        const a = (i - h + n) % n, b = (i + h) % n;
        this.vcurv[i] = (this.slope[b] - this.slope[a]) / (2 * h * this.step);
      }
    }
    this.kappa = this.curvature(this.px, this.pz, 3);
    this.surfaceCm = r.surfaceCm;
    this.surfaceKinds = r.surfaceKinds;
    this.modelGroup = r.modelGroup;
    this.computeWalls();
    if (r.edges?.length === n) this.edges = [0, 1].map(side => Float32Array.from(r.edges!, pair => pair[side] || this.hw));
    if (r.barriers?.length === n) {
      for (const [side, wall] of [this.wallL, this.wallR].entries()) {
        r.barriers.forEach((pair, i) => { wall[i] = Math.max(2, pair[side]); });
      }
    }
    this.raceD = this.racingLine();
    const rx = new Float32Array(n), rz = new Float32Array(n);
    for (let i = 0; i < n; i++) { rx[i] = this.px[i] + this.nx[i] * this.raceD[i]; rz[i] = this.pz[i] + this.nz[i] * this.raceD[i]; }
    this.raceK = this.curvature(rx, rz, 7);
    this.vProfile = this.speedProfile(this.raceK);
    this.findCorners();
    this.computePit(r);
    // a circuit whose real DRS zones are known uses them; every other one finds its own
    if (r.drs?.length) this.drsZones = r.drs.map(([a, len]) => ({ a, len }));
    else this.computeDrsZones();
  }

  // DRS zones: the fastest parts of the lap, where a real race would put them. They are found
  // from the speed profile rather than stored per circuit, so every track (and any new one) gets
  // a zone on its longest straight instead of a hand-written guess.
  private computeDrsZones() {
    // most circuits have a straight where the cars are near top speed; a tight one may not, so
    // the bar is lowered until the longest straight of the lap qualifies
    let zones: { a: number; len: number }[] = [];
    for (const f of [0.82, 0.72, 0.62]) {
      zones = this.drsRuns(PHYS.top * f);
      if (zones.length) break;
    }
    this.drsZones = zones.slice(0, 3);
  }

  private drsRuns(thr: number) {
    const n = this.n, step = this.step;
    const on = new Uint8Array(n);
    for (let i = 0; i < n; i++) on[i] = this.vProfile[i] >= thr ? 1 : 0;
    // a fast kink in the middle of a straight does not split it in two
    const gap = Math.max(1, Math.round(90 / step));
    for (let i = 0; i < n; i++) {
      if (on[i]) continue;
      let j = 1;
      while (j <= gap && !on[(i + j) % n]) j++;
      if (j <= gap) for (let k = 0; k <= j; k++) on[(i + k) % n] = 1;
    }
    // walk from a point that is not a straight, so a run across the start line stays in one piece
    let off = 0;
    while (off < n && on[off]) off++;
    const zones: { a: number; len: number }[] = [];
    let start = -1, run = 0;
    for (let c = 0; c <= n; c++) {
      const i = (off + c) % n;
      if (c < n && on[i]) { if (start < 0) start = c; run++; continue; }
      if (start >= 0) {
        const s = ((off + start) % n) * step;
        const len = run * step;
        if (len >= 220) zones.push({ a: (s + 40) % this.length, len: len - 80 });
        start = -1; run = 0;
      }
    }
    zones.sort((x, y) => y.len - x.len);
    return zones;
  }

  // lap distance folded around the start line: -L/2 .. L/2
  rel(s: number) {
    const L = this.length;
    // Nearby cars use the same lap distance in most comparisons, including across the start line.
    // Only a gap of more than a lap needs a remainder operation.
    const half = L / 2;
    if (s > -half && s <= half) return s;
    let m = s > -L && s < L ? s : s % L;
    if (m <= -half) m += L;
    else if (m > half) m -= L;
    return m;
  }

  private computePit(r: RawTrack) {
    const k = (s: number) => { let x = 0; for (let q = -20; q <= 20; q += 5) x += this.sample(this.kappa, s + q); return Math.abs(x / 9); };
    let a = 0; while (a > -460 && k(a - 5) < 1 / 120) a -= 5;
    let b = 0; while (b < 360 && k(b + 5) < 1 / 120) b += 5;
    // a short or kinked start straight (Monaco): let the lane follow gentle bends until it fits the boxes
    while (b - a < 420 && (k(a - 5) < 1 / 45 || k(b + 5) < 1 / 45)) {
      if (k(a - 5) < 1 / 45 && (b - a) % 10 === 0) a -= 5; else if (k(b + 5) < 1 / 45) b += 5; else a -= 5;
    }
    const ov = r.pit;
    const sIn = ov?.sIn ?? a + 10, sOut = ov?.sOut ?? b - 10;
    const hw = this.hw;
    // free room on each side: half the distance to any other part of the track
    const room = (side: number) => {
      let m = Infinity;
      for (let s = sIn - 20; s <= sOut + 20; s += this.step) {
        const { i } = this.idx(s);
        for (let j = 0; j < this.n; j++) {
          const dj = Math.abs(i - j);
          if (Math.min(dj, this.n - dj) < Math.ceil(80 / this.step)) continue;
          const dx = this.px[j] - this.px[i], dz = this.pz[j] - this.pz[i];
          const lat = (dx * this.nx[i] + dz * this.nz[i]) * side;
          const lon = dx * this.tx[i] + dz * this.tz[i];
          if (lat > 0 && Math.abs(lon) < 40) m = Math.min(m, lat - hw);
        }
      }
      return m;
    };
    const side: 1 | -1 = ov?.side ?? (room(1) >= room(-1) ? 1 : -1);
    // 피트 차고를 트랙에서 더 뒤로 물린다: 박스와 차고 사이가 넓어져 차가 박스를 나설 때
    // 건물에 붙지 않고, 레인 자체도 조금 넓어진다. 다른 구간과 겹치지 않게 남는 공간까지만.
    // 차고 앞면과 정지 박스 사이에 최소 4 m의 작업 공간을 둔다: 예전에는 좁은 서킷에서
    // 2.2 m뿐이라 차가 박스에 들어가고 나올 때 정비사·차고 벽에 닿는 것처럼 보였다.
    const dOuter = ov?.outer ?? hw + Math.min(16.6, Math.max(13.6, room(side) - 1.2));
    const dBox = ov?.box ?? Math.min(dOuter - 4, hw + 10.6);
    // A longer pit entry (70 m of open lane before the wall starts) gives the car room to merge
    // off the racing line smoothly instead of reaching the wall while it is still moving over.
    const pit = {
      side, sIn, sOut, wallA: sIn + 70, wallB: sOut - 50,
      dWall: ov?.wall ?? hw + 2.5, dFast: ov?.fast ?? hw + 5.5, dBox, dOuter,
      boxes: [] as number[],
    };
    // 박스 줄을 입구 쪽으로 당겨 출구까지의 여유를 넓혔다: 마지막 박스에서도 출구 선까지
    // 110m가 남아, 정지 후 가속하며 트랙으로 합류할 공간이 충분하다.
    const boxA = ov?.boxA ?? sIn + 75, boxB = ov?.boxB ?? sOut - 110;
    for (let t = 0; t < BOXES; t++) pit.boxes.push(boxA + ((t + 0.5) * (boxB - boxA)) / BOXES);
    // open the run-off out to the back of the pit lane
    const w = side > 0 ? this.wallL : this.wallR;
    for (let s = sIn - this.step; s <= sOut + this.step; s += this.step / 2) {
      const { i } = this.idx(s);
      w[i] = Math.max(w[i], dOuter);
    }
    this.pit = pit;
  }

  idx(s: number) {
    const L = this.length;
    let m = s >= 0 && s < L ? s : s % L;
    if (m < 0) m += L;
    const f = m / this.step;
    const base = Math.floor(f);
    const i = base === this.n ? 0 : base;
    return { i, j: i + 1 === this.n ? 0 : i + 1, t: f - base };
  }
  sample(arr: Float32Array, s: number) {
    const L = this.length;
    let m = s >= 0 && s < L ? s : s % L;
    if (m < 0) m += L;
    const f = m / this.step, base = Math.floor(f);
    const i = base === this.n ? 0 : base, j = i + 1 === this.n ? 0 : i + 1;
    return arr[i] + (arr[j] - arr[i]) * (f - base);
  }

  private curvature(x: Float32Array, z: Float32Array, k: number) {
    const n = this.n;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i - k + n) % n, b = (i + k) % n;
      const h1 = Math.atan2(z[i] - z[a], x[i] - x[a]);
      const h2 = Math.atan2(z[b] - z[i], x[b] - x[i]);
      let d = h2 - h1;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      // atan2(z, x) grows clockwise seen from above (+z is south): left turns are negative
      out[i] = -d / (k * this.step);
    }
    // light smoothing
    const sm = new Float32Array(n);
    for (let it = 0; it < 2; it++) {
      for (let i = 0; i < n; i++) sm[i] = (out[(i - 1 + n) % n] + 2 * out[i] + out[(i + 1) % n]) / 4;
      out.set(sm);
    }
    return out;
  }

  // Distance to the nearest other part of the track on each side, so walls stop between
  // parallel sections and around the Suzuka crossover.
  private computeWalls() {
    const n = this.n, hw = this.hw;
    // A circuit drawn from its own model has real barriers close to the white line, not a 13 m
    // run-off. Three metres of kerb and grass still give the car room to run wide without
    // touching a wall the model draws several metres away.
    const desired = this.meta.model ? hw + 3.2 : this.meta.street ? hw + 1.4 : hw + 13;
    this.wallL = new Float32Array(n).fill(desired);
    this.wallR = new Float32Array(n).fill(desired);
    const cell = 40;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const key = `${Math.floor(this.px[i] / cell)},${Math.floor(this.pz[i] / cell)}`;
      (grid.get(key) ?? grid.set(key, []).get(key)!).push(i);
    }
    const near = Math.ceil(60 / this.step);
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(this.px[i] / cell), cz = Math.floor(this.pz[i] / cell);
      for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) {
        const list = grid.get(`${cx + gx},${cz + gz}`);
        if (!list) continue;
        for (const j of list) {
          const di = Math.abs(i - j);
          if (Math.min(di, n - di) < near) continue;
          if (Math.abs(this.py[i] - this.py[j]) > 4) continue;
          const dx = this.px[j] - this.px[i], dz = this.pz[j] - this.pz[i];
          const lat = dx * this.nx[i] + dz * this.nz[i];
          const lon = dx * this.tx[i] + dz * this.tz[i];
          if (Math.abs(lon) > 30) continue;
          const half = Math.abs(lat) / 2;
          const lim = Math.max(hw + 1.2, Math.min(desired, half));
          if (lat > 0) this.wallL[i] = Math.min(this.wallL[i], lim);
          else this.wallR[i] = Math.min(this.wallR[i], lim);
        }
      }
    }
    for (const w of [this.wallL, this.wallR]) {
      const c = new Float32Array(w);
      for (let i = 0; i < n; i++) {
        let m = Infinity;
        for (let k = -8; k <= 8; k++) m = Math.min(m, c[(i + k + n) % n]);
        w[i] = m;
      }
    }
  }

  private racingLine() {
    const n = this.n, lim = this.hw - 1.6;
    const qx = new Float32Array(this.px), qz = new Float32Array(this.pz);
    const d = new Float32Array(n);
    const k = Math.max(2, Math.round(10 / this.step));
    for (let it = 0; it < 500; it++) {
      for (let i = 0; i < n; i++) {
        const a = (i - k + n) % n, b = (i + k) % n;
        const mx = (qx[a] + qx[b]) / 2, mz = (qz[a] + qz[b]) / 2;
        const ex = qx[i] + (mx - qx[i]) * 0.6, ez = qz[i] + (mz - qz[i]) * 0.6;
        let off = (ex - this.px[i]) * this.nx[i] + (ez - this.pz[i]) * this.nz[i];
        off = Math.max(-lim, Math.min(lim, off));
        d[i] = off;
        qx[i] = this.px[i] + this.nx[i] * off;
        qz[i] = this.pz[i] + this.nz[i] * off;
      }
    }
    return d;
  }

  speedProfile(k: Float32Array, gripScale = 1, brakeScale = 0.92) {
    const n = this.n, ds = this.step;
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const kk = Math.abs(k[i]);
      // a crest lightens the car and a compression presses it down (verticalLoad), and that load
      // depends on the speed itself: a few fixed-point rounds settle it
      let load = 1;
      for (let it = 0; it < 3; it++) {
        const gs = gripScale * load, den = kk - PHYS.latAero * gs;
        v[i] = den <= 0 ? PHYS.top : Math.min(PHYS.top, Math.sqrt((PHYS.latBase * gs) / den));
        load = this.vcurv ? verticalLoad(v[i], this.vcurv[i]) : 1;
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let c = 0; c < n; c++) {
        const i = (n - 1 - c + n) % n, j = (i + 1) % n;
        // braking downhill takes longer, uphill shorter
        v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * Math.max(2, brakeLimit(v[j]) * brakeScale + GRAVITY * this.slope[i]) * ds));
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * Math.max(0.5, accelLimit(v[i]) - GRAVITY * this.slope[i]) * ds));
      }
    }
    return v;
  }

  private findCorners() {
    const n = this.n, v = this.vProfile;
    const win = Math.round(60 / this.step);
    for (let i = 0; i < n; i++) {
      if (v[i] > 80) continue;
      let isMin = true;
      for (let k = -win; k <= win && isMin; k++) if (v[(i + k + n) % n] < v[i]) isMin = false;
      if (isMin) this.corners.push({ i, v: v[i], dir: Math.sign(this.raceK[i]) });
    }
  }

  // Same interpolated tangent as pos(), for changing the car's heading reference.
  heading(s: number) {
    const { i, j, t } = this.idx(s);
    return Math.atan2(this.tx[i] + (this.tx[j] - this.tx[i]) * t, this.tz[i] + (this.tz[j] - this.tz[i]) * t);
  }

  // world position of a (s, d) point
  // Height of the land at a world point. Beside the road it is the road's own ground, so verges,
  // grass and every tree or building sit on the same surface the cars drive on; away from the
  // circuit it eases into a smooth fit of the whole lap (the valley the circuit sits in).
  groundAt(x: number, z: number) {
    const t = this.terrain ?? this.buildTerrain();
    const fx = Math.min(t.w - 1.001, Math.max(0, (x - t.x0) / t.cell));
    const fz = Math.min(t.h - 1.001, Math.max(0, (z - t.z0) / t.cell));
    const ix = Math.floor(fx), iz = Math.floor(fz), ax = fx - ix, az = fz - iz;
    const k = iz * t.w + ix;
    const a = t.y[k] + (t.y[k + 1] - t.y[k]) * ax;
    const b = t.y[k + t.w] + (t.y[k + t.w + 1] - t.y[k + t.w]) * ax;
    return a + (b - a) * az;
  }

  private buildTerrain() {
    const n = this.n, pad = 900, cell = 8;
    const x0 = this.minX - pad, z0 = this.minZ - pad;
    const w = Math.ceil((this.maxX - this.minX + 2 * pad) / cell) + 1;
    const h = Math.ceil((this.maxZ - this.minZ + 2 * pad) / cell) + 1;
    const y = new Float32Array(w * h);
    let flat = true;
    for (let i = 0; i < n; i++) if (Math.abs(this.gy[i]) > 0.05) { flat = false; break; }
    if (flat) return (this.terrain = { x0, z0, cell, w, h, y });
    // coarse samples every ~40 m for the far field (inverse-distance, power 2, softened)
    const every = Math.max(1, Math.round(40 / this.step));
    const cs: number[] = [];
    for (let i = 0; i < n; i += every) cs.push(this.px[i], this.pz[i], this.gy[i]);
    // the far field is smooth: solve it on a 4x coarser grid and interpolate
    const F = 4, fw = Math.ceil(w / F) + 1, fh = Math.ceil(h / F) + 1, far = new Float32Array(fw * fh);
    for (let jz = 0; jz < fh; jz++) for (let jx = 0; jx < fw; jx++) {
      const x = x0 + jx * F * cell, z = z0 + jz * F * cell;
      let sw = 0, sy = 0;
      for (let c = 0; c < cs.length; c += 3) {
        const wt = 1 / ((cs[c] - x) ** 2 + (cs[c + 1] - z) ** 2 + 900);
        sw += wt; sy += wt * cs[c + 2];
      }
      far[jz * fw + jx] = sy / sw;
    }
    const near = 70;
    // nearest road sample within reach of every cell: splat each sample into the cells around it
    const bestD = new Float32Array(w * h).fill(near * near), bestI = new Int32Array(w * h).fill(-1);
    const r = Math.ceil(near / cell);
    for (let i = 0; i < n; i++) {
      const cx = Math.round((this.px[i] - x0) / cell), cz = Math.round((this.pz[i] - z0) / cell);
      for (let jz = Math.max(0, cz - r); jz <= Math.min(h - 1, cz + r); jz++) {
        const dz = z0 + jz * cell - this.pz[i];
        for (let jx = Math.max(0, cx - r); jx <= Math.min(w - 1, cx + r); jx++) {
          const dx = x0 + jx * cell - this.px[i], d = dx * dx + dz * dz, k = jz * w + jx;
          if (d < bestD[k]) { bestD[k] = d; bestI[k] = i; }
        }
      }
    }
    for (let iz = 0; iz < h; iz++) {
      const z = z0 + iz * cell;
      const jz = Math.floor(iz / F), az = iz / F - jz;
      for (let ix = 0; ix < w; ix++) {
        const x = x0 + ix * cell;
        const jx = Math.floor(ix / F), ax = ix / F - jx, k0 = jz * fw + jx;
        const top = far[k0] + (far[k0 + 1] - far[k0]) * ax;
        const bot = far[k0 + fw] + (far[k0 + fw + 1] - far[k0 + fw]) * ax;
        let v = top + (bot - top) * az;
        const bi = bestI[iz * w + ix], bd = bestD[iz * w + ix];
        if (bi >= 0) {
          const d = Math.sqrt(bd);
          const lat = Math.abs((x - this.px[bi]) * this.nx[bi] + (z - this.pz[bi]) * this.nz[bi]);
          const edge = Math.max(this.wallL[bi], this.wallR[bi]) + 6;
          const t = lat < edge ? 1 : Math.max(0, 1 - (d - edge) / (near - edge));
          const s = t * t * (3 - 2 * t);
          v += (this.gy[bi] - v) * s;
        }
        y[iz * w + ix] = v;
      }
    }
    return (this.terrain = { x0, z0, cell, w, h, y });
  }

  // Yas Marina Turn 9 is banked in the post-2021 layout. This is a smooth visual
  // approximation of crossfall, not a surveyed elevation profile; the centreline DEM is retained.
  bankHeight(s: number, d: number) {
    if (this.meta.id !== "yas") return 0;
    const q=((s%this.length)+this.length)%this.length;
    const smooth=(v:number)=>{const a=Math.max(0,Math.min(1,v));return a*a*(3-2*a);};
    const fade=smooth((q-3470)/80)*smooth((3810-q)/80);
    return fade*0.035*(this.hw-Math.max(-this.hw,Math.min(this.hw,d)));
  }

  pos(s: number, d: number, out = { x: 0, y: 0, z: 0, hx: 0, hz: 0 }) {
    const { i, j, t } = this.idx(s);
    const x = this.px[i] + (this.px[j] - this.px[i]) * t;
    const z = this.pz[i] + (this.pz[j] - this.pz[i]) * t;
    const nx = this.nx[i] + (this.nx[j] - this.nx[i]) * t;
    const nz = this.nz[i] + (this.nz[j] - this.nz[i]) * t;
    out.x = x + nx * d;
    out.z = z + nz * d;
    out.y = this.py[i] + (this.py[j] - this.py[i]) * t + this.bankHeight(s,d);
    if (this.surfaceCm) {
      // Model heights sampled every four metres across each track section.
      const column = Math.max(0, Math.min(16, (d + 32) / 4));
      const a = Math.min(15, Math.floor(column)), blend = column - a;
      const rowI = this.surfaceCm[i], rowJ = this.surfaceCm[j];
      const hI = rowI[a] + blend * (rowI[a + 1] - rowI[a]);
      const hJ = rowJ[a] + blend * (rowJ[a + 1] - rowJ[a]);
      out.y += (hI + t * (hJ - hI)) / 100;
    }
    out.hx = this.tx[i] + (this.tx[j] - this.tx[i]) * t;
    out.hz = this.tz[i] + (this.tz[j] - this.tz[i]) * t;
    return out;
  }

  lapTimeEstimate(v = this.vProfile) {
    let t = 0;
    for (let i = 0; i < this.n; i++) t += this.step / v[i];
    return t;
  }

  // A rival's speeds for a given pace (1 = the ideal lap, 0.95 = a lap 5% longer). The car is
  // the same, so the top speed is too: the time is lost in the corners and under braking,
  // the way a slower driver loses it, not on the straights.
  private paceCache = new Map<number, Float32Array>();
  paceProfile(pace: number) {
    const key = Math.round(Math.min(1, pace) * 400) / 400;
    let v = this.paceCache.get(key);
    if (v) return v;
    if (key >= 1) v = this.vProfile;
    else {
      const want = this.lapTimeEstimate() / key;
      let lo = 0.3, hi = 1;
      for (let it = 0; it < 16; it++) {
        const g = (lo + hi) / 2;
        const t = this.lapTimeEstimate(this.speedProfile(this.raceK, g, 0.92 * (0.55 + 0.45 * g)));
        if (t > want) lo = g; else hi = g;
      }
      v = this.speedProfile(this.raceK, hi, 0.92 * (0.55 + 0.45 * hi));
    }
    if (this.paceCache.size > 80) this.paceCache.clear();
    this.paceCache.set(key, v);
    return v;
  }
}
