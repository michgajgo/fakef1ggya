// Static camera framing regression. Does not replace browser/device testing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const engine = readFileSync(new URL("../src/game/engine.ts", import.meta.url), "utf8");
const model = readFileSync(new URL("../src/game/carModel.ts", import.meta.url), "utf8");
const vision = readFileSync(new URL("../src/game/vision.ts", import.meta.url), "utf8");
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

const worker = readFileSync(new URL("../public/mediapipe/vision-worker.js", import.meta.url), "utf8");
const racePage = readFileSync(new URL("../src/pages/Race.tsx", import.meta.url), "utf8");
assert.ok(worker.includes("out.head = L ? [0, 2, 5, 7, 8]"), "head samples reuse pose landmarks in worker");
assert.ok(vision.includes("head = L ? [0, 2, 5, 7, 8]"), "main-thread fallback has head samples");
assert.ok(vision.includes("now - this.headAt < 450"), "stale head samples recenter");
assert.ok(vision.includes("this.recenterHead();"), "existing grip calibration also centers gaze");
assert.ok(engine.includes('mode === "dash" ? this.headLookYaw : 0'), "head tracking limited to dashboard");
assert.ok(racePage.includes('control === "camera" && r.cameraMode === "dash"'), "head tracking independent of keyboard");
console.log("head tracking static regression passed");

assert.ok(worker.includes("if (m.head) out.head"), "worker exports head landmarks only on request");
assert.ok(vision.includes("const wantHead = wantPose && this.headEnabled"), "head extraction only while enabled");
assert.ok(vision.includes("f.t >= this.headEnabledAt"), "reject stale head samples across view changes");
assert.ok(vision.includes("if (wantHead) head = L ?"), "main fallback also gates head extraction");
assert.ok(engine.includes("this.cameraHeadYaw = this.cameraHeadPitch = 0;"), "reset view smoothing when camera changes");
console.log("dashboard-only head tracking checks passed");

// Fast, smooth face-direction look: static policy checks, not a camera test.
assert.ok(vision.includes("this.headYawF.filter(raw.yaw, now)"), "the head yaw passes a one-euro filter");
assert.ok(vision.includes("squash(yaw, 0.012)"), "the look leaves a softly ramped dead zone");
assert.ok(vision.includes("this.headBase.yaw + yaw * k"), "the resting head posture drifts to straight ahead");
assert.ok(engine.includes("1 - Math.exp(-dt * 33)"), "the cockpit look settles within a couple of frames");
assert.ok(engine.includes("Math.max(1400, Math.min(2600"), "the picture starts at 1400-2600 lines");
const postfx = readFileSync(new URL("../src/game/postfx.ts", import.meta.url), "utf8");
assert.ok(postfx.includes("sqrt(clamp(min(mn, 1.0 - mx)"), "the grade sharpens adaptively, not with a fixed unsharp");
console.log("face-direction smoothing and picture checks passed");
