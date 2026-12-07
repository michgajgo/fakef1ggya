// Rebuild the exact original GLB from the supplied gzip or 20 MiB parts.
// Run: node scripts/assemble-silverstone.mjs <asset-directory> <output.glb>
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { resolve, dirname } from "node:path";
const root = resolve(process.argv[2] ?? "public/models/silverstone-2024");
const out = resolve(process.argv[3] ?? "public/models/silverstone-2024.glb");
const hash = b => createHash("sha256").update(b).digest("hex");
const expected = "e4f3a24f5d59b66c3c42db6f4188b4d544ae652d042765c36e628f17980737d7";
let packed;
try { packed = await readFile(resolve(root, "silverstone-2024.glb.gz")); }
catch (err) {
  if (err.code !== "ENOENT") throw err;
  const manifest = JSON.parse(await readFile(resolve(root,"silverstone-2024.manifest.json"),"utf8"));
  if (manifest.format !== "gzip-parts-v1" || manifest.sha256 !== expected || manifest.parts.length !== 3) throw new Error("Unexpected manifest");
  const chunks = [];
  for (const [index,p] of manifest.parts.entries()) {
    const name = "silverstone-2024.glb.gz.part" + String(index+1).padStart(2,"0");
    if (p.file !== name) throw new Error("Unexpected part name");
    const b=await readFile(resolve(root,name));
    if (b.length!==p.bytes || hash(b)!==p.sha256) throw new Error("Corrupt part: "+name);
    chunks.push(b);
  }
  packed=Buffer.concat(chunks);
}
const glb = gunzipSync(packed,{maxOutputLength:121299684});
if (glb.length!==121299684 || hash(glb)!==expected || glb.toString("ascii",0,4)!=="glTF" || glb.readUInt32LE(8)!==glb.length) throw new Error("GLB verification failed");
await mkdir(dirname(out),{recursive:true});
await writeFile(out,glb);
console.log("Verified original Silverstone GLB:",out,glb.length,hash(glb));
