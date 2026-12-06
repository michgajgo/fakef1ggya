// DeviceOrientation uses intrinsic Z-X'-Y'' rotations. Relative quaternion twist
// isolates rotation about the phone screen normal, independent of portrait/landscape
// and of the initial angle at which the driver holds the phone.
export type Quaternion = readonly [number, number, number, number];
export function multiply(a: Quaternion, b: Quaternion): Quaternion {
  const [x,y,z,w] = a, [X,Y,Z,W] = b;
  return [w*X+x*W+y*Z-z*Y,w*Y-x*Z+y*W+z*X,w*Z+x*Y-y*X+z*W,w*W-x*X-y*Y-z*Z];
}
export function orientationQuaternion(alpha: number, beta: number, gamma: number): Quaternion {
  const a=alpha*Math.PI/360,b=beta*Math.PI/360,c=gamma*Math.PI/360;
  return multiply(multiply([0,0,Math.sin(a),Math.cos(a)],[Math.sin(b),0,0,Math.cos(b)]),[0,Math.sin(c),0,Math.cos(c)]);
}
export function wheelDegrees(base: Quaternion, current: Quaternion): number | null {
  const [x,y,z,w] = base;
  const q = multiply([-x,-y,-z,w],current);
  // Swing-twist is undefined when the screen is flipped 180 degrees away.
  if (Math.hypot(q[2],q[3]) < 0.1) return null;
  const angle = -2*Math.atan2(q[2],q[3]);
  return Math.atan2(Math.sin(angle),Math.cos(angle))*180/Math.PI;
}
export function steeringValue(degrees: number, range: number) {
  const dead = 1.5;
  return Math.sign(degrees)*Math.min(1,Math.max(0,(Math.abs(degrees)-dead)/(Math.max(dead+1,range)-dead)));
}

// Gravity projected onto the screen plane provides a second steering reference when
// orientation events are coalesced or alpha is unavailable. Reject nearly flat phones.
export function gravityWheelAngle(x: number, y: number): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x,y)<4) return null;
  return Math.atan2(x,-y)*180/Math.PI;
}
export function signedAngleDelta(a:number,b:number) {
  return ((a-b+540)%360+360)%360-180;
}
