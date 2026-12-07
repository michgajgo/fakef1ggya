// Isolated simulation cost, not display FPS. Same seeded grid and inputs per trial.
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
  });console.log(JSON.stringify(report));await p.close();
 }
}finally{await b.close();}
