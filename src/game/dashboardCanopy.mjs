// Original dashboard-only 3D canopy, in vehicle coordinates (+Z forward).
// Construct its solid surface from a bounded projected silhouette, never a screen overlay.
// Keep the known working dashboard eye and use the chassis frame, not the sprung shell.
export const DASH_EYE = [0, 0.955, -0.015, 0.24, 6.5, 57];
export function dashboardCanopy() {
  const [,eyeY,eyeZ,aimY,ahead,fov]=DASH_EYE;
  const pitch=Math.atan2(aimY-eyeY,ahead-eyeZ), c=Math.cos(pitch), s=Math.sin(pitch);
  const tan=Math.tan(fov*Math.PI/360);
  const positions=[], indices=[], segments=48;
  const point=(u,screenY,depth)=>{
    const up=(1-2*screenY)*depth*tan;
    return [u*depth*tan*2.7,eyeY+depth*s+up*c,eyeZ+depth*c-up*s];
  };
  // The black band covers the top of the frame and sweeps down toward its middle.
  // The nearest surface is still >0.65m ahead of the camera.
  for(let i=0;i<=segments;i++){
    const u=-1+2*i/segments;
    const edge=0.095+0.205*Math.pow(1-Math.abs(u),1.65);
    const near=0.70+0.08*(1-u*u),far=near+0.075;
    positions.push(...point(u,edge,near),...point(u,-0.23,near),...point(u,edge-0.008,far),...point(u,-0.23,far));
    if(i<segments){
      const a=i*4,b=a+4;
      indices.push(a,a+1,b,b,a+1,b+1,a+2,b+2,a+3,b+2,b+3,a+3,
        a,b,a+2,b,b+2,a+2,a+1,a+3,b+1,b+1,a+3,b+3);
    }
  }
  const end=segments*4;
  indices.push(0,2,1,1,2,3,end,end+1,end+2,end+1,end+3,end+2);
  return { positions, indices, joint:point(0,0.30,0.78) };
}
