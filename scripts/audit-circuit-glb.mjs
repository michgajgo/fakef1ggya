// Offline audit of a GLB before mapping its geometry onto the game track.
// Usage: node scripts/audit-circuit-glb.mjs "/path/to/model.glb"
import { readFile } from "node:fs/promises";
const path = process.argv[2];
if (!path) throw new Error("Provide a GLB path");
const file = await readFile(path);
if (file.length < 20 || file.toString("ascii", 0, 4) !== "glTF" || file.readUInt32LE(4) !== 2 || file.readUInt32LE(8) !== file.length) throw new Error("Invalid GLB 2.0 header");
const jsonLength = file.readUInt32LE(12);
if (file.readUInt32LE(16) !== 0x4e4f534a || 20 + jsonLength > file.length) throw new Error("Missing GLB JSON chunk");
const model = JSON.parse(file.toString("utf8", 20, 20 + jsonLength));
const rules = [
  [/^asph_pitlane/i, "pit-lane"],
  [/^asphalt/i, "asphalt-candidate"],
  [/^curb/i, "kerb"],
  [/^grass/i, "grass"],
  [/^sand/i, "gravel-or-sand"],
  [/^(barriers|tyreswall|jersey|walls2)/i, "barrier-candidate"],
  [/^(fences|serraglio)/i, "fence-candidate"],
  [/^gstands/i, "grandstand"],
  [/^box[12]/i, "pit-building-candidate"],
  [/^top2/i, "unverified-ground"],
  [/^groove/i, "surface-decal"],
];
const materials = (model.materials ?? []).map((m, index) => ({
  index, name: m.name ?? "", category: rules.find(([re]) => re.test(m.name ?? ""))?.[1] ?? "visual-or-unclassified",
}));
const primitives = (model.meshes ?? []).flatMap((m, mesh) => m.primitives.map(p => ({
  mesh, material: p.material, category: materials[p.material]?.category ?? "unclassified",
  triangles: (p.mode ?? 4) === 4 ? Math.floor((model.accessors?.[p.indices ?? p.attributes.POSITION]?.count ?? 0) / 3) : null,
  localBounds: { min: model.accessors?.[p.attributes.POSITION]?.min, max: model.accessors?.[p.attributes.POSITION]?.max },
})));
console.log(JSON.stringify({
  source: model.asset?.extras, bytes: file.length,
  nodes: model.nodes?.length ?? 0, meshes: model.meshes?.length ?? 0,
  textures: model.textures?.length ?? 0, extensions: model.extensionsUsed ?? [],
  triangles: primitives.reduce((n,p) => n + (p.triangles ?? 0), 0),
  materials, primitives,
  warning: "Name-based candidates only; verify world transforms, geometry, alignment, road boundaries and pit timing before enabling collision or replacing the existing track.",
}, null, 2));
