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
