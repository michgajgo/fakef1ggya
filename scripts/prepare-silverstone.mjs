import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { Matrix4, Quaternion, Vector3 } from "three";
const dir="public/models/silverstone-2024/";
const manifest=JSON.parse(await readFile(dir+"manifest.json","utf8"));
const hash=b=>createHash("sha256").update(b).digest("hex");
const packed=Buffer.concat(await Promise.all(manifest.chunks.map(async p=>{
 const b=await readFile(dir+p.file);if(b.length!==p.bytes)throw Error("Wrong chunk size "+p.file);return b;
})));
if(packed.length!==51463203||hash(packed)!=="4dececa14c397458594eacc76976e914743bd62c68f0679608cc71b0df0144f7")throw Error("Compressed asset mismatch");
const glb=gunzipSync(packed,{maxOutputLength:121299684});
if(glb.length!==121299684||hash(glb)!=="e4f3a24f5d59b66c3c42db6f4188b4d544ae652d042765c36e628f17980737d7")throw Error("Original asset mismatch");
const jsonSize=glb.readUInt32LE(12),g=JSON.parse(glb.toString("utf8",20,20+jsonSize)),bin=28+jsonSize;
const raw=JSON.parse(await readFile("src/game/tracks/silverstone.json","utf8"));
const n=raw.pts.length,angle=.0236725521,scale=.999212147,tx=18.7899799,tz=-63.2732451;
const inv=new Matrix4().compose(new Vector3(-(Math.cos(angle)*tx-Math.sin(angle)*tz)/scale,0,-(Math.sin(angle)*tx+Math.cos(angle)*tz)/scale),new Quaternion().setFromAxisAngle(new Vector3(0,1,0),-angle),new Vector3(1/scale,1/scale,1/scale));
function readAccessor(i){
 const a=g.accessors[i],b=g.bufferViews[a.bufferView],size={5121:1,5123:2,5125:4,5126:4}[a.componentType],k=a.type==="VEC3"?3:1,offset=bin+(b.byteOffset??0)+(a.byteOffset??0),stride=b.byteStride??size*k;
 const fn={5121:"readUInt8",5123:"readUInt16LE",5125:"readUInt32LE",5126:"readFloatLE"}[a.componentType];
 if(!size||!fn||a.sparse)throw Error("Unsupported accessor");
 return {count:a.count,get:(i,j=0)=>glb[fn](offset+i*stride+j*size)};
}
function kind(name){if(/^asphalt/i.test(name))return 1;if(/^asph_pitlane/i.test(name))return 2;if(/^curb/i.test(name))return 3;if(/^grass/i.test(name))return 4;if(/^sand/i.test(name))return 5;if(/^top2/i.test(name))return 6;if(/^(barriers|tyreswall|jersey|walls2)/i.test(name))return 7;return 0;}
const cell=12,grid=new Map(),wallGrid=new Map();
const key=(x,z)=>x+","+z;
function insert(map,t){const x0=Math.floor(Math.min(t[0],t[3],t[6])/cell),x1=Math.floor(Math.max(t[0],t[3],t[6])/cell),z0=Math.floor(Math.min(t[2],t[5],t[8])/cell),z1=Math.floor(Math.max(t[2],t[5],t[8])/cell);
 for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){const k=key(x,z);let a=map.get(k);if(!a)map.set(k,a=[]);a.push(t);}
}
function visit(i,parent){const node=g.nodes[i];const local=node.matrix?new Matrix4().fromArray(node.matrix):new Matrix4().compose(new Vector3(...(node.translation??[0,0,0])),new Quaternion(...(node.rotation??[0,0,0,1])),new Vector3(...(node.scale??[1,1,1])));const matrix=parent.clone().multiply(local);
 if(node.mesh!==undefined)for(const p of g.meshes[node.mesh].primitives){const k=kind(g.materials[p.material]?.name??"");if(!k||(p.mode??4)!==4)continue;
 const v=readAccessor(p.attributes.POSITION),idx=p.indices===undefined?null:readAccessor(p.indices),pts=new Float32Array(v.count*3),vec=new Vector3();
 for(let q=0;q<v.count;q++){vec.set(v.get(q,0),v.get(q,1),v.get(q,2)).applyMatrix4(matrix);pts.set([vec.x,vec.y,vec.z],q*3);}
 for(let q=0;q<(idx?.count??v.count);q+=3){const a=(idx?idx.get(q):q)*3,b=(idx?idx.get(q+1):q+1)*3,c=(idx?idx.get(q+2):q+2)*3;
 const t=[pts[a],pts[a+1],pts[a+2],pts[b],pts[b+1],pts[b+2],pts[c],pts[c+1],pts[c+2],k];insert(k===7?wallGrid:grid,t);}
 }
 for(const c of node.children??[])visit(c,matrix);
}
for(const node of g.scenes[g.scene??0].nodes)visit(node,inv);
function height(x,z,filter=0){
 const list=grid.get(key(Math.floor(x/cell),Math.floor(z/cell)))??[];let best=null;
 for(const t of list){if(filter&&t[9]!==filter)continue;const ax=t[3]-t[0],az=t[5]-t[2],bx=t[6]-t[0],bz=t[8]-t[2],dx=x-t[0],dz=z-t[2],det=ax*bz-az*bx;if(Math.abs(det)<1e-9)continue;const u=(dx*bz-dz*bx)/det,v=(ax*dz-az*dx)/det;if(u<-1e-6||v<-1e-6||u+v>1.000001)continue;const y=t[1]+u*(t[4]-t[1])+v*(t[7]-t[1]);if(!best||y>best.y)best={y,k:t[9]};}return best;
}
const pts=raw.pts.map(([x,north])=>[x,-north]);
const normals=pts.map((p,i)=>{const a=pts[(i+n-1)%n],b=pts[(i+1)%n],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz);return [dz/l,-dx/l];});
const centers=pts.map(([x,z])=>height(x,z,1));
const hits=centers.filter(Boolean).length;
console.log("Full centreline asphalt hits:",hits,"/",n);
if(hits/n<.99)throw Error("Silverstone alignment below 99% — refusing to activate model");
const elev=centers.map((h,i)=>h?.y??raw.elev[i]);for(let i=0;i<n;i++)if(!centers[i]){let a=1,b=1;while(!centers[(i-a+n)%n])a++;while(!centers[(i+b)%n])b++;elev[i]=(centers[(i-a+n)%n].y*b+centers[(i+b)%n].y*a)/(a+b);}
const round=v=>Math.round(v*100)/100;
const edges=[],barriers=[],surfaceCm=[],surfaceKinds=[];
function wall(x,z,nx,nz,dir,limit){
 const ex=x+nx*dir*limit,ez=z+nz*dir*limit,seen=new Set();let best=limit;
 for(let gx=Math.floor(Math.min(x,ex)/cell);gx<=Math.floor(Math.max(x,ex)/cell);gx++)for(let gz=Math.floor(Math.min(z,ez)/cell);gz<=Math.floor(Math.max(z,ez)/cell);gz++)for(const t of wallGrid.get(key(gx,gz))??[]){if(seen.has(t))continue;seen.add(t);for(const [a,b] of [[0,3],[3,6],[6,0]]){const vx=t[b]-t[a],vz=t[b+2]-t[a+2],rx=t[a]-x,rz=t[a+2]-z,dx=nx*dir,dz=nz*dir,det=dx*vz-dz*vx;if(Math.abs(det)<1e-9)continue;const d=(rx*vz-rz*vx)/det,u=(rx*dz-rz*dx)/det;if(d>2&&d<best&&u>=0&&u<=1)best=d;}}
 return best;
}
for(let i=0;i<n;i++){
 const [x,z]=pts[i],[nx,nz]=normals[i];const cross=d=>height(x+nx*d,z+nz*d),asph=d=>height(x+nx*d,z+nz*d,1);
 const edge=[1,-1].map(dir=>{let d=.5;while(d<=20&&asph(dir*d))d+=.5;return Math.max(2.5,d-.25);});edges.push(edge.map(round));
 barriers.push([1,-1].map((dir,j)=>round(Math.max(edge[j]+1.4,wall(x,z,nx,nz,dir,Math.min(55,edge[j]+30))))));
 const hs=[],ks=[];for(let d=-32;d<=32;d+=4){const h=cross(d);hs.push(Math.round(((h?.y??elev[i])-elev[i])*100));ks.push(h?.k??0);}surfaceCm.push(hs);surfaceKinds.push(ks);
}
const step=raw.official/n;
const pitSamples=[];
for(let s=-440;s<=360;s+=4){const i=((Math.round(s/step)%n)+n)%n,[x,z]=pts[i],[nx,nz]=normals[i];for(const side of [-1,1]){const hits=[];for(let d=edges[i][side===1?0:1]+1;d<=42;d+=1)if(height(x+nx*d*side,z+nz*d*side,2))hits.push(d);if(hits.length>=3)pitSamples.push({s,side,lo:hits[0],hi:hits[hits.length-1]});}}
const side=pitSamples.filter(p=>p.side===1).length>=pitSamples.filter(p=>p.side===-1).length?1:-1;
const sorted=pitSamples.filter(p=>p.side===side);const median=a=>{a.sort((x,y)=>x-y);return a[Math.floor(a.length/2)];};
let pit;
if(sorted.length>30){const first=sorted[0].s,last=sorted.at(-1).s,lo=median(sorted.map(p=>p.lo)),hi=median(sorted.map(p=>p.hi));if(last-first>180&&hi-lo>=3)pit={side,sIn:first-35,sOut:last+35,wall:Math.max(8,lo-1),fast:(lo+hi)/2,box:hi-1,outer:hi+3,boxA:first+30,boxB:last-40};}
console.log("Pit candidates",sorted.length,pit??"unverified; using existing pit logic");
const output={...raw,elev:elev.map(round),ground:elev.map(round),edges,barriers,surfaceCm,surfaceKinds,elevSource:"Silverstone 2024 GLB mesh; 2m longitudinal and 4m lateral samples",...(pit?{pit}:{})};
await writeFile(dir+"physics.json",JSON.stringify(output));
console.log("Silverstone physics generated",n,"cross sections",n*17,"surface samples");
