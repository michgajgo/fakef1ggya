import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const b=await chromium.launch();
try {
 const p=await b.newPage();
 await p.goto('http://localhost:5173');
 const result=await p.evaluate(async()=>{
  const {Vision}=await import('/src/game/vision.ts');
  let resolve; let stopped=0;
  navigator.mediaDevices.getUserMedia=()=>new Promise(r=>resolve=r);
  const v=new Vision(), pending=v.start(()=>{}).then(()=>false,e=>e.name==='AbortError');
  v.stop(); resolve({getTracks:()=>[{stop:()=>stopped++}]});
  return {cancelled:await pending,stopped,source:v.video.srcObject,ready:v.state.ready};
 });
 assert.deepEqual(result,{cancelled:true,stopped:1,source:null,ready:false});
 console.log('Pending camera permission: late stream stopped and no recognition started.');
}finally{await b.close();}
