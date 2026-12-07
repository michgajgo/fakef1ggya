// Isolated simulation cost, not display FPS. Same seeded grid and inputs per trial.
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const b=await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try {
 for(let trial=0;trial<3;trial++){
  const p=await b.newPage({viewport:{width:640,height:360}});
  await p.addInitScript(()=>{let s=857;Math.random=()=>((s=Math.imul(s,1664525)+1013904223>>>0)/4294967296);});
  await p.goto(`${process.env.F1_DEV_URL||'http://localhost:5173'}/race/monza?control=keyboard&radio=0&metrics=1&autopilot=1&tod=12&weather=clear`);
  await p.waitForFunction(()=>window.__race?.cars.length>10,null,{timeout:120000});
  const report=await p.evaluate(()=>{
   const r=window.__race;cancelAnimationFrame(r.raf);r.startLights(true);
   for(let i=0;i<6000&&r.phase!=='racing';i++)r.step(.002);
   const t=[];for(let j=0;j<150;j++){const a=performance.now();for(let i=0;i<100;i++)r.step(.002);if(j>=25)t.push(performance.now()-a);}
   t.sort((a,b)=>a-b);return {cars:r.cars.length,p50:t[62],p95:t[118],p99:t[123],distance:Math.round(r.player.s),finite:r.cars.every(c=>Number.isFinite(c.s+c.d+c.v)),rails:r.scene.getObjectsByProperty('name','Fence rails').reduce((n,m)=>n+m.count,0)};
  });
  assert.ok(report.finite && report.cars > 10);
  if(trial===0) {
   const drs=await p.evaluate(()=>{
    const r=window.__race, [a,b]=r.cars.filter(c=>!c.player);
    const L=r.track.length, z=r.track.drsZones.reduce((best,q)=>q.len>best.len?q:best);
    for(const c of r.cars) if(c!==a&&c!==b) c.pit='box';
    a.pace=new Float32Array(a.pace.length).fill(90);
    const step=(s,gap=120)=>{
     a.s=s;a.v=50;a.targetV=55;a.d=0;b.s=s+gap;b.v=50;b.d=5;
     r.stepAI(a,.002);return a.drs;
    };
    const first=step(z.a+1);
    const alone=step(L+z.a+1);
    step(L+z.a-90,20);
    const earned=step(L+z.a+1);
    r.rainRate=.8;
    const rain=step(L+z.a+1);
    r.rainRate=0;
    const cleared=step(L+z.a+1);
    const next=step(2*L+z.a+1);
    return {first,alone,earned,rain,cleared,next};
   });
   assert.deepEqual(drs,{first:false,alone:false,earned:true,rain:false,cleared:false,next:false});
   console.log('AI DRS: first lap, detection, wet cancellation and next lap verified');
  }
  console.log(JSON.stringify(report));await p.close();
 }
}finally{await b.close();}
