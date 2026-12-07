import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { gunzip } from "fflate";
import raw from "../game/tracks/silverstone.json";

// Provisional alignment from 74 equally spaced existing track samples.
// In game X/Z: model = R(-angle) * game * scale + translation.
// The source GLB already has its node transforms; do not rotate its vertices again.
const angle = 0.0236725521, scale = 0.999212147;
const tx = 18.7899799, tz = -63.2732451;
const packedHash = "4dececa14c397458594eacc76976e914743bd62c68f0679608cc71b0df0144f7";
const originalHash = "e4f3a24f5d59b66c3c42db6f4188b4d544ae652d042765c36e628f17980737d7";
async function digest(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2,"0")).join("");
}
async function unpack(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const b = new Uint8Array(bytes);
  if (b[0] !== 31 || b[1] !== 139) {
    if (bytes.byteLength !== 121299684 || await digest(bytes) !== originalHash) throw new Error("원본 GLB 불일치");
    return bytes;
  }
  if (bytes.byteLength !== 51463203 || await digest(bytes) !== packedHash) throw new Error("압축 파일 불일치");
  const data = await new Promise<Uint8Array>((resolve,reject) => gunzip(b,(err,out) => err ? reject(err) : resolve(out)));
  const result = new ArrayBuffer(data.length); new Uint8Array(result).set(data);
  if (result.byteLength !== 121299684 || await digest(result) !== originalHash) throw new Error("GLB 복원 검증 실패");
  return result;
}
type Surface = "asphalt" | "pit" | "kerb" | "grass" | "gravel" | "other";
function classify(name: string): Surface {
  if (/^asph_pitlane/i.test(name)) return "pit";
  if (/^asphalt/i.test(name)) return "asphalt";
  if (/^curb/i.test(name)) return "kerb";
  if (/^grass/i.test(name)) return "grass";
  if (/^sand/i.test(name)) return "gravel";
  return "other";
}
type Session = { dispose():void; setLap(v:number):void; setView(v:boolean):void; setWet(v:boolean):void };
export default function SilverstonePreview() {
  const host=useRef<HTMLDivElement>(null), session=useRef<Session|null>(null), generation=useRef(0);
  const [status,setStatus]=useState("GLB 또는 압축 파일 선택"), [lap,setLap]=useState(0), [cockpit,setCockpit]=useState(false), [wet,setWet]=useState(false);
  const [busy,setBusy]=useState(false);
  useEffect(()=>()=>{generation.current++;session.current?.dispose();session.current=null;},[]);
  async function open(read:()=>Promise<ArrayBuffer>) {
    const g=++generation.current;setBusy(true);setStatus("파일 검증 및 모델 로딩 중");
    let cleanup:(()=>void)|null=null;
    try {
      const glb=await unpack(await read());
      const parsed=await new GLTFLoader().parseAsync(glb,"");
      const model=parsed.scene;
      const resources=new Set<{dispose():void}>();
      model.traverse(o=>{if(o instanceof THREE.Mesh){resources.add(o.geometry);for(const m of Array.isArray(o.material)?o.material:[o.material]){resources.add(m);for(const v of Object.values(m))if(v instanceof THREE.Texture)resources.add(v);}}});
      cleanup=()=>{for(const item of resources)item.dispose();};
      if(g!==generation.current||!host.current){cleanup();return;}
      session.current?.dispose();
      const scene=new THREE.Scene();scene.background=new THREE.Color(0xb9d9f3);
      const renderer=new THREE.WebGLRenderer({antialias:true});
      renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));renderer.outputColorSpace=THREE.SRGBColorSpace;
      renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.1;
      const camera=new THREE.PerspectiveCamera(61,1,0.1,8000);
      scene.add(new THREE.HemisphereLight(0xd8e9ff,0x77705e,2.2));
      const sun=new THREE.DirectionalLight(0xfff1da,2.5);sun.position.set(800,900,400);scene.add(sun);
      const root=new THREE.Group();
      root.scale.setScalar(1/scale);root.rotation.y=-angle;
      root.position.set(-(Math.cos(angle)*tx-Math.sin(angle)*tz)/scale,0,-(Math.sin(angle)*tx+Math.cos(angle)*tz)/scale);
      root.add(model);scene.add(root);root.updateMatrixWorld(true);
      const road:THREE.Mesh[]=[], roadMats=new Map<THREE.MeshStandardMaterial,{roughness:number;color:THREE.Color}>();
      model.traverse(o=>{
        if(!(o instanceof THREE.Mesh))return;
        o.castShadow=false;o.receiveShadow=false;
        const mats=Array.isArray(o.material)?o.material:[o.material];
        for(const mat of mats){
          if(!(mat instanceof THREE.MeshStandardMaterial))continue;
          if(mat.map)mat.map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
          const type=classify(mat.name);
          if(type==="asphalt"){if(!road.includes(o))road.push(o);roadMats.set(mat,{roughness:mat.roughness,color:mat.color.clone()});}
        }
      });
      const ray=new THREE.Raycaster(), down=new THREE.Vector3(0,-1,0);
      const samples:{x:number;y:number;z:number;hit:boolean}[]=[];
      // Sparse preview height samples. Not a production collision mesh.
      for(let i=0;i<raw.pts.length;i+=40){
        const [x,north]=raw.pts[i];const z=-north;
        ray.set(new THREE.Vector3(x,100,z),down);
        const h=ray.intersectObjects(road,false)[0];
        samples.push({x,y:h?.point.y??0,z,hit:!!h});
      }
      const hitCount=samples.filter(p=>p.hit).length;
      const path=new THREE.CatmullRomCurve3(samples.map(p=>new THREE.Vector3(p.x,p.y+1.15,p.z)),true,"centripetal");
      const canvas=renderer.domElement;host.current.replaceChildren(canvas);
      const orbit=new OrbitControls(camera,canvas);camera.position.set(0,1400,1500);orbit.target.set(0,0,0);orbit.update();
      const resize=()=>{const el=host.current;if(!el)return;const w=Math.max(1,el.clientWidth),h=Math.max(1,el.clientHeight);renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();};
      const observer=new ResizeObserver(resize);observer.observe(host.current);resize();
      let progress=0, onboard=false, raf=0, disposed=false;
      const draw=()=>{if(disposed)return;raf=requestAnimationFrame(draw);if(onboard){camera.position.copy(path.getPointAt(progress));camera.lookAt(path.getPointAt((progress+0.002)%1));}else orbit.update();renderer.render(scene,camera);};
      const disposeModel=cleanup;
      session.current={setLap(v){progress=v;},setView(v){onboard=v;orbit.enabled=!v;if(!v){camera.position.set(0,1400,1500);orbit.target.set(0,0,0);orbit.update();}},setWet(v){for(const [m,d] of roadMats){m.roughness=v?Math.min(d.roughness,.33):d.roughness;m.color.copy(d.color).multiplyScalar(v?.72:1);}},dispose(){disposed=true;cancelAnimationFrame(raf);observer.disconnect();orbit.dispose();renderer.dispose();canvas.remove();disposeModel?.();}};
      cleanup=null;setLap(0);setCockpit(false);setWet(false);draw();
      setStatus("모델 로딩 성공 · 노면 표본 "+hitCount+"/"+samples.length+" · 실험용 시점 검증");
    }catch(err){cleanup?.();if(g===generation.current)setStatus("로드 실패: "+(err instanceof Error?err.message:String(err)));}finally{if(g===generation.current)setBusy(false);}
  }
  return <main style={{minHeight:"100vh",background:"#14181f",color:"white",padding:16}}>
    <h1>Silverstone 2024 · 3D 실험실</h1>
    <p>원본 모델 정렬, 노면 높이 및 시점 확인용. 실제 레이스 물리·충돌은 아직 연결하지 않았습니다.</p>
    <p>모델: Dave Love SketchFab · <a href="https://sketchfab.com/3d-models/silverstone-circuit-2024-layout-bbaf4b12d5244c76998fd44f771fc0b3">원본</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></p>
    <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",margin:"12px 0"}}>
      <input disabled={busy} type="file" accept=".glb,.gz" onChange={e=>{const f=e.currentTarget.files?.[0];if(f)void open(()=>f.arrayBuffer());}}/>
      <button disabled={busy} onClick={()=>void open(async()=>{const response=await fetch(import.meta.env.BASE_URL+"models/silverstone-2024.glb.gz");if(!response.ok)throw new Error("서버 파일 없음");return response.arrayBuffer();})}>서버 파일 불러오기</button>
      <button onClick={()=>{const v=!cockpit;setCockpit(v);session.current?.setView(v);}}>{cockpit?"항공 시점":"주행 시점"}</button>
      <label><input type="checkbox" checked={wet} onChange={e=>{setWet(e.target.checked);session.current?.setWet(e.target.checked);}}/> 젖은 노면 미리보기</label>
      <label>랩 위치 <input type="range" min="0" max="0.999" step="0.001" value={lap} onChange={e=>{const v=Number(e.target.value);setLap(v);session.current?.setLap(v);}}/> {Math.round(lap*5891)}m</label>
    </div>
    <p role="status">{status}</p><div ref={host} style={{height:"65vh",width:"100%",overflow:"hidden",background:"#202833"}}/>
    <p>압축 파일을 <a href="https://drive.google.com/file/d/1zld7i2c1_64S2hq4tsKp8P3rCpBKwfKl/view">Drive</a>에서 내려받아 선택할 수 있습니다. 소유자 접근 필요.</p>
  </main>;
}
