import * as THREE from "three";
import { dashboardCanopy } from "./dashboardCanopy.mjs";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// Car local frame: +z forward, +y up, +x left. Origin on the ground midway between axles.
// Proportions follow a current ground-effect car: 3.6 m wheelbase, 5.6 m long, 2 m wide.
type Section = { z: number; w: number; h: number; y: number; p?: number; b?: number };
type G = THREE.BufferGeometry;

const ni = (g: G) => (g.index ? g.toNonIndexed() : g);

// Superellipse cross-sections joined along z. `p` rounds the top, `b` flattens the bottom.
function loft(sections: Section[], seg = 28, capEnds = true) {
  const pos: number[] = [];
  const idx: number[] = [];
  const ring = seg;
  for (const s of sections) {
    const p = s.p ?? 2.6, pb = s.b ?? 5;
    for (let k = 0; k < ring; k++) {
      const a = (k / ring) * Math.PI * 2;
      const c = Math.cos(a), sn = Math.sin(a);
      const x = Math.sign(c) * Math.pow(Math.abs(c), 2 / p) * s.w;
      const yy = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / (sn < 0 ? pb : p)) * s.h * 0.5;
      pos.push(x, s.y + yy, s.z);
    }
  }
  for (let i = 0; i < sections.length - 1; i++) {
    for (let k = 0; k < ring; k++) {
      const a = i * ring + k, b = i * ring + ((k + 1) % ring);
      const c = (i + 1) * ring + k, d = (i + 1) * ring + ((k + 1) % ring);
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const out = [g.toNonIndexed()];
  if (capEnds) {
    // flat caps with their own normals so the ends do not shade the whole body dark
    for (const [si, flip] of [[0, true], [sections.length - 1, false]] as const) {
      const s = sections[si];
      const cp: number[] = [];
      for (let k = 0; k < ring; k++) {
        const a = si * ring + k, b = si * ring + ((k + 1) % ring);
        const A = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]], B = [pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]];
        if (flip) cp.push(0, s.y, s.z, ...B, ...A); else cp.push(0, s.y, s.z, ...A, ...B);
      }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.Float32BufferAttribute(cp, 3));
      cg.computeVertexNormals();
      out.push(cg);
    }
  }
  return out.length > 1 ? merge(out) : out[0];
}

// Closed aerofoil loop in chord units, cambered so the suction side faces the road.
function foil(n: number, camber = 0.05): [number, number][] {
  const th = (u: number) => 0.6 * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
  const cam = (u: number) => -camber * 4 * u * (1 - u);
  const pts: [number, number][] = [];
  for (let i = n; i >= 0; i--) { const u = (1 - Math.cos((i / n) * Math.PI)) / 2; pts.push([u, cam(u) + th(u)]); }
  for (let i = 1; i < n; i++) { const u = (1 - Math.cos((i / n) * Math.PI)) / 2; pts.push([u, cam(u) - th(u)]); }
  return pts;
}
const FOIL = foil(10);
const FOIL_S = foil(7);

type WingAt = { z: number; y: number; c: number; a: number; t?: number };
// A wing whose section changes along the span: leading edge (z, y), chord c, pitch a (trailing edge up).
function sweptWing(x0: number, x1: number, n: number, f: (x: number) => WingAt, prof = FOIL) {
  const pos: number[] = [], idx: number[] = [];
  const m = prof.length;
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const { z, y, c, a, t = 0.12 } = f(x);
    const dz = -Math.cos(a), dy = Math.sin(a), nz = Math.sin(a), ny = Math.cos(a);
    for (const [u, v] of prof) {
      const vv = v * (t / 0.12);
      pos.push(x, y + (u * dy + vv * ny) * c, z + (u * dz + vv * nz) * c);
    }
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < m; k++) {
    const a = i * m + k, b = i * m + ((k + 1) % m), c = (i + 1) * m + k, d = (i + 1) * m + ((k + 1) % m);
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g.toNonIndexed();
}

// A flat panel from a 2D outline in the (z, y) plane, `thick` wide in x, centred on x.
function plate(outline: [number, number][], thick: number, x: number, bevel = 0.004) {
  const s = new THREE.Shape();
  outline.forEach(([z, y], k) => (k ? s.lineTo(z, y) : s.moveTo(z, y)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 6 });
  g.translate(0, 0, -thick / 2);
  g.rotateY(-Math.PI / 2); // shape x -> car z, extrusion -> car x
  g.translate(x, 0, 0);
  return ni(g);
}

// Rounded outline helper: corners [z, y, r]
function rounded(pts: [number, number, number][], seg = 4): [number, number][] {
  const out: [number, number][] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [z, y, r] = pts[i];
    if (!r) { out.push([z, y]); continue; }
    const p0 = pts[(i - 1 + n) % n], p1 = pts[(i + 1) % n];
    const a = new THREE.Vector2(p0[0] - z, p0[1] - y).normalize(), b = new THREE.Vector2(p1[0] - z, p1[1] - y).normalize();
    const s0 = new THREE.Vector2(z, y).addScaledVector(a, r), s1 = new THREE.Vector2(z, y).addScaledVector(b, r);
    for (let k = 0; k <= seg; k++) {
      const t = k / seg;
      // quadratic bezier through the corner
      const q = s0.clone().multiplyScalar((1 - t) * (1 - t)).add(new THREE.Vector2(z, y).multiplyScalar(2 * t * (1 - t))).add(s1.clone().multiplyScalar(t * t));
      out.push([q.x, q.y]);
    }
  }
  return out;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
  g.translate(x, y, z);
  return ni(g);
}

// A rounded rectangular lip facing +z: the carbon edge around a sidepod inlet.
function frame(z: number, x0: number, x1: number, y0: number, y1: number, t: number) {
  const xa = Math.min(x0, x1), xb = Math.max(x0, x1), w = xb - xa, h = y1 - y0;
  return merge([
    box(w, t, 0.03, (xa + xb) / 2, y1 - t / 2, z),
    box(w, t, 0.03, (xa + xb) / 2, y0 + t / 2, z),
    box(t, h, 0.03, xa + t / 2, (y0 + y1) / 2, z),
    box(t, h, 0.03, xb - t / 2, (y0 + y1) / 2, z),
  ]);
}

// Streamlined suspension arm: an elliptic rod from a to b.
function arm(a: THREE.Vector3, b: THREE.Vector3, r: number, flat = 0.45) {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r, r, len, 8, 1, true);
  g.scale(1, 1, flat);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q);
  g.translate(mid.x, mid.y, mid.z);
  return ni(g);
}

function tube(points: THREE.Vector3[], r: number, seg = 32, radial = 10) {
  const curve = new THREE.CatmullRomCurve3(points);
  return ni(new THREE.TubeGeometry(curve, seg, r, radial, false));
}

function strip(g: G) {
  // mergeGeometries needs identical attribute sets
  for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  g.clearGroups();
  return g;
}
const merge = (list: G[]) => mergeGeometries(list.map((g) => strip(ni(g))), false)!;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export const WHEELS = [
  { x: 0.75, z: 1.69, r: 0.353, w: 0.36, front: true },
  { x: -0.75, z: 1.69, r: 0.353, w: 0.36, front: true },
  { x: 0.75, z: -1.69, r: 0.353, w: 0.42, front: false },
  { x: -0.75, z: -1.69, r: 0.353, w: 0.42, front: false },
];

// Pivots the damageable parts hang from: wings droop around these before they break off.
export const FW_PIVOT = V(0, 0.2, 2.72);
export const RW_PIVOT = V(0, 0.45, -2.45);
// the DRS flap hinges on its own leading edge, above the main plane
export const REAR_FLAP_PIVOT = V(0, 0.9, -2.44);

// The halo is kept out of the carbon bag: it is its own mesh so the cockpit view can leave it
// out. Seen from the driver's eye it is a tube 8 cm overhead — three times the width of the whole
// screen — and it used to cover the wheel and half the road.
type Parts = Record<"paint" | "carbon" | "dark" | "metal" | "glass" | "halo", G[]>;
const bag = (): Parts => ({ paint: [], carbon: [], dark: [], metal: [], glass: [], halo: [] });

export type CarGeometry = {
  body: Record<keyof Parts, G>;
  // wing halves in their own frames (origin at the pivot)
  wingL: { carbon: G; accent: G; paint: G };
  wingR: { carbon: G; accent: G; paint: G };
  rear: { carbon: G; paint: G; main: G };
  rearFlap: G;
  helmet: G; visor: G; helmetStripe: G;
  light: G;
  tcam: G;
  steering: { body: G; grips: G; screen: G };
  // tread (tyre), band (compound stripe) and every dark part of the wheel merged into one mesh:
  // a wheel used to cost six draw calls per corner, which is most of the frame on a full grid
  tire: { tread: G; band: G; dark: G }[];
  deflector: G;
};

let cached: CarGeometry | null = null;

function frontWingHalf(side: 1 | -1) {
  const carbon: G[] = [], accent: G[] = [], paint: G[] = [];
  const S = 0.97;
  const t = (x: number) => Math.min(1, Math.abs(x) / S);
  const x0 = 0, x1 = side * S;
  // main plane, then three flaps that curl up toward the endplates
  carbon.push(sweptWing(x0, x1, 12, (x) => ({ z: 2.99 - 0.1 * t(x) ** 2, y: 0.075 + 0.025 * t(x), c: 0.3 - 0.05 * t(x), a: 0.04 + 0.06 * t(x), t: 0.1 })));
  carbon.push(sweptWing(x0, x1, 12, (x) => ({ z: 2.75 - 0.08 * t(x) ** 2, y: 0.125 + 0.05 * t(x) ** 2, c: 0.19, a: 0.28 + 0.16 * t(x), t: 0.1 })));
  accent.push(sweptWing(side * 0.2, x1, 10, (x) => ({ z: 2.61 - 0.05 * t(x) ** 2, y: 0.185 + 0.1 * t(x) ** 2, c: 0.15 - 0.02 * t(x), a: 0.55 + 0.12 * t(x), t: 0.1 }), FOIL_S));
  carbon.push(sweptWing(side * 0.24, x1, 10, (x) => ({ z: 2.5 - 0.03 * t(x), y: 0.235 + 0.15 * t(x) ** 2, c: 0.12 - 0.02 * t(x), a: 0.85, t: 0.1 }), FOIL_S));
  // endplate and its foot
  paint.push(plate(rounded([[2.36, 0.05, 0], [3.08, 0.05, 0.04], [3.02, 0.22, 0.06], [2.72, 0.42, 0.06], [2.4, 0.43, 0.04], [2.34, 0.2, 0]]), 0.018, side * (S + 0.008)));
  carbon.push(plate([[2.45, 0.04], [3.06, 0.04], [3.06, 0.065], [2.45, 0.065]], 0.12, side * (S - 0.04), 0.002));
  // vertical turning strakes inside the endplate, the detail that reads as a current front wing
  carbon.push(plate([[2.72, 0.07], [2.86, 0.07], [2.87, 0.3], [2.79, 0.3]], 0.008, side * (S - 0.06), 0.001));
  carbon.push(plate([[2.46, 0.08], [2.6, 0.08], [2.66, 0.26], [2.55, 0.27]], 0.008, side * (S - 0.12), 0.001));
  // a small canard on the endplate
  carbon.push(sweptWing(side * (S + 0.01), side * (S + 0.09), 2, () => ({ z: 2.9, y: 0.25, c: 0.12, a: 0.3, t: 0.12 }), FOIL_S));
  const move = (list: G[]) => { const g = merge(list); g.translate(-FW_PIVOT.x, -FW_PIVOT.y, -FW_PIVOT.z); return g; };
  return { carbon: move(carbon), accent: move(accent), paint: move(paint) };
}

function rearWing() {
  const carbon: G[] = [], accent: G[] = [], paint: G[] = [], main: G[] = [];
  const S = 0.5;
  const t = (x: number) => Math.min(1, Math.abs(x) / S);
  // spoon-shaped main plane and the DRS flap above it. The main plane is its own bag so the
  // Apex car can paint it gold like the reference renders while the rivals keep it carbon.
  main.push(sweptWing(-S, S, 14, (x) => ({ z: -2.27, y: 0.83 + 0.06 * t(x) ** 2, c: 0.33, a: 0.18 + 0.08 * t(x), t: 0.1 })));
  accent.push(sweptWing(-S, S, 14, (x) => ({ z: -2.54, y: 0.925 + 0.05 * t(x) ** 2, c: 0.2, a: 0.62, t: 0.1 }), FOIL_S));
  // gurney flap along the main plane's trailing edge
  carbon.push(box(0.96, 0.016, 0.007, 0, 0.896, -2.598));
  // horizontal louvres cut into the top of each endplate
  for (const sx of [1, -1]) for (let k = 0; k < 3; k++) carbon.push(box(0.006, 0.011, 0.15, sx * (S + 0.021), 0.7 + k * 0.075, -2.7, -0.25));
  // beam wing pair low down
  carbon.push(sweptWing(-0.4, 0.4, 6, () => ({ z: -2.36, y: 0.39, c: 0.15, a: 0.25, t: 0.12 }), FOIL_S));
  carbon.push(sweptWing(-0.4, 0.4, 6, () => ({ z: -2.5, y: 0.45, c: 0.12, a: 0.55, t: 0.12 }), FOIL_S));
  // endplates with the rounded tips of the current rules
  for (const sx of [1, -1]) {
    paint.push(plate(rounded([[-2.22, 0.5, 0], [-2.22, 0.88, 0.14], [-2.5, 1.04, 0.12], [-2.8, 1.03, 0.05], [-2.82, 0.6, 0.05], [-2.6, 0.46, 0.05]]), 0.02, sx * (S + 0.01)));
  }
  // swan-neck pylon from the crash structure over the top of the main plane
  for (const sx of [0.035, -0.035]) carbon.push(tube([V(sx, 0.44, -2.6), V(sx, 0.7, -2.62), V(sx, 0.9, -2.5), V(sx, 0.9, -2.34)], 0.012, 16, 6));
  carbon.push(box(0.05, 0.06, 0.12, 0, 0.98, -2.5)); // DRS actuator pod
  const move = (list: G[]) => { const g = merge(list); g.translate(-RW_PIVOT.x, -RW_PIVOT.y, -RW_PIVOT.z); return g; };
  // the flap is its own geometry around its own hinge: it lifts when the wing opens
  const flap = merge(accent);
  flap.translate(-REAR_FLAP_PIVOT.x, -REAR_FLAP_PIVOT.y, -REAR_FLAP_PIVOT.z);
  return { carbon: move(carbon), paint: move(paint), main: move(main), flap };
}

export function carGeometry(): CarGeometry {
  if (cached) return cached;
  const b = bag();

  // survival cell and nose, one piece running into the gearbox at the back. The top is flatter
  // than a plain ellipse (high p) so the chassis reads as a flat-decked tub with sharp shoulders,
  // and the nose widens quickly off a low, squared-off tip like a current car.
  b.paint.push(loft([
    { z: 2.95, w: 0.062, h: 0.064, y: 0.242, p: 3.4, b: 3 },
    { z: 2.86, w: 0.1, h: 0.1, y: 0.248, p: 3.6, b: 3 },
    { z: 2.62, w: 0.125, h: 0.135, y: 0.27, p: 3.6, b: 3.2 },
    { z: 2.3, w: 0.15, h: 0.175, y: 0.3, p: 3.4, b: 3.6 },
    { z: 1.95, w: 0.175, h: 0.225, y: 0.35, p: 3.2, b: 4 },
    { z: 1.55, w: 0.2, h: 0.3, y: 0.405, p: 3.0, b: 4.2 },
    { z: 1.1, w: 0.235, h: 0.375, y: 0.465, p: 3.2, b: 4.4 },
    { z: 0.65, w: 0.285, h: 0.43, y: 0.505, p: 3.4, b: 4.4 },
    { z: 0.2, w: 0.335, h: 0.475, y: 0.53, p: 3.6, b: 4.4 },
    { z: -0.2, w: 0.35, h: 0.5, y: 0.54, p: 3.5, b: 4.2 },
    { z: -0.65, w: 0.32, h: 0.49, y: 0.53, p: 3.3, b: 4.2 },
    { z: -1.25, w: 0.245, h: 0.41, y: 0.5, p: 3.0, b: 4 },
    { z: -1.85, w: 0.155, h: 0.29, y: 0.45, p: 2.9, b: 4 },
    { z: -2.33, w: 0.085, h: 0.17, y: 0.41, p: 2.8, b: 4 },
    { z: -2.55, w: 0.05, h: 0.1, y: 0.405, p: 2.8, b: 4 },
  ], 32));
  // downwash sidepods: wide inlets, undercut below, sloping down to the rear
  b.paint.push(loft([
    { z: 0.8, w: 0.6, h: 0.1, y: 0.56, p: 5, b: 3 },
    { z: 0.74, w: 0.74, h: 0.26, y: 0.52, p: 5, b: 3 },
    { z: 0.5, w: 0.8, h: 0.33, y: 0.49, p: 4.5, b: 3.4 },
    { z: 0.05, w: 0.79, h: 0.33, y: 0.45, p: 4, b: 4 },
    { z: -0.45, w: 0.72, h: 0.28, y: 0.39, p: 3.6, b: 4 },
    { z: -0.95, w: 0.58, h: 0.22, y: 0.33, p: 3.2, b: 4 },
    { z: -1.45, w: 0.4, h: 0.17, y: 0.28, p: 2.8, b: 4 },
    { z: -1.9, w: 0.24, h: 0.13, y: 0.26, p: 2.6, b: 4 },
    { z: -2.2, w: 0.14, h: 0.09, y: 0.27, p: 2.6, b: 4 },
  ], 32));
  // airbox above the driver's head and the engine cover spine
  b.paint.push(loft([
    { z: -0.07, w: 0.1, h: 0.18, y: 0.95, p: 2.2 },
    { z: -0.3, w: 0.155, h: 0.33, y: 0.88 },
    { z: -0.65, w: 0.2, h: 0.45, y: 0.77 },
    { z: -1.05, w: 0.2, h: 0.42, y: 0.68 },
    { z: -1.5, w: 0.14, h: 0.33, y: 0.59 },
    { z: -1.95, w: 0.075, h: 0.24, y: 0.52 },
    { z: -2.35, w: 0.04, h: 0.14, y: 0.46 },
  ], 24));
  // shark fin carrying the race number
  b.paint.push(plate([[-0.75, 0.92], [-0.95, 1.0], [-2.28, 0.9], [-2.3, 0.55], [-1.9, 0.6], [-1.3, 0.78]], 0.012, 0, 0.003));
  b.dark.push(loft([{ z: -0.055, w: 0.085, h: 0.14, y: 0.955, p: 2.2 }, { z: -0.1, w: 0.08, h: 0.13, y: 0.955, p: 2.2 }], 16)); // airbox mouth
  // sidepod inlets
  for (const sx of [1, -1]) {
    b.dark.push(plate(rounded([[0.74, 0.43, 0.03], [0.74, 0.63, 0.04], [0.7, 0.63, 0], [0.7, 0.43, 0]]), 0.36, sx * 0.56, 0.01));
    // carbon lip around that inlet, and the lip rolls out over the top edge the way a real
    // sidepod opening wraps around its outer shoulder
    b.carbon.push(frame(0.742, sx * 0.385, sx * 0.755, 0.435, 0.625, 0.022));
    b.carbon.push(box(0.39, 0.018, 0.05, sx * 0.575, 0.649, 0.715, 0.18));
    // Recessed radiator slats, separated by the polished inlet lip.
    for (let row = 0; row < 5; row++) {
      b.carbon.push(box(0.31, 0.008, 0.023, sx * 0.572, 0.46 + 0.032 * row, 0.748, -0.16));
    }
    // cooling louvres on top of the sidepods
    for (let k = 0; k < 4; k++) b.dark.push(box(0.16, 0.012, 0.022, sx * 0.42, 0.565 - k * 0.012, -0.55 - k * 0.07, -0.25));
  }
  // Nose-mounted pressure probe with two small angled pickup tubes.
  b.metal.push(arm(V(0, 0.54, 1.53), V(0, 0.69, 1.51), 0.007, 0.85));
  for (const side of [-1, 1]) {
    b.metal.push(arm(V(0, 0.69, 1.51), V(side * 0.024, 0.70, 1.57), 0.004, 1));
  }
  // cockpit opening, its rim and the headrest pads
  {
    const op = new THREE.CircleGeometry(1, 28);
    op.rotateX(-Math.PI / 2); op.scale(0.25, 1, 0.43); op.rotateX(0.07); op.translate(0, 0.762, 0.26);
    b.dark.push(op);
    const rim = new THREE.TorusGeometry(1, 0.06, 6, 36);
    rim.rotateX(Math.PI / 2); rim.scale(0.25, 0.4, 0.43); rim.rotateX(0.07); rim.translate(0, 0.765, 0.26);
    b.carbon.push(rim);
    b.dark.push(loft([{ z: 0.0, w: 0.2, h: 0.12, y: 0.8, p: 3 }, { z: -0.1, w: 0.22, h: 0.14, y: 0.8, p: 3 }, { z: -0.16, w: 0.2, h: 0.1, y: 0.8, p: 3 }], 18));
  }
  // halo: titanium hoop with its central pillar
  b.halo.push(tube([V(-0.29, 0.78, -0.18), V(-0.3, 0.9, 0.05), V(-0.2, 1.045, 0.33), V(0, 1.07, 0.42), V(0.2, 1.045, 0.33), V(0.3, 0.9, 0.05), V(0.29, 0.78, -0.18)], 0.024, 40, 12));
  b.halo.push(tube([V(0, 0.72, 0.74), V(0, 0.84, 0.62), V(0, 1.047, 0.47)], 0.024, 12, 10));
  // mirrors on the sidepod shoulders
  for (const sx of [1, -1]) {
    b.carbon.push(arm(V(0.36 * sx, 0.62, 0.5), V(0.56 * sx, 0.72, 0.46), 0.018));
    b.paint.push(loft([{ z: 0.5, w: 0.08, h: 0.03, y: 0.74, p: 3 }, { z: 0.47, w: 0.1, h: 0.065, y: 0.74, p: 3 }, { z: 0.42, w: 0.1, h: 0.065, y: 0.74, p: 3 }], 14).translate(0.58 * sx, 0, 0));
    const glass = new THREE.PlaneGeometry(0.17, 0.05);
    glass.rotateY(Math.PI); glass.translate(0.58 * sx, 0.74, 0.418);
    b.glass.push(glass);
  }
  // floor with raised edges, fences ahead of the sidepods and the diffuser
  {
    const floor = new THREE.Shape();
    floor.moveTo(-0.5, 1.25); floor.lineTo(-0.8, 0.95); floor.lineTo(-0.85, 0.55); floor.lineTo(-0.86, -1.3); floor.lineTo(-0.62, -1.62); floor.lineTo(-0.6, -2.35);
    floor.lineTo(0.6, -2.35); floor.lineTo(0.62, -1.62); floor.lineTo(0.86, -1.3); floor.lineTo(0.85, 0.55); floor.lineTo(0.8, 0.95); floor.lineTo(0.5, 1.25); floor.lineTo(-0.5, 1.25);
    const fg = new THREE.ExtrudeGeometry(floor, { depth: 0.03, bevelEnabled: false });
    fg.rotateX(Math.PI / 2);
    fg.translate(0, 0.09, 0);
    b.carbon.push(fg);
    for (const sx of [1, -1]) {
      b.carbon.push(plate([[0.55, 0.06], [-1.3, 0.06], [-1.3, 0.2], [-0.8, 0.16], [0.55, 0.13]], 0.025, sx * 0.86, 0.003)); // edge wing
      for (const fx of [0.38, 0.5, 0.62]) b.carbon.push(plate([[1.2, 0.09], [0.75, 0.09], [0.75, 0.3], [1.15, 0.26]], 0.012, sx * fx, 0.002)); // floor fences
      b.carbon.push(plate([[-1.75, 0.1], [-2.5, 0.38], [-2.5, 0.42], [-1.75, 0.13]], 0.02, sx * 0.6, 0.002)); // diffuser walls
    }
    const dif = new THREE.PlaneGeometry(1.2, 0.8, 1, 1);
    dif.rotateX(-Math.PI / 2 + 0.37); dif.translate(0, 0.25, -2.12);
    b.carbon.push(dif);
    for (const fx of [-0.3, 0, 0.3]) b.carbon.push(plate([[-1.8, 0.11], [-2.48, 0.37], [-2.48, 0.25], [-1.95, 0.1]], 0.012, fx, 0.002));
  }
  // rear crash structure, gearbox flank and exhaust
  b.carbon.push(loft([{ z: -2.25, w: 0.08, h: 0.12, y: 0.42 }, { z: -2.72, w: 0.05, h: 0.08, y: 0.43 }], 14));
  b.metal.push(new THREE.CylinderGeometry(0.045, 0.05, 0.12, 14, 1, true).rotateX(Math.PI / 2).translate(0, 0.54, -2.42));
  b.dark.push(new THREE.CircleGeometry(0.044, 14).rotateY(Math.PI).translate(0, 0.54, -2.48));
  // nose pillars down to the wing
  b.carbon.push(plate([[2.55, 0.12], [2.85, 0.1], [2.85, 0.22], [2.55, 0.28]], 0.025, 0.1, 0.003));
  b.carbon.push(plate([[2.55, 0.12], [2.85, 0.1], [2.85, 0.22], [2.55, 0.28]], 0.025, -0.1, 0.003));
  // suspension: wishbones, pushrods (front), pullrods (rear), track rods
  for (const w of WHEELS) {
    const sx = Math.sign(w.x);
    const hubX = w.x - (w.w / 2 + 0.06) * sx;
    const inner = w.front ? 0.2 : 0.16;
    const up = w.front ? 0.56 : 0.48, lo = w.front ? 0.28 : 0.24;
    for (const [y0, y1] of [[w.r + 0.13, up], [w.r - 0.12, lo]]) {
      b.carbon.push(arm(V(hubX, y0, w.z), V(inner * sx, y1, w.z + 0.32), 0.02));
      b.carbon.push(arm(V(hubX, y0, w.z), V(inner * sx, y1, w.z - 0.3), 0.02));
    }
    b.carbon.push(arm(V(hubX, w.front ? w.r - 0.1 : w.r + 0.1, w.z + 0.04), V((inner + 0.04) * sx, w.front ? up + 0.04 : lo, w.z + 0.05), 0.016));
    if (w.front) b.carbon.push(arm(V(hubX, w.r + 0.02, w.z - 0.12), V(inner * sx, 0.42, w.z - 0.1), 0.012));
  }

  // helmet, visor and a stripe in the helmet colour
  const helmet = new THREE.SphereGeometry(0.135, 28, 18);
  helmet.scale(1, 1.02, 1.12); helmet.translate(0, 0.865, 0.12);
  const visor = new THREE.SphereGeometry(0.137, 28, 6, -Math.PI * 0.32, Math.PI * 0.64, Math.PI * 0.4, Math.PI * 0.14);
  visor.scale(1, 1.02, 1.12); visor.translate(0, 0.865, 0.12);
  const helmetStripe = new THREE.SphereGeometry(0.1375, 28, 4, 0, Math.PI * 2, Math.PI * 0.22, Math.PI * 0.08);
  helmetStripe.scale(1, 1.02, 1.12); helmetStripe.translate(0, 0.865, 0.12);
  // rear rain light: wide and tall enough to be read as a red block through the spray from a
  // following car, not a pinhole
  const light = box(0.34, 0.105, 0.05, 0, 0.44, -2.742);
  // T-cam pod on top of the airbox
  const tcam = merge([box(0.045, 0.03, 0.14, 0, 1.075, -0.18), box(0.012, 0.04, 0.03, 0, 1.05, -0.18), box(0.12, 0.008, 0.035, 0, 1.075, -0.24)]);

  // steering wheel in its own frame: face toward the driver (-z), spinning about z
  const swShape = new THREE.Shape();
  const sw = rounded([
    [-0.17, 0.055, 0.016], [-0.135, 0.082, 0.018], [-0.075, 0.089, 0.012],
    [0.075, 0.089, 0.012], [0.135, 0.082, 0.018], [0.17, 0.055, 0.016],
    [0.14, 0.025, 0.012], [0.114, 0.026, 0.012], [0.112, -0.046, 0.015],
    [0.052, -0.088, 0.025], [-0.052, -0.088, 0.025], [-0.112, -0.046, 0.015],
    [-0.114, 0.026, 0.012], [-0.14, 0.025, 0.012],
  ]);
  sw.forEach(([x, y], k) => (k ? swShape.lineTo(x, y) : swShape.moveTo(x, y)));
  const swBody = new THREE.ExtrudeGeometry(swShape, { depth: 0.022, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 3 });
  swBody.translate(0, 0, -0.011);
  const handles: G[] = [];
  for (const side of [-1, 1]) {
    const path = (x: number, y: number, z = 0) => V(side * x, y, z);
    handles.push(tube([path(0.148, 0.057), path(0.166, 0.033), path(0.17, -0.007, -0.004),
      path(0.16, -0.051), path(0.14, -0.081)], 0.019, 26, 12));
    handles.push(tube([path(0.164, -0.029), path(0.14, -0.025), path(0.107, -0.018)], 0.011, 10, 8));
    for (let row = 0; row < 5; row++) {
      const y = 0.026 - row * 0.019;
      const x = 0.166 - Math.max(0, -y) * 0.17;
      handles.push(tube([path(x - 0.012, y - 0.009, -0.014), path(x, y, -0.023), path(x + 0.013, y + 0.009, -0.013)], 0.0017, 6, 5));
    }
  }
  const grips = merge(handles);
  const screen = new THREE.PlaneGeometry(0.153, 0.092);
  screen.rotateY(Math.PI); screen.translate(0, 0.026, -0.017);

  const tire = WHEELS.map((w) => {
    const prof: THREE.Vector2[] = [];
    const R = w.r, hw = w.w / 2, rim = 0.229;
    // low-profile 18" tyre: sidewall bulge, rounded shoulder, flat tread
    const side = (sg: number) => [
      [rim + 0.003, sg * hw * 0.92], [rim + 0.04, sg * (hw + 0.006)], [R - 0.05, sg * (hw + 0.012)], [R - 0.018, sg * (hw - 0.004)], [R - 0.004, sg * (hw - 0.03)],
    ];
    const a = side(-1), b2 = side(1).reverse();
    for (const [x, y] of a) prof.push(new THREE.Vector2(x, y));
    for (let k = 1; k < 6; k++) prof.push(new THREE.Vector2(R, -hw + 0.03 + ((w.w - 0.06) * k) / 6));
    for (const [x, y] of b2) prof.push(new THREE.Vector2(x, y));
    const tread = new THREE.LatheGeometry(prof, 56);
    tread.rotateZ(Math.PI / 2);
    const rimG = merge([
      new THREE.CylinderGeometry(rim, rim, w.w * 0.92, 32, 1, true).rotateZ(Math.PI / 2),
      new THREE.TorusGeometry(rim - 0.004, 0.009, 6, 36).rotateY(Math.PI / 2).translate(Math.sign(w.x) * hw * 0.9, 0, 0),
    ]);
    const band = new THREE.RingGeometry(0.236, 0.352, 48, 1);
    band.rotateY(Math.sign(w.x) > 0 ? Math.PI / 2 : -Math.PI / 2);
    band.translate(Math.sign(w.x) * (hw + 0.014), 0, 0);
    // the smooth aero wheel cover of the current rules: a shallow disc, not an open rim
    const cover = new THREE.CylinderGeometry(rim - 0.006, rim - 0.014, 0.032, 36);
    cover.rotateZ(Math.PI / 2);
    cover.translate(Math.sign(w.x) * (hw - 0.012), 0, 0);
    const nut = new THREE.CylinderGeometry(0.04, 0.045, 0.03, 6).rotateZ(Math.PI / 2).translate(Math.sign(w.x) * (hw * 0.86 + 0.012), 0, 0);
    const drum = new THREE.CylinderGeometry(0.2, 0.2, 0.09, 20).rotateZ(Math.PI / 2).translate(-Math.sign(w.x) * (hw + 0.02), 0, 0);
    // rim, cover, nut and brake drum are all near-black and are drawn as one mesh
    const dark = merge([rimG, cover, nut, drum]);
    return { tread: ni(tread), band: ni(band), dark };
  });
  // the curved carbon blade that arches over each front tyre and steers with it
  const deflector = plate(
    rounded([[-0.36, 0.19, 0.04], [-0.31, 0.37, 0.05], [0, 0.43, 0.05], [0.31, 0.37, 0.05], [0.36, 0.19, 0.04], [0.32, 0.16, 0.03], [-0.32, 0.16, 0.03]]),
    0.014, 0, 0.001,
  );

  const rear = rearWing();
  cached = {
    body: { paint: merge(b.paint), carbon: merge(b.carbon), dark: merge(b.dark), metal: merge(b.metal), glass: merge(b.glass), halo: merge(b.halo) },
    wingL: frontWingHalf(1),
    wingR: frontWingHalf(-1),
    rear: { carbon: rear.carbon, paint: rear.paint, main: rear.main },
    rearFlap: rear.flap,
    helmet, visor, helmetStripe, light, tcam,
    steering: { body: ni(swBody), grips, screen: ni(screen) },
    tire,
    deflector,
  };
  return cached;
}

// ---------- materials

const shared: Record<string, THREE.Material> = {};
let tyreTex: THREE.CanvasTexture | null = null;

// Sidewall markings: compound stripe and lettering; the material colour tints them per compound.
function sidewallTexture() {
  if (tyreTex) return tyreTex;
  const S = 512, cv = document.createElement("canvas");
  cv.width = cv.height = S;
  const g = cv.getContext("2d")!;
  const c = S / 2, k = c / 0.352; // geometry metres -> pixels (ring UVs are planar over the outer radius)
  g.strokeStyle = "#fff";
  g.lineWidth = 0.012 * k;
  for (const r of [0.262, 0.333]) { g.beginPath(); g.arc(c, c, r * k, 0, Math.PI * 2); g.stroke(); }
  g.fillStyle = "#fff";
  g.font = `900 ${Math.round(0.042 * k)}px Arial, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const [word, at] of [["NOVA", 0], ["AIR/GRID", Math.PI / 2], ["NOVA", Math.PI], ["AIR/GRID", Math.PI * 1.5]] as const) {
    const r = 0.298 * k;
    const step = 0.045 * k / r;
    const start = at - ((word.length - 1) * step) / 2;
    for (let i = 0; i < word.length; i++) {
      const a = start + i * step;
      g.save(); g.translate(c + Math.cos(a) * r, c + Math.sin(a) * r); g.rotate(a + Math.PI / 2); g.fillText(word[i], 0, 0); g.restore();
    }
  }
  tyreTex = new THREE.CanvasTexture(cv);
  tyreTex.colorSpace = THREE.SRGBColorSpace;
  tyreTex.anisotropy = 16;
  return tyreTex;
}

// A thin Fresnel sheen on the clearcoat: the silhouette catches the sky/floodlights even when the
// panel faces away from them. It is the painted-car cue the old flat supplied body was missing,
// and costs a few instructions in the existing paint shader rather than a new material pass.
function paintRim(m: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial, strength: number): void {
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>\n{ float rim = pow(1.0 - clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0), 2.7);\n  totalEmissiveRadiance += vec3(0.40, 0.46, 0.58) * rim * ${strength.toFixed(3)}; }`,
    );
  };
  m.customProgramCacheKey = () => `paint-rim-${strength.toFixed(3)}`;
}

// The reference car-selection renders read as a real race car because of three cheap cues the
// plain supplied shell lacked: a black lower sidepod and floor edge under the paint, a thin
// team-colour + white pinstripe that climbs from the sidepod inlet to the engine cover, and a
// darker painted spine. All of it is drawn in the existing paint shader from object-space
// position, so it costs no texture, no UVs and no extra draw call. Chains onto an earlier hook.
function liveryOverlay(m: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial, stripe: string, key: string): void {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey();
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r);
    sh.uniforms.uStripe = { value: new THREE.Color(stripe) };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vLivP; varying vec3 vLivN;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLivP = position; vLivN = normal;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uStripe; varying vec3 vLivP; varying vec3 vLivN;")
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  vec3 p = vLivP; vec3 n = normalize(vLivN);
  float ax = abs(p.x);
  // black undercut: the lower sidepod, the floor edge and the bargeboard area
  float low = (1.0 - smoothstep(0.27, 0.35, p.y)) * smoothstep(0.28, 0.42, ax) * smoothstep(-2.0, -1.6, p.z);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022, 0.024, 0.028), low * 0.93);
  // the pinstripe follows the sidepod shoulder up to the engine cover
  float side = smoothstep(0.30, 0.55, abs(n.x));
  float run = smoothstep(-1.75, -1.55, p.z) * (1.0 - smoothstep(1.0, 1.2, p.z));
  float y0 = mix(0.60, 0.43, smoothstep(-1.6, 1.0, p.z));
  float fw = max(fwidth(p.y), 1e-4);
  float lineA = 1.0 - smoothstep(0.012, 0.012 + fw * 1.5, abs(p.y - y0));
  float lineB = 1.0 - smoothstep(0.006, 0.006 + fw * 1.5, abs(p.y - y0 - 0.034));
  diffuseColor.rgb = mix(diffuseColor.rgb, uStripe, lineA * side * run * (1.0 - low));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93), lineB * side * run * (1.0 - low));
  // a slightly deeper tone on the engine-cover spine, so the top reads as a sculpted surface
  float spine = smoothstep(0.55, 0.85, n.y) * (1.0 - smoothstep(0.05, 0.10, ax)) * (1.0 - smoothstep(-0.2, 0.2, p.z));
  diffuseColor.rgb *= 1.0 - spine * 0.16;
}`);
  };
  m.customProgramCacheKey = () => `${prevKey}|livery-${key}`;
}

function sharedMat() {
  if (!shared.carbon) {
    shared.carbon = new THREE.MeshPhysicalMaterial({ color: 0x121419, roughness: 0.38, metalness: 0.3, clearcoat: 0.65, clearcoatRoughness: 0.16, envMapIntensity: 0.72, side: THREE.DoubleSide });
    // A woven composite look from the part's own coordinates: the body meshes carry no UVs, so a
    // 2x2 twill is drawn procedurally and fades to a flat tone once the weave is smaller than a
    // pixel, which keeps it from shimmering at speed.
    shared.carbon.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCarbonP;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCarbonP = position;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCarbonP;")
        .replace("#include <color_fragment>", `#include <color_fragment>
{
  vec2 q = vec2(vCarbonP.z * 255.0, (vCarbonP.x + vCarbonP.y) * 255.0);
  vec2 c = floor(q);
  float twill = mod(c.x + c.y, 4.0) < 2.0 ? 1.0 : 0.0;
  float aa = max(fwidth(q.x), fwidth(q.y)) * 1.4;
  float flat_ = smoothstep(0.35, 1.1, aa);
  float shade = mix(0.8, 1.16, twill) * (1.0 - flat_) + 0.98 * flat_;
  diffuseColor.rgb *= shade;
}`);
    };
    shared.carbon.customProgramCacheKey = () => "carbon-weave";
    shared.dark = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.75, metalness: 0.1, envMapIntensity: 0.2, side: THREE.DoubleSide });
    shared.metal = new THREE.MeshStandardMaterial({ color: 0x9aa0aa, roughness: 0.22, metalness: 1, envMapIntensity: 1.15, side: THREE.DoubleSide });
    shared.glass = new THREE.MeshPhysicalMaterial({ color: 0x9fb4c8, roughness: 0.035, metalness: 0.9, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.6 });
    // rubber is not a pure diffuse surface: a little clearcoat picks up the sky along the
    // sidewall while the tread stays matte, which is what stops the tyres reading as black plastic
    // 타이어: 트레드는 무광 검정, 사이드월은 하늘을 조금 받아 광이 도는 고무로 마감한다.
    shared.tire = new THREE.MeshPhysicalMaterial({ color: 0x19191b, roughness: 0.88, metalness: 0.0, clearcoat: 0.12, clearcoatRoughness: 0.65, envMapIntensity: 0.48 });
    // UV-independent fine rubber grain for both supplied and procedural slick meshes.
    // Filter the grain as it falls below a pixel, so rotating tyres do not shimmer.
    shared.tire.onBeforeCompile = sh => {
      sh.vertexShader=sh.vertexShader.replace("#include <common>","#include <common>\nvarying vec3 vRubberP;").replace("#include <begin_vertex>","#include <begin_vertex>\nvRubberP=position;");
      sh.fragmentShader=sh.fragmentShader.replace("#include <common>","#include <common>\nvarying vec3 vRubberP;").replace("#include <color_fragment>",`#include <color_fragment>
      vec3 rubberCell=vRubberP*160.0;
      float grain=fract(sin(dot(floor(rubberCell),vec3(12.9898,78.233,37.719)))*43758.5453);
      float grainFade=1.0-smoothstep(0.35,1.5,max(max(fwidth(rubberCell.x),fwidth(rubberCell.y)),fwidth(rubberCell.z)));
      diffuseColor.rgb*=1.0+(grain-0.5)*0.20*grainFade;
      `);
    };
    shared.tire.customProgramCacheKey=()=>"slick-rubber-grain-v1";
    shared.rim = new THREE.MeshStandardMaterial({ color: 0x2a2e35, roughness: 0.20, metalness: 1, envMapIntensity: 1.1 });
    shared.cover = new THREE.MeshPhysicalMaterial({ color: 0x101114, roughness: 0.35, metalness: 0.3, clearcoat: 0.8, envMapIntensity: 0.5 });
    shared.drum = new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.8 });
    shared.visor = new THREE.MeshPhysicalMaterial({ color: 0x0a0a0a, roughness: 0.04, metalness: 0.95, clearcoat: 1, envMapIntensity: 1.5 });
    shared.light = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff1010, emissiveIntensity: 2 });
    shared.screenOff = new THREE.MeshStandardMaterial({ color: 0x0b0d10, emissive: 0x16324a, emissiveIntensity: 0.6, roughness: 0.3 });
    shared.grip = new THREE.MeshStandardMaterial({ color: 0x1b1b1e, roughness: 0.95 });
    shared.band = new THREE.MeshStandardMaterial({ map: sidewallTexture(), transparent: true, alphaTest: 0.35, roughness: 0.7, color: 0xe01e1e, polygonOffset: true, polygonOffsetFactor: -2 });
  }
  return shared;
}

const lum = (hex: string) => { const c = new THREE.Color(hex); return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b; };

// The soft red bloom round the rain light, drawn once and shared by every car. It is what makes
// the light read from a long way back, and through the spray a wet race throws up.
let glowTex: THREE.CanvasTexture | null = null;
const glowPlane = new THREE.PlaneGeometry(1.48, 0.60);
function rearGlowTexture(): THREE.CanvasTexture {
  if (glowTex) return glowTex;
  const S = 128, cv = document.createElement("canvas");
  cv.width = cv.height = S;
  const g = cv.getContext("2d")!;
  const grd = g.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
  grd.addColorStop(0, "rgba(255,255,255,0.95)");
  grd.addColorStop(0.28, "rgba(255,150,120,0.5)");
  grd.addColorStop(0.6, "rgba(255,60,30,0.16)");
  grd.addColorStop(1, "rgba(255,40,20,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

function textTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  draw(cv.getContext("2d")!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}

// Paint with the livery drawn in the shader from the body's own coordinates:
// carbon below the sidepod line, an accent sweep, spine stripe, nose tip, team name and number.
function liveryMaterial(primary: string, secondary: string, team: string, num: number, alt: string | null, cheap = false) {
  const ink = lum(primary) > 0.62 ? "#15161a" : "#ffffff";
  // The reference renders letter the Apex sidepods with its title sponsor, not the team name.
  const decalText = team === "APX GP" ? "Expensify" : team;
  const decal = textTexture(512, 96, (g) => {
    g.fillStyle = ink;
    g.font = "italic 800 62px 'Titillium Web', Pretendard, Arial, sans-serif";
    g.textBaseline = "middle";
    g.textAlign = "center";
    g.fillText(decalText, 256, 50, 490);
  });
  const number = textTexture(128, 128, (g) => {
    g.fillStyle = ink;
    g.font = "italic 900 104px Arial, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(num), 64, 68, 124);
  });
  // APX GP: the reference renders paint the number black on the gold nose panel
  const numberDark = textTexture(128, 128, (g) => {
    g.fillStyle = "#15161a";
    g.font = "italic 900 104px Arial, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(num), 64, 68, 124);
  });
  // "APXGP" on the nose panel, as in the reference renders
  const badge = textTexture(256, 64, (g) => {
    g.fillStyle = "#15161a";
    g.font = "800 40px 'Titillium Web', Arial, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("APXGP", 128, 34, 236);
  });
  // the black double chevron the reference car wears on the gold nose panel
  const arrow = textTexture(128, 64, (g) => {
    g.strokeStyle = "#15161a";
    g.lineWidth = 13;
    g.lineCap = "round";
    g.lineJoin = "round";
    for (const dx of [0, 34]) {
      g.beginPath();
      g.moveTo(10 + dx, 11);
      g.lineTo(56 + dx, 32);
      g.lineTo(10 + dx, 53);
      g.stroke();
    }
  });
  // Rivals use the cheaper standard shader. Clearcoat is only worth its cost on the car the
  // camera is sitting on; in a pack of twenty it was the most expensive surface on the screen.
  const m = cheap
    ? new THREE.MeshStandardMaterial({ color: primary, roughness: 0.21, metalness: 0.38, envMapIntensity: 1.08 })
    : new THREE.MeshPhysicalMaterial({ color: primary, roughness: 0.2, metalness: 0.36, clearcoat: 1, clearcoatRoughness: 0.045, ior: 1.55, specularIntensity: 1, envMapIntensity: 1.15 });
  const uniforms = {
    uSecond: { value: new THREE.Color(secondary) },
    uThird: { value: new THREE.Color(0x121316) },
    uDecal: { value: decal },
    uNum: { value: number },
    uNumDark: { value: numberDark },
    uBadge: { value: badge },
    uArrow: { value: arrow },
    uAlt: { value: new THREE.Color(alt ?? secondary) },
    uAltOn: { value: alt ? 1 : 0 },
    // APX GP: the reference renders show a wide gold panel from the nose over the engine cover
    uWide: { value: team === "APX GP" ? 1 : 0 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vLp;\nvarying vec3 vLn;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLp = position;\nvLn = objectNormal;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
uniform vec3 uSecond; uniform vec3 uThird; uniform sampler2D uDecal; uniform sampler2D uNum; uniform sampler2D uNumDark; uniform sampler2D uBadge; uniform sampler2D uArrow; uniform vec3 uAlt; uniform float uAltOn; uniform float uWide;
varying vec3 vLp; varying vec3 vLn;
float lineAA(float d, float w) { float a = fwidth(d) + 1e-4; return 1.0 - smoothstep(w - a, w + a, abs(d)); }
float stepAA(float e, float v) { float a = fwidth(v) + 1e-4; return smoothstep(e - a, e + a, v); }
float inRect(vec2 uv) { return step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  vec3 p = vLp; vec3 n = normalize(vLn);
  vec3 c = diffuseColor.rgb;
  c = mix(c, uThird, 1.0 - stepAA(0.285, p.y));
  float yS = 0.47 + (p.z - 0.2) * 0.075;
  c = mix(c, uSecond, lineAA(p.y - yS, 0.028) * stepAA(0.4, abs(p.x)));
  c = mix(c, uSecond, lineAA(p.x, 0.026) * step(0.55, n.y) * step(p.z, -0.2) * step(-2.5, p.z));
  c = mix(c, uSecond, stepAA(2.44, p.z));
  c = mix(c, uSecond, lineAA(p.x, 0.03) * step(0.6, n.y) * step(1.0, p.z) * step(p.z, 2.44) * 0.999);
  // the teammate: a broad accent band down the engine cover and the nose, and an accent nose tip
  c = mix(c, uAlt, uAltOn * lineAA(p.x, 0.12) * step(0.5, n.y) * step(p.z, -0.15) * step(-2.6, p.z));
  c = mix(c, uAlt, uAltOn * lineAA(p.x, 0.08) * step(0.6, n.y) * step(0.9, p.z) * step(p.z, 1.6));
  c = mix(c, uAlt, uAltOn * stepAA(2.2, p.z));
  // 에이펙스 GP: 참고 렌더처럼 코끝에서 엔진 커버까지 이어지는 넓은 금색 패널.
  // 금색은 상면 가운데 띠로만 흐르고 옆면·사이드포드는 검정으로 남긴다. 코끝(2.62m 앞)은
  // 검정으로 두어 그 위에 APXGP 배지가 앉는다.
  float goldPanel = stepAA(0.28, n.y) * stepAA(-2.65, p.z) * (1.0 - smoothstep(0.3, 0.42, abs(p.x))) * (1.0 - stepAA(2.62, p.z));
  c = mix(c, uSecond, uWide * goldPanel * 0.95);
  // 참고 렌더의 검정 차체 위에 깔린 회색 카모 패치.
  {
    vec2 q = p.xz * 2.6 + vec2(p.y * 1.9, -p.y * 1.3);
    float n1 = sin(q.x * 1.35 + sin(q.y * 1.05) * 2.1);
    float n2 = sin(q.y * 1.55 + sin(q.x * 0.85) * 2.4);
    float camo = smoothstep(0.5, 0.92, n1 * n2 + 0.3);
    c = mix(c, vec3(0.052, 0.055, 0.061), uWide * camo * (1.0 - goldPanel) * 0.85);
  }
  // 사이드포드 어깨를 따라 얇게 흐르는 금색 라인
  c = mix(c, uSecond, uWide * stepAA(0.38, n.y) * stepAA(p.z, 0.2) * stepAA(-2.3, p.z) * lineAA(abs(p.x) - 0.46, 0.05) * 0.9);
  if (abs(n.x) > 0.45 && abs(p.x) > 0.12) {
    vec2 uv = vec2(p.x > 0.0 ? (-0.42 - p.z) / 1.3 : (p.z + 1.72) / 1.3, (p.y - 0.5) / 0.24);
    vec4 d = texture(uDecal, uv);
    c = mix(c, d.rgb, d.a * inRect(uv));
  }
  if (n.y > 0.5 && p.z > 1.6 && p.z < 2.0 && abs(p.x) < 0.2) {
    vec2 uv = vec2((0.11 - p.x) / 0.22, (p.z - 1.72) / 0.24);
    vec4 d = uWide > 0.5 ? texture(uNumDark, uv) : texture(uNum, uv);
    c = mix(c, d.rgb, d.a * inRect(uv));
  }
  // 코끝의 APXGP 배지 (참고 렌더의 노즈 끝 마킹)
  if (uWide > 0.5 && n.y > 0.2 && p.z > 2.03 && p.z < 2.31 && abs(p.x) < 0.2) {
    vec2 uv = vec2((p.x + 0.2) / 0.4, (p.z - 2.03) / 0.28);
    vec4 d = texture(uBadge, uv);
    c = mix(c, d.rgb, d.a * inRect(uv));
  }
  // 금색 패널의 검정 더블 셰브런 (참고 렌더의 노즈 마킹)
  if (uWide > 0.5 && n.y > 0.4 && p.z > 2.33 && p.z < 2.51 && abs(p.x) < 0.11) {
    vec2 uv = vec2((0.11 - p.x) / 0.22, (p.z - 2.33) / 0.18);
    vec4 d = texture(uArrow, uv);
    c = mix(c, d.rgb, d.a * inRect(uv));
  }
  if (abs(p.x) < 0.03 && abs(n.x) > 0.6 && p.z < -1.2) {
    vec2 uv = vec2(p.x > 0.0 ? (-1.62 - p.z) / 0.2 : (p.z + 1.82) / 0.2, (p.y - 0.73) / 0.2);
    vec4 d = texture(uNum, uv);
    c = mix(c, d.rgb, d.a * inRect(uv));
  }
  diffuseColor.rgb = c;
}`)
      // a small fresnel on top of the paint: the bodywork catches a little of the sky at grazing
      // angles, so it reads as a glossy, rounded surface (and a rim at night) instead of one flat
      // colour. A handful of maths inside the existing fragment shader: no extra pass, no extra draw.
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
{
  float rim = pow(1.0 - clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0), 4.0);
  totalEmissiveRadiance += vec3(0.42, 0.52, 0.78) * (rim * 0.075);
}`);
  };
  m.customProgramCacheKey = () => "livery-v5";
  return m;
}

export type CarRig = {
  root: THREE.Group;
  body: THREE.Group;
  wheels: THREE.Group[];
  steer: THREE.Group[];
  light: THREE.Mesh;
  lightGlow: THREE.Mesh;
  band: THREE.MeshStandardMaterial;
  halo: THREE.Object3D;
  cockpitHalo: THREE.Group; // dashboard-only halo
  cockpitInterior: THREE.Group; // dashboard-only carbon tub
  cockpitHands: THREE.Group;
  // the supplied shell's painted bodywork: from inside the cockpit its back faces read as a
  // painted tunnel, so the dashboard view hides it and shows the carbon tub instead
  shellInner: THREE.Object3D[];
  updateHands: (angle: number) => void;
  wingL: THREE.Group;
  wingR: THREE.Group;
  rearWing: THREE.Group;
  drsFlap: THREE.Group; // the flap on its own hinge, lifted while DRS is open
  driver: THREE.Object3D[]; // helmet parts, hidden in the cockpit view
  wheel: THREE.Group; // steering wheel, turns with the steering
  display: { canvas: HTMLCanvasElement; tex: THREE.CanvasTexture } | null;
  shadow: THREE.Mesh;
  // small parts that are invisible past a few dozen metres: hiding them on a distant rival
  // saves ten draw calls a car without changing its silhouette
  detail: THREE.Object3D[];
  // the meshes that actually cast a real shadow. The engine switches these off past 40 m so a
  // full grid does not put twenty-two cars into every shadow pass; the contact shadow stays.
  casters: THREE.Mesh[];
  // the player's brake discs: dark carbon at rest, glowing orange after a hard stop at night.
  // Rivals keep only the painted drum, so this costs four draws on one car.
  brakeMat: THREE.MeshStandardMaterial | null;
  // a rival's bodywork twice: the full shell close up, a quarter of the triangles past ~70 m.
  // Twenty-one full shells were most of the triangles in every frame.
  lod: { near: THREE.Group; far: THREE.Group };
};

export type CarLook = { primary: string; secondary: string; accent: string; helmet: string; name: string; livery?: string };

// The engine turns the flap a fixed fraction of the way each physics step, which from the T-cam
// reads as a snap. This adds a second, slower filter on top of it, so the wing can actually be
// seen lifting — and, more to the point, dropping back as the brakes go on — over about a third
// of a second, the way the real actuator moves.
function softHinge(group: THREE.Group) {
  let shown = group.rotation.x, last = performance.now();
  const ease = () => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    shown += (group.rotation.x - shown) * (1 - Math.exp(-dt * 6));
    group.rotation.x = Math.abs(shown) < 1e-4 ? 0 : shown;
  };
  group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) mesh.onBeforeRender = ease; });
}

// seat 1 is the second driver of the team: same colours, set out differently so the two cars
// can be told apart on track
// ---------- supplied 2025 car shell
// One load (two LODs) shared by every car. The supplied model is 3.1M triangles, so it is
// decimated offline to a body split by finish + four wheels and kept in public/models/f1.
let f1Models: Promise<{ hi: THREE.Group; lo: THREE.Group; far: THREE.Group | null; slick: THREE.Group }> | null = null;
function loadF1Models() {
  if (!f1Models) {
    f1Models = (async () => {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const loader = new GLTFLoader();
      const base = import.meta.env.BASE_URL + "models/f1/";
      const [hi, lo, far, slick] = await Promise.all([
        loader.loadAsync(base + "f1_2025_hi.glb"),
        loader.loadAsync(base + "f1_2025_lo.glb"),
        // baked by scripts/models/make-far-lod.mjs; without it the rivals keep the full shell
        loader.loadAsync(base + "f1_2025_far.glb").catch(() => null),
        loader.loadAsync(base + "slick.glb"),
      ]);
      return { hi: hi.scene, lo: lo.scene, far: far?.scene ?? null, slick: slick.scene };
    })().catch((error) => {
      console.warn("2025 car model load failed", error);
      throw error;
    });
  }
  return f1Models;
}

// Apex keeps the black/gold panel from the earlier design; every other team gets its own
// primary on the bodywork, secondary on the small painted parts and accent on the details.
function f1BodyMaterial(team: CarLook, second: boolean, apx: boolean, player: boolean) {
  const primary = second ? team.accent : team.primary;
  const m = player
    ? new THREE.MeshPhysicalMaterial({ color: primary, roughness: 0.30, metalness: 0.14, clearcoat: 0.86, clearcoatRoughness: 0.10, ior: 1.5, envMapIntensity: 1.12, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({ color: primary, roughness: 0.26, metalness: 0.34, envMapIntensity: 1.04, side: THREE.DoubleSide });
  if (!apx) return m;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSecond = { value: new THREE.Color(team.secondary) };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vF1P;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvF1P = position;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uSecond; varying vec3 vF1P;")
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  float band = (1.0 - smoothstep(0.28, 0.36, abs(vF1P.x))) * smoothstep(0.02, 0.09, vF1P.y);
  diffuseColor.rgb = mix(diffuseColor.rgb, uSecond, band);
}`);
  };
  m.customProgramCacheKey = () => "f1-apex-body";
  return m;
}

const ringGeo: Record<number, THREE.RingGeometry> = {};
function compoundRing(side: number) {
  if (!ringGeo[side]) {
    const g = new THREE.RingGeometry(0.236, 0.352, 56, 1);
    g.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
    ringGeo[side] = g;
  }
  return ringGeo[side];
}

export function buildCar(team: CarLook, num: number, player = false, seat = 0): CarRig {
  const g = carGeometry();
  const m = sharedMat();
  const second = seat === 1;
  const apx = (team.livery ?? team.name) === "APX GP";
  // the clearcoat paint is kept for the player's car only: a field of twenty clearcoat cars is
  // what made a pack cost more than a lone lap
  const paint = liveryMaterial(team.primary, team.secondary, team.livery ?? team.name, num, second ? team.accent : null, !player);
  // Rival cars get a lightweight clearcoat for visual consistency without the performance cost
  const plain: THREE.Material = player
    ? new THREE.MeshPhysicalMaterial({ color: team.primary, roughness: 0.21, metalness: 0.36, clearcoat: 1, clearcoatRoughness: 0.045, ior: 1.55, specularIntensity: 1, envMapIntensity: 1.15, side: THREE.DoubleSide })
    : new THREE.MeshPhysicalMaterial({ color: team.primary, roughness: 0.21, metalness: 0.38, clearcoat: 0.3, clearcoatRoughness: 0.15, envMapIntensity: 1.08, side: THREE.DoubleSide });
  const accent: THREE.Material = player
    ? new THREE.MeshPhysicalMaterial({ color: second ? team.accent : team.secondary, roughness: 0.23, metalness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06, ior: 1.55, envMapIntensity: 1.12, side: THREE.DoubleSide })
    : new THREE.MeshPhysicalMaterial({ color: second ? team.accent : team.secondary, roughness: 0.24, metalness: 0.32, clearcoat: 0.3, clearcoatRoughness: 0.15, envMapIntensity: 1.05, side: THREE.DoubleSide });
  const helmet: THREE.Material = player
    ? new THREE.MeshPhysicalMaterial({ color: second ? team.accent : team.helmet, roughness: 0.2, metalness: 0.12, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.1 })
    : new THREE.MeshPhysicalMaterial({ color: second ? team.accent : team.helmet, roughness: 0.2, metalness: 0.12, clearcoat: 0.3, clearcoatRoughness: 0.15, envMapIntensity: 1 });
  const stripe = new THREE.MeshStandardMaterial({ color: second ? team.secondary : team.primary, roughness: 0.3 });
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const casters: THREE.Mesh[] = [];
  const shellInner: THREE.Object3D[] = [];
  // Cars carry no shadow of any kind: the game renders without a shadow map by design and a
  // ground blob under a car is the same thing on screen. Kept as an invisible placeholder so the
  // rig shape stays the same for the engine.
  const shadow = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ visible: false }));
  shadow.visible = false;
  root.add(shadow);
  const add = (parent: THREE.Object3D, geo: G, mat: THREE.Material, shadow = true) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = shadow;
    parent.add(mesh);
    return mesh;
  };
  const shell = new THREE.Group();
  body.add(shell);
  add(shell, g.body.paint, paint);
  add(shell, g.body.carbon, m.carbon);
  add(shell, g.body.dark, m.dark, false);
  add(shell, g.body.metal, m.metal, false);
  add(shell, g.body.glass, m.glass, false);
  // The supplied 2025 shell has its own halo. The procedural hoop is hidden and the supplied one
  // is parented to this group, so the cockpit view still removes it with one visibility toggle.
  const haloMesh = add(body, g.body.halo, m.carbon, false);
  const halo = new THREE.Group();
  body.add(halo);
  halo.add(haloMesh);
  const cockpitHalo = new THREE.Group();
  cockpitHalo.visible = false;
  // Dashboard-only cockpit interior: the supplied shell is a closed, painted body, so from the
  // driver's eye its own inner surface read as an orange tunnel and the front tyres showed
  // through the sidepods. A real cockpit is a dark carbon tub, so the dashboard view gets one:
  // floor, dashboard cowl, side padding and the headrest bulkhead. Player car only, and only
  // while that camera is selected.
  const cockpitInterior = new THREE.Group();
  cockpitInterior.visible = false;
  body.add(cockpitInterior);
  if (player) {
    // Matte carbon for the tub floor and dash, so the lower screen reads as woven composite
    // rather than a flat grey plane, and a softer padded finish for the side bolsters.
    const tubMat = (m.carbon as THREE.MeshPhysicalMaterial).clone();
    tubMat.color.setHex(0x050609);
    tubMat.roughness = 0.72;
    tubMat.metalness = 0.1;
    tubMat.clearcoat = 0.18;
    tubMat.envMapIntensity = 0.1;
    const padMat = new THREE.MeshStandardMaterial({ color: 0x080a0d, roughness: 0.94, metalness: 0.02, envMapIntensity: 0.06, side: THREE.DoubleSide });
    // Floor and the dashboard cowl the wheel sits behind. The cowl's top edge is what the
    // cockpit view sees below the road, so it is kept just under the wheel hub.
    const floor = plate([[-0.62, 0.575], [1.02, 0.575], [1.02, 0.605], [-0.62, 0.605]], 0.62, 0, 0.002);
    const cowl = loft([
      { z: 0.60, w: 0.36, h: 0.20, y: 0.66, p: 4.5, b: 5 },
      { z: 0.78, w: 0.35, h: 0.17, y: 0.675, p: 4.5, b: 5 },
      { z: 0.98, w: 0.31, h: 0.12, y: 0.665, p: 4.5, b: 5 },
    ], 24);
    // Side padding: a tall soft block down each side of the tub, angled out toward the top.
    const sides: G[] = [];
    for (const sx of [1, -1]) {
      sides.push(plate(rounded([[-0.55, 0.59, 0.04], [0.90, 0.59, 0.04], [0.92, 0.70, 0.035], [0.55, 0.76, 0.035], [-0.4, 0.79, 0.04], [-0.55, 0.73, 0.04]]), 0.065, sx * 0.39));
    }
    // Rear bulkhead behind the seat and the crash-pad roll above the driver's shoulders.
    const rear = box(0.66, 0.52, 0.07, 0, 0.86, -0.5);
    // The floor and cowl are unlit near-black: they sit in the driver's shadow, and a lit grey
    // carbon plane there read as light grey plastic rather than the dark tub of a real cockpit.
    const floorMat = new THREE.MeshBasicMaterial({ color: 0x0a0c11 });
    add(cockpitInterior, merge([floor, cowl]), floorMat, false);
    add(cockpitInterior, merge(sides), padMat, false);
    add(cockpitInterior, merge([rear]), tubMat, false);
  }
  if (player) {
    const finish = new THREE.MeshStandardMaterial({color:0x111317,roughness:0.61,metalness:0.08,envMapIntensity:0.32,side:THREE.DoubleSide});
    const canopy = dashboardCanopy();
    const roof = new THREE.BufferGeometry();
    roof.setAttribute("position",new THREE.Float32BufferAttribute(canopy.positions,3));
    roof.setIndex(canopy.indices);
    roof.computeVertexNormals();
    const [jx,jy,jz] = canopy.joint;
    const pillar = tube([V(0,0.72,1.18),V(0,0.88,1.10),V(jx,jy,jz)],0.016,20,12);
    const joint = new THREE.SphereGeometry(1,12,8).scale(0.017,0.021,0.019).translate(jx,jy,jz);
    add(cockpitHalo,roof,finish,false);
    add(cockpitHalo,merge([pillar,joint]),finish,false);
  }
  root.add(cockpitHalo);
  const driver = [add(body, g.helmet, helmet), add(body, g.visor, m.visor, false), add(body, g.helmetStripe, stripe, false)];
  const tcam = add(body, g.tcam, second ? new THREE.MeshStandardMaterial({ color: 0xf5e400, roughness: 0.4, emissive: 0x2a2600 }) : m.dark, false);
  const detail: THREE.Object3D[] = [...driver, tcam, halo];

  const wingGroup = (parts: { carbon?: G; accent?: G; paint?: G; main?: G }, pivot: THREE.Vector3) => {
    const grp = new THREE.Group();
    grp.position.copy(pivot);
    if (parts.carbon) add(grp, parts.carbon, m.carbon);
    if (parts.accent) add(grp, parts.accent, accent);
    // the rear wing main plane is painted on the Apex car, carbon on everyone else
    if (parts.main) add(grp, parts.main, apx ? accent : m.carbon);
    if (parts.paint) add(grp, parts.paint, plain);
    body.add(grp);
    return grp;
  };
  const wingL = wingGroup(g.wingL, FW_PIVOT);
  const wingR = wingGroup(g.wingR, FW_PIVOT);
  const rearWing = wingGroup(g.rear, RW_PIVOT);
  // only the player's car can open DRS, so the rivals do not carry a flap mesh of their own
  const drsFlap = player ? wingGroup({ accent: g.rearFlap }, REAR_FLAP_PIVOT) : new THREE.Group();
  if (player) softHinge(drsFlap);
  // "APXGP" on the rear wing endplates, as the reference renders letter them. Two small
  // planes, added only to the Apex car and dropped by the distance LOD with the other details.
  if (apx) {
    const endTex = textTexture(256, 96, (ctx) => {
      ctx.fillStyle = "#f2f4f8";
      ctx.font = "800 52px 'Titillium Web', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("APXGP", 128, 52, 236);
    });
    const endMat = new THREE.MeshStandardMaterial({ map: endTex, transparent: true, alphaTest: 0.25, roughness: 0.42, metalness: 0.12, side: THREE.DoubleSide });
    for (const sx of [1, -1]) {
      const plane = new THREE.PlaneGeometry(0.44, 0.16);
      plane.rotateY((sx * Math.PI) / 2);
      const mesh = new THREE.Mesh(plane, endMat);
      mesh.position.set(sx * 0.526, 0.33, 0.06);
      rearWing.add(mesh);
      detail.push(mesh);
    }
  }

  const light = new THREE.Mesh(g.light, (m.light as THREE.MeshStandardMaterial).clone());
  body.add(light);
  // the light's own bloom: a soft red glow on a plane behind it, so the rain light reads from
  // far away and through spray, the way a bright lamp does on camera
  const lightGlow = new THREE.Mesh(
    glowPlane,
    new THREE.MeshBasicMaterial({
      map: rearGlowTexture(), color: 0xff1008, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false,
    }),
  );
  lightGlow.position.set(0, 0.44, -2.8);
  lightGlow.rotation.y = Math.PI;
  lightGlow.visible = false;
  body.add(lightGlow);

  // steering wheel; the player's has a live display
  const wheel = new THREE.Group();
  wheel.position.set(0, 0.808, 0.525);
  wheel.rotation.x = 0.26;
  const spin = new THREE.Group();
  wheel.add(spin);
  const fallbackWheel = new THREE.Group();
  spin.add(fallbackWheel);
  const originalFace = add(fallbackWheel, g.steering.body, m.carbon, false);
  const originalGrips = add(fallbackWheel, g.steering.grips, m.grip, false);
  let display: CarRig["display"] = null;
  if (player) {
    const canvas = document.createElement("canvas");
    // Supersample the live LCD, preserving its original logical layout and dimensions.
    canvas.width = 768; canvas.height = 420;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
    const controls = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1.1, 1, 24).rotateX(Math.PI / 2), new THREE.MeshPhysicalMaterial({roughness: 0.42, metalness: 0.18, clearcoat: 0.28, clearcoatRoughness: 0.25}), 12);
    const buttonPose = new THREE.Object3D();
    let index = 0;
    for (const side of [-1, 1]) {
      for (const [x, y, left, right] of [
        [0.15, 0.058, 0x126847, 0xb72c28], [0.125, 0.05, 0xb36624, 0x1d5ead],
        [0.104, 0.032, 0x343840, 0x7935a8], [0.101, 0.009, 0xdfb830, 0xc5c9cc],
        [0.099, -0.014, 0x2564ae, 0x2465ae], [0.097, -0.037, 0xb3bbbf, 0xaab2bb],
      ]) {
        buttonPose.position.set(side * x, y, -0.019);
        buttonPose.scale.set(0.0075, 0.0075, 0.008);
        buttonPose.updateMatrix();
        controls.setMatrixAt(index, buttonPose.matrix);
        controls.setColorAt(index++, new THREE.Color(side > 0 ? left : right));
      }
    }
    fallbackWheel.add(controls);
    // Knurled rotary encoders and the two metal shift paddles share one mesh per finish.
    const encoders: G[] = [], hardware: G[] = [];
    for (const side of [-1, 1]) {
      const x = side * 0.047, y = -0.052;
      encoders.push(new THREE.CylinderGeometry(0.013, 0.016, 0.012, 24).rotateX(Math.PI / 2).translate(x, y, -0.025));
      hardware.push(box(0.003, 0.009, 0.002, x, y + 0.004, -0.032));
      hardware.push(box(0.032, 0.09, 0.009, side * 0.115, 0.02, 0.032, 0.12, 0, side * 0.16));
      for (const height of [-0.04, 0.048]) {
        hardware.push(new THREE.CylinderGeometry(0.0035, 0.0035, 0.002, 6).rotateX(Math.PI / 2).translate(side * 0.071, height, -0.023));
      }
    }
    add(fallbackWheel, merge(encoders), m.grip, false);
    add(fallbackWheel, merge(hardware), m.metal, false);
    void import("three/examples/jsm/loaders/GLTFLoader.js").then(async ({ GLTFLoader }) => {
      const loader = new GLTFLoader();
      // DeX / LibreCorsa AM26, CC BY 4.0; only the licensed steering asset is used.
      // Its STEER_BASE already uses metre units and faces the driver along -Z.
      try {
        const { scene } = await loader.loadAsync(import.meta.env.BASE_URL + "models/f1/am26-steering-wheel.glb");
        const base = scene.getObjectByName("STEER_BASE");
        const lcd = base?.getObjectByName("steering_wheel_generic_lcd_0");
        if (!(base instanceof THREE.Object3D) || !(lcd instanceof THREE.Mesh)) throw new Error("AM26 steering hierarchy missing");
        if (!root.parent) return;
        // Compute the LCD bounds in the imported hub coordinate system before detaching.
        base.updateWorldMatrix(true, true);
        const inverse = base.matrixWorld.clone().invert();
        lcd.geometry.computeBoundingBox();
        if (!lcd.geometry.boundingBox) throw new Error("AM26 LCD bounds missing");
        const box = lcd.geometry.boundingBox.clone().applyMatrix4(inverse.multiply(lcd.matrixWorld));
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        if (!(size.x > 0.05 && size.y > 0.025 && size.x < 0.2 && size.y < 0.15)) throw new Error("AM26 LCD dimensions unexpected");
        base.removeFromParent();
        base.position.set(0, 0.006, 0);
        base.scale.setScalar(1.14);
        lcd.visible = false;
        const lcdMaterial = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
        const live = new THREE.Mesh(new THREE.PlaneGeometry(size.x, size.y), lcdMaterial);
        live.rotation.y = Math.PI;
        live.position.set(center.x, center.y, box.min.z - 0.0006);
        base.add(live);
        base.traverse(o => {
          if (!(o instanceof THREE.Mesh)) return;
          o.castShadow = false; o.receiveShadow = true;
          // Keep the licensed asset's original maps and material colors. Improve filtering and
          // tame plastic-looking highlights without altering the model or controls.
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const mat of mats) {
            if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
            for (const map of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) {
              if (!map || map instanceof THREE.CompressedTexture) continue;
              map.anisotropy = 16; map.needsUpdate = true;
            }
            mat.roughness = Math.max(0.22, Math.min(0.94, mat.roughness));
            mat.envMapIntensity = 0.95;
            // The licensed wheel ships in a light grey finish that reads as bare plastic in the
            // cockpit. Darken only its bright greys, keeping the button colours as they are.
            const c = mat.color;
            if (c && 0.299 * c.r + 0.587 * c.g + 0.114 * c.b > 0.42 && Math.abs(c.r - c.g) < 0.06 && Math.abs(c.g - c.b) < 0.06) c.multiplyScalar(0.45);
          }
        });
        spin.add(base);
        fallbackWheel.visible = false;
        return;
      } catch (error) { console.warn("AM26 steering unavailable; using original wheel", error); }
      const { scene } = await loader.loadAsync(import.meta.env.BASE_URL + "models/f1/steering.glb");
      const source = scene.getObjectByName("Object_2");
      if (!root.parent || !(source instanceof THREE.Mesh)) return;
      scene.updateMatrixWorld(true);
      const geometry = source.geometry.clone().applyMatrix4(source.matrixWorld);
      // Normalize imported wheel to the existing control/display rig in metres, not an
      // arbitrary source-unit multiplier. A corrupt asset keeps the complete procedural fallback.
      geometry.computeBoundingBox();
      const bounds = geometry.boundingBox;
      if (!bounds) { geometry.dispose(); return; }
      const size = bounds.getSize(new THREE.Vector3());
      if (![size.x, size.y, size.z].every(Number.isFinite) || size.x <= 0 || size.y <= 0) { geometry.dispose(); return; }
      const scale = Math.min(0.36 / size.x, 0.205 / size.y);
      geometry.center().scale(scale, scale, scale).translate(0, 0.006, 0.004);
      add(fallbackWheel, geometry, m.carbon, false);
      originalFace.visible = false;
      originalGrips.visible = false;
    }).catch(error => console.warn("Steering model load failed", error));
    display = { canvas, tex };
    add(fallbackWheel, g.steering.screen, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }), false);
  } else add(fallbackWheel, g.steering.screen, m.screenOff, false);
  // Original procedural racing gloves. Palms, curled fingers and thumb follow the
  // same steering pivot as either wheel asset; sleeves articulate from fixed elbows.
  // Dashboard only, no additional shadow pass, no per-frame geometry allocation.
  const cockpitHands = new THREE.Group();
  cockpitHands.visible = false;
  wheel.add(cockpitHands);
  const handsSpin = new THREE.Group();
  cockpitHands.add(handsSpin);
  const arms: { mesh: THREE.Mesh; elbow: THREE.Vector3; wrist: THREE.Vector3 }[] = [];
  const up = V(0,1,0), spinAxis = V(0,0,1), target = V(0,0,0), direction = V(0,0,0);
  if (player) {
    // Bright racing textile backs, dark grippy palms, cuff seam and curved fingers.
    // The player's hands alone get these meshes; no extra geometry for rival cars.
    const cloth=new THREE.MeshStandardMaterial({color:0xc9f514,roughness:0.82,metalness:0});
    const palmMat=new THREE.MeshStandardMaterial({color:0x17191c,roughness:0.91});
    const suitMat=new THREE.MeshStandardMaterial({color:0x202328,roughness:0.91});
    const seamMat=new THREE.MeshStandardMaterial({color:0x748317,roughness:0.84});
    const armGeo=new THREE.CylinderGeometry(0.027,0.043,1,16,3);
    const ell=(x:number,y:number,z:number,sx:number,sy:number,sz:number)=>
      new THREE.SphereGeometry(1,16,12).scale(sx,sy,sz).translate(x,y,z);
    const backs:G[]=[], palms:G[]=[], seams:G[]=[];
    for(const side of [-1,1]){
      const grip=(x:number,y:number,z:number)=>V(side*x,y,z);
      backs.push(ell(side*0.169,-0.014,-0.052,0.032,0.049,0.024));
      backs.push(ell(side*0.184,-0.060,-0.046,0.029,0.028,0.024));
      for(let n=0;n<4;n++){
        const y=0.026-n*0.019;
        const r=n===3?0.008:0.010;
        // Fingers cross the outside of the grip and curl behind the wheel.
        backs.push(tube([grip(0.177,y,-0.059),grip(0.192,y,-0.037),grip(0.190,y,0.001)],r,10,8));
        palms.push(tube([grip(0.190,y,0.001),grip(0.173,y,0.024),grip(0.153,y,0.016)],r*0.91,10,8));
      }
      backs.push(tube([grip(0.168,0.006,-0.066),grip(0.145,0.035,-0.051),grip(0.132,0.043,-0.025)],0.013,14,10));
      palms.push(ell(side*0.171,-0.012,-0.031,0.023,0.038,0.009));
      seams.push(tube([grip(0.184,0.020,-0.072),grip(0.190,-0.013,-0.073),grip(0.181,-0.044,-0.068)],0.002,12,6));
      seams.push(tube([grip(0.160,-0.059,-0.063),grip(0.181,-0.071,-0.067),grip(0.201,-0.062,-0.056)],0.003,10,8));
      const mesh=add(cockpitHands,armGeo,suitMat,false);
      arms.push({mesh,elbow:grip(0.23,-0.235,-0.29),wrist:grip(0.184,-0.070,-0.048)});
    }
    add(handsSpin,merge(backs),cloth,false);
    add(handsSpin,merge(palms),palmMat,false);
    add(handsSpin,merge(seams),seamMat,false);
  }
  const updateHands = (angle:number) => {
    if (!cockpitHands.visible) return;
    handsSpin.rotation.z = angle;
    for (const arm of arms) {
      target.copy(arm.wrist).applyAxisAngle(spinAxis,angle);
      direction.subVectors(target,arm.elbow);
      arm.mesh.position.copy(arm.elbow).addScaledVector(direction,0.5);
      arm.mesh.scale.y = Math.max(0.001,direction.length());
      arm.mesh.quaternion.setFromUnitVectors(up,direction.normalize());
    }
  };
  body.add(wheel);
  // only the car the camera can sit inside needs its steering wheel: nineteen rivals' wheels are
  // three draws each that no camera in the game ever sees
  if (!player) wheel.visible = false;

  const wheels: THREE.Group[] = [];
  const steer: THREE.Group[] = [];
  const tireMeshes: THREE.Object3D[] = [];
  const band = (m.band as THREE.MeshStandardMaterial).clone();
  WHEELS.forEach((w, k) => {
    const pivot = new THREE.Group();
    pivot.position.set(w.x, w.r, w.z);
    const spinW = new THREE.Group();
    const t = g.tire[k];
    tireMeshes.push(add(spinW, t.tread, m.tire));
    // The sidewall band and the rim/cover are two more draws on every wheel. They matter only
    // close up, so they join the distance LOD instead of being paid for by every rival all race.
    detail.push(add(spinW, t.band, band, false), add(spinW, t.dark, m.drum, false));
    tireMeshes.push(detail[detail.length - 2], detail[detail.length - 1]);
    pivot.add(spinW);
    // one dark mesh per wheel instead of four: rim, cover, nut and drum together
    if (w.front) {
      const d = add(pivot, g.deflector, m.carbon, false);
      d.position.x = Math.sign(w.x) * (w.w / 2 + 0.01);
      detail.push(d);
      tireMeshes.push(d);
    }
    root.add(pivot);
    wheels.push(spinW);
    if (w.front) steer.push(pivot);
  });
  // Brake discs, player only: a circle in the wheel's spin group, facing outboard. It is
  // symmetric around the spin axis, so it stays a disc while the wheel turns; at night the
  // engine lifts its emissive as the brakes heat, and the bloom turns it into a hot ring.
  let brakeMat: THREE.MeshStandardMaterial | null = null;
  if (player) {
    brakeMat = new THREE.MeshStandardMaterial({
      color: 0x1c0f0a, emissive: 0xff3c0c, emissiveIntensity: 0, roughness: 0.42, metalness: 0.45, side: THREE.DoubleSide,
    });
    const discGeo = new THREE.CircleGeometry(0.142, 24);
    discGeo.rotateY(Math.PI / 2);
    WHEELS.forEach((w, k) => {
      const disc = new THREE.Mesh(discGeo, brakeMat as THREE.MeshStandardMaterial);
      disc.position.x = Math.sign(w.x) * (w.w * 0.5 + 0.015);
      disc.castShadow = false;
      disc.receiveShadow = false;
      wheels[k].add(disc);
    });
  }
  // Swap every car onto the supplied 2025 shell once it has loaded. The procedural car is a
  // complete stand-in until then (and if the model is unavailable).
  const lodNear = new THREE.Group(), lodFar = new THREE.Group();
  lodFar.visible = false;
  body.add(lodNear, lodFar);
  const applyF1 = (source: THREE.Group, slick: THREE.Group, farSource: THREE.Group | null) => {
    if (!root.parent) return;
    const get = (name: string) => source.getObjectByName(name) as THREE.Mesh | null;
    const nose = get("body_nose"), paint = get("body_paint"), carbon = get("body_carbon");
    const accent = get("body_accent"), glass = get("body_glass"), steel = get("body_steel"), led = get("body_led");
    if (!nose || !paint || !carbon) return;
    shell.visible = false;
    for (const t of tireMeshes) t.visible = false;
    // the supplied shell carries its own wings; the animated procedural ones are emptied so the
    // engine's damage/DRS code still runs but has nothing to show
    wingL.clear(); wingR.clear(); rearWing.clear(); drsFlap.visible = false;
    for (let i = detail.length - 1; i >= 0; i--) if (tireMeshes.includes(detail[i])) detail.splice(i, 1);
    const bodyMat = f1BodyMaterial(team, second, apx, player);
    // The supplied shell's paint was a flat standard material: fine from 200 m, plastic under a
    // floodlight. The player's car gets the full clearcoat (and a rim sheen); rivals keep the
    // cheaper shader because clearcoat across twenty cars was the most expensive surface on screen.
    // The cockpit view hides this shell entirely and shows the carbon tub instead, so the paint
    // stays as it was for every other camera. Double-sided: the supplied shell has some inward-facing triangles, so a front-face-only
    // paint leaves holes in the bodywork. The cockpit view hides this mesh entirely instead.
    const paintMat = player
      ? new THREE.MeshPhysicalMaterial({ color: apx ? team.secondary : team.primary, roughness: 0.29, metalness: 0.14, clearcoat: 0.85, clearcoatRoughness: 0.10, ior: 1.55, specularIntensity: 1.0, envMapIntensity: 1.12, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color: apx ? team.secondary : team.primary, roughness: 0.24, metalness: 0.36, envMapIntensity: 1.06, side: THREE.DoubleSide });
    const accentMat = player
      ? new THREE.MeshPhysicalMaterial({ color: second ? team.secondary : team.accent, roughness: 0.31, metalness: 0.12, clearcoat: 0.82, clearcoatRoughness: 0.11, ior: 1.5, envMapIntensity: 1.05, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color: second ? team.secondary : team.accent, roughness: 0.28, metalness: 0.30, envMapIntensity: 1.0, side: THREE.DoubleSide });
    if (player) { paintRim(paintMat, 0.03); paintRim(accentMat, 0.03); }
    if (!apx) {
      const stripeCol = second ? team.primary : team.accent === team.primary ? team.secondary : team.accent;
      liveryOverlay(paintMat, stripeCol, player ? "p" : "r");
      if (bodyMat instanceof THREE.MeshStandardMaterial) liveryOverlay(bodyMat, stripeCol, player ? "pn" : "rn");
    }
    const addPart = (src: THREE.Mesh | null, mat: THREE.Material) => {
      if (!src) return null;
      const mesh = src.clone();
      mesh.material = mat;
      mesh.position.copy(src.position);
      lodNear.add(mesh);
      if (mesh.castShadow) casters.push(mesh);
      // the far copy never casts: real car shadows stop at 40 m
      const farPart = farSource?.getObjectByName(src.name) as THREE.Mesh | undefined;
      if (farPart) {
        const lo = farPart.clone();
        lo.material = mat;
        lo.position.copy(farPart.position);
        lo.castShadow = false;
        lodFar.add(lo);
      }
      return mesh;
    };
    const noseMesh = addPart(nose, bodyMat);
    const paintMesh = addPart(paint, paintMat);
    // hide the clones that are actually drawn, not the source meshes they were copied from
    if (player) for (const part of [noseMesh, paintMesh]) if (part) shellInner.push(part);
    addPart(carbon, m.carbon);
    addPart(accent, accentMat);
    addPart(glass, m.glass);
    addPart(steel, m.metal);
    addPart(led, new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff1608, emissiveIntensity: 2.1, roughness: 0.32, side: THREE.DoubleSide }));
    const haloPart = get("halo");
    if (haloPart) { haloMesh.visible = false; halo.add(haloPart.clone()); }
    for (const name of ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"]) {
      const tyre = get(name + "_tyre"), rim = get(name + "_rim");
      const anchor = tyre ?? rim;
      if (!anchor) continue;
      const p = anchor.position;
      const idx = WHEELS.findIndex((w) => Math.sign(w.x) === Math.sign(p.x) && Math.sign(w.z) === Math.sign(p.z));
      if (idx < 0) continue;
      for (const part of [tyre, rim]) {
        if (!part) continue;
        const mesh = part.clone();
        if (player && part === tyre) {
          mesh.geometry = (slick.getObjectByName("slick") as THREE.Mesh).geometry;
          const w = WHEELS[idx];
          mesh.scale.set(w.w, 2 * w.r, 2 * w.r);
          mesh.material = m.tire;
        }
        mesh.position.set(p.x - WHEELS[idx].x, 0, p.z - WHEELS[idx].z);
        if (mesh.material instanceof THREE.MeshStandardMaterial) mesh.material.side = THREE.DoubleSide;
        wheels[idx].add(mesh);
        casters.push(mesh);
        if (part === tyre) {
          // the compound ring on the outer sidewall (red soft, yellow medium, white hard…): the
          // supplied tyre is plain black, and the coloured ring is what makes a tyre read as an
          // F1 tyre from the car-selection reference. Tinted by the same material as before.
          mesh.geometry.computeBoundingBox();
          const bb = mesh.geometry.boundingBox!;
          const r = Math.max(bb.max.y, -bb.min.y) * mesh.scale.y, hw = Math.max(bb.max.x, -bb.min.x) * mesh.scale.x;
          const ring = new THREE.Mesh(compoundRing(Math.sign(p.x)), band);
          ring.scale.setScalar(r / 0.352);
          ring.position.set(mesh.position.x + Math.sign(p.x) * (hw + 0.003), 0, mesh.position.z);
          ring.castShadow = false;
          wheels[idx].add(ring);
          detail.push(ring);
        }
      }
    }
  };
  void loadF1Models().then(({ hi, lo, far, slick }) => applyF1(player ? hi : lo, slick, player ? null : far)).catch(() => {});
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.castShadow) casters.push(m);
  });
  return { root, body, wheels, steer, light, lightGlow, band, halo, wingL, wingR, rearWing, drsFlap, driver, wheel: spin, display, shadow, detail, casters, cockpitHalo, cockpitInterior, cockpitHands, shellInner, updateHands, brakeMat, lod: { near: lodNear, far: lodFar } };
}

// The player's steering wheel screen: rev lights, gear, speed, and a damage warning.
export function drawDisplay(d: NonNullable<CarRig["display"]>, gear: string, speed: number, rpmFrac: number, warn: boolean, lap: number, last: number, best: number, wear: number) {
  const g = d.canvas.getContext("2d")!;
  const W = 256, H = 140;
  g.setTransform(d.canvas.width / W, 0, 0, d.canvas.height / H, 0, 0);
  g.fillStyle = "#05070a";
  g.fillRect(0, 0, W, H);
  const rpmWidth = (W - 16) * (0.08 + 0.92 * rpmFrac);
  g.fillStyle = "#10382c"; g.fillRect(8, 4, W - 16, 10);
  for (let i = 0; i < 16; i++) {
    const x = 8 + i * 15;
    g.fillStyle = i * 15 < rpmWidth ? (i > 12 ? "#ff514b" : i > 8 ? "#fbc54c" : "#16da8d") : "#102027";
    g.fillRect(x, 4, 12, 10);
  }
  g.fillStyle = "#4534ed"; g.fillRect(7, 32, 5, 96);
  const text = (value: string, x: number, y: number, size: number, color: string) => {
    g.fillStyle = color; g.font = "bold " + size + "px sans-serif"; g.fillText(value, x, y);
  };
  g.textAlign = "left"; g.textBaseline = "middle";
  text("LAP " + lap, 8, 24, 10, "#edf5fa");
  text(String(speed), 42, 38, 26, "#8fdcff"); text("kph", 86, 44, 9, "#8fdcff");
  text(gear, 110, 53, 60, "#ffffff");
  const delta = last > 0 && Number.isFinite(best) ? last - best : null;
  text(delta === null ? "—" : (delta >= 0 ? "+" : "") + delta.toFixed(2), 160, 41, 25, "#9be3ff");
  text(warn ? "DAMAGE" : "TYRE", 19, 84, 13, "#df42d9");
  text(Math.round(Math.max(0, 1 - wear) * 100) + "%", 19, 107, 19, "#92dbff");
  text("RPM", 160, 81, 11, "#f0a759");
  text(String(Math.round((6000 + 6000 * rpmFrac) / 50) * 50), 160, 106, 22, "#ffa84e");
  d.tex.needsUpdate = true;
}
