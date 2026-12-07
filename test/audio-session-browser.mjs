// Dev preview integration test. Native WebKit routing/Control Centre require physical hardware.
import assert from 'node:assert/strict';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
try {
  const p = await browser.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  await p.addInitScript(() => {
    window.contexts = []; window.actions = {}; window.starts = 0;
    window.AudioContext = class extends AudioContext { constructor(...args) { super(...args); contexts.push(this); } };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) { ++window.starts; return start.apply(this,args); };
    Object.defineProperty(navigator,'audioSession',{value:{type:'auto'}});
    Object.defineProperty(navigator,'mediaSession',{value:{setActionHandler(k,fn){actions[k]=fn;},setPositionState(...args){this.position=args;}}});
    window.SpeechRecognition = class {constructor(){window.rec=this;} start(){this.onstart?.();} abort(){this.aborted=true;} };
  });
  const url = process.env.F1_DEV_URL || 'http://localhost:5173';
  let fetchSeen, release; const pending = new Promise(ok => fetchSeen=ok), wait = new Promise(ok => release=ok);
  await p.route('**/f1-intro.mp3', async r => { fetchSeen(); await wait; await r.continue(); });
  await p.goto(url, {waitUntil:'domcontentloaded'}); await pending;
  await p.waitForFunction(() => typeof actions.pause === 'function');
  // Pause while the theme is still downloading; a stale completion may not start any source.
  await p.evaluate(() => actions.pause()); release();
  const openAudioSettings = async (page) => {
    const details = page.locator('details', { hasText: '오디오 설정' });
    if (!(await details.evaluate((el) => el.open))) await details.locator('summary').click();
  };
  await openAudioSettings(p);
  assert.equal(await p.getByLabel('전체 음량').inputValue(), '100', 'fresh browser starts at audible default volume');
  const on = p.getByRole('button',{name:'배경 음악 켜기'});
  await on.waitFor();
  async function interruptions() {
    await p.evaluate(() => { for (let i=0;i<3;i++) { navigator.mediaDevices.dispatchEvent(new Event('devicechange')); window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow')); document.dispatchEvent(new Event('visibilitychange')); } });
  }
  await interruptions(); await p.waitForLoadState('networkidle');
  assert.deepEqual(await p.evaluate(() => [starts,contexts.every(c=>c.state==='closed'),actions.play,actions.pause,navigator.mediaSession.position,navigator.mediaSession.metadata,navigator.mediaSession.playbackState]),[0,true,null,null,[],null,'none']);
  await p.reload(); await openAudioSettings(p); await on.waitFor(); assert.equal(await p.evaluate(()=>contexts.length),0);
  await on.click(); await p.waitForFunction(()=>starts>0 && contexts.some(c=>c.state==='running'));
  assert.equal(await p.evaluate(()=>navigator.audioSession.type),'ambient');
  // WebKit may expose a suspension without delivering a MediaSession pause action.
  await p.evaluate(async()=>{
    const loaded=performance.getEntriesByType('resource').find(e=>new URL(e.name).pathname==='/src/game/audio.ts');
    const a=await import(loaded.name); const ctx=contexts.at(-1);
    // Simulate WebKit delaying notification until an incoming radio call.
    ctx.onstatechange=null; await ctx.suspend(); a.playWeatherRadio();
  }); await on.waitFor(); await interruptions();
  assert.equal(await p.evaluate(()=>contexts.every(c=>c.state==='closed')),true);
  await on.click(); await p.waitForFunction(()=>contexts.some(c=>c.state==='running'));
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide'))); await interruptions();
  await on.waitFor(); assert.equal(await p.evaluate(()=>contexts.every(c=>c.state==='closed')),true);
  const mic = await p.evaluate(async () => {
    const {TeamRadio}=await import('/src/game/voice.ts'); const r=new TeamRadio(); r.listen();
    const before=navigator.audioSession.type; r.stop(); const after=navigator.audioSession.type;
    r.listen(); rec.onerror({error:'not-allowed'});
    return [before,after,rec.aborted,navigator.audioSession.type,r.status,document.querySelectorAll('audio').length];
  });
  assert.deepEqual(mic,['play-and-record','ambient',true,'ambient','denied',0]); assert.deepEqual(errors,[]);
  const ipad=await browser.newPage();
  await ipad.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'MacIntel'});
    Object.defineProperty(navigator,'maxTouchPoints',{value:5});
    window.mediaClaims=0; window.outputs=[];
    Object.defineProperty(navigator,'mediaSession',{get(){++mediaClaims;return undefined;}});
    window.AudioContext=class extends AudioContext {constructor(...args){super(...args);outputs.push(this);}};
  });
  await ipad.goto(url); await ipad.waitForFunction(()=>outputs.some(c=>c.state==='running'));
  const cycle=()=>ipad.evaluate(async()=>{
    for(let i=0;i<4;i++){navigator.mediaDevices.dispatchEvent(new Event('devicechange'));window.dispatchEvent(new Event('pageshow'));}
    await new Promise(ok=>setTimeout(ok,100)); return [outputs.every(c=>c.state==='closed'),mediaClaims];
  });
  assert.deepEqual(await cycle(),[true,0]);
  await openAudioSettings(ipad);
  await ipad.getByRole('button',{name:'배경 음악 켜기'}).click();
  await ipad.waitForFunction(()=>outputs.some(c=>c.state==='running')); assert.deepEqual(await cycle(),[true,0]);
  console.log('Simulated iPad reconnect: all outputs closed; zero Now Playing API accesses; manual restart passed.');
  console.log('Delayed decode, system pause, persistent mute, explicit re-enable, interruption, page lifecycle and microphone release passed (simulated OS events).');
} finally { await browser.close(); }
