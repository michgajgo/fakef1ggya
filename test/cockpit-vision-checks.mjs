// Static camera framing regression. Does not replace browser/device testing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const engine = read("../src/game/engine.ts");
const model = read("../src/game/carModel.ts");
const vision = read("../src/game/vision.ts");
const mount = engine.match(/dash: \[([^\]]+)\]/);
assert.ok(mount, "dash mount exists");
const [x, y, z, aimY, ahead, fov] = mount[1].split(",").map(Number);
const wheel = model.match(/wheel\.position\.set\(0, ([\d.]+), ([\d.]+)\)/);
assert.ok(wheel);
const wy=Number(wheel[1]), wz=Number(wheel[2]);
assert.ok(y>wy+0.1 && wz-z>0.4, "eye is above and behind the wheel");
assert.equal(x,0);
const pitch=Math.atan2(aimY-y,ahead-z), tan=Math.tan(fov*Math.PI/360);
function screenY(height){
 const dy=height-y,dz=wz-z;
 const up=dy*Math.cos(pitch)-dz*Math.sin(pitch);
 const depth=dy*Math.sin(pitch)+dz*Math.cos(pitch);
 return 0.5-up/(2*depth*tan);
}
const top=screenY(wy+0.10), bottom=screenY(wy-0.10);
assert.ok(top>0.32 && top<0.75 && bottom<1.02, "wheel stays in lower view at neutral steering");
assert.ok(vision.includes("m.t !== this.sentAt"), "stale worker results rejected");
assert.ok(vision.includes("poseInterval"), "pose budget separated from hand tracking");
// Exercise the actual generated canopy vertices, not a hand-picked test point.
const { DASH_EYE, dashboardCanopy } = await import("../src/game/dashboardCanopy.mjs");
assert.deepEqual([x,y,z,aimY,ahead,fov],DASH_EYE);
const {positions,indices}=dashboardCanopy();
assert.ok(positions.every(Number.isFinite) && indices.every(i=>i>=0 && i<positions.length/3));
let haloScreen=-Infinity, minDepth=Infinity;
for(let i=0;i<positions.length;i+=3){
 const X=positions[i],Y=positions[i+1]-y,Z=positions[i+2]-z;
 const depth=Y*Math.sin(pitch)+Z*Math.cos(pitch);
 minDepth=Math.min(minDepth,depth);
 const screenY=0.5-(Y*Math.cos(pitch)-Z*Math.sin(pitch))/(2*depth*tan);
 haloScreen=Math.max(haloScreen,screenY);
}
assert.ok(minDepth>0.65 && haloScreen>=0.29 && haloScreen<=0.31,"canopy stays ahead of eye and covers only upper view");
assert.ok(model.includes("root.add(cockpitHalo)") && model.includes("dashboardCanopy()"),"canopy shares camera chassis coordinate system");
assert.ok(engine.includes("ctx.drawImage(m.backdrop,0,0)") && engine.includes("this.mini = { ctx, path, backdrop"),"static map is cached");
assert.ok(model.includes("color:0xc9f514") && model.includes("color:0x202328"), "contrasting racing gloves and sleeves");
assert.ok(engine.includes("Low-amplitude continuous cockpit vibration"), "speed-driven dash vibration");
assert.ok(model.includes("handsSpin.rotation.z = angle") && model.includes("setFromUnitVectors(up,direction.normalize())") && engine.includes("p.rig.updateHands(p.rig.wheel.rotation.z)"), "gloves follow wheel and articulated sleeves");
assert.ok(engine.includes("p.rig.cockpitHands.visible = insideHead && !this.orbit"), "hands dashboard only");
console.log("cockpit framing static regression passed", {top,bottom,haloScreen});

// Native 240 Hz scheduling regression. This verifies code policy, not GPU throughput.
assert.ok(!engine.includes("paceN"), "no every-other-frame cap");
assert.ok(engine.includes("Math.max(1000 / 240, Math.min(1000 / 60, this.refreshMs))"), "240 Hz frame budget");
assert.ok(!engine.includes("private mirrorRT") && !engine.includes("private renderMirror(") && !engine.includes("hasMirror"), "rear-view renderer is removed entirely");
assert.ok(engine.includes("this.render(this.renderAcc);\n    this.fpsN++"), "FPS counts renders rather than skipped callbacks");
assert.ok(engine.includes("shadowNow - this.miniT >= 50"), "mini map has fixed real-time update interval");
assert.ok(engine.includes("this.stepSeconds = 1 / 500"), "preserve 500 Hz physics");
console.log("native 240 Hz scheduling static checks passed");

const worker = read("../public/mediapipe/vision-worker.js");
const racePage = read("../src/pages/Race.tsx");
// Face-direction tracking was removed completely: nothing may look for it again.
assert.ok(!worker.includes("head"), "the vision worker no longer exports head samples");
assert.ok(!vision.includes("recenterHead") && !vision.includes("headEnabled"), "the tracker no longer tracks the head");
assert.ok(!engine.includes("headLook") && !engine.includes("cameraHead"), "the camera no longer turns with the head");
assert.ok(!racePage.includes("headTracking"), "the race screen has no head-tracking switch");
console.log("head tracking removal checks passed");

// Visor water, drifting clouds, live temperatures, 3D rivals and the WebGPU visor pass.
const world = read("../src/game/world.ts");
const visor = read("../src/game/visor.ts");
const webgpu = read("../src/game/webgpu.ts");
const audio = read("../src/game/audio.ts");
assert.ok(audio.includes("ctx.createPeriodicWave") && audio.includes("this.o1.frequency.setTargetAtTime(f, t"), "original V6 firing-order harmonic audio");
const tires = read("../src/game/tires.ts");
assert.ok(visor.includes("@fragment") && visor.includes("WGSL"), "the visor water is a WGSL pass");
assert.ok(visor.includes('getContext("2d")'), "the visor falls back to the 2D canvas without WebGPU");
assert.ok(webgpu.includes("requestAdapter") && webgpu.includes("requestDevice"), "a WebGPU device is requested defensively");
assert.ok(engine.includes("new Visor(") && engine.includes("this.visor.draw("), "the cockpit draws the visor layer");
assert.ok(world.includes("clouds.rotation.y += dt * 0.0026"), "the cloud deck drifts");
assert.ok(engine.includes("this.surfaceTemp +=") && engine.includes("surfaceTemp: Math.round"), "track temperature is live and on the HUD");
assert.ok(tires.includes("tireTempGrip") && engine.includes("tireTempGrip(c.temp)") && engine.includes("c.temp +="), "tyre temperature feeds grip");
assert.ok(audio.includes("createPanner()") && audio.includes("placeRivals("), "rivals are placed in 3D around the driver");
assert.ok(engine.includes("this.audio.placeRivals("), "the engine feeds the panners every frame");
console.log("visor, clouds, temperature and spatial audio checks passed");

// Black-frame regression guards: single main view must not suffer a black frame.
assert.ok(engine.includes('private postOn = !this.touchDisplay'), 'mobile uses direct framebuffer rendering');
assert.ok(engine.includes('this.postOn = this.postOn && supportsHdr'), 'HDR post requires supported render targets');
assert.ok(!engine.includes("mirrorScene") && !engine.includes("mirrorQuad") && !engine.includes("mirrorCam"), "no rear-view camera or render buffers");
assert.match(engine, /if \(!this\.post \|\| !this\.postOn\) \{[\s\S]*?this\.renderer\.render\(this\.scene, cam\);/, 'direct draw remains available after post failure');
assert.ok(engine.includes('webglcontextrestored') && engine.includes('isContextLost()'), 'context recovery guards');
assert.ok(engine.includes('size.x !== w || size.y !== h || this.renderer.getPixelRatio() !== ratio'), 'unchanged canvas buffers are not reset');
assert.ok(visor.includes('if (!visible) {') && visor.includes('this.canvas.style.visibility = "hidden"'), 'visor hidden outside dashboard');
assert.ok(visor.includes('matchMedia("(pointer: coarse)").matches) this.fallback2d()'), 'mobile visor avoids second GPU context');
assert.ok(visor.includes('if (this.disposed) return;'), 'async visor setup cannot revive a disposed race');
console.log('mobile black-frame and graphics lifecycle checks passed');

// Quality enhancements retain the stable mobile path and 500 Hz clock.
assert.ok(world.includes("Fixed layered distant terrain"), "distant terrain stays fixed instead of drifting with clouds");
assert.ok(world.includes("new THREE.SpotLight") && world.includes("lampClock >= 0.125"), "fixed-budget local lighting");
assert.ok(world.includes("roofs.computeBoundingSphere()"), "batched city roof detail");
assert.ok(model.includes("canvas.width = 768; canvas.height = 420") && model.includes("g.setTransform(d.canvas.width / W"), "live wheel LCD is supersampled with stable layout");
assert.ok(visor.includes("this.drawAccum < (this.gpu ? 1 / 60 : this.coarse ? 1 / 20 : 1 / 30)"), "visor independent refresh budget");
assert.ok(visor.includes("const dpr = this.coarse ? 1 : Math.min(2, window.devicePixelRatio || 1)"), "touch visor draws at CSS resolution");
assert.ok(visor.includes("3 + 36 * on + 54 * on * on"), "rain-dependent droplet density");
assert.ok(engine.includes("8_294_400") && engine.includes("maxTexture / w"), "framebuffer stays within UHD and GPU bounds");
assert.ok(engine.includes("const brakeDemand = c.brake / Math.max"), "combined tyre grip uses actual conditions");
console.log("scenery, wheel, lighting, visor and physics regression checks passed");

// Wet-road reflection shader and graphics stability regressions (source checks, not GPU measurements).
const wetShader = read("../src/game/wetshader.ts");
const panels = read("../src/pages/racePanels.tsx");
const postfx = read("../src/game/postfx.ts");
assert.ok(wetShader.includes("float wsTraceEmitter") && wetShader.includes("sqrt(discriminant)"), "finite emitter ray intersection");
assert.ok(wetShader.includes("reflect(-wsSight, wsSurface)") && wetShader.includes("wsTraceEmitter(vWetP, wsReflect") && wetShader.includes("fixtureLight(vLampA") && wetShader.includes("fixtureLight(vLampB"), "wet road reflects fixture and rear light rays through one shared reflection");
assert.ok(wetShader.includes("wsFilm * falloff") && wetShader.includes("float puddle = wsPuddle"), "reflection and normals use shared wetness masks");
assert.ok(panels.includes('pl-[max(4px,env(safe-area-inset-left))]') && !panels.includes("md:pl-44"), "touch steering aligned left");
assert.ok(audio.includes("ambiencePanners") && audio.includes('pan.panningModel = "HRTF"'), "directional rain ambience");
assert.ok(engine.includes("shadowNow - this.lastAudioSpatial >= 1000 / 60"), "spatial scene sampling independent of 240 Hz rendering");
assert.ok(world.includes("City facade cell") && world.includes("City roof cell"), "bounded city scenery chunks");
assert.ok(engine.includes("r.shadowMap.enabled = false") && engine.includes("r.shadowMap.autoUpdate = false") && !engine.includes("shadowMap.needsUpdate = true"), "dynamic shadows remain disabled");
assert.ok(world.includes("sun.castShadow = false") && !world.includes("Barrier contact AO") && !world.includes("shadowFocus"), "no sun shadow pass or wall contact shadow");
assert.ok(world.includes("gridCache.maxWall + margin"), "scenery clearance checks neighboring chunks");
assert.ok(postfx.includes("pw === this.pixelWidth && ph === this.pixelHeight"), "unchanged HDR buffers not resized");
assert.ok(postfx.includes("new SMAAPass()") && postfx.indexOf("\"aa\"") < postfx.indexOf("\"grade\");"), "HDR path antialiased before the grade");
assert.ok(engine.includes("this.touchDisplay ? 2 : 2.5") && engine.includes("2_560_000"), "phones draw at up to 2x inside a raised mobile pixel budget");
assert.ok(engine.includes("antialias: true") && engine.includes("Math.min(dpr, 1.5)"), "touch gets MSAA and opens at 1.5x its CSS height");
console.log("wet-road rays, spatial audio, touch controls, chunk and shadow checks passed");

// Foreground-only audio regressions. These guard source policy; iPad hardware verification is separate.
const voice = read("../src/game/voice.ts");
assert.ok(audio.includes('document.visibilityState === "visible"') && audio.includes('window.addEventListener("pagehide"'), "audio follows visibility and page lifetime");
assert.ok(!audio.includes('setSessionType("playback")'), "game does not claim long-form media playback");
assert.ok(audio.includes("this.master.gain.setValueAtTime(0, t)") && audio.includes("this.ctx.suspend()"), "background immediately silences and suspends engine");
assert.ok(audio.includes("epoch !== musicEpoch") && audio.includes("ctx !== clipCtx"), "late decode cannot restart a disposed context");
assert.ok(audio.includes("releaseClips()") && audio.includes("stopRadioAudio();") && !audio.includes("new Audio("), "background stops clips without animation frames");
assert.ok(audio.includes('s.setPositionState()') && audio.includes('s.metadata = null'), "clear media session on background");
assert.ok(engine.includes("if (!audioForeground()) { this.last = this.previousRaf = now; return; }") && !engine.includes("this.audio.ctx.resume()"), "background racing cannot resume or create sound events");
assert.ok(voice.includes("if (!this.want || !audioForeground()) return;"), "background mic cannot reopen itself");
assert.ok(racePage.includes("onAudioForeground(active =>") && racePage.includes("radio.stop();\n        keys.current = {};"), "race stops mic and held controls on lock");
console.log("foreground-only iPad audio lifecycle regression checks passed");

// Phone wheel: source guards for transport, camera isolation and stale input.
const phoneWheel = read("../src/lib/phoneWheel.ts");
const phonePage = read("../src/pages/Controller.tsx");
const entry = read("../src/main.tsx");
assert.ok(phoneWheel.includes("iceServers: []") && phoneWheel.includes('a[7] !== "host"'), "direct fast path uses local candidates");
assert.ok(phoneWheel.includes("queueQoSZero: false") && phoneWheel.includes("relayBusy") && phoneWheel.includes("1000/60") && phoneWheel.includes("1000/120"), "encrypted relay fallback with bounded newest-only sends");
assert.ok(phoneWheel.includes("offset-floor>250") && phoneWheel.includes("p.seq<=this.received"), "reject delayed and replayed controller input");
assert.ok(phoneWheel.includes("AES-GCM") && phoneWheel.includes("ECDH") && phoneWheel.includes("HKDF") && phoneWheel.includes("if(!this.approved)return"), "ephemeral key and explicit verification protect short-code pairing");
assert.ok(phoneWheel.includes("ordered: false, maxRetransmits: 0") && phoneWheel.includes("ch.bufferedAmount < 2048"), "avoid stale input backlog");
assert.ok(phoneWheel.includes("now - this.lastPacket < 250") && racePage.includes("r.input.brake = 0.55"), "stale controller cuts throttle and slows car");
assert.ok(racePage.includes('control === "phone"') && racePage.includes("visionRef.current?.stop(); visionRef.current = null;"), "phone mode disables camera tracking");
assert.ok(phonePage.includes("1000 / 60") && phonePage.includes("onPointerCancel") && phonePage.includes("pagehide"), "bounded input cadence and release on cancel/exit");
assert.ok(!phonePage.includes("getUserMedia") && !phonePage.includes("startMusic") && entry.includes("controller"), "controller does not request media or launch music");
console.log("phone wheel direct and relay transport fail-safe source checks passed");

assert.ok(!engine.includes("updateThunder(") && !engine.includes("updateFlash(") && !audio.includes("thunder(power"), "no thunder or lightning scheduling/audio");
assert.ok(engine.includes("One ordered neighbour pass") && engine.includes("rivalLodPressure"), "reduce race AI scanning and stabilize LOD");
assert.ok(world.includes("fanClock >= 1 / 15") && world.includes("instanceMatrix.addUpdateRange"), "bounded crowd update traffic");
assert.ok(engine.includes("this.fps < target * 0.65 ? 0.75 : 1.5"), "earlier adaptive quality response");
console.log("cross-network wheel, quiet rain, and adaptive race performance checks passed");

assert.ok(model.includes("shadow.visible = false") && !model.includes("contactShadowTexture"), "vehicle contact shadows are not rendered");
assert.ok(!engine.includes("setShadowSize(") && !engine.includes("shadowHz"), "no adaptive shadow allocation or update scheduler");

assert.ok(phoneWheel.includes('slice(0, 6)') && phonePage.includes("maxLength={6}") && phonePage.includes('inputMode="numeric"'), "six digit pairing code");
assert.ok(phoneWheel.includes("for(const url of brokers)") && phoneWheel.includes("this.subscribed") && phoneWheel.includes("api.sondahub.com/mqtt"), "parallel discovery with a port-443 relay option");
assert.ok(racePage.includes("phoneRef.current?.approve()") && phonePage.includes("p.onVerify = setVerify"), "explicit matching verification on the two screens");

assert.ok(phonePage.includes("event-driven, no wait") && phonePage.includes("delta > 0.035 ? 1") && phonePage.includes("applyAngle(0, now)") && phonePage.includes("devicemotion"), "low latency gyro and stable first calibration");
assert.ok(racePage.includes("r.input.auto = p.brake < 0.05 && p.throttle < 0.05") && engine.includes("this.input.fastSteer ? 105"), "phone automatic throttle and quicker steering only in phone mode");
assert.ok(phonePage.includes("navigator.vibrate") && racePage.includes("peer?.haptic(impact * intensity, true)") && phoneWheel.includes("receivedVibration"), "collision feedback reaches phone with replay guard");

const view = read("../src/pages/raceView.tsx");
assert.ok(!view.includes("<SteeringWheel") && !view.includes("speed / gear / wheel"),"redundant bottom HUD removed");
assert.ok(world.includes("Time trial racing chevrons") && world.includes("const guide = makeTrialGuide()") && engine.includes("this.world.guide.visible = this.tt"),"chevrons limited to time trial");
assert.ok(engine.includes("THREE.MathUtils.clamp(p.steer, -1, 1) * (0.025 + 0.047 * speedLook)") && engine.includes("cam.rotateY(-this.steerLook"),"bounded steering look, independent of head tracking");
assert.ok(engine.includes("Math.abs(p.v) / 18") && engine.includes("1 - Math.exp(-dt * (activeLook ? 13 : 10))"),"speed-aware, frame-time-based steering look");
for (const fps of [30,60,120,240]) {
  let yaw=0;
  for(let i=0;i<fps;i++) yaw+=(0.072-yaw)*(1-Math.exp(-13/fps));
  assert.ok(yaw>0.0719 && yaw<=0.072,"look converges without overshoot");
  for(let i=0;i<fps;i++) yaw+=(0-yaw)*(1-Math.exp(-10/fps));
  assert.ok(Math.abs(yaw)<0.00001,"look returns smoothly to center");
}
assert.ok(model.includes("slick-rubber-grain-v1") && model.includes("sx * 0.39"),"rubber detail and lowered side padding");
console.log("compact cockpit, time trial chevrons and steering look checks passed");

// Shared asphalt regression: GLSL is compiled at runtime, not by TypeScript.
assert.ok(!/\bRIPPLE_(?:CELL_SIZE|SPEED|SECONDARY_SPEED|SECONDARY_OFFSET)\b/.test(wetShader), "ripple parameters must be defined in GLSL");
const fixture = wetShader.slice(wetShader.indexOf("vec2 fixtureLight("), wetShader.indexOf("#include <roughnessmap_fragment>"));
assert.ok(fixture.includes("float traced = 0.0;") && fixture.includes("wsTraceEmitter(vWetP, refl, fixture"), "fixture reflection declares traced before use");
assert.ok(world.includes('roadMesh.name = "Asphalt racing surface"'), "shared road mesh identifiable");
assert.ok(racePage.includes('if (manual && !padLive)') && racePage.includes('auto = !reverse && brake === 0 && r.phase === "racing"') && racePage.includes('r.input.adaptiveAuto = control === "keyboard"'), "keyboard/touch adaptive speed assist with manual brake priority");
assert.ok(engine.includes("adaptiveSpeedPedals(") && engine.includes('this.input.auto && this.input.adaptiveAuto') && engine.includes("tr.sample(tr.vProfile, c.s + distance)"), "assist reads actual upcoming track speed profile without steering");
assert.ok(audio.includes("this.exhaustNoise.gain.setTargetAtTime") && audio.includes("setPeriodicWave(rivalWave)"), "load dependent exhaust and bandlimited rival engine");
console.log("road shader declarations, throttle assist and engine voice source checks passed");
