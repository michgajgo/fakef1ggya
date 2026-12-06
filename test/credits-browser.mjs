import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
try {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.played=[]; window.contexts=[];
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=function(bytes,ok,fail){return decode.call(this,bytes,buffer=>{buffer._duration=buffer.duration;ok?.(buffer);},fail)};
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){window.played.push(this.buffer?.duration);return start.apply(this,args)};
    window.AudioContext=class extends AudioContext {constructor(...args){super(...args);contexts.push(this)}};
  });
  await page.goto('http://localhost:5173');
  await page.getByRole('link',{name:'제작과정'}).click();
  await page.getByRole('heading',{name:/에쁘 1 시뮬/}).waitFor();
  await page.waitForFunction(()=>played.some(n=>n>370),null,{timeout:30000});
  await page.getByRole('button',{name:'멈추기'}).click();
  assert.equal(await page.locator('.credits-roll').evaluate(el=>getComputedStyle(el).animationPlayState),'paused');
  await page.getByRole('button',{name:'이어보기'}).click();
  assert.equal(await page.locator('.credits-roll').evaluate(el=>getComputedStyle(el).animationPlayState),'running');
  await page.getByRole('button',{name:'전체 보기'}).click();
  assert.equal(await page.getByText('성주현',{exact:true}).count(),2);
  assert.equal(await page.locator('.credits-stage').evaluate(el=>getComputedStyle(el).overflowY),'auto');
  await page.getByRole('button',{name:'제작과정 음악 끄기'}).click();
  assert.equal(await page.getByRole('button',{name:'제작과정 음악 켜기'}).count(),1);
  await page.getByRole('button',{name:'제작과정 음악 켜기'}).click();
  await page.waitForFunction(()=>played.filter(n=>n>370).length>=2);
  await page.getByRole('link',{name:'게임으로'}).click();
  await page.getByRole('link',{name:'제작과정'}).waitFor();
  await page.waitForFunction(()=>contexts.some(c=>c.state==='running'));
  assert.deepEqual(errors,[]);
  console.log('Credits: navigation, song playback, pause, complete view, sound off/on and return passed.');
}finally{await browser.close()}
