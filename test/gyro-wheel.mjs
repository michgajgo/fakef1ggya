import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("../src/lib/gyroWheel.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { orientationQuaternion: q, multiply, wheelDegrees, steeringValue, gravityWheelAngle, signedAngleDelta } = await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8, `${a} != ${b}`);
for(const base of [q(0,0,0),q(120,75,22),q(350,-80,-35),q(45,0,90)]) {
  for(const degrees of [-90,-60,-45,-10,0,10,45,60,90]) {
    const a=-degrees*Math.PI/360;
    near(wheelDegrees(base,multiply(base,[0,0,Math.sin(a),Math.cos(a)])),degrees);
  }
  const a=Math.PI/6;
  near(wheelDegrees(base,multiply(base,[Math.sin(a),0,0,Math.cos(a)])),0);
  near(wheelDegrees(base,multiply(base,[0,Math.sin(a),0,Math.cos(a)])),0);
  assert.equal(wheelDegrees(base,multiply(base,[1,0,0,0])),null);
}
near(wheelDegrees(q(359,0,0),q(1,0,0)),-2);
near(gravityWheelAngle(0,-9.81),0); near(gravityWheelAngle(9.81,0),90); near(gravityWheelAngle(-9.81,0),-90);
assert.equal(gravityWheelAngle(0.1,0.1),null); near(signedAngleDelta(-179,179),2); near(signedAngleDelta(179,-179),-2);
near(steeringValue(0,60),0); near(steeringValue(1,60),0); near(steeringValue(60,60),1); near(steeringValue(-90,60),-1);
assert.ok(steeringValue(20,45)>steeringValue(20,90));
const phone=readFileSync(new URL("../src/pages/Controller.tsx",import.meta.url),"utf8");
assert.ok(phone.includes("deviceorientation")&&phone.includes("requestPermission")&&phone.includes("g.needsCenter")&&!phone.includes("wheelMove"));
console.log("Gyro wheel: signed rotation, arbitrary hold angle, swing rejection, wrap, sensitivity and permission guards pass");
