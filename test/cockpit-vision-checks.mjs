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
console.log("cockpit framing static regression passed", {top,bottom});

// Native 240 Hz scheduling regression. This verifies code policy, not GPU throughput.
assert.ok(!engine.includes("paceN"), "no every-other-frame cap");
assert.ok(engine.includes("Math.max(1000 / 240, Math.min(1000 / 60, this.refreshMs))"), "240 Hz frame budget");
assert.ok(engine.includes("Math.min(240, Math.max(60, 1000 / this.refreshMs))"), "auxiliary rendering uses native refresh target");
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
