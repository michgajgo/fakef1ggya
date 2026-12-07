import assert from "node:assert/strict";
import * as THREE from "three";
import { DASH_EYE, dashboardCanopy } from "../src/game/dashboardCanopy.mjs";
const [x,y,z,aimY,ahead,fov]=DASH_EYE;
const {positions,indices,joint}=dashboardCanopy();
const geo=new THREE.BufferGeometry();
geo.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
geo.setIndex(indices);
geo.computeVertexNormals();geo.computeBoundingBox();geo.computeBoundingSphere();
assert.ok(geo.boundingBox.min.z>z+0.5);
assert.ok(Number.isFinite(geo.boundingSphere.radius));
const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
const pillar=new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0,.72,1.18),new THREE.Vector3(0,.88,1.1),new THREE.Vector3(...joint)]),20,.016,12,false),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
mesh.updateMatrixWorld(true);pillar.updateMatrixWorld(true);
const ray=new THREE.Raycaster(),ndc=new THREE.Vector2();
for(const aspect of [4/3,16/9,19.5/9,2360/1640]){
 const f=THREE.MathUtils.radToDeg(2*Math.atan(Math.tan(THREE.MathUtils.degToRad(fov/2))*Math.max(1,1.35/aspect)));
 const camera=new THREE.PerspectiveCamera(f,aspect,.025,9000);
 camera.position.set(x,y,z);
 camera.lookAt(x,aimY,ahead);camera.updateMatrixWorld(true);
 const hit=(u,v,objects=[mesh])=>{ray.setFromCamera(ndc.set(u,1-2*v),camera);return ray.intersectObjects(objects,false).length>0;};
 for(const u of [-.97,-.5,0,.5,.97])assert.ok(hit(u,.04),"upper band must cover the top edge at "+aspect+" "+u);
 assert.ok(hit(0,.25),"upper band has a curved center");
 for(const u of [-.96,-.5,-.15,.15,.5,.96])for(const v of [.38,.50,.65,.8])assert.ok(!hit(u,v,[mesh,pillar]),"clear forward view "+aspect+" "+u+" "+v);
 assert.ok(hit(0,.42,[pillar]),"center post stays visible");
}
geo.dispose();mesh.material.dispose();pillar.geometry.dispose();pillar.material.dispose();
console.log("3D canopy bounding volumes and camera raycast checks passed for four aspect ratios");
