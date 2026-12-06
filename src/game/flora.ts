import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// Tree shapes built once per circuit and instanced by the thousand. Each comes in two levels:
// `hi` for the cells around the car (several lobes or tiers, baked occlusion, leaf texture
// coordinates) and `lo` for the far cells, close to the old single-shape trees in cost.
// Every geometry spans roughly -1..1 across and -0.5..0.5 (cones) or -1..1 (crowns) in height,
// so the existing instance matrices place them unchanged. All are non-indexed with position,
// normal, uv and color so they can be merged and share one material.

function hash3(x: number, y: number, z: number) {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// spherical texture coordinates around the crown's centre, with the wrap seam fixed per
// triangle so no triangle smears the whole texture across itself
function sphereUv(geo: THREE.BufferGeometry, repeat: number, cy = 0) {
  const p = geo.getAttribute("position");
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (Math.atan2(p.getZ(i), p.getX(i)) / (Math.PI * 2)) * repeat;
    uv[i * 2 + 1] = (p.getY(i) - cy) * repeat * 0.5;
  }
  for (let t = 0; t < p.count; t += 3) {
    const a = uv[t * 2], b = uv[t * 2 + 2], c = uv[t * 2 + 4];
    if (Math.max(a, b, c) - Math.min(a, b, c) > repeat / 2) {
      for (let k = 0; k < 3; k++) if (uv[(t + k) * 2] < 0) uv[(t + k) * 2] += repeat;
    }
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

// a broadleaf crown: overlapping lumpy lobes, normals bent toward the crown's outside so the
// whole tree shades as one soft mass, and the underside and inner folds darker
export function broadleafCrown(hi: boolean) {
  const lobes: [number, number, number, number][] = hi
    ? [[0, 0.12, 0, 0.8], [0.44, -0.12, 0.12, 0.6], [-0.4, -0.08, 0.26, 0.6], [0.06, -0.14, -0.46, 0.62], [-0.08, 0.5, -0.06, 0.52]]
    : [[0, 0, 0, 1]];
  const parts: THREE.BufferGeometry[] = [];
  for (const [ox, oy, oz, r] of lobes) {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.getAttribute("position"), nm = g.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const lobe = Math.sin(8 * x + 4 * y + ox * 9) * Math.cos(7 * z - y + oz * 7);
      const s = r * (1 + 0.16 * lobe);
      p.setXYZ(i, ox + x * s, oy + y * s, oz + z * s);
      // the lobe's own sphere normal: soft, never faceted
      nm.setXYZ(i, x, y, z);
    }
    parts.push(g);
  }
  const geo = parts.length > 1 ? mergeGeometries(parts)! : parts[0];
  parts.forEach((g) => g !== geo && g.dispose());
  const p = geo.getAttribute("position"), nrm = geo.getAttribute("normal");
  const col = new Float32Array(p.count * 3);
  const v = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i), p.getY(i), p.getZ(i));
    const len = v.length();
    n.set(nrm.getX(i), nrm.getY(i), nrm.getZ(i)).multiplyScalar(0.45).addScaledVector(v.clone().normalize(), 0.55).normalize();
    nrm.setXYZ(i, n.x, n.y, n.z);
    // sky occlusion: dark under the crown and deep inside it, bright on the sunny top
    const ao = 0.42 + 0.58 * smooth(-0.85, 0.75, v.y) * (0.55 + 0.45 * smooth(0.45, 1.0, len));
    const jitter = 0.9 + hash3(v.x, v.y, v.z) * 0.2;
    col[i * 3] = ao * jitter * 0.96; col[i * 3 + 1] = ao * jitter; col[i * 3 + 2] = ao * jitter * 0.86;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  sphereUv(geo, 3);
  return geo;
}

// a conifer: stacked drooping skirts with a ragged edge (hi) or one cone (lo)
export function pineCrown(hi: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  const tiers = hi ? 4 : 1;
  for (let k = 0; k < tiers; k++) {
    const t = tiers === 1 ? 0 : k / (tiers - 1);
    const height = hi ? 0.44 - t * 0.08 : 1;
    const bottom = hi ? 1 - t * 0.62 : 1;
    const y0 = hi ? -0.5 + t * 0.62 : -0.5;
    const g = new THREE.ConeGeometry(bottom, height, hi ? 12 : 7, 1, hi && k > 0);
    g.translate(0, y0 + height / 2, 0);
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const rad = Math.hypot(x, z);
      if (rad < 0.02 || !hi) continue;
      // ragged branch tips round the hem, which droops a little past the tier below
      const a = Math.atan2(z, x);
      const rag = 1 + 0.16 * Math.sin(a * 6 + k * 1.9) * (rad / bottom);
      const droop = (rad / bottom) ** 2 * 0.05;
      p.setXYZ(i, x * rag, y - droop, z * rag);
    }
    parts.push(g.index ? g.toNonIndexed() : g);
    if (g.index) g.dispose();
  }
  const geo = parts.length > 1 ? mergeGeometries(parts)! : parts[0];
  parts.forEach((g) => g !== geo && g.dispose());
  shadeByHeight(geo, -0.5, 0.5, 0.48);
  sphereUv(geo, hi ? 4 : 2);
  return geo;
}

// a Mediterranean cypress: a tall flame-shaped column with a lumpy surface
export function cypressCrown(hi: boolean) {
  const profile = [[0, -0.5], [0.55, -0.46], [0.85, -0.28], [0.92, -0.06], [0.78, 0.17], [0.52, 0.34], [0.24, 0.46], [0, 0.5]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const lathe = new THREE.LatheGeometry(hi ? profile : [profile[0], profile[3], profile[7]], hi ? 10 : 6);
  const p = lathe.getAttribute("position");
  if (hi) for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const s = 1 + (hash3(Math.round(x * 50), Math.round(y * 50), Math.round(z * 50)) - 0.5) * 0.18;
    p.setXYZ(i, x * s, y, z * s);
  }
  lathe.computeVertexNormals();
  const geo = lathe.toNonIndexed();
  lathe.dispose();
  shadeByHeight(geo, -0.5, 0.5, 0.5);
  sphereUv(geo, hi ? 3 : 2);
  return geo;
}

// a trunk with a flared root (hi), dark at the foot where the crown shades it
export function trunk(hi: boolean) {
  const g = new THREE.CylinderGeometry(0.2, 0.32, 1, hi ? 7 : 5, hi ? 3 : 1);
  if (hi) {
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y < -0.49) { p.setX(i, p.getX(i) * 1.55); p.setZ(i, p.getZ(i) * 1.55); }
    }
  }
  const geo = g.toNonIndexed();
  g.dispose();
  shadeByHeight(geo, -0.5, 0.5, 0.55);
  return geo;
}

function shadeByHeight(geo: THREE.BufferGeometry, y0: number, y1: number, floor: number) {
  const p = geo.getAttribute("position"), nrm = geo.getAttribute("normal");
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const up = nrm.getY(i);
    const ao = (floor + (1 - floor) * smooth(y0, y1, p.getY(i))) * (up < -0.2 ? 0.7 : 1);
    const j = 0.92 + hash3(p.getX(i), p.getY(i), p.getZ(i)) * 0.16;
    col[i * 3] = ao * j; col[i * 3 + 1] = ao * j; col[i * 3 + 2] = ao * j * 0.92;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
}
