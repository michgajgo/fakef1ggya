// Bakes public/models/f1/f1_2025_far.glb from f1_2025_lo.glb: the same parts, simplified for
// rivals far from the camera (a car 60 m away is a few dozen pixels wide).
// Run: node scripts/models/make-far-lod.mjs   (needs the meshoptimizer package, a dev dependency of @types/three)
import { readFileSync, writeFileSync } from "node:fs";
import { MeshoptSimplifier } from "meshoptimizer";

const SRC = "public/models/f1/f1_2025_lo.glb", OUT = "public/models/f1/f1_2025_far.glb";
// share of triangles kept per part; small parts are left alone
const KEEP = { body_carbon: 0.16, body_led: 0.12, body_nose: 0.22, body_paint: 0.4, rim: 0.3 };

await MeshoptSimplifier.ready;
const glb = readFileSync(SRC);
const jsonLen = glb.readUInt32LE(12);
const j = JSON.parse(glb.subarray(20, 20 + jsonLen).toString());
const binStart = 20 + jsonLen + 8;
const bin = glb.subarray(binStart, binStart + glb.readUInt32LE(20 + jsonLen));
const COMP = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

const read = (ai) => {
  const a = j.accessors[ai], v = j.bufferViews[a.bufferView], T = COMP[a.componentType], n = SIZE[a.type];
  if (v.byteStride && v.byteStride !== n * T.BYTES_PER_ELEMENT) throw new Error("interleaved data is not handled");
  const off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  return new T(bin.buffer.slice(bin.byteOffset + off, bin.byteOffset + off + a.count * n * T.BYTES_PER_ELEMENT));
};

const out = { accessors: [], bufferViews: [] };
const chunks = [];
let byteLen = 0;
const write = (arr, src, target) => {
  const pad = (4 - (byteLen % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); byteLen += pad; }
  const view = out.bufferViews.push({ buffer: 0, byteOffset: byteLen, byteLength: arr.byteLength, ...(target ? { target } : {}) }) - 1;
  chunks.push(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
  byteLen += arr.byteLength;
  const acc = { bufferView: view, componentType: src.componentType, count: arr.length / SIZE[src.type], type: src.type };
  if (src.normalized) acc.normalized = true;
  if (src.type === "VEC3" && src.componentType === 5126) {
    acc.min = [0, 1, 2].map((k) => Math.min(...arr.filter((_, i) => i % 3 === k)));
    acc.max = [0, 1, 2].map((k) => Math.max(...arr.filter((_, i) => i % 3 === k)));
  }
  return out.accessors.push(acc) - 1;
};

let before = 0, after = 0;
const meshes = j.meshes.map((m) => ({
  name: m.name,
  primitives: m.primitives.map((p) => {
    const idx = Uint32Array.from(read(p.indices));
    const pos = read(p.attributes.POSITION);
    const keep = KEEP[m.name] ?? (m.name.endsWith("_rim") ? KEEP.rim : 1);
    let tri = idx;
    if (keep < 1) {
      const target = Math.max(3, Math.floor((idx.length * keep) / 3) * 3);
      // LockBorder keeps the seams between the separately coloured parts closed
      [tri] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.03, ["Permissive", "Prune"]);
    }
    before += idx.length / 3; after += tri.length / 3;
    if (keep < 1) console.log(`  ${m.name}: ${idx.length / 3} -> ${tri.length / 3}`);
    // keep only the vertices the simplified triangles still use
    const remap = new Int32Array(pos.length / 3).fill(-1);
    let used = 0;
    const nIdx = new Uint32Array(tri.length);
    for (let i = 0; i < tri.length; i++) {
      if (remap[tri[i]] < 0) remap[tri[i]] = used++;
      nIdx[i] = remap[tri[i]];
    }
    const attributes = {};
    for (const [name, ai] of Object.entries(p.attributes)) {
      const src = j.accessors[ai], data = read(ai), n = SIZE[src.type];
      const dst = new data.constructor(used * n);
      for (let v = 0; v < remap.length; v++) if (remap[v] >= 0) for (let k = 0; k < n; k++) dst[remap[v] * n + k] = data[v * n + k];
      attributes[name] = write(dst, src, 34962);
    }
    const small = used < 65536 ? Uint16Array.from(nIdx) : nIdx;
    const indices = write(small, { componentType: small instanceof Uint16Array ? 5123 : 5125, type: "SCALAR" }, 34963);
    return { ...p, attributes, indices };
  }),
}));

const doc = { ...j, meshes, accessors: out.accessors, bufferViews: out.bufferViews, buffers: [{ byteLength: byteLen }] };
let json = Buffer.from(JSON.stringify(doc));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
let body = Buffer.concat(chunks);
body = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4)]);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
const jh = Buffer.alloc(8); jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
const bh = Buffer.alloc(8); bh.writeUInt32LE(body.length, 0); bh.writeUInt32LE(0x004e4942, 4);
writeFileSync(OUT, Buffer.concat([header, jh, json, bh, body]));
console.log(`${OUT}: ${before} -> ${after} triangles, ${(byteLen / 1024).toFixed(0)} KB`);
