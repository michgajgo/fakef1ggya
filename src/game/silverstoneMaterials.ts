import * as THREE from "three";

// Preserve all source geometry, UV sets, colour maps and markings. Add a separate,
// metre-scaled micro-surface UV channel so the original track artwork is untouched.
type Surface = "road" | "grass" | "gravel" | "kerb" | "concrete";
const surface = (name: string): Surface | undefined => {
  if (/^(asphalt|asph_pitlane)/i.test(name)) return "road";
  if (/^grass/i.test(name)) return "grass";
  if (/^sand/i.test(name)) return "gravel";
  if (/^curb/i.test(name)) return "kerb";
  if (/^(jersey|HotelConcrete|NewBridge\.concrete)/i.test(name)) return "concrete";
  return undefined;
};
const profiles: Record<Surface, { period: number; bump: number; roughness: number; seed: number }> = {
  road: { period: 2, bump: 0.008, roughness: 0.90, seed: 1907 },
  grass: { period: 2, bump: 0.024, roughness: 0.97, seed: 321 },
  gravel: { period: 2, bump: 0.035, roughness: 0.94, seed: 741 },
  kerb: { period: 2, bump: 0.004, roughness: 0.82, seed: 918 },
  concrete: { period: 2, bump: 0.006, roughness: 0.88, seed: 131 },
};
function grain(seed: number, kind: Surface, aniso: number) {
  const n = 256, coarse = new Float32Array(n * n), fine = new Float32Array(n * n);
  let state = seed >>> 0;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < fine.length; i++) { fine[i] = rand(); coarse[i] = rand(); }
  const data = new Uint8Array(n * n * 4);
  const radius = kind === "gravel" ? 3 : kind === "grass" ? 2 : 1;
  const at = (x: number, y: number) => coarse[((y + n) % n) * n + (x + n) % n];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    const smooth = (at(x, y) * 4 + at(x - radius, y) + at(x + radius, y) + at(x, y - radius) + at(x, y + radius)) / 8;
    const h = Math.round(255 * (0.72 * smooth + 0.28 * fine[i]));
    data.set([h, h, h, 255], i * 4);
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.name = "Silverstone micro relief " + kind;
  t.channel = 3;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}
export function refineSilverstoneMaterials(model: THREE.Group, renderer: THREE.WebGLRenderer, wet: (m: THREE.MeshStandardMaterial) => void) {
  const coarsePointer = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const aniso = Math.min(coarsePointer ? 4 : 8, renderer.capabilities.getMaxAnisotropy());
  const textures = new Map<Surface, THREE.DataTexture>(), seen = new Set<THREE.MeshStandardMaterial>();
  const pos = new THREE.Vector3();
  const geometryUsers = new Map<THREE.BufferGeometry, number>();
  model.traverse((o) => { if (o instanceof THREE.Mesh) geometryUsers.set(o.geometry, (geometryUsers.get(o.geometry) ?? 0) + 1); });
  model.updateMatrixWorld(true);
  model.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = false;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    // Source model has TEXCOORD_0..2. Reserve channel 3 exclusively for micro relief.
    if (mats.some((m) => m instanceof THREE.MeshStandardMaterial && surface(m.name) && !m.normalMap && (!m.bumpMap || m.bumpMap.channel === 3))) {
      const g = o.geometry;
      if (g.getAttribute("position") && !g.getAttribute("uv3")) {
        // A shared source mesh may have different node transforms. Clone before adding world UV.
        const users = geometryUsers.get(g) ?? 1;
        if (users > 1) { o.geometry = g.clone(); geometryUsers.set(g, users - 1); }
        const p = o.geometry.getAttribute("position"), uv = new Float32Array(p.count * 2);
        for (let i = 0; i < p.count; i++) {
          pos.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
          uv[i * 2] = pos.x / 2;
          uv[i * 2 + 1] = pos.z / 2;
        }
        o.geometry.setAttribute("uv3", new THREE.BufferAttribute(uv, 2));
      }
    }
    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      if (seen.has(mat)) continue;
      seen.add(mat);
      for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap]) {
        if (t) t.anisotropy = aniso;
      }
      const k = surface(mat.name);
      if (k) {
        const p = profiles[k];
        mat.metalness = 0;
        mat.roughness = Math.max(mat.roughness, p.roughness);
        if (!mat.normalMap && !mat.bumpMap && o.geometry.getAttribute("uv3")) {
          let t = textures.get(k);
          if (!t) { t = grain(p.seed, k, aniso); textures.set(k, t); }
          mat.bumpMap = t;
          mat.bumpScale = p.bump;
        }
        if (k === "road") { mat.envMapIntensity = 0.7; wet(mat); }
      } else if (/^top2/i.test(mat.name)) {
        // Dry terrain is not chrome.
        mat.metalness = Math.min(mat.metalness, 0.02);
        mat.roughness = Math.max(0.82, mat.roughness);
      } else if (/^(gstands|structures|box1_multimap|tile1|Hotel\.?)\b|^(gstands|structures|box1_multimap|tile1)/i.test(mat.name) && !/(glass|glasses)/i.test(mat.name)) {
        mat.metalness = Math.min(0.25, mat.metalness);
        mat.roughness = Math.max(0.62, mat.roughness);
      } else if (/glass/i.test(mat.name)) {
        mat.roughness = Math.max(0.16, mat.roughness);
        mat.envMapIntensity = 0.72;
      }
      // Source has transparent cut-out tree and fence textures. Alpha-test prevents
      // opaque scenery behind the cutouts from disappearing due to transparent sort order.
      if (/^(trees|fences)/i.test(mat.name) && mat.map && mat.transparent) {
        mat.alphaTest = 0.48;
        mat.transparent = false;
        mat.depthWrite = true;
        mat.alphaToCoverage = true;
      }
      mat.needsUpdate = true;
    }
  });
}
