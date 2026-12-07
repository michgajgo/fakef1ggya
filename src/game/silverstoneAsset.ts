import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { gunzip } from "fflate";
const assetRoot=import.meta.env.BASE_URL+"models/silverstone-2024/";
const packedHash="4dececa14c397458594eacc76976e914743bd62c68f0679608cc71b0df0144f7";
const originalHash="e4f3a24f5d59b66c3c42db6f4188b4d544ae652d042765c36e628f17980737d7";
async function sha(b:ArrayBuffer){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),v=>v.toString(16).padStart(2,"0")).join("");}
export async function fetchSilverstonePacked(){
  const response=await fetch(assetRoot+"manifest.json");
  if(!response.ok)throw Error("Silverstone manifest unavailable");
  const m=await response.json() as {format:string;bytes:number;sha256:string;chunks:{file:string;bytes:number}[]};
  if(m.format!=="gzip"||m.bytes!==51463203||m.sha256!==packedHash||m.chunks.length!==35)throw Error("Invalid Silverstone manifest");
  const out=new Uint8Array(m.bytes);
  let offset=0;
  for(let start=0;start<m.chunks.length;start+=4){
    const parts=await Promise.all(m.chunks.slice(start,start+4).map(async p=>{
      if(!/^p[123]-\d{2}\.bin$/.test(p.file)||p.bytes<1||p.bytes>1500000)throw Error("Invalid asset part");
      const r=await fetch(assetRoot+p.file);if(!r.ok)throw Error("Missing "+p.file);
      const b=await r.arrayBuffer();if(b.byteLength!==p.bytes)throw Error("Invalid part length");return new Uint8Array(b);
    }));
    for(const b of parts){out.set(b,offset);offset+=b.length;}
  }
  if(offset!==out.length||await sha(out.buffer)!==packedHash)throw Error("Silverstone compressed hash mismatch");
  return out.buffer;
}
export async function loadSilverstoneModel(){
  const packed=await fetchSilverstonePacked();
  const raw=await new Promise<Uint8Array>((resolve,reject)=>gunzip(new Uint8Array(packed),(e,b)=>e?reject(e):resolve(b)));
  const bytes=new ArrayBuffer(raw.length);new Uint8Array(bytes).set(raw);
  if(bytes.byteLength!==121299684||await sha(bytes)!==originalHash)throw Error("Silverstone GLB hash mismatch");
  const gltf=await new GLTFLoader().parseAsync(bytes,"");
  const angle=0.0236725521, scale=0.999212147, tx=18.7899799, tz=-63.2732451;
  const root=new THREE.Group();
  root.name="Silverstone 2024 model";root.scale.setScalar(1/scale);root.rotation.y=-angle;
  root.position.set(-(Math.cos(angle)*tx-Math.sin(angle)*tz)/scale,0,-(Math.sin(angle)*tx+Math.cos(angle)*tz)/scale);
  root.add(gltf.scene);root.updateMatrixWorld(true);return root;
}

export function disposeSilverstoneModel(root:THREE.Group){const resources=new Set<{dispose():void}>();root.traverse(o=>{if(!(o instanceof THREE.Mesh))return;resources.add(o.geometry);for(const m of Array.isArray(o.material)?o.material:[o.material]){resources.add(m);for(const v of Object.values(m))if(v instanceof THREE.Texture)resources.add(v);}});for(const item of resources)item.dispose();root.removeFromParent();}
