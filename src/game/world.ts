import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Track } from "./track";
import * as T from "./textures";
import * as F from "./flora";
import { TEAMS, type Scenery } from "./circuits";
import { BACKDROPS } from "./backdrops";
import type { SkyState } from "./sky";
import { advanceWetSurface, applyWetRoad, setWetSurface } from "./wetshader";

type SceneryCfg = {
  grass: [string, string]; ground: "grass" | "city" | "sand"; hills: string; leaf: number; gravel: number;
  trees: number; buildings: number; lampGap: number;
};

// The time-trial line belongs to the road ahead, not to the road under the nose: it fades out
// where the car is (so it never paints the tarmac right in front of the camera) and fades back in
// a car length or two ahead, with a slow pulse running along it like the official game's guide.
// The uniforms are shared by every guide strip, so one write a frame moves the fade with the car.
type GuideUniform = { value: THREE.Vector3 };
type GuideClock = { value: number };
function fadeGuide(mat: THREE.MeshBasicMaterial, focus: GuideUniform, clock: GuideClock) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGuideFocus = focus;
    shader.uniforms.uGuideTime = clock;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGuideP;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGuideP = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uGuideFocus;\nuniform float uGuideTime;\nvarying vec3 vGuideP;")
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>
        float guideD = length( vGuideP.xz - uGuideFocus.xz );
        gl_FragColor.a *= smoothstep( 5.5, 21.0, guideD ) * ( 0.84 + 0.16 * sin( guideD * 0.55 - uGuideTime * 5.0 ) );`);
  };
  mat.customProgramCacheKey = () => "guide-fade-v2";
  mat.needsUpdate = true;
  return mat;
}

const SCENERY: Record<Scenery, SceneryCfg> = {
  city: { grass: ["#2c4a26", "#294427"], ground: "city", hills: "#3d4656", leaf: 0x2f5a2c, gravel: 0xa8926a, trees: 380, buildings: 520, lampGap: 28 },
  park: { grass: ["#3a6d28", "#346225"], ground: "grass", hills: "#53704a", leaf: 0x2f5e26, gravel: 0x9c8455, trees: 1500, buildings: 200, lampGap: 40 },
  grass: { grass: ["#3f7027", "#396822"], ground: "grass", hills: "#5a7450", leaf: 0x2f5c26, gravel: 0x9c8455, trees: 900, buildings: 0, lampGap: 52 },
  forest: { grass: ["#33642a", "#2e5c25"], ground: "grass", hills: "#456a40", leaf: 0x27501f, gravel: 0x96804f, trees: 3200, buildings: 0, lampGap: 52 },
  desert: { grass: ["#c9a874", "#c09d69"], ground: "sand", hills: "#a8876a", leaf: 0x5d7a3a, gravel: 0xac9364, trees: 160, buildings: 60, lampGap: 32 },
};

export type World = {
  sun: THREE.DirectionalLight;
  startLights: THREE.MeshStandardMaterial[];
  // time trial only: the yellow line on the tarmac that shows the racing line
  guide: THREE.Mesh;
  update(focus: THREE.Vector3, dt?: number, guideAt?: THREE.Vector3): void;
  setSky(sky: SkyState, wetness: number): void;
  // 0 none .. 1 a full lightning strike: lights the sky dome and the cloud deck
  setFlash(flash: number): void;
  // pit box garage shutter: 0 closed, 1 rolled up. Called every frame for the player's bay.
  setPitDoor(bay: number, open: number): void;
  dispose(): void;
};

export function buildWorld(scene: THREE.Scene, track: Track, renderer: THREE.WebGLRenderer): World {
  const disposables: { dispose(): void }[] = [];
  const keep = <X extends { dispose(): void }>(x: X) => (disposables.push(x), x);
  // Each venue starts from its scenery type, then takes the planting and the ground of the real
  // place from its own backdrop entry.
  const bk = BACKDROPS[track.meta.id] ?? BACKDROPS[track.meta.trackId ?? ""] ?? {};
  const cfg: SceneryCfg = { ...SCENERY[track.meta.scenery] };
  if (bk.trees !== undefined) cfg.trees = bk.trees;
  if (bk.leaf !== undefined) cfg.leaf = bk.leaf;
  const n = track.n, hw = track.hw;
  const fog = new THREE.Fog(0xc9dbea, 400, 2600);
  scene.fog = fog;
  // materials whose glow follows the time of day: [material, glow at night]
  const glows: [THREE.MeshStandardMaterial, number, number][] = [];
  // where the time-trial guide's fade is centred (the player's car), and its pulse clock
  const guideFocus: GuideUniform = { value: new THREE.Vector3() };
  const guideClock: GuideClock = { value: 0 };
  // volumetric cones under the floodlights and the halo around each fixture, built with the
  // procedural circuit
  let lampShafts: THREE.Mesh | null = null;
  let lampShaftMat: THREE.ShaderMaterial | null = null;
  let lampHalo: THREE.Mesh | null = null;
  let lampHaloMat: THREE.ShaderMaterial | null = null;
  // A small fixed light pool illuminates real car/body materials near actual fixtures.
  // No extra shadow maps and no changes to the number of lights during a race.
  const localLamps: THREE.SpotLight[] = [];
  const coarseLighting = matchMedia("(pointer: coarse)").matches;
  const fixturePositions: { x: number; y: number; z: number; tx: number; ty: number; tz: number }[] = [];
  const nearestFixtures = [-1, -1];
  const nearestDistances = [Infinity, Infinity];
  let lampLevel = 0, lampClock = 0;
  const glow = <M extends THREE.MeshStandardMaterial>(m: M, night: number, day = 0) => (glows.push([m, night, day]), m);
  // surfaces that turn darker when it rains: [material, dry roughness, dry colour]
  const wets: [THREE.MeshStandardMaterial, number, THREE.Color][] = [];
  // the crowd along the barriers (assigned below, animated in update)
  let fans: { x: number; y: number; z: number; yaw: number; ph: number; sc: number; flag: boolean }[] = [];
  let fanBody: THREE.InstancedMesh | null = null;
  let fanHead: THREE.InstancedMesh | null = null;
  let fanArm: THREE.InstancedMesh | null = null;
  let fanFlag: THREE.InstancedMesh | null = null;
  let fanCap: THREE.InstancedMesh | null = null;
  let fanClock = 1;
  const fanDummy = new THREE.Object3D();
  // garage shutters that roll up while a car is stopped in that box
  const pitDoors: { mesh: THREE.Mesh; closedY: number; open: number }[] = [];
  // tree cells with a detailed and a cheap set; update() picks one per cell from the car's spot
  const treeLods: { near: THREE.InstancedMesh; far: THREE.InstancedMesh; x: number; z: number }[] = [];
  let treeLodClock = 1, treeLodX = Infinity, treeLodZ = Infinity;
  const wet = <M extends THREE.MeshStandardMaterial>(m: M) => (wets.push([m, m.roughness, m.color.clone()]), m);
  const cx = (track.minX + track.maxX) / 2, cz = (track.minZ + track.maxZ) / 2;
  const span = Math.max(track.maxX - track.minX, track.maxZ - track.minZ);

  // ---------- sky
  const skyGeo = keep(new THREE.SphereGeometry(5000, 32, 16));
  const skyMat = keep(new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, stars: { value: 0 }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color() }, glow: { value: new THREE.Color() }, flash: { value: 0 }, cloudCol: { value: new THREE.Color(0xffffff) }, cover: { value: 0.2 }, cloudA: { value: 0.8 }, time: { value: 0 } },
    // the same tone mapping and output colour space as the lit materials: without this the dome was
    // written as raw linear values and read back differently depending on the render path
    toneMapped: true,
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position.z = gl_Position.w; }",
    fragmentShader: `uniform vec3 top; uniform vec3 hor; uniform float stars; uniform vec3 sunDir; uniform vec3 sunCol; uniform vec3 glow; uniform float flash; varying vec3 vP;
      uniform vec3 cloudCol; uniform float cover; uniform float cloudA; uniform float time;
      float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164)))*43758.5453); }
      float vn(vec2 p){
        vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        float a = h(vec3(i, 0.0)), b = h(vec3(i + vec2(1.0,0.0), 0.0));
        float c2 = h(vec3(i + vec2(0.0,1.0), 0.0)), d = h(vec3(i + vec2(1.0,1.0), 0.0));
        return mix(mix(a, b, f.x), mix(c2, d, f.x), f.y);
      }
      // three octaves is enough for a cloud edge at this distance and keeps the dome cheap
      float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * vn(p); p *= 2.07; a *= 0.5; } return s; }
      void main(){
        float y = max(vP.y, 0.0);
        vec3 dir = normalize(vP);
        // the real sky darkens far faster than linearly away from the horizon, which is what gives
        // a photograph its deep blue overhead instead of a flat wash of pale cyan
        vec3 c = mix(hor, top, pow(y, 0.3));
        // a second, warmer veil of haze right at the skyline
        c = mix(c, hor, pow(1.0 - y, 18.0) * 0.35);
        if (vP.y < 0.0) c = mix(hor, hor * 0.7, min(1.0, -vP.y * 3.0));
        float s = max(dot(dir, sunDir), 0.0);
        float up = smoothstep(-0.07, 0.03, sunDir.y);
        // warm band along the horizon on the sun's side at dawn and dusk
        float az = max(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(sunDir.x, 0.0, sunDir.z))), 0.0);
        float band = pow(1.0 - y, 5.0) * pow(az, 2.5);
        c += glow * band * 0.6;
        // forward scattering: a broad halo around the sun, then the disc itself, bright enough for
        // the bloom in the post chain to bleed
        c += up * (pow(s, 7.0) * glow * 0.5 + pow(s, 160.0) * sunCol * 0.8);
        c += up * smoothstep(0.99955, 0.99988, s) * sunCol * 3.4;
        if (stars > 0.01) { vec3 q = floor(dir*460.0); float st = step(0.9972, h(q)) * (0.6 + 0.4*h(q+1.7)); c += st * smoothstep(0.02, 0.3, y) * stars * vec3(0.95); }
        // the moon, opposite the sun
        float m = max(dot(dir, -sunDir), 0.0);
        c += stars * (smoothstep(0.99985, 0.99992, m) * vec3(0.85, 0.88, 0.95) + pow(m, 300.0) * vec3(0.10, 0.12, 0.18));
        // ---- the cloud deck, painted into the dome itself. The billboards give the big shapes,
        // but between them the sky used to be perfectly clean; a real overcast sky is a
        // continuous sheet with structure, and its edge against the blue is what sells depth.
        if (cover > 0.02) {
          vec2 cuv = dir.xz / max(abs(dir.y) + 0.08, 0.08) * 0.55 + vec2(time * 0.006, time * 0.0035);
          float n = fbm(cuv);
          float lo = 0.66 - 0.36 * cover;
          float cl = smoothstep(lo, lo + 0.22, n) * cloudA * smoothstep(0.01, 0.24, y);
          vec3 lit = cloudCol * (0.80 + 0.5 * n);
          lit += glow * pow(max(dot(dir, sunDir), 0.0), 6.0) * 0.35;
          // the underside is a little darker than the sunlit top, which gives the sheet volume
          lit *= mix(0.88, 1.06, smoothstep(0.0, 0.55, y));
          c = mix(c, lit, cl * 0.92);
        }
        // a strike turns the whole dome a cold, near-white blue for a moment
        c += flash * (0.55 + 0.45 * y) * vec3(0.72, 0.78, 1.0);
        gl_FragColor = vec4(c, 1.0);
        // tone map and encode the dome like every other surface, so it looks the same whether it is
        // drawn straight to the screen or through the post chain's render target
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.renderOrder = -1;
  scene.add(sky);

  // ---------- lights
  const hemi = new THREE.HemisphereLight(0xbcd8ff, 0x4a5a32, 0.9);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = false;
  scene.add(sun, sun.target);
  const sunOffset = new THREE.Vector3(0, 220, 0);
  // A second, shadowless light from the opposite side of the sky stands in for the light that
  // bounces off the ground and the far barriers. Real sunlight never arrives alone: the sky is a
  // huge soft source, and without it the shaded side of a car is flat black. It follows the sky
  // colour, so it turns blue towards dusk and warm under the floodlights, and it costs one
  // unshadowed directional light (no extra pass, no extra map).
  const fill = new THREE.DirectionalLight(0xbcd8ff, 0.3);
  const fillOffset = new THREE.Vector3(0, 130, 0);
  scene.add(fill, fill.target);

  // ---------- ground
  const groundTex = cfg.ground === "city" ? T.concreteTexture("#3a3d44") : cfg.ground === "sand" ? T.concreteTexture("#b89a6c") : T.grassTexture(cfg.grass[0], cfg.grass[1]);
  keep(groundTex);
  groundTex.repeat.set((span + 6000) / 14, (span + 6000) / 14);
  // split into tiles: one huge quad loses depth precision near the camera and shows through the road
  const groundSeg = Math.min(128, Math.ceil((span + 6000) / 60));
  const groundMat = keep(new THREE.MeshStandardMaterial({ map: groundTex, bumpMap: groundTex, bumpScale: 0.18, roughness: 1 }));
  // A second, finer sample of the same lawn, broad lush/dry patches and faint mowing stripes, all
  // in world space: the outfield keeps its texture at distance instead of blurring into flat green.
  if (cfg.ground === "grass" && !track.meta.street) {
    groundMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrassDetail = { value: groundTex };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vGroundPos;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvGroundPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec3 vGroundPos;
          uniform sampler2D uGrassDetail;
          float gnoise(vec2 p){
            vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            float a = fract(sin(dot(i, vec2(41.3, 289.1))) * 43758.5);
            float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(41.3, 289.1))) * 43758.5);
            float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(41.3, 289.1))) * 43758.5);
            float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(41.3, 289.1))) * 43758.5);
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }`)
        .replace("#include <map_fragment>", `#include <map_fragment>
          vec2 gp = vGroundPos.xz;
          vec3 fine = texture2D(uGrassDetail, vMapUv * 4.7).rgb;
          diffuseColor.rgb *= mix(vec3(1.0), fine * 1.18, 0.45);
          float lawnPatch = gnoise(gp * 0.021) * 0.6 + gnoise(gp * 0.07) * 0.4;
          diffuseColor.rgb *= mix(vec3(0.78, 0.84, 0.6), vec3(1.12, 1.07, 0.92), lawnPatch);
          float band = smoothstep(0.46, 0.54, fract(gp.x * 0.045)) - 0.5;
          diffuseColor.rgb *= 1.0 + band * 0.10 * vec3(1.0, 1.04, 0.9);
          // near the car, two octaves of small clump shading sit on top of the blade texture; it
          // fades with distance so the far field stays smooth instead of crawling with noise
          float near = 1.0 - smoothstep(35.0, 150.0, distance(cameraPosition, vGroundPos));
          float clump = gnoise(gp * 1.9) * 0.62 + gnoise(gp * 5.3) * 0.38;
          diffuseColor.rgb *= mix(1.0, 0.70 + 0.60 * clump, near * 0.8);`);
    };
  }
  // The land follows the circuit's real terrain (track.groundAt): the verges meet the road at
  // its own height on every climb and descent, and the valley around it rises and falls with it.
  const G = (x: number, z: number) => (track.meta.model ? 0 : track.groundAt(x, z));
  const groundGeo = keep(new THREE.PlaneGeometry(span + 6000, span + 6000, groundSeg, groundSeg));
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(groundGeo, groundMat);
  // A circuit with its own model brings its own valley floor; this plane only fills the far edge
  ground.position.set(cx, track.meta.model ? -72 : -0.06, cz);
  ground.receiveShadow = true;
  if (track.meta.id !== "silverstone-2024" && track.meta.id !== "silverstone-movie") scene.add(ground);
  if (!track.meta.model) {
    // fine land only where it is seen up close; the far plane carries the same field beyond
    const inPad = 320;
    const ix0 = track.minX - inPad, ix1 = track.maxX + inPad, iz0 = track.minZ - inPad, iz1 = track.maxZ + inPad;
    // the far plane sits a little under the near terrain, so the finer mesh always wins
    const gp = groundGeo.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < gp.count; k++) {
      const x = gp.getX(k) + cx, z = gp.getZ(k) + cz;
      const inside = x > ix0 && x < ix1 && z > iz0 && z < iz1;
      gp.setY(k, G(x, z) - (inside ? 3 : 0.4));
    }
    groundGeo.computeVertexNormals();
    const cell = 10;
    const segX = Math.ceil((ix1 - ix0) / cell), segZ = Math.ceil((iz1 - iz0) / cell);
    const near = keep(new THREE.PlaneGeometry(ix1 - ix0, iz1 - iz0, segX, segZ));
    near.rotateX(-Math.PI / 2);
    near.translate((ix0 + ix1) / 2, 0, (iz0 + iz1) / 2);
    const np = near.attributes.position as THREE.BufferAttribute;
    const nuv = near.attributes.uv as THREE.BufferAttribute;
    for (let k = 0; k < np.count; k++) {
      const x = np.getX(k), z = np.getZ(k);
      np.setY(k, G(x, z));
      // same texture scale and phase as the far plane
      nuv.setXY(k, ((x - cx) / (span + 6000) + 0.5), (0.5 - (z - cz) / (span + 6000)));
    }
    near.computeVertexNormals();
    const land = new THREE.Mesh(near, groundMat);
    land.name = "Terrain";
    land.position.y = -0.06;
    land.receiveShadow = true;
    scene.add(land);
  }

  // ---------- ribbons along the track
  const P = (i: number, d: number, y: number) => {
    const k = ((i % n) + n) % n;
    return [track.px[k] + track.nx[k] * d, track.py[k] + track.bankHeight(k * track.step, d) + y, track.pz[k] + track.nz[k] * d];
  };
  type Strip = { pos: number[]; uv: number[]; col?: number[] };
  const addQuad = (s: Strip, a: number[], b: number[], c: number[], d: number[], uv: number[][], col?: number[][]) => {
    // a b along inner edge (i, i+1), c d along outer edge
    // ground strips must face up whichever side of the track they are on (walls are left as given)
    const ny = (c[2] - a[2]) * (b[0] - a[0]) - (c[0] - a[0]) * (b[2] - a[2]);
    const len = Math.hypot(c[0] - a[0], c[2] - a[2]) * Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (ny < -0.5 * len) {
      [a, c] = [c, a]; [b, d] = [d, b];
      uv = [uv[2], uv[3], uv[0], uv[1]];
      if (col) col = [col[2], col[3], col[0], col[1]];
    }
    s.pos.push(...a, ...c, ...b, ...b, ...c, ...d);
    s.uv.push(...uv[0], ...uv[2], ...uv[1], ...uv[1], ...uv[2], ...uv[3]);
    if (col && s.col) s.col.push(...col[0], ...col[2], ...col[1], ...col[1], ...col[2], ...col[3]);
  };
  const toMesh = (s: Strip, mat: THREE.Material, shadow = true) => {
    const g = keep(new THREE.BufferGeometry());
    g.setAttribute("position", new THREE.Float32BufferAttribute(s.pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(s.uv, 2));
    if (s.col) g.setAttribute("color", new THREE.Float32BufferAttribute(s.col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = shadow;
    scene.add(m);
    return m;
  };
  // Contiguous sections retain their original UVs and vertex attributes. Each can be culled
  // independently by the main camera, mirror or shadow camera without touching the track data.
  const splitStrip = (mesh: THREE.Mesh, name: string, verticesPerSection: number) => {
    const source = mesh.geometry;
    const count = source.getAttribute("position").count;
    for (let from = 0; from < count; from += verticesPerSection) {
      const end = Math.min(count, from + verticesPerSection);
      const geo = keep(new THREE.BufferGeometry());
      for (const [name, attr] of Object.entries(source.attributes)) {
        const array = attr.array.subarray(from * attr.itemSize, end * attr.itemSize);
        geo.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize, attr.normalized));
      }
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const section = new THREE.Mesh(geo, mesh.material);
      section.name = name;
      section.receiveShadow = mesh.receiveShadow;
      section.castShadow = mesh.castShadow;
      scene.add(section);
    }
    scene.remove(mesh);
  };
  const stripSamples = Math.max(1, Math.round(320 / track.step));
  const offsetMat = (m: THREE.Material, units: number) => {
    m.polygonOffset = true; m.polygonOffsetFactor = -units; m.polygonOffsetUnits = -units * 4;
    return keep(m);
  };

  // Static repeats share geometry and materials, with a separate bound per track section.
  type Box = { x: number; y: number; z: number; w: number; h: number; d: number; yaw: number; color: THREE.ColorRepresentation };
  const unitBox = keep(new THREE.BoxGeometry(1, 1, 1));
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const batchBoxes = (name: string, material: THREE.MeshStandardMaterial, boxes: Box[]) => {
    if (!boxes.length) return;
    const mesh = keep(new THREE.InstancedMesh(unitBox, material, boxes.length));
    mesh.name = name;
    boxes.forEach((b, i) => {
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.set(0, b.yaw, 0);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tint.set(b.color));
    });
    mesh.computeBoundingSphere();
    // grandstands, garages and pit furniture throw their own shadow across the apron
    mesh.castShadow = false;
    scene.add(mesh);
  };
  const unitCyl = keep(new THREE.CylinderGeometry(0.5, 0.5, 1, 14));
  const batchCylinders = (name: string, material: THREE.MeshStandardMaterial, boxes: Box[]) => {
    if (!boxes.length) return;
    const mesh = keep(new THREE.InstancedMesh(unitCyl, material, boxes.length));
    mesh.name = name;
    boxes.forEach((b, i) => {
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.set(0, b.yaw, 0);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tint.set(b.color));
    });
    mesh.computeBoundingSphere();
    scene.add(mesh);
  };
  const boxAt = (s: number, lateral: number, y: number, w: number, h: number, d: number, color: THREE.ColorRepresentation): Box => {
    const q = track.pos(s, lateral);
    return { x: q.x, y: q.y + y, z: q.z, w, h, d, yaw: Math.atan2(q.hx, q.hz), color };
  };
  const circuitMetal = keep(new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.1 }));
  const garageCrewMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.82 }));

  // ---------- a circuit that brings its own 3D model: the model is the world
  // Original low-poly chevrons, one static mesh for the entire circuit. The target
  // speed profile supplies braking colours; no texture or extra lighting pass.
  const makeTrialGuide = () => {
    const strip: Strip = {pos:[],uv:[],col:[]};
    const at = (s:number, offset:number) => {
      const q=track.pos(s,track.sample(track.raceD,s)+offset);
      return [q.x,q.y+0.065,q.z];
    };
    const count=Math.max(1,Math.round(track.length/5.5));
    const green=new THREE.Color(0x30f65c), amber=new THREE.Color(0xffc32b), red=new THREE.Color(0xff392f);
    for(let i=0;i<count;i++){
      const s=i*track.length/count;
      const v=track.sample(track.vProfile,s), ahead=track.sample(track.vProfile,s+24);
      const decel=Math.max(0,(v*v-ahead*ahead)/48);
      const color=green.clone().lerp(amber,Math.min(1,decel/5)).lerp(red,Math.max(0,Math.min(1,(decel-5)/7))).toArray();
      // Two joined swept wings, pointing forward along the actual racing line.
      const uv=[[0,0],[1,0],[0,1],[1,1]];
      for(const side of [-1,1]){
        addQuad(strip,at(s,side*0.88),at(s+0.65,side*0.88),at(s+0.85,0),at(s+1.5,0),uv,[color,color,color,color]);
      }
    }
    const mat=fadeGuide(offsetMat(new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:0.88,depthWrite:false,toneMapped:false,side:THREE.DoubleSide}),6) as THREE.MeshBasicMaterial,guideFocus,guideClock);
    const mesh=toMesh(strip,mat,false);
    mesh.name="Time trial racing chevrons";
    mesh.visible=false;
    return mesh;
  };

  // Imola is drawn from the circuit's own model (public/models/imola.glb). The model already holds
  // the tarmac, kerbs, barriers, garages, grandstands, trees and the hills around the valley, so the
  // generator leaves all of that to it and adds only what the race needs: the start gantry and its
  // lights, the grid and finish line, the pit boxes, the pit board and the time-trial guide.
  if (track.meta.model) {
    const guide = makeTrialGuide();

    // ---------- start / finish, grid boxes, gantry (the model's own bridge sits at the same spot)
    const checker = keep(T.checkerTexture());
    const p0 = track.pos(0, 0);
    const yaw0 = Math.atan2(p0.hx, p0.hz);
    const fin = new THREE.Mesh(keep(new THREE.PlaneGeometry(hw * 2, 1.6)), offsetMat(new THREE.MeshStandardMaterial({ map: checker, roughness: 0.6 }), 4));
    fin.rotation.set(-Math.PI / 2, 0, yaw0);
    fin.position.set(p0.x, p0.y + 0.04, p0.z);
    scene.add(fin);
    const gridMat = offsetMat(new THREE.MeshStandardMaterial({ color: 0xf2f2f2 }), 4);
    const gridGeo = keep(new THREE.PlaneGeometry(1.8, 0.25));
    for (let k = 0; k < 20; k++) {
      const p = track.pos(-12 - k * 10, k % 2 ? -3.0 : 3.0);
      const m = new THREE.Mesh(gridGeo, gridMat);
      m.rotation.set(-Math.PI / 2, 0, Math.atan2(p.hx, p.hz));
      m.position.set(p.x, p.y + 0.04, p.z);
      scene.add(m);
    }
    const gantry = new THREE.Group();
    const steel = keep(new THREE.MeshStandardMaterial({ color: 0x2a2d33, metalness: 0.7, roughness: 0.4 }));
    // across the road only: the pit lane is 23 m out here and must stay open
    const wl0 = Math.min(track.wallL[0], hw + 1.4), wr0 = Math.min(track.wallR[0], hw + 1.4);
    const beam = new THREE.Mesh(keep(new THREE.BoxGeometry(wl0 + wr0, 1.4, 0.8)), steel);
    beam.position.set((wl0 - wr0) / 2, 7.2, 0);
    beam.castShadow = false;
    gantry.add(beam);
    for (const x of [wl0, -wr0]) {
      const post = new THREE.Mesh(keep(new THREE.BoxGeometry(0.6, 7.6, 0.6)), steel);
      post.position.set(x, 3.8, 0);
      post.castShadow = false;
      gantry.add(post);
    }
    const startLights: THREE.MeshStandardMaterial[] = [];
    const lampGeo = keep(new THREE.CircleGeometry(0.22, 16));
    for (let k = 0; k < 5; k++) {
      const mat = keep(new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff0000, emissiveIntensity: 0 }));
      startLights.push(mat);
      for (const row of [0, 1]) for (const face of [1, -1]) {
        const l = new THREE.Mesh(lampGeo, mat);
        l.position.set(1.6 - k * 0.8, 7.45 - row * 0.55, 0.41 * face);
        if (face < 0) l.rotation.y = Math.PI;
        gantry.add(l);
      }
    }
    gantry.position.set(p0.x, p0.y, p0.z);
    gantry.rotation.y = yaw0;
    scene.add(gantry);

    // ---------- pit boxes along the model's real garages
    const pit = track.pit, side = pit.side;
    const boxPaint = offsetMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, emissive: 0x242424 }), 3) as THREE.MeshStandardMaterial;
    const frames: Box[] = [], pylons: Box[] = [];
    const glowStrip = keep(new THREE.MeshStandardMaterial({ vertexColors: true, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6 }));
    pit.boxes.forEach((s, bay) => {
      const team = TEAMS[bay % TEAMS.length];
      const at = (x: number, z: number, w: number, d: number) => {
        const q = track.pos(s + z, side * (pit.dBox + x));
        return { x: q.x, y: q.y + 0.035, z: q.z, w, h: 0.035, d, yaw: Math.atan2(q.hx, q.hz), color: 0xf0f0ec };
      };
      frames.push(at(0, -4.0, 3.72, 0.14), at(0, 4.0, 3.72, 0.14), at(-1.86, 0, 0.14, 8.14), at(1.86, 0, 0.14, 8.14));
      frames.push({ ...at(0, 3.55, 3.5, 0.9), color: team.primary });
      // 팀 색 판을 피트 월 위에 세워 어느 박스인지 트랙에서도 보이게 한다
      pylons.push(boxAt(s, side * (pit.dWall - 0.16), 1.0, 0.18, 0.72, 2.6, team.primary));
    });
    // Movie-inspired pit branding, placed at the existing playable APXGP service bay.
    // This is not a surveyed reconstruction of the historical garage number 27.
    if (track.meta.id === "silverstone-movie") {
      const bay = TEAMS.findIndex(t => t.id === "apex");
      const s = pit.boxes[bay];
      if (Number.isFinite(s)) {
        const gold = keep(new THREE.MeshStandardMaterial({color:0xcba45a,roughness:0.48,metalness:0.22}));
        const dark = keep(new THREE.MeshStandardMaterial({color:0x16181c,roughness:0.72}));
        const signTex = keep(T.boardTexture("APX GP"));
        const signMat = keep(new THREE.MeshStandardMaterial({map:signTex,roughness:0.7,side:THREE.DoubleSide}));
        const q = track.pos(s,side*(pit.dWall-0.35));
        const sign = new THREE.Group();
        sign.position.set(q.x,q.y,q.z);sign.rotation.y=Math.atan2(q.hx,q.hz);
        const post = new THREE.Mesh(keep(new THREE.BoxGeometry(0.10,1.35,0.10)),dark);post.position.y=0.675;sign.add(post);
        const back = new THREE.Mesh(keep(new THREE.BoxGeometry(0.10,0.45,1.35)),gold);back.position.y=1.53;sign.add(back);
        const face = new THREE.Mesh(keep(new THREE.PlaneGeometry(1.24,0.35)),signMat);face.rotation.y=Math.PI/2;face.position.set(0.056,1.53,0);sign.add(face);
        const face2 = face.clone();face2.rotation.y=-Math.PI/2;face2.position.x=-0.056;sign.add(face2);
        scene.add(sign);
      }
    }
    batchBoxes("Pit box floor markings", boxPaint, frames);
    batchBoxes("Pit wall team panels", glowStrip, pylons);
    {
      const pitTex = keep(T.boardTexture("PIT"));
      const bq = track.pos(pit.wallA, side * (pit.dWall + 0.4));
      const board = new THREE.Mesh(keep(new THREE.PlaneGeometry(3.2, 1.5)), glow(keep(new THREE.MeshStandardMaterial({ map: pitTex, emissive: 0xffffff, emissiveMap: pitTex, emissiveIntensity: 0 })), 1.6, 0.5));
      board.position.set(bq.x, bq.y + 2.9, bq.z);
      board.rotation.y = Math.atan2(bq.hx, bq.hz) + Math.PI;
      const bar = new THREE.Mesh(keep(new THREE.BoxGeometry(4.6, 0.3, 0.22)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x2a7cff, emissive: 0x2a7cff, emissiveIntensity: 0 })), 2.4, 1.6));
      bar.position.set(bq.x, bq.y + 4.1, bq.z);
      bar.rotation.y = Math.atan2(bq.hx, bq.hz);
      const post0 = new THREE.Mesh(keep(new THREE.BoxGeometry(0.16, 4.4, 0.16)), steel);
      post0.position.set(bq.x, bq.y + 2.2, bq.z);
      scene.add(board, bar, post0);
    }

    // ---------- the model itself. Its grid is already in world metres, so it is added as it is.
    const group = new THREE.Group();
    const isSilverstone = track.meta.id === "silverstone-2024" || track.meta.id === "silverstone-movie";
    group.name = isSilverstone ? "Silverstone circuit model" : "Imola circuit model";
    scene.add(group);
    let dead = false;
    const url = `${import.meta.env.BASE_URL}models/imola.glb`;
    if (isSilverstone) {
      const model=track.modelGroup;
      if(!model)throw Error("Silverstone model must load before race creation");
      model.traverse(o=>{if(!(o instanceof THREE.Mesh))return;o.castShadow=false;o.receiveShadow=true;for(const mat of Array.isArray(o.material)?o.material:[o.material]){if(!(mat instanceof THREE.MeshStandardMaterial))continue;if(mat.map)mat.map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());if(/^asphalt|^asph_pitlane/i.test(mat.name)){wet(mat);mat.envMapIntensity=.7;}}});
      group.add(model);
    } else void import("three/examples/jsm/loaders/GLTFLoader.js").then(async ({ GLTFLoader }) => {
      const { DRACOLoader } = await import("three/examples/jsm/loaders/DRACOLoader.js");
      const draco = new DRACOLoader().setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
      new GLTFLoader().setDRACOLoader(draco).load(url, (gltf) => {
        draco.dispose();
        if (dead) return;
        const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          // 1.1M triangles twice over (shadow map + camera) would cost more than it shows; the
          // road still receives the car's shadow, which keeps the car planted on the tarmac.
          m.castShadow = false;
          m.receiveShadow = true;
          for (const mm of Array.isArray(m.material) ? m.material : [m.material]) {
            const sm = mm as THREE.MeshStandardMaterial;
            if (sm.map) sm.map.anisotropy = aniso;
            if ("envMapIntensity" in sm) sm.envMapIntensity = 0.5;
          }
          // The model's pit concrete carries a broken UV set: every vertex samples the red band
          // at the top of its texture, so the whole lane renders pink. Re-map it in world space
          // onto the game's grey concrete and it tiles properly along the 276 m lane.
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          if (mats.some((mm) => /pit_conc/i.test(mm.name))) {
            const pos = m.geometry.getAttribute("position") as THREE.BufferAttribute;
            const uv = new Float32Array(pos.count * 2);
            const v = new THREE.Vector3();
            for (let i = 0; i < pos.count; i++) {
              v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
              uv[i * 2] = v.x / 6;
              uv[i * 2 + 1] = v.z / 6;
            }
            m.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
            const pitTex = T.concreteTexture("#a6a8ac");
            pitTex.wrapS = pitTex.wrapT = THREE.RepeatWrapping;
            pitTex.anisotropy = aniso;
            m.material = new THREE.MeshStandardMaterial({ map: pitTex, roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide, envMapIntensity: 0.5 });
          }
        });
        group.add(gltf.scene);
      }, undefined, (err) => {
        draco.dispose();
        console.error("이몰라 3D 맵을 불러오지 못했습니다", err);
      });
    });

    return {
      sun,
      startLights,
      guide,
      setSky(k, wetness) {
        for(const [m,r,c] of wets){m.roughness=r*(1-.52*wetness)+.06*wetness;m.color.copy(c).multiplyScalar(1-.42*wetness);m.envMapIntensity=.55+.65*wetness;}
        renderer.toneMappingExposure = k.exposure;
        scene.environmentIntensity = k.env;
        fog.color.copy(k.fog); fog.near = k.fogNear; fog.far = k.fogFar;
        const u = skyMat.uniforms;
        u.top.value.copy(k.top); u.hor.value.copy(k.hor); u.stars.value = k.stars; u.sunDir.value.copy(k.sunDir);
        u.sunCol.value.copy(k.sun); u.glow.value.copy(k.glow);
        hemi.color.copy(k.hemiSky); hemi.groundColor.copy(k.hemiGround); hemi.intensity = k.hemiI;
        sun.color.copy(k.sun); sun.intensity = k.sunI;
        sunOffset.copy(k.lightDir).multiplyScalar(220);
        for (const [m, night, day] of glows) m.emissiveIntensity = day + (night - day) * k.lamps;
      },
      setPitDoor() {},
      setFlash(f) { skyMat.uniforms.flash.value = f; },
      update(focus, dt = 0, guideAt = focus) {
        sun.position.copy(focus).add(sunOffset);
        sun.target.position.copy(focus);
        sky.position.copy(focus);
        // the guide fades around the car itself, not the camera: in the cockpit the camera sits
        // ahead of the nose, and centring the fade on it would leave the line painted under the car
        guideFocus.value.copy(guideAt);
        guideClock.value += dt;
      },
      dispose() {
        dead = true;
        sun.shadow.dispose();
        for (const d of disposables) d.dispose();
        disposables.length = 0;
        group.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.geometry?.dispose();
          for (const mm of Array.isArray(m.material) ? m.material : [m.material]) {
            for (const v of Object.values(mm)) if (v && (v as THREE.Texture).isTexture) (v as THREE.Texture).dispose();
            mm.dispose();
          }
        });
        group.removeFromParent();
      },
    };
  }

  // road surface with rubbered-in racing line (vertex colours)
  const asphalt = keep(T.asphaltTexture());
  const asphaltN = keep(T.asphaltNormalTexture());
  const asphaltR = keep(T.asphaltRoughTexture());
  // Sharper oblique road textures at the low cockpit eye; no additional shader pass.
  const roadAnisotropy = matchMedia("(pointer: coarse)").matches ? 4 : 8;
  for (const tex of [asphalt, asphaltN, asphaltR]) tex.anisotropy = roadAnisotropy;
  // a roughness map so the sheen of the sun moves across polished and coarse patches instead of
  // sitting flat on the whole road, and a little more relief from the stone normal map
  const roadMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: asphalt, normalMap: asphaltN, normalScale: new THREE.Vector2(0.48, 0.48), roughnessMap: asphaltR, vertexColors: true, roughness: 0.93, metalness: 0.03, color: 0xadb3bb })), 2);
  // the tarmac itself gets wet per pixel: water in the pores, a film, standing water in the hollows
  // with raindrop rings on it, so the sheen of the sky and the floods reflects off real puddles
  applyWetRoad(roadMat as THREE.MeshStandardMaterial);
  const road: Strip = { pos: [], uv: [], col: [] };
  const lanes = 6;
  for (let i = 0; i < n; i++) {
    for (let l = 0; l < lanes; l++) {
      const d0 = -hw + (2 * hw * l) / lanes, d1 = -hw + (2 * hw * (l + 1)) / lanes;
      // 11 m per texture tile: finer grain than before, so the tarmac reads as a surface up close
      const v0 = i * track.step / 9, v1 = (i + 1) * track.step / 9;
      const rub = (k: number, d: number) => {
        const off = d - track.raceD[k % n];
        const corner = Math.min(1, Math.abs(track.kappa[k % n]) * 55);
        const sample = k % n;
        const x = track.px[sample] + track.nx[sample] * d, z = track.pz[sample] + track.nz[sample] * d;
        const patches = 0.036 * Math.sin(x * 0.072 + z * 0.051) * Math.cos(z * 0.086)
          + 0.024 * Math.sin(x * 0.23 - z * 0.13)
          + 0.013 * Math.sin(x * 0.43 + z * 0.19) * Math.cos(z * 0.29);
        const polish = (0.16 + 0.19 * corner) * Math.exp(-(off * off) / (4.6 + corner));
        const value = 0.97 + patches - polish;
        return [value, value * 0.985, value * 0.97];
      };
      addQuad(road, P(i, d1, 0.02), P(i + 1, d1, 0.02), P(i, d0, 0.02), P(i + 1, d0, 0.02),
        [[d1 / 11, v0], [d1 / 11, v1], [d0 / 11, v0], [d0 / 11, v1]],
        [rub(i, d1), rub(i + 1, d1), rub(i, d0), rub(i + 1, d0)]);
    }
  }
  const roadMesh = toMesh(road, roadMat);
  const roadGeo = roadMesh.geometry;
  const coords = roadGeo.getAttribute("uv");
  const offsets = new Float32Array(coords.count);
  for (let v = 0; v < coords.count; v++) {
    const k = Math.round(coords.getY(v) * 9 / track.step) % n;
    offsets[v] = coords.getX(v) * 11 - track.raceD[k];
  }
  roadGeo.setAttribute("lineOffset", new THREE.BufferAttribute(offsets, 1));
  // The road's own tangent at every vertex, for the asphalt shader: the sheen of tarmac is
  // stretched along the direction of travel, which cannot be read from a tiled normal map.
  const roadDirs = new Float32Array(coords.count * 3);
  for (let v = 0; v < coords.count; v++) {
    const k = Math.round(coords.getY(v) * 9 / track.step) % n;
    const h = track.heading(k * track.step);
    roadDirs[v * 3] = Math.sin(h);
    roadDirs[v * 3 + 2] = Math.cos(h);
  }
  roadGeo.setAttribute("roadDir", new THREE.BufferAttribute(roadDirs, 3));

  // ---------- standing water where the camber collects it
  // The per-pixel wet shader paints a film and water in the hollows, but a real circuit also has
  // individual pools that hold the sky like a mirror. They sit off the racing line (which stays
  // drier) and grow as the surface water builds. All of them are one merged mesh, so even a
  // soaked track pays a single draw call for them.
  const puddleMat = keep(new THREE.MeshPhysicalMaterial({
    color: 0x0b1317, roughness: 0.03, metalness: 0, envMapIntensity: 2.0,
    transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  const puddleGeos: THREE.BufferGeometry[] = [];
  const pick = (k: number) => { const x = Math.sin(k * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const puddleAt = { x: 0, y: 0, z: 0, hx: 0, hz: 0 };
  for (let i = 0; i < 54; i++) {
    const s = ((i + pick(i) * 0.8) / 54) * track.length;
    const side = i % 2 ? 1 : -1;
    const line = track.sample(track.raceD, s);
    const room = Math.max(0.5, track.hw - 2.0 - Math.abs(line));
    const d = line + side * (1.6 + pick(i + 7.3) * room);
    if (Math.abs(d) > track.hw - 1.4) continue;
    const q = track.pos(s, d, puddleAt);
    const g = new THREE.CircleGeometry(1, 18);
    // long and shallow: water follows the seam it sits in, it is never a round pond
    g.scale(0.5 + pick(i + 2.1) * 0.8, 0.9 + pick(i + 4.7) * 1.9, 1);
    g.rotateX(-Math.PI / 2);
    g.rotateY(track.heading(s) + (pick(i + 9.4) - 0.5) * 0.45);
    g.translate(q.x, q.y + 0.028, q.z);
    puddleGeos.push(g);
  }
  const puddleMesh = puddleGeos.length ? mergeGeometries(puddleGeos, false) : null;
  for (const g of puddleGeos) g.dispose();
  const puddles = keep(new THREE.Mesh(puddleMesh ?? new THREE.BufferGeometry(), puddleMat));
  puddles.name = "Standing water";
  puddles.renderOrder = 1;
  puddles.visible = false;
  scene.add(puddles);
  let puddleShow = 0;
  // run-off between the kerb and the wall
  // painted run-off: its own aggregate-and-paint-wear tile, tinted per vertex, so a green apron
  // looks like weathered paint over tarmac rather than a flat green slab
  const runoffTex = keep(cfg.ground === "city" ? T.concreteTexture("#4a4d55") : T.runoffTexture());
  const runoffMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: runoffTex, vertexColors: true, roughness: 0.95, color: cfg.ground === "city" ? 0x9aa0aa : 0xffffff })), 1);
  const gravelMat = offsetMat(new THREE.MeshStandardMaterial({ color: cfg.gravel, roughness: 1 }), 1);
  const runoff: Strip = { pos: [], uv: [], col: [] }, gravel: Strip = { pos: [], uv: [] };
  const corner = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let k = -15; k <= 15; k++) m = Math.max(m, Math.abs(track.kappa[(i + k + n) % n]));
    corner[i] = m;
  }
  const apronColor = new THREE.Color(0x77a86f).toArray();
  const coastal = ["yas", "miami", "lusail"].includes(track.meta.id);
  const yas = track.meta.id === "yas";
  const yasBlue = new THREE.Color(0x47a7c4).toArray(), yasGrey = new THREE.Color(0x858f96).toArray();
  const defaultRunoff = [1, 1, 1];
  const cornerPaint = new THREE.Color(coastal ? "#4a9fd4" : "#4f8f60").toArray();
  for (let i = 0; i < n; i++) {
    const s = track.rel(i * track.step);
    const onStraight = s >= track.pit.sIn - 25 && s <= track.pit.sOut + 20;
    const j = (i + 1) % n;
    for (const side of [1, -1]) {
      const wa = side > 0 ? track.wallL[i] : track.wallR[i];
      const wb = side > 0 ? track.wallL[j] : track.wallR[j];
      const tint = yas ? (onStraight || corner[i] > 1/190 ? yasBlue : yasGrey) : onStraight ? (coastal ? cornerPaint : apronColor)
        : corner[i] > 1 / 180 && Math.sign(track.kappa[i]) !== side ? cornerPaint : defaultRunoff;
      const inner = hw;
      const strip = yas ? Math.max(0,wa-inner-0.35) : !track.meta.street ? Math.min(wa - inner, 4) : wa - inner;
      const v0 = (i * track.step) / 6, v1 = ((i + 1) * track.step) / 6;
      addQuad(runoff, P(i, side * inner, 0.012), P(i + 1, side * inner, 0.012), P(i, side * (inner + strip), 0.012), P(i + 1, side * (inner + Math.min(strip, wb - inner)), 0.012),
        [[0, v0], [0, v1], [1, v0], [1, v1]], [tint, tint, tint, tint]);
      if (!yas && !track.meta.street && corner[i] > 1 / 160 && wa - inner > 6) {
        // gravel on the outside of the corner
        const outside = Math.sign(track.kappa[i]) !== side;
        if (outside) addQuad(gravel, P(i, side * (inner + 4), 0.01), P(i + 1, side * (inner + 4), 0.01), P(i, side * (wa - 1), 0.01), P(i + 1, side * (wb - 1), 0.01),
          [[0, 0], [0, 1], [1, 0], [1, 1]]);
      }
    }
  }
  toMesh(runoff, runoffMat);
  if (gravel.pos.length) toMesh(gravel, gravelMat);

  // white edge lines
  const lineMat = offsetMat(new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6 }), 3);
  const lines: Strip = { pos: [], uv: [] };
  for (let i = 0; i < n; i++) for (const side of [1, -1]) {
    const a = side * (hw - 0.12), b = side * (hw - 0.34);
    addQuad(lines, P(i, a, 0.025), P(i + 1, a, 0.025), P(i, b, 0.025), P(i + 1, b, 0.025), [[0, 0], [0, 1], [1, 0], [1, 1]]);
  }
  toMesh(lines, lineMat);

  const guide = makeTrialGuide();

  // kerbs in corners, red/white blocks
  const kerbWear = cfg.ground === "city" ? keep(T.runoffTexture()) : runoffTex;
  const kerbMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: kerbWear, vertexColors: true, roughness: 0.62 })), 3);
  const kerb: Strip = { pos: [], uv: [], col: [] };
  // vertex colours are linear, so the sRGB red is converted: kept as raw numbers it washed out
  // to pale pink in full sun, and the kerb looked like a row of white tiles beside the grass
  const red = new THREE.Color("#c8102e").toArray(), white = new THREE.Color("#eceff2").toArray();
  for (let i = 0; i < n; i++) {
    if (corner[i] < 1 / 220) continue;
    const blk = Math.floor((i * track.step) / 3) % 2 ? red : white;
    for (const side of [1, -1]) {
      const crown = 0.12;
      const toe = side * hw, crest = side * (hw + 0.96), back = side * (hw + 1.4);
      const tile = [[0, 0], [0, 1], [1, 0], [1, 1]];
      addQuad(kerb, P(i, toe, 0.034), P(i + 1, toe, 0.034), P(i, crest, crown), P(i + 1, crest, crown),
        tile, [blk, blk, blk, blk]);
      addQuad(kerb, P(i, crest, crown), P(i + 1, crest, crown), P(i, back, 0.032), P(i + 1, back, 0.032),
        tile, [blk, blk, blk, blk]);
      // A low outer face gives the raised kerb a solid edge rather than a floating ribbon.
      const edge = blk.map(v => v * 0.68);
      addQuad(kerb, P(i, back, 0.032), P(i + 1, back, 0.032), P(i, back, -0.015), P(i + 1, back, -0.015), tile, [edge,edge,edge,edge]);
    }
  }
  toMesh(kerb, kerbMat);

  // Impact barriers, with catch fencing along street circuits and the main straight.
  const sponsor = keep(T.sponsorTexture());
  const wallMat = keep(new THREE.MeshStandardMaterial({ map: sponsor, roughness: 0.6, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: sponsor, emissiveIntensity: 0 }));
  // A barrier that reads as a black void at night is the "invisible wall" a driver hits. Under
  // the floodlights the sponsor boards catch a little light, and the white top cap becomes a
  // continuous reflective line that shows the track edge in the dark and the rain.
  glow(wallMat, 0.42);
  const topMat = keep(new THREE.MeshStandardMaterial({ color: track.meta.street ? 0xe4e4e4 : 0xa8adb4, roughness: 0.72, emissive: 0xffffff, emissiveIntensity: 0 }));
  glow(topMat, 0.3);
  const wall: Strip = { pos: [], uv: [] }, gridWall: Strip = { pos: [], uv: [], col: [] }, wallTop: Strip = { pos: [], uv: [] }, fence: Strip = { pos: [], uv: [] };
  const wallH = yas ? 1.12 : 1.05;
  // catch-fence posts: one every 3.6 m, a vertical tube with the top cranked in toward the track,
  // and rails tying the tops together, as on every real debris fence
  const fencePosts: { at: number[]; inX: number; inZ: number; i: number; side: number }[] = [];
  const postEvery = Math.max(1, Math.round(3.6 / track.step));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (const side of [1, -1]) {
      const wa = side > 0 ? track.wallL[i] : track.wallR[i];
      const wb = side > 0 ? track.wallL[j] : track.wallR[j];
      // the right-hand wall is read facing the other way: run its boards backwards so the text is not mirrored
      const u0 = (side * i * track.step) / 16, u1 = (side * (i + 1) * track.step) / 16;
      const a0 = P(i, side * wa, 0), a1 = P(j, side * wb, 0);
      const b0 = P(i, side * wa, wallH), b1 = P(j, side * wb, wallH);
      const s = track.rel(i * track.step);
      const mainStraight = s >= track.pit.sIn - 25 && s <= track.pit.sOut + 20;
      if (mainStraight) {
        const c = Math.floor(s / 3.5) % 2 ? (yas ? [0.035,0.41,0.55] : red) : white;
        addQuad(gridWall, a0, a1, b0, b1, [[0, 0], [1, 0], [0, 1], [1, 1]], [c, c, c, c]);
      } else addQuad(wall, a0, a1, b0, b1, [[u0, 0], [u1, 0], [u0, 1], [u1, 1]]);
      const c0 = P(i, side * (wa + 0.35), wallH), c1 = P(j, side * (wb + 0.35), wallH);
      addQuad(wallTop, b0, b1, c0, c1, [[0, 0], [0, 1], [1, 0], [1, 1]]);
      if (track.meta.street || mainStraight || yas) {
        const f0 = P(i, side * (wa + 0.2), wallH + 2.6), f1 = P(j, side * (wb + 0.2), wallH + 2.6);
        addQuad(fence, P(i, side * (wa + 0.2), wallH), P(j, side * (wb + 0.2), wallH), f0, f1, [[u0 * 6, 0], [u1 * 6, 0], [u0 * 6, 3], [u1 * 6, 3]]);
        // the cranked top: the mesh leans 0.7 m in toward the track over the last 0.65 m
        const g0 = P(i, side * (wa + 0.2 - 0.7), wallH + 3.25), g1 = P(j, side * (wb + 0.2 - 0.7), wallH + 3.25);
        addQuad(fence, f0, f1, g0, g1, [[u0 * 6, 3], [u1 * 6, 3], [u0 * 6, 3.75], [u1 * 6, 3.75]]);
        if (i % postEvery === 0) fencePosts.push({ at: P(i, side * (wa + 0.2), wallH), inX: -side * track.nx[i], inZ: -side * track.nz[i], i, side });
      }
    }
  }
  const wallMesh = toMesh(wall, wallMat);
  wallMesh.castShadow = false;
  splitStrip(wallMesh, "Barrier section", stripSamples * 12);
  toMesh(gridWall, keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, side: THREE.DoubleSide })));
  toMesh(wallTop, topMat);
  if (fence.pos.length) {
    const ft = keep(T.fenceTexture());
    const fenceMesh = toMesh(fence, keep(new THREE.MeshStandardMaterial({ map: ft, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.6 })), false);
    splitStrip(fenceMesh, "Fence section", stripSamples * 12);
  }
  if (fencePosts.length) {
    // thin tubes: five sides for the upright, four for the arm, three for the rails; at 4-9 cm
    // across nobody counts the sides, and a street circuit has thousands of posts
    const tube = (len: number, r: number, sides: number) => { const g = new THREE.CylinderGeometry(r, r, len, sides, 1, true); g.translate(0, len / 2, 0); return g; };
    const upright = tube(2.6, 0.045, 5);
    const arm = tube(0.96, 0.035, 4);
    arm.rotateZ(-Math.atan2(0.7, 0.65)); arm.translate(0, 2.6, 0);
    const postGeo = keep(mergeGeometries([upright, arm].map((g) => { const x = g.toNonIndexed(); g.dispose(); return x; }))!);
    const railGeo = keep(new THREE.CylinderGeometry(0.022, 0.022, 1, 3, 1, true).rotateX(Math.PI / 2));
    const metal = keep(new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.38, metalness: 0.85 }));
    const m4 = new THREE.Matrix4(), xA = new THREE.Vector3(), yA = new THREE.Vector3(0, 1, 0), zA = new THREE.Vector3();
    const o = new THREE.Object3D(), a = new THREE.Vector3(), b = new THREE.Vector3();
    const top = (f: typeof fencePosts[number], up: number, inward: number, out: THREE.Vector3) =>
      out.set(f.at[0] + f.inX * inward, f.at[1] + up, f.at[2] + f.inZ * inward);
    // runs of ~250 posts (about 900 m of fence) with their own bounds, so the far side of the
    // lap is culled instead of drawn behind the camera
    const run = 250;
    for (const side of [1, -1]) {
    const sidePosts = fencePosts.filter(f => f.side === side);
    for (let start = 0; start < sidePosts.length; start += run) {
      const chunk = sidePosts.slice(start, start + run + 1);
      const own = Math.min(run, sidePosts.length - start);
      const posts = keep(new THREE.InstancedMesh(postGeo, metal, own));
      const rails = keep(new THREE.InstancedMesh(railGeo, metal, own * 2));
      let railCount = 0;
      for (let k = 0; k < own; k++) {
        const f = chunk[k];
        // local +x is in toward the track so the arm leans over the road
        xA.set(f.inX, 0, f.inZ).normalize();
        zA.crossVectors(xA, yA);
        m4.makeBasis(xA, yA, zA).setPosition(f.at[0], f.at[1], f.at[2]);
        posts.setMatrixAt(k, m4);
        const next = chunk[k + 1];
        if (!next || next.side !== f.side || next.i - f.i > postEvery * 2) continue;
        for (const [up, inward] of [[2.6, 0], [3.25, 0.7]]) {
          top(f, up, inward, a); top(next, up, inward, b);
          o.position.copy(a).add(b).multiplyScalar(0.5);
          o.lookAt(b);
          o.scale.set(1, 1, a.distanceTo(b));
          o.updateMatrix();
          rails.setMatrixAt(railCount++, o.matrix);
        }
      }
      rails.count = railCount;
      posts.computeBoundingSphere(); rails.computeBoundingSphere();
      posts.name = "Fence posts"; rails.name = "Fence rails";
      scene.add(posts, rails);
    }
    }
  }

  // bridge embankment / pillars where the track is raised (Suzuka crossover)
  const skirt: Strip = { pos: [], uv: [] };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (track.py[i] - track.gy[i] < 0.2 && track.py[j] - track.gy[j] < 0.2) continue;
    const wl = track.wallL[i] + 0.35, wr = track.wallR[i] + 0.35, wl1 = track.wallL[j] + 0.35, wr1 = track.wallR[j] + 0.35;
    addQuad(skirt, P(i, -wr, -1.2), P(j, -wr1, -1.2), P(i, wl, -1.2), P(j, wl1, -1.2), [[0, 0], [1, 0], [0, 1], [1, 1]]);
    const open = track.py[i] - track.gy[i] > 7; // keep the deck open over the lower road
    for (const side of [1, -1]) {
      const wa = (side > 0 ? track.wallL[i] : track.wallR[i]) + 0.35, wb = (side > 0 ? track.wallL[j] : track.wallR[j]) + 0.35;
      const top0 = P(i, side * wa, wallH), top1 = P(j, side * wb, wallH);
      const bot = open ? -1.2 : track.gy[i] - track.py[i];
      const bot1 = open ? -1.2 : track.gy[j] - track.py[j];
      addQuad(skirt, P(i, side * wa, bot), P(j, side * wb, bot1), top0, top1, [[0, 0], [1, 0], [0, 1], [1, 1]]);
    }
  }
  if (skirt.pos.length) {
    toMesh(skirt, keep(new THREE.MeshStandardMaterial({ map: keep(T.concreteTexture("#8b8f96")), side: THREE.DoubleSide, roughness: 0.9 })));
  }

  // ---------- start / finish, grid boxes, gantry
  const checker = keep(T.checkerTexture());
  const fin = new THREE.Mesh(keep(new THREE.PlaneGeometry(hw * 2, 1.6)), offsetMat(new THREE.MeshStandardMaterial({ map: checker, roughness: 0.6 }), 4));
  const p0 = track.pos(0, 0);
  const yaw0 = Math.atan2(p0.hx, p0.hz);
  fin.rotation.set(-Math.PI / 2, 0, yaw0);
  fin.position.set(p0.x, p0.y + 0.03, p0.z);
  scene.add(fin);
  const gridMat = offsetMat(new THREE.MeshStandardMaterial({ color: 0xf2f2f2 }), 4);
  const gridGeo = keep(new THREE.PlaneGeometry(1.8, 0.25));
  for (let k = 0; k < 20; k++) {
    const p = track.pos(-12 - k * 10, k % 2 ? -3.0 : 3.0);
    const m = new THREE.Mesh(gridGeo, gridMat);
    m.rotation.set(-Math.PI / 2, 0, Math.atan2(p.hx, p.hz));
    m.position.set(p.x, p.y + 0.03, p.z);
    scene.add(m);
  }
  const gantry = new THREE.Group();
  const steel = keep(new THREE.MeshStandardMaterial({ color: 0x2a2d33, metalness: 0.7, roughness: 0.4 }));
  const wl0 = track.wallL[0], wr0 = track.wallR[0];
  const beamLen = wl0 + wr0;
  const beam = new THREE.Mesh(keep(new THREE.BoxGeometry(beamLen, 1.4, 0.8)), steel);
  beam.position.set((wl0 - wr0) / 2, 7.2, 0);
  beam.castShadow = false;
  gantry.add(beam);
  for (const x of [wl0, -wr0]) {
    const post = new THREE.Mesh(keep(new THREE.BoxGeometry(0.6, 7.6, 0.6)), steel);
    post.position.set(x, 3.8, 0);
    post.castShadow = false;
    gantry.add(post);
  }
  const startLights: THREE.MeshStandardMaterial[] = [];
  const lampGeo = keep(new THREE.CircleGeometry(0.22, 16));
  for (let k = 0; k < 5; k++) {
    const mat = keep(new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff0000, emissiveIntensity: 0 }));
    startLights.push(mat);
    for (const row of [0, 1]) for (const face of [1, -1]) {
      const l = new THREE.Mesh(lampGeo, mat);
      l.position.set(1.6 - k * 0.8, 7.45 - row * 0.55, 0.41 * face);
      if (face < 0) l.rotation.y = Math.PI;
      gantry.add(l);
    }
  }
  // gantry spans across the track, which runs along the gantry's local z
  gantry.position.set(p0.x, p0.y, p0.z);
  gantry.rotation.y = yaw0;
  scene.add(gantry);

  // ---------- pit building along the main straight
  // Structures use small track-aligned sections so curved pits never get a building across them.
  const pitSide = track.pit.side;
  const stadiumStart = track.pit.sIn + 12, stadiumEnd = track.pit.sOut - 12;
  const standSide = -pitSide;
  const standRanges: [number, number][] = [];
  // where the main-straight grandstands actually were built, so the crowd can sit in them
  const grandstands: { s: number; front: number }[] = [];
  const seatMat = keep(new THREE.MeshStandardMaterial({ map: keep(T.seatTexture()), roughness: 0.78 }));
  const seating: Strip = { pos: [], uv: [] };
  const venues: number[] = [];
  for (let s = stadiumStart + 18; s + 18 < stadiumEnd; s += 40) venues.push(s);
  // Place smaller groups at braking approaches using each circuit's own curvature and barriers.
  if (!track.meta.street) {
    for (const c of [...track.corners].sort((a, b) => a.v - b.v).slice(0, 4)) {
      const s = track.rel(c.i * track.step - 68);
      if (s > stadiumStart - 65 && s < stadiumEnd + 65) continue;
      if (venues.every(other => Math.abs(track.rel(other - s)) > 48)) venues.push(s);
    }
  }
  for (const s of venues) {
    const { i } = track.idx(s);
    const wallAt = (distance: number) => {
      const k = track.idx(distance).i;
      return standSide > 0 ? track.wallL[k] : track.wallR[k];
    };
    const front = Math.max(wallAt(s - 18), wallAt(s), wallAt(s + 18)) + 3.4;
    const q = track.pos(s, standSide * front);
    const yaw = Math.atan2(q.hx, q.hz);
    const point = (x: number, z: number, y: number) => [q.x + q.hz * x + q.hx * z, q.y + y, q.z - q.hx * x + q.hz * z];
    // Check the complete footprint, including the rear corners, against both the barrier
    // and nearby folded sections of the circuit. Skip steep banks and sharp bends.
    let fits = true;
    for (const offset of [-18, -9, 0, 9, 18]) {
      const course = track.pos(s + offset, 0);
      if (Math.abs(course.y - q.y) > 2 || Math.abs(course.hx * q.hz - course.hz * q.hx) > 0.13) fits = false;
      for (const depth of [-0.8, 7, 15]) {
        const [x, , z] = point(standSide * depth, offset, 0);
        if (onTrack(x, z, track, 0.8) || !clearOfTrack(x, z, track, 1.5, i)) fits = false;
      }
    }
    if (!fits) continue;
    standRanges.push([s - 18, s + 18]);
    grandstands.push({ s, front });
    const frame: Box[] = [];
    const add = (x: number, z: number, y: number, w: number, h: number, d: number, color: THREE.ColorRepresentation) => {
      const [px, py, pz] = point(standSide * x, z, y);
      frame.push({ x: px, y: py, z: pz, w, h, d, yaw, color });
    };
    for (let row = 0; row < 10; row++) {
      const depth = row * 1.34, rise = 0.62 + row * 0.62;
      add(depth + 0.66, 0, rise - 0.27, 1.34, 0.56, 36, row % 2 ? 0xa5a7a9 : 0xb3b5b6);
      for (const [a, b] of [[-17.8, -6.3], [-5, 5], [6.3, 17.8]]) {
        const x = standSide * (depth + 0.98);
        addQuad(seating, point(x - standSide * 0.42, a, rise + 0.08), point(x - standSide * 0.42, b, rise + 0.08),
          point(x + standSide * 0.25, a, rise + 0.33), point(x + standSide * 0.25, b, rise + 0.33),
          [[0, 0], [(b - a) / 4.2, 0], [0, 1], [(b - a) / 4.2, 1]]);
      }
    }
    add(13.3, 0, 3.12, 0.28, 6.25, 36, 0x666e75);
    add(13.15, 0, 7.04, 0.48, 1.44, 35.8, 0x384a54);
    for (const z of [-12, -4, 4, 12]) add(12.83, z, 7.04, 0.16, 1.45, 0.18, 0xb7b9b4);
    if (yas) {
      // Angular white canopy fascia, repeated roof ribs and blue underside.
      add(7.8,0,10.1,13,0.26,36.2,0xf0f2ee);
      add(2.5,0,9.72,2.8,0.25,36.2,0x47a9c6);
      for(const rz of [-15,-5,5,15]) add(11.8,rz,9.45,0.34,1.15,0.34,0xd3dfe1);
    } else add(7.8, 0, 10.1, 13, 0.26, 36.2, 0xc5ccd0);
    add(1.3, 0, 9.92, 0.22, 0.44, 36.2, 0x294051);
    for (const z of [-17.5, 17.5]) add(12.95, z, 5.06, 0.33, 10, 0.33, 0x394651);
    batchBoxes("Main straight grandstand", circuitMetal, frame);
  }
  if (seating.pos.length) toMesh(seating, seatMat, false).name = "Grandstand blue seating";
  // Green dashes mark both track edges for the full usable DRS length.
  const drsMark: Strip = { pos: [], uv: [] };
  const markingUv = [[0, 0], [0, 1], [1, 0], [1, 1]];
  const roadPoint = (s: number, d: number) => {
    const q = track.pos(s, d);
    return [q.x, q.y + 0.047, q.z];
  };
  const boardMat = keep(new THREE.MeshBasicMaterial({ map: keep(T.boardTexture("DRS")), side: THREE.DoubleSide }));
  const drsBoardGeo = keep(new THREE.PlaneGeometry(1.6, 0.85));
  for (const zone of track.drsZones) {
    for (let d = 0; d < zone.len; d += 6) {
      const s = zone.a + d, end = zone.a + Math.min(d + 3.5, zone.len);
      for (const side of [-1, 1]) {
        const edge = side * (hw - 0.68), inside = side * (hw - 0.96);
        addQuad(drsMark, roadPoint(s, inside), roadPoint(end, inside), roadPoint(s, edge), roadPoint(end, edge), markingUv);
      }
    }
    const q = track.pos(zone.a, -hw - 1.45);
    const board = new THREE.Mesh(drsBoardGeo, boardMat);
    board.position.set(q.x, q.y + 1.2, q.z);
    board.rotation.y = Math.atan2(q.hx, q.hz);
    scene.add(board);
  }
  const drsPaint = toMesh(drsMark, offsetMat(new THREE.MeshBasicMaterial({ color: 0x56cd86 }), 6), false);
  drsPaint.name = "DRS zone markings";

  const pit = track.pit;
  // ---------- pit lane: surface, pit wall with gaps at both ends, garages per team, box markings
  {
    const side = pit.side;
    const iA = Math.floor((pit.sIn - 6) / track.step), iB = Math.ceil((pit.sOut + 6) / track.step);
    const laneTex = keep(T.pitApronTexture());
    const laneMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: laneTex, roughness: 0.86 })), 2);
    const lane: Strip = { pos: [], uv: [] }, lines2: Strip = { pos: [], uv: [] };
    const pitWall: Strip = { pos: [], uv: [], col: [] }, pitTop: Strip = { pos: [], uv: [] };
    const iWa = Math.round(pit.wallA / track.step), iWb = Math.round(pit.wallB / track.step);
    for (let i = iA; i < iB; i++) {
      const v0 = (i * track.step) / 12, v1 = ((i + 1) * track.step) / 12;
      const a = (k: number, d: number, y: number) => P(k, side * d, y);
      addQuad(lane, a(i, hw + 1.4, 0.022), a(i + 1, hw + 1.4, 0.022), a(i, pit.dOuter, 0.022), a(i + 1, pit.dOuter, 0.022), [[0, v0], [0, v1], [1, v0], [1, v1]]);
      // white line between fast lane and boxes, and the outer edge
      for (const dl of [pit.dFast + 1.6, pit.dOuter - 0.3]) addQuad(lines2, a(i, dl, 0.03), a(i + 1, dl, 0.03), a(i, dl + 0.15, 0.03), a(i + 1, dl + 0.15, 0.03), [[0, 0], [0, 1], [1, 0], [1, 1]]);
      if (i >= iWa && i < iWb) {
        const w0 = pit.dWall, w1 = pit.dWall + 0.5, H = 1.1;
        const c = Math.floor(i * track.step / 3.65) % 2 ? red : white;
        const tintQuad = [c, c, c, c];
        addQuad(pitWall, a(i, w0, 0), a(i + 1, w0, 0), a(i, w0, H), a(i + 1, w0, H), markingUv, tintQuad);
        addQuad(pitWall, a(i, w1, H), a(i + 1, w1, H), a(i, w1, 0), a(i + 1, w1, 0), markingUv, tintQuad);
        addQuad(pitTop, a(i, w0, H), a(i + 1, w0, H), a(i, w1, H), a(i + 1, w1, H), [[0, 0], [0, 1], [1, 0], [1, 1]]);
      }
    }
    toMesh(lane, laneMat).name = "Pit service apron";
    toMesh(lines2, lineMat);
    const pwMat = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.77 }));
    toMesh(pitWall, pwMat).castShadow = false;
    toMesh(pitTop, keep(new THREE.MeshStandardMaterial({ color: 0x696f73, roughness: 0.5 })));
    // speed-limit boards at both ends
    const lim = keep(T.boardTexture("80"));
    const limMat = keep(new THREE.MeshStandardMaterial({ map: lim, roughness: 0.6 }));
    for (const s of [pit.wallA, pit.wallB]) {
      const q = track.pos(s, side * (pit.dWall + 0.25));
      const b = new THREE.Mesh(keep(new THREE.PlaneGeometry(1.2, 1.2)), limMat);
      b.position.set(q.x, q.y + 1.9, q.z);
      b.rotation.y = Math.atan2(q.hx, q.hz) + (s === pit.wallA ? Math.PI : 0);
      scene.add(b);
    }
    // Pit guides follow the same approach and rejoin spans used by the car.
    const route: Strip = { pos: [], uv: [] };
    for (const [start, end, from, to] of [
      [pit.sIn, pit.wallA, hw - 2, pit.dFast],
      [pit.wallB, pit.sOut, pit.dFast, hw - 2.5],
    ]) {
      const point = (s: number, width: number) => {
        const t = (s - start) / (end - start);
        return roadPoint(s, side * (from + (to - from) * t * t * (3 - 2 * t) + width));
      };
      for (let s = start; s < end; s += 5) {
        const next = Math.min(s + 3.1, end);
        addQuad(route, point(s, -0.15), point(next, -0.15), point(s, 0.15), point(next, 0.15), markingUv);
      }
    }
    toMesh(route, offsetMat(new THREE.MeshBasicMaterial({ color: 0x7aceff }), 6), false).name = "Pit entry and exit guides";

    // ---------- the way in: bright chevrons on the tarmac and a lit PIT board on the wall
    {
      const guide: Strip = { pos: [], uv: [] };
      for (let s = pit.sIn - 66; s < pit.sIn + 6; s += 5) {
        const { i } = track.idx(s);
        const dIn = side * (hw - 1.0), dOut = side * (hw - 3.4);
        addQuad(guide, P(i, dIn, 0.05), P(i + 2, dIn, 0.05), P(i, dOut, 0.05), P(i + 2, dOut, 0.05), [[0, 0], [1, 0], [0, 1], [1, 1]]);
      }
      toMesh(guide, offsetMat(keep(new THREE.MeshBasicMaterial({ color: 0xffe14d, transparent: true, opacity: 0.7, depthWrite: false, toneMapped: false })), 6));
      // PIT board and a blue light bar over the pit wall at the entrance
      const pitTex = keep(T.boardTexture("PIT"));
      const bq = track.pos(pit.wallA, side * (pit.dWall + 0.4));
      const byaw = Math.atan2(bq.hx, bq.hz);
      const board = new THREE.Mesh(keep(new THREE.PlaneGeometry(3.2, 1.5)), glow(keep(new THREE.MeshStandardMaterial({ map: pitTex, emissive: 0xffffff, emissiveMap: pitTex, emissiveIntensity: 0 })), 1.6, 0.5));
      board.position.set(bq.x, bq.y + 2.9, bq.z);
      board.rotation.y = byaw + Math.PI;
      const bar = new THREE.Mesh(keep(new THREE.BoxGeometry(4.6, 0.3, 0.22)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x2a7cff, emissive: 0x2a7cff, emissiveIntensity: 0 })), 2.4, 1.6));
      bar.position.set(bq.x, bq.y + 4.1, bq.z);
      bar.rotation.y = byaw;
      const post0 = new THREE.Mesh(keep(new THREE.BoxGeometry(0.16, 4.4, 0.16)), steel);
      post0.position.set(bq.x, bq.y + 2.2, bq.z);
      scene.add(board, bar, post0);
    }
    // The pit complex follows the track one garage at a time. Window bands and garage
    // interiors are baked into the facade tile, with physical balcony bands and roof plant.
    const facade = keep(T.pitFacadeTexture());
    const facadeMat = glow(keep(new THREE.MeshStandardMaterial({ map: facade, roughness: 0.83, side: THREE.DoubleSide, emissiveMap: keep(T.pitFacadeTexture(true)), emissive: 0xffffff })), 1.05, 0);
    const signs: Strip = { pos: [], uv: [] };
    const facadeStrip: Strip = { pos: [], uv: [] };
    const boxFrames: Strip = { pos: [], uv: [], col: [] };
    const boxPaint = offsetMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, emissive: 0x313131 }), 5);
    const gap = pit.boxes.length > 1 ? pit.boxes[1] - pit.boxes[0] : 30;
    const facadePoint = (s: number, h: number) => {
      const q = track.pos(s, side * (pit.dOuter + 0.65));
      return [q.x, q.y + h, q.z];
    };
    const paint = (s: number, x: number, z: number) => roadPoint(s + z, side * pit.dBox + x);
    const roofBays: Box[] = [];
    // 문 앞에서 기다리는 각 팀 정비사: 수리할 때 차 쪽으로 나온다.
    const garageCrew: Box[] = [];
    // 열린 차고 안: 바닥·벽·공구·타이어·조명·안에서 일하는 사람들
    const garageInside: Box[] = [];
    const garageTyres: Box[] = [];
    const garageLights: Box[] = [];
    const garageScreens: Box[] = [];
    pit.boxes.forEach((s, bay) => {
      const team = TEAMS[bay % TEAMS.length];
      const teamColor = new THREE.Color(team.primary).toArray();
      // 차고 셔터: 차가 이 박스에 서면 위로 말려 올라가 안쪽이 드러난다.
      {
        const dq = track.pos(s, side * (pit.dOuter + 0.5));
        const door = new THREE.Mesh(
          keep(new THREE.PlaneGeometry(gap * 0.84, 4.5)),
          keep(new THREE.MeshStandardMaterial({ color: 0x40474d, roughness: 0.58, metalness: 0.42, side: THREE.DoubleSide, emissive: 0x0a0c0e })),
        );
        door.position.set(dq.x, dq.y + 2.3, dq.z);
        door.rotation.y = Math.atan2(dq.hx, dq.hz) + Math.PI / 2;
        scene.add(door);
        // 문은 모두 열린 상태로 둔다: 안이 드러나 보이고, 각 팀 정비사가 문 앞에서 대기한다.
        const closedY = door.position.y;
        door.position.y = closedY + 2.24;
        door.scale.y = 0.02;
        door.visible = false;
        pitDoors.push({ mesh: door, closedY, open: 1 });
        // 말려 올라간 셔터와 그 덮개를 문 위에 남긴다: 문이 없는 게 아니라 열려 있는 것으로 보이게.
        garageInside.push(
          boxAt(s, side * (pit.dOuter + 0.42), 4.42, 0.62, 0.44, gap * 0.86, 0x3f464d),
          boxAt(s, side * (pit.dOuter + 0.34), 4.68, 0.92, 0.34, gap * 0.9, 0x6d747a),
        );
      }
      // 팀 정비사 두 명이 열린 문 앞에 서 있다
      {
        const suit = bay % 2 ? 0x23272d : 0x2e333a;
        for (const o of [-1.5, 1.7]) {
          const px = track.pos(s + o, side * (pit.dOuter + 0.2));
          // 차고는 트랙 밖에 지어지므로 onTrack 검사를 하지 않는다. 피트 월이 dOuter까지
          // 밀려 있는 서킷에서는 이 검사가 정비사를 전부 걸러 내 아무도 서지 않았다.
          const yaw = Math.atan2(px.hx, px.hz);
          garageCrew.push({ x: px.x, y: px.y + 0.62, z: px.z, w: 0.44, h: 1.06, d: 0.3, yaw, color: suit });
          garageCrew.push({ x: px.x, y: px.y + 1.34, z: px.z, w: 0.27, h: 0.27, d: 0.25, yaw, color: 0xe6c8a6 });
        }
      }
      // 열린 문 너머의 차고 안: 어두운 방에 작업대·공구함·타이어 더미·모니터를 두고
      // 사람들이 안에서 일하는 모습이 보이게 한다. 차가 박스에 없어도 열린 문 안이 비지 않는다.
      {
        const inside = (x: number, y: number, w: number, h: number, d: number, z: number, color: number) =>
          garageInside.push(boxAt(s + z, side * (pit.dOuter + x), y, w, h, d, color));
        const width = gap * 0.82;
        // 방: 바닥, 뒤벽, 옆벽, 천장
        inside(2.55, 0.05, 3.9, 0.1, width, 0, 0x6f7276);
        inside(4.5, 2.25, 0.16, 4.5, width + 0.1, 0, 0x24282d);
        for (const z of [-width * 0.5, width * 0.5]) inside(2.55, 2.25, 3.9, 4.5, 0.14, z, 0x2b2f34);
        inside(2.55, 4.55, 3.9, 0.14, width + 0.1, 0, 0x30343a);
        // 작업대·공구함·카트
        inside(4.05, 0.45, 0.75, 0.9, width * 0.34, -width * 0.26, 0x8f2b25);
        inside(4.05, 0.96, 0.82, 0.08, width * 0.36, -width * 0.26, 0xd6d8da);
        inside(4.18, 1.75, 0.5, 0.5, 1.1, -width * 0.26, 0x33383d);
        inside(3.9, 0.78, 0.9, 0.06, 2.4, width * 0.24, 0xa9adb1);
        inside(3.9, 0.39, 0.82, 0.72, 2.16, width * 0.24, 0x3a3f45);
        inside(1.55, 0.5, 0.75, 0.86, 0.9, width * 0.34, 0x202429);
        inside(1.55, 0.96, 0.62, 0.1, 0.7, width * 0.34, 0xc9ccce);
        // 벽에 건 화면과 천장 조명 두 줄
        garageScreens.push(
          boxAt(s - width * 0.3, side * (pit.dOuter + 4.36), 2.5, 0.06, 0.9, 1.5, 0xa8d8ff),
          boxAt(s + width * 0.28, side * (pit.dOuter + 4.36), 2.3, 0.06, 0.7, 1.1, 0x9fd0f5),
        );
        for (const x of [1.35, 3.5]) garageLights.push(boxAt(s, side * (pit.dOuter + x), 4.4, 0.5, 0.08, width * 0.72, 0xfff1d2));
        // 타이어 더미: 바닥에 눕혀 쌓는다
        for (const [x, z] of [[1.5, -width * 0.2], [1.5, width * 0.16], [3.1, width * 0.32]] as [number, number][]) {
          for (let k = 0; k < 3; k++) garageTyres.push(boxAt(s + z, side * (pit.dOuter + x), 0.14 + k * 0.24, 0.66, 0.22, 0.66, 0x15171b));
        }
        // 안에서 일하는 사람들: 서서 공구를 만지거나 작업대에 몸을 숙인다.
        for (const [x, z, h, suit] of [
          [2.6, -width * 0.22, 1.05, 0x262b31],
          [2.15, width * 0.12, 1.02, 0x30363c],
          [3.55, width * 0.28, 0.92, 0x23272c],
        ] as [number, number, number, number][]) {
          const px = track.pos(s + z, side * (pit.dOuter + x));
          const yaw = Math.atan2(px.hx, px.hz);
          garageCrew.push({ x: px.x, y: px.y + h * 0.5, z: px.z, w: 0.44, h, d: 0.3, yaw, color: suit });
          garageCrew.push({ x: px.x, y: px.y + h + 0.17, z: px.z, w: 0.27, h: 0.27, d: 0.25, yaw, color: 0xe6c8a6 });
        }
      }
      // A low strip under the rolled-up shutter makes the garage mouth read as a workshop at
      // night, not a black rectangle. It is above the car and cannot be touched on the way out.
      garageLights.push(boxAt(s, side * (pit.dOuter - 0.02), 4.58, 0.26, 0.07, gap * 0.62, 0xfff1d2));
      const start = s - gap * 0.5;
      // 차고 문 자리는 파사드를 비워 둔다: 그래야 열린 셔터 너머로 안이 실제로 보인다.
      const openA = s - gap * 0.42, openB = s + gap * 0.42;
      for (const [a, b, full] of [[start, openA, true], [openA, openB, false], [openB, start + gap, true]] as [number, number, boolean][]) {
        if (b - a < 0.01) continue;
        const u0 = (a - start) / gap, u1 = (b - start) / gap;
        if (full) addQuad(facadeStrip, facadePoint(a, 0.03), facadePoint(b, 0.03), facadePoint(a, 11.8), facadePoint(b, 11.8),
          [[u0, 0], [u1, 0], [u0, 1], [u1, 1]]);
        else addQuad(facadeStrip, facadePoint(a, 4.62), facadePoint(b, 4.62), facadePoint(a, 11.8), facadePoint(b, 11.8),
          [[u0, 0.39], [u1, 0.39], [u0, 1], [u1, 1]]);
      }
      const signPoint = (z: number, h: number) => {
        const q = track.pos(s + side * z, side * (pit.dOuter + 0.12));
        return [q.x, q.y + h, q.z];
      };
      const uTop = 1 - bay / TEAMS.length, uBottom = 1 - (bay + 1) / TEAMS.length;
      // 팀 간판은 열린 문 위로 올린다: 문 안을 가리지 않게.
      addQuad(signs, signPoint(-4, 4.78), signPoint(4, 4.78), signPoint(-4, 5.78), signPoint(4, 5.78),
        [[0, uBottom], [1, uBottom], [0, uTop], [1, uTop]]);
      const edge = pit.dOuter + 0.6;
      const pieces = [
        // 차고 안을 3.6m 깊이로 비워 두고, 그 뒤에 건물 본체를 세운다.
        boxAt(s, side * (edge + 8.35), 5.8, 8.5, 11.6, gap + 0.15, 0x9b988e),
        boxAt(s, side * (edge - 0.38), 4.7, 1.4, 0.35, gap + 0.15, 0xb2afa4),
        boxAt(s, side * (edge - 0.76), 8.1, 2.2, 0.34, gap + 0.22, 0x424d56),
        boxAt(s, side * (edge + 5.7), 11.86, 13.1, 0.42, gap + 0.3, 0xcecbc0),
        boxAt(s, side * (edge + 4.5), 12.64, 3.8, 1.15, gap * 0.42, 0x969a98),
        boxAt(s, side * (edge - 0.12), 4.05, 0.25, 0.56, gap * 0.58, team.primary),
        boxAt(start, side * (edge - 0.1), 2.17, 0.56, 4.35, 0.62, 0xa5a69f),
        boxAt(s + gap * 0.21, side * (pit.dOuter - 0.85), 0.56, 0.8, 0.9, 1.4, team.primary),
        boxAt(s - gap * 0.22, side * (pit.dWall + 1.07), 1.9, 0.14, 3.8, 0.14, 0x323b42),
        boxAt(s - gap * 0.22, side * (pit.dWall + 1.1), 3.8, 0.25, 0.87, 2.4, team.primary),
        // Facade depth: real pit buildings have fins, sills, a parapet and a roof rail standing
        // proud of the painted tile. They give the upper floor a shadow line from the cockpit and
        // finish the roofline instead of leaving it as a flat extrusion.
        boxAt(s - gap * 0.26, side * (edge - 0.90), 8.1, 0.16, 2.2, 0.18, 0x46535b),
        boxAt(s + gap * 0.26, side * (edge - 0.90), 8.1, 0.16, 2.2, 0.18, 0x46535b),
        boxAt(s, side * (edge - 0.94), 7.0, 0.22, 0.12, gap * 0.74, 0xb7b4a9),
        boxAt(s, side * (edge + 12.15), 12.12, 0.28, 0.50, gap + 0.2, 0x8f8d84),
        boxAt(s, side * (edge + 12.05), 12.55, 0.10, 0.08, gap * 0.86, 0x5f6a70),
        boxAt(s - gap * 0.40, side * (edge + 12.05), 12.52, 0.10, 1.0, 0.10, 0x5f6a70),
        boxAt(s, side * (edge + 12.05), 12.52, 0.10, 1.0, 0.10, 0x5f6a70),
        boxAt(s + gap * 0.40, side * (edge + 12.05), 12.52, 0.10, 1.0, 0.10, 0x5f6a70),
      ];
      // Garage-side service booms, drop hoses and pit-wall timing consoles.
      const service = s + Math.min(6.4, gap * 0.3);
      pieces.push(
        boxAt(service, side * (edge - 1.55), 3.28, 3.4, 0.22, 0.24, team.primary),
        boxAt(service, side * (edge - 3.12), 2.86, 0.055, 0.78, 0.055, 0x24282a),
        boxAt(service + 0.8, side * (edge - 0.95), 0.45, 0.72, 0.86, 1.5, 0x363a3c),
        boxAt(service + 0.8, side * (edge - 0.95), 0.91, 0.8, 0.08, 1.58, team.primary),
        boxAt(service, side * (pit.dWall + 0.37), 1.38, 0.56, 0.12, 2.2, 0x363c40),
        boxAt(service, side * (pit.dWall + 0.31), 1.72, 0.12, 0.58, 1.54, 0x232a2d),
        boxAt(service, side * (pit.dWall + 0.39), 1.73, 0.035, 0.39, 1.34, 0x527d87),
      );
      if (track.meta.id === "shanghai" && bay === 3) {
        // A glazed gallery spans the straight from the upper floor, clear above the racing line.
        const reach = edge + hw + 9;
        const mid = side * (edge - reach / 2);
        pieces.push(boxAt(s, mid, 9, reach, 0.38, 4.8, 0xcecec7),
          boxAt(s, mid, 10.24, reach, 2.1, 4.0, 0x485e69),
          boxAt(s, mid, 11.4, reach + 1, 0.27, 5.1, 0xc8c9bf));
        for (let x = 1; x < reach; x += 3.2)
          pieces.push(boxAt(s, side * (edge - x), 10.22, 0.15, 2.2, 4.12, 0xbbbab1));
      }
      roofBays.push(...pieces);
      if (bay % 3 === 2 || bay === pit.boxes.length - 1) {
        batchBoxes("Pit facade and garage equipment", circuitMetal, roofBays);
        roofBays.length = 0;
      }
      for (const [x0, x1, z0, z1] of [[-2.05, -1.86, -4.35, 4.35], [1.86, 2.05, -4.35, 4.35], [-2.05, 2.05, -4.35, -4.16], [-2.05, 2.05, 4.16, 4.35]]) {
        addQuad(boxFrames, paint(s, x0, z0), paint(s, x0, z1), paint(s, x1, z0), paint(s, x1, z1), markingUv, [white, white, white, white]);
      }
      addQuad(boxFrames, paint(s, -1.86, 3.65), paint(s, -1.86, 4.15), paint(s, 1.86, 3.65), paint(s, 1.86, 4.15),
        markingUv, [teamColor, teamColor, teamColor, teamColor]);
    });
    toMesh(signs, keep(new THREE.MeshBasicMaterial({ map: keep(T.garageSignTexture(TEAMS)), side: THREE.DoubleSide }))).name = "Team garage numbers";
    toMesh(facadeStrip, facadeMat);
    toMesh(boxFrames, boxPaint);
    batchBoxes("Garage crew", garageCrewMat, garageCrew);
    const garageTyreMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.94 }));
    batchBoxes("Garage interior", circuitMetal, garageInside);
    batchCylinders("Garage tyre stacks", garageTyreMat, garageTyres);
    batchBoxes("Garage ceiling lights", glow(keep(new THREE.MeshStandardMaterial({ color: 0x3a3833, emissive: 0xfff1d2, emissiveIntensity: 0 })), 3.4, 1.1), garageLights);
    batchBoxes("Garage screens", glow(keep(new THREE.MeshStandardMaterial({ color: 0x1b2228, emissive: 0x9fd8ff, emissiveIntensity: 0 })), 2.0, 0.8), garageScreens);
  }

  // ---------- people standing along the barriers, cheering as the field goes by
  {
    const rf = mulberry(track.n * 29 + 11);
    const L = track.length;
    const cornerS = track.corners.map((c) => (((c.i * track.step) % L) + L) % L);
    const distToCorners = (s: number) => {
      let m = 1e9;
      for (const c of cornerS) {
        let d = Math.abs(s - c);
        d = Math.min(d, L - d);
        m = Math.min(m, d);
      }
      return m;
    };
    const spots: { x: number; y: number; z: number; yaw: number }[] = [];
    for (let s = 0; s < L; s += 5.2) {
      // thicker at the start straight and at the corners, thin along the quiet parts
      const p = s < 330 || s > L - 50 ? 0.8 : distToCorners(s) < 110 ? 0.55 : 0.13;
      for (const side of [1, -1]) {
        if (rf() > p) continue;
        const rel = track.rel(s);
        if (side === pit.side && rel > pit.sIn - 25 && rel < pit.sOut + 25) continue;
        if (side === standSide && standRanges.some(([a, b]) => rel > a && rel < b)) continue;
        const { i } = track.idx(s);
        const w = side > 0 ? track.wallL[i] : track.wallR[i];
        const q = track.pos(s + (rf() - 0.5) * 3, side * (w + 1.6 + rf() * 2.8));
        spots.push({ x: q.x, y: q.y, z: q.z, yaw: Math.atan2(q.hx, q.hz) });
      }
    }
    // Seats on the main-straight grandstand: every second row, facing the track. Without these the
    // biggest stand in the game was a beautifully built, completely empty piece of scenery.
    for (const g of grandstands) {
      for (let row = 0; row < 10; row += 2) {
        const rise = 0.62 + row * 0.62 + 0.10;
        for (let z = -15.5; z <= 15.5; z += 2.6) {
          if (rf() < 0.12) continue;
          const q = track.pos(g.s + z, standSide * (g.front + row * 1.34 + 0.98));
          spots.push({ x: q.x, y: q.y + rise, z: q.z, yaw: Math.atan2(-standSide * q.hz, standSide * q.hx) });
        }
      }
    }
    // Four instanced draws keep the whole crowd cheap: bodies, heads, both arms and a flag per
    // supporter. Arms and flags are new here; they turn the old bobbing posts into a crowd that
    // visibly cheers as the field goes past.
    const take = Math.min(spots.length, 1900);
    const stride = spots.length / Math.max(1, take);
    // shoulders as well as a trunk: spectators behind a 1 m barrier then read as people, not as
    // a row of floating heads once only the tops clear the wall
    const bodyGeo = keep(mergeGeometries([
      new THREE.CylinderGeometry(0.20, 0.25, 0.86, 7),
      new THREE.CylinderGeometry(0.235, 0.265, 0.17, 7).translate(0, 0.965, 0),
    ])!);
    const headGeo = keep(new THREE.IcosahedronGeometry(0.17));
    const armGeo = keep(new THREE.CapsuleGeometry(0.052, 0.36, 3, 5).translate(0, -0.22, 0));
    const flagGeo = keep(new THREE.PlaneGeometry(0.38, 0.24).translate(0.19, 0, 0));
    // a cap, not a second head: a squashed hemisphere over the crown breaks up the row of bald
    // spheres and gives each supporter a silhouette at distance
    const capGeo = keep(new THREE.SphereGeometry(0.181, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(1, 0.62, 1));
    const bodyMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.85 }));
    const headMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.8 }));
    const armMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.8 }));
    const flagMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.7, side: THREE.DoubleSide }));
    const capMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.68 }));
    fanBody = new THREE.InstancedMesh(bodyGeo, bodyMat, take);
    fanHead = new THREE.InstancedMesh(headGeo, headMat, take);
    fanArm = new THREE.InstancedMesh(armGeo, armMat, take * 2);
    fanFlag = new THREE.InstancedMesh(flagGeo, flagMat, take);
    fanCap = new THREE.InstancedMesh(capGeo, capMat, take);
    for (const mesh of [fanBody, fanHead, fanArm, fanFlag, fanCap]) mesh.frustumCulled = false;
    // A real grandstand is mostly dark coats, jeans and grey jackets with a handful of team
    // colours. The old palette was nearly all saturated primaries, which at close range made the
    // crowd look like a row of plastic figures instead of people.
    const SHIRTS = [
      0x1a2531, 0x222f3d, 0x2b3947, 0x35434f, 0x40505c, 0x56636d, 0x6c747c, 0x8b9198,
      0xb9bec2, 0xd8d9d6, 0x3f4a3a, 0x5a4a3a, 0x6b4a3c, 0x7c3a3a, 0x2c4a6b, 0xc9a227,
    ];
    const SKINS = [0xf1d3b3, 0xe3b48c, 0xc98f68, 0xa8714f, 0x8d5a3b, 0x6b4430];
    const CAPS = [0x15161a, 0x2b3947, 0x6c747c, 0xd8d9d6, 0x1f3b73, 0x7c3a3a];
    const shirt = new THREE.Color();
    const skin = new THREE.Color();
    const capCol = new THREE.Color();
    const flagCol = new THREE.Color();
    const white = new THREE.Color(0xffffff);
    fans = [];
    fanDummy.position.set(0, -50, 0);
    fanDummy.rotation.set(0, 0, 0);
    fanDummy.scale.setScalar(0.001);
    fanDummy.updateMatrix();
    for (let k = 0; k < take * 2; k++) fanArm.setMatrixAt(k, fanDummy.matrix);
    for (let k = 0; k < take; k++) fanFlag.setMatrixAt(k, fanDummy.matrix);
    for (let k = 0; k < take; k++) {
      const sp = spots[Math.floor(k * stride)];
      // 1.55-1.95 m tall including the head: at the old 1.0-1.4 m the barrier hid the torso and
      // only a row of heads floated above it. Real proportions also make the crowd read at distance.
      const scale = 1.22 + rf() * 0.28;
      const flag = rf() < 0.09;
      fans.push({ ...sp, ph: rf() * 6.3, sc: scale, flag });
      shirt.setHex(SHIRTS[(rf() * SHIRTS.length) | 0]);
      skin.setHex(SKINS[(rf() * SKINS.length) | 0]);
      fanBody.setColorAt(k, shirt);
      fanHead.setColorAt(k, skin);
      fanArm.setColorAt(k * 2, shirt);
      fanArm.setColorAt(k * 2 + 1, shirt);
      fanCap.setColorAt(k, capCol.setHex(CAPS[(rf() * CAPS.length) | 0]));
      flagCol.copy(shirt).lerp(white, 0.25 + rf() * 0.35);
      fanFlag.setColorAt(k, flagCol);
      fanDummy.rotation.set(0, sp.yaw, 0);
      fanDummy.scale.setScalar(scale);
      fanDummy.position.set(sp.x, sp.y + 0.52 * scale, sp.z);
      fanDummy.updateMatrix();
      fanBody.setMatrixAt(k, fanDummy.matrix);
      fanDummy.position.y = sp.y + 1.15 * scale;
      fanDummy.updateMatrix();
      fanHead.setMatrixAt(k, fanDummy.matrix);
      fanDummy.position.y += 0.035 * scale;
      fanDummy.updateMatrix();
      fanCap.setMatrixAt(k, fanDummy.matrix);
    }
    for (const mesh of [fanBody, fanHead, fanArm, fanFlag, fanCap]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(fanBody, fanHead, fanArm, fanFlag, fanCap);
  }

  // braking boards before the slow corners
  const boardTex = ["300", "200", "100"].map((t) => keep(T.boardTexture(t)));
  const boardGeo = keep(new THREE.PlaneGeometry(1.1, 1.1));
  for (const c of track.corners) {
    // find braking start: where profile is well above the corner speed
    const cs = c.i * track.step;
    if (track.sample(track.vProfile, cs - 220) - c.v < 18) continue;
    const side = -c.dir || 1;
    boardTex.forEach((tx, k) => {
      const s = cs - 60 - (2 - k) * 100 - 40;
      const { i } = track.idx(s);
      const w = side > 0 ? track.wallL[i] : track.wallR[i];
      const p = track.pos(s, side * (w - 0.1));
      const m = new THREE.Mesh(boardGeo, glow(keep(new THREE.MeshStandardMaterial({ map: tx, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: 0 })), 0.45, 0.05));
      m.position.set(p.x, p.y + 1.9, p.z);
      m.rotation.y = Math.atan2(p.hx, p.hz) + Math.PI;
      const post = new THREE.Mesh(keep(new THREE.BoxGeometry(0.08, 1.4, 0.08)), steel);
      post.position.set(p.x, p.y + 0.7 + wallH * 0.3, p.z);
      scene.add(m, post);
    });
  }

  // ---------- floodlight poles, lit as it gets dark
  {
    const poles: THREE.Matrix4[] = [], heads: THREE.Matrix4[] = [];
    const brackets: Box[] = [];
    const lamps: { sample: number; x: number; y: number; z: number }[] = [];
    const tmp = new THREE.Object3D();
    const gapI = Math.round(cfg.lampGap / track.step);
    for (let i = 0; i < n; i += gapI) {
      const side = (i / gapI) % 2 ? 1 : -1;
      // set back a little further than before, and skipped wherever the footprint would land on
      // any part of the track (Suzuka's crossover: a pole used to come up through the road below)
      const w = (side > 0 ? track.wallL[i] : track.wallR[i]) + 3.4;
      const [x, y, z] = P(i, side * w, 0);
      if (onTrack(x, z, track, 2.6)) continue;
      tmp.position.set(x, y + 7, z); tmp.rotation.set(0, 0, 0); tmp.scale.set(1, 1, 1); tmp.updateMatrix();
      poles.push(tmp.matrix.clone());
      const [hx, , hz] = P(i, side * (w - 2.4), 0);
      tmp.position.set(hx, y + 14, hz); tmp.updateMatrix();
      heads.push(tmp.matrix.clone());
      lamps.push({ sample: i, x: hx, y: y + 14, z: hz });
      fixturePositions.push({ x: hx, y: y + 14, z: hz, tx: track.px[i], ty: y, tz: track.pz[i] });
      brackets.push(boxAt(i * track.step, side * (w - 1.2), 14.27, 2.75, 0.17, 0.24, 0x515963));
      brackets.push(boxAt(i * track.step, side * (w - 2.4), 14.26, 1.98, 0.19, 1.43, 0x38414b));
    }
    const poleM = new THREE.InstancedMesh(keep(new THREE.CylinderGeometry(0.12, 0.18, 14, 6)), steel, poles.length);
    poles.forEach((m, k) => poleM.setMatrixAt(k, m));
    const headM = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(1.78, 0.32, 1.22)), glow(keep(new THREE.MeshStandardMaterial({ color: 0xd8dade, emissive: 0xfff4dd, emissiveIntensity: 0 })), 13.5), heads.length);
    heads.forEach((m, k) => headM.setMatrixAt(k, m));
    batchBoxes("Floodlight brackets", circuitMetal, brackets);
    // Store the two neighbouring real fixtures per road vertex. Offsets interpolate in track
    // order even where the layout folds back on itself. No per-lamp shadow passes are needed.
    const coords = roadGeo.getAttribute("uv");
    const previous = new Float32Array(coords.count * 3), next = new Float32Array(coords.count * 3);
    let j = 0;
    for (let v = 0; lamps.length && v < coords.count; v++) {
      // All six vertices of a road quad use the pair at the segment midpoint.
      const segment = Math.floor(v / (lanes * 6));
      while (j < lamps.length && lamps[j].sample <= segment) j++;
      const a = lamps[(j + lamps.length - 1) % lamps.length], b = lamps[j % lamps.length];
      previous.set([a.x, a.y, a.z], v * 3);
      next.set([b.x, b.y, b.z], v * 3);
    }
    roadGeo.setAttribute("lampA", new THREE.BufferAttribute(previous, 3));
    roadGeo.setAttribute("lampB", new THREE.BufferAttribute(next, 3));
    scene.add(poleM, headM);
    // Two reusable spots on desktop; one on touch GPUs to preserve the mobile safety fix.
    const lightCount = matchMedia("(pointer: coarse)").matches ? 1 : 2;
    if (fixturePositions.length) for (let j = 0; j < lightCount; j++) {
      const l = new THREE.SpotLight(0xfff2df, 0, 70, Math.PI * 0.29, 0.72, 2);
      l.castShadow = false;
      localLamps.push(l);
      scene.add(l, l.target);
    }

    // The air under a floodlight is never clear: dust and drizzle scatter each beam into a cone,
    // and on camera that cone is a soft volume, not a glass triangle. Two cones per lamp — a
    // narrow core and a wide haze — are drawn by one shader that measures how close the view ray
    // passes to the beam axis, so the brightness follows the depth of air the ray actually looks
    // through: soft edges, a hot centre, drifting turbulence and a pool where it meets the road.
    // One merged mesh, one additive draw call, night only.
    {
      const pos: number[] = [], head: number[] = [], along: number[] = [], seeds: number[] = [];
      const layers: number[] = [], radii: number[] = [];
      const seg = 12, len = 13.9;
      // wide haze first, then the tight core that carries the lamp's own intensity
      // The haze shell is the lamp's dust/drizzle scatter, not a barn door of light: a narrow
      // 7 m skirt keeps the beam reading as a cone instead of a bright wall when the car is close.
      const SHELLS = [{ r: 7.2, l: 0 }, { r: 3.2, l: 1 }];
      lamps.forEach((L, k) => {
        const seed = (k * 0.61803398875) % 1;
        const yTop = L.y - 0.2, yBase = L.y - len;
        for (const sh of SHELLS) {
          for (let j = 0; j < seg; j++) {
            const a0 = (j / seg) * Math.PI * 2, a1 = ((j + 1) / seg) * Math.PI * 2;
            pos.push(
              L.x, yTop, L.z,
              L.x + Math.cos(a0) * sh.r, yBase, L.z + Math.sin(a0) * sh.r,
              L.x + Math.cos(a1) * sh.r, yBase, L.z + Math.sin(a1) * sh.r,
            );
            // apex, base, base: t runs 0 at the fixture to 1 at the ground
            along.push(0, 1, 1);
            for (let v = 0; v < 3; v++) {
              head.push(L.x, L.y, L.z);
              seeds.push(seed);
              layers.push(sh.l);
              radii.push(sh.r);
            }
          }
        }
      });
      const geo = keep(new THREE.BufferGeometry());
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("aHead", new THREE.Float32BufferAttribute(head, 3));
      geo.setAttribute("aT", new THREE.Float32BufferAttribute(along, 1));
      geo.setAttribute("aSeed", new THREE.Float32BufferAttribute(seeds, 1));
      geo.setAttribute("aLayer", new THREE.Float32BufferAttribute(layers, 1));
      geo.setAttribute("aR", new THREE.Float32BufferAttribute(radii, 1));
      lampShaftMat = keep(new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uLamps: { value: 0 },
          uRain: { value: 0 },
          uColor: { value: new THREE.Color(1.0, 0.93, 0.79) },
        },
        vertexShader: /* glsl */ `
          attribute vec3 aHead;
          attribute float aT, aSeed, aLayer, aR;
          varying vec3 vHead, vWorld;
          varying float vT, vSeed, vLayer, vR;
          void main() {
            vHead = aHead; vT = aT; vSeed = aSeed; vLayer = aLayer; vR = aR;
            vec4 wp = modelMatrix * vec4( position, 1.0 );
            vWorld = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime, uLamps, uRain;
          uniform vec3 uColor;
          varying vec3 vHead, vWorld;
          varying float vT, vSeed, vLayer, vR;
          float h21( vec2 p ) {
            p = fract( p * vec2( 123.34, 456.21 ) );
            p += dot( p, p + 45.32 );
            return fract( p.x * p.y );
          }
          float n2( vec2 p ) {
            vec2 i = floor( p ), f = fract( p );
            vec2 u = f * f * ( 3.0 - 2.0 * f );
            return mix( mix( h21( i ), h21( i + vec2( 1.0, 0.0 ) ), u.x ),
                        mix( h21( i + vec2( 0.0, 1.0 ) ), h21( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
          }
          void main() {
            vec3 ro = cameraPosition;
            vec3 rd = normalize( vWorld - ro );
            float t = clamp( vT, 0.0, 1.0 );
            // the beam widens as it falls: 10% of the base width at the fixture (the lens itself)
            float R = vR * ( 0.1 + 0.9 * t );
            // distance from the eye ray to the beam axis: this is the depth of lit air the pixel
            // looks through, so a grazing ray at the cone's edge fades instead of showing a seam
            vec3 nrm = cross( vec3( 0.0, -1.0, 0.0 ), rd );
            float nl = length( nrm );
            float d = nl > 1e-4 ? abs( dot( ro - vHead, nrm ) ) / nl
                                : length( cross( ro - vHead, vec3( 0.0, -1.0, 0.0 ) ) );
            float k = clamp( d / R, 0.0, 1.0 );
            float prof = pow( max( 0.0, 1.0 - k * k ), 2.0 );
            // brightest just under the fixture, thinning with height, plus a small pool where the
            // beam meets the road. The pool used to be a wide bright disc that washed the tarmac
            // as the car drove under a pole; it is now faint and fades out before the ground plane
            // so the road keeps its own shading instead of a painted circle of light.
            float a0 = exp( -t * 2.1 ) * smoothstep( 0.0, 0.09, t );
            a0 += 0.11 * exp( -pow( ( t - 0.94 ) / 0.09, 2.0 ) );
            a0 *= 1.0 - smoothstep( 0.9, 0.985, t );
            float dist = distance( vWorld, ro );
            // Standing next to a pole, the wide shell fills half the screen with additive haze.
            // Close to a lamp axis the beam is thinned so the ground stays readable.
            float axisDist = length( cameraPosition.xz - vHead.xz );
            float closeGuard = mix( 0.3, 1.0, smoothstep( 2.5, 20.0, axisDist ) );
            // cheap turbulence: drizzle and dust drifting down through the cone. The wide haze
            // shell covers most of the beam's pixels but carries only a 0.16 weight, where the
            // drifting detail is invisible; only the narrow core pays for the value noise. The
            // cone, its gradients and its contribution are otherwise unchanged.
            float turb = 1.0;
            if ( dist < 420.0 && vLayer > 0.5 ) {
              float drift = uTime * ( 0.05 + 0.06 * uRain );
              vec2 q = vWorld.xz * 0.5 + vec2( vSeed * 19.0 );
              float n1 = n2( q + vec2( drift * 0.7, -drift ) );
              turb = 0.58 + 0.42 * n1;
              turb *= 0.86 + 0.14 * sin( vWorld.y * 1.9 - uTime * 0.7 + vSeed * 27.0 );
            }
            float nearFade = smoothstep( 1.2, 5.5, dist );
            float farFade = 1.0 / ( 1.0 + 0.0007 * dist );
            float layerW = mix( 0.11, 0.62, vLayer );
            float a = prof * a0 * turb * nearFade * farFade * layerW * uLamps * closeGuard * ( 0.95 + 1.0 * uRain );
            // 8-bit dither: a soft additive cone otherwise shows banding rings against the sky and
            // the tarmac, which is most of what made the light look like a flat painted shape.
            a *= 0.965 + 0.035 * h21( gl_FragCoord.xy + vec2( uTime * 7.0 ) );
            vec3 col = mix( uColor * vec3( 0.92, 0.95, 1.0 ), uColor, vLayer );
            // premultiplied: the source is added as it is, so the thin edges stay faint haze instead
            // of being squared away by a second alpha multiply
            gl_FragColor = vec4( col * a, clamp( a, 0.0, 0.8 ) );
          }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, premultipliedAlpha: true, side: THREE.BackSide,
      }));
      lampShafts = new THREE.Mesh(geo, lampShaftMat);
      lampShafts.name = "Floodlight beams";
      lampShafts.renderOrder = 2;
      lampShafts.visible = false;
      lampShafts.frustumCulled = false;
      scene.add(lampShafts);

      // The fixture itself: a camera-facing halo with a hot core, a wide soft falloff and the
      // faint cross flare a real arc lamp throws on a lens. This is what makes a pole read as a
      // light source instead of a bright painted box.
      {
        const gp: number[] = [], gc: number[] = [], gs: number[] = [], gsd: number[] = [];
        const QUAD = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
        lamps.forEach((L, k) => {
          const seed = (k * 0.7548776662) % 1;
          for (const [qx, qy] of QUAD) {
            gp.push(L.x, L.y - 0.1, L.z);
            gc.push(qx, qy);
            gs.push(6.2);
            gsd.push(seed);
          }
        });
        const gGeo = keep(new THREE.BufferGeometry());
        gGeo.setAttribute("position", new THREE.Float32BufferAttribute(gp, 3));
        gGeo.setAttribute("aCorner", new THREE.Float32BufferAttribute(gc, 2));
        gGeo.setAttribute("aSize", new THREE.Float32BufferAttribute(gs, 1));
        gGeo.setAttribute("aSeed", new THREE.Float32BufferAttribute(gsd, 1));
        lampHaloMat = keep(new THREE.ShaderMaterial({
          uniforms: { uLamps: { value: 0 } },
          vertexShader: /* glsl */ `
            attribute vec2 aCorner;
            attribute float aSize, aSeed;
            varying vec2 vC;
            varying float vSeed;
            void main() {
              vC = aCorner; vSeed = aSeed;
              vec4 mv = modelViewMatrix * vec4( position, 1.0 );
              mv.xy += aCorner * aSize * 0.5;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */ `
            uniform float uLamps;
            varying vec2 vC;
            varying float vSeed;
            void main() {
              float r = length( vC );
              if ( r > 1.0 ) discard;
              float hot = exp( -r * r * 420.0 );
              float core = exp( -r * r * 85.0 );
              float halo = pow( max( 0.0, 1.0 - r ), 3.2 ) * 0.34;
              float ang = atan( vC.y, vC.x );
              float spikes = pow( abs( cos( ang * 2.0 + vSeed * 6.0 ) ), 44.0 ) * exp( -r * 5.0 ) * 0.16;
              // feather the very edge of the quad so the halo never ends on a visible disc
              float a = ( hot * 0.9 + core * 0.5 + halo + spikes ) * uLamps * ( 1.0 - smoothstep( 0.86, 1.0, r ) );
              gl_FragColor = vec4( vec3( 1.0, 0.95, 0.84 ) * a, clamp( a, 0.0, 1.0 ) );
            }`,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, premultipliedAlpha: true,
        }));
        lampHalo = new THREE.Mesh(gGeo, lampHaloMat);
        lampHalo.name = "Floodlight halos";
        lampHalo.renderOrder = 3;
        lampHalo.visible = false;
        lampHalo.frustumCulled = false;
        scene.add(lampHalo);
      }
    }
  }

  splitStrip(roadMesh, "Road section", stripSamples * lanes * 6);

  // ---------- grass tufts on the verges
  // A flat green plane is the giveaway of a cheap circuit. Thousands of instanced blade clusters
  // just outside the painted run-off give the verge a real silhouette and catch the low sun.
  if (cfg.ground === "grass" && !track.meta.street) {
    // A blade cluster is 13 leaning triangles with dark roots and a sunlit tip, all in one
    // geometry so a whole verge is still a single instanced draw call.
    const bladeCluster = (count: number, minH: number, maxH: number, seed: number) => {
      const g = keep(new THREE.BufferGeometry());
      const pos: number[] = [], col: number[] = [];
      const rr = mulberry(seed);
      for (let b = 0; b < count; b++) {
        const a = rr() * Math.PI * 2;
        const r0 = 0.03 + rr() * 0.16;
        const bx = Math.cos(a) * r0, bz = Math.sin(a) * r0;
        const h = minH + rr() * (maxH - minH);
        const lean = 0.07 + rr() * 0.17;
        const w = 0.016 + rr() * 0.022;
        const dx = Math.cos(a + 1.57) * w, dz = Math.sin(a + 1.57) * w;
        pos.push(bx - dx, 0, bz - dz, bx + dx, 0, bz + dz,
          bx + Math.cos(a) * lean, h, bz + Math.sin(a) * lean);
        const tip = 0.5 + rr() * 0.38;
        col.push(0.10, 0.20, 0.07, 0.10, 0.20, 0.07, tip * 0.95, tip * 1.22, tip * 0.58);
      }
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      g.computeVertexNormals();
      return g;
    };
    const tg = bladeCluster(13, 0.24, 0.68, track.n * 9173 + 41);
    // the wider field beyond the mown verge: fewer, shorter blades in a bigger, softer clump
    const tgFar = bladeCluster(5, 0.15, 0.34, track.n * 9173 + 47);
    const spots: THREE.Matrix4[] = [];
    const tints: THREE.Color[] = [];
    const farSpots: THREE.Matrix4[] = [];
    const td = new THREE.Object3D();
    const trand = mulberry(track.n * 37 + 3);
    const tint = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const s = i * track.step;
      for (const side of [1, -1]) {
        const wa = side > 0 ? track.wallL[i] : track.wallR[i];
        // the painted run-off and the kerb take the first five and a half metres
        const start = hw + 5.6;
        if (wa - start < 2.4) continue;
        // the outside of a fast corner is a gravel trap, not a lawn
        if (corner[i] > 1 / 160 && Math.sign(track.kappa[i]) !== side) continue;
        if (trand() > 0.5) continue;
        const d = side * (start + trand() * Math.min(wa - start - 1.2, 16));
        const q = track.pos(s, d);
        td.position.set(q.x, q.y - 0.03, q.z);
        td.rotation.set(0, trand() * 6.283, 0);
        const sc = 0.8 + trand() * 1.15;
        td.scale.set(sc, sc * (0.8 + trand() * 0.6), sc);
        td.updateMatrix();
        spots.push(td.matrix.clone());
        // a little more yellow where the grass is dry, a little bluer in the shade of a corner
        tint.setRGB(0.82 + trand() * 0.36, 0.86 + trand() * 0.26, 0.78 + trand() * 0.26);
        tints.push(tint.clone());
        // and a looser, shorter field further out, so the lawn keeps texture into the middle distance
        if (trand() < 0.8) {
          const fd = side * (start + 15 + trand() * 34);
          if (Math.abs(fd) < wa - 1.5) {
            const fq = track.pos(s + (trand() - 0.5) * 3, fd);
            td.position.set(fq.x, fq.y - 0.04, fq.z);
            td.rotation.set(0, trand() * 6.283, 0);
            const fs = 1.2 + trand() * 1.5;
            td.scale.set(fs, fs * (0.8 + trand() * 0.5), fs);
            td.updateMatrix();
            farSpots.push(td.matrix.clone());
          }
        }
      }
    }
    const tuftMat = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }));
    const tufts = new THREE.InstancedMesh(tg, tuftMat, spots.length);
    spots.forEach((m, k) => { tufts.setMatrixAt(k, m); tufts.setColorAt(k, tints[k]); });
    // one instanced draw covers the whole circuit, so before this every blade cluster on the map
    // was submitted even when it stood behind the camera. The bounding sphere lets the verge that
    // is in view be drawn and the rest be skipped.
    tufts.computeBoundingSphere();
    tufts.frustumCulled = true;
    tufts.name = "Verge grass";
    scene.add(tufts);
    if (farSpots.length) {
      const far = new THREE.InstancedMesh(tgFar, tuftMat, farSpots.length);
      farSpots.forEach((m, k) => far.setMatrixAt(k, m));
      far.computeBoundingSphere();
      far.frustumCulled = true;
      far.name = "Field grass";
      scene.add(far);
    }
  }

  // ---------- trees
  const rand = mulberry(track.n * 13 + 7);
  // Fit a shoreline beside a lakeside or marina sector using the local track axes.
  // Bound its footprint by the nearest road, including other sections of the same map.
  let shore: { x: number; z: number; hx: number; hz: number; length: number; width: number } | undefined;
  // The open sea is one huge disc set back from the circuit, so its coast falls a few hundred
  // metres out and can never reach the tarmac whatever shape the lap has.
  let sea: { x: number; z: number; r: number } | undefined;
  const waterCfg = bk.water;
  if (waterCfg?.kind === "sea") {
    const r = 3200;
    const away = r + span * 0.55 + 160;
    let best = -Infinity, bx = cx, bz = cz;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const x = cx + Math.cos(a) * away, z = cz + Math.sin(a) * away;
      let closest = Infinity;
      for (let i = 0; i < n; i += 3) closest = Math.min(closest, Math.hypot(track.px[i] - x, track.pz[i] - z));
      if (closest > best) { best = closest; bx = x; bz = z; }
    }
    sea = { x: bx, z: bz, r };
  } else if (waterCfg) {
    let best = 0;
    for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 40))) {
      const distance = i * track.step;
      if (Math.abs(track.rel(distance)) < 440) continue;
      for (const side of [-1, 1]) {
        const q = track.pos(distance, side * 155);
        let clearance = Infinity;
        for (let k = 0; k < n; k += 4) {
          clearance = Math.min(clearance, Math.hypot(track.px[k] - q.x, track.pz[k] - q.z)
            - Math.max(track.wallL[k], track.wallR[k]) - 18);
        }
        if (clearance > best && clearance > 75) {
          best = clearance;
          shore = { x: q.x, z: q.z, hx: q.hx, hz: q.hz, length: clearance * 0.96, width: clearance * 0.63 };
        }
      }
    }
  }
  if (waterCfg) {
    const waterMat = keep(new THREE.MeshStandardMaterial({
      color: waterCfg.color, roughness: 0.16, metalness: 0.36,
    }));
    const waterGeo = keep(new THREE.CircleGeometry(1, 56));
    waterGeo.rotateX(-Math.PI / 2);
    if (sea) {
      const water = new THREE.Mesh(waterGeo, waterMat);
      water.position.set(sea.x, G(sea.x, sea.z) - 0.45, sea.z);
      water.scale.set(sea.r, 1, sea.r);
      water.name = "Coastline";
      scene.add(water);
    } else if (shore) {
      const water = new THREE.Mesh(waterGeo, waterMat);
      water.position.set(shore.x, G(shore.x, shore.z) - 0.05, shore.z);
      water.rotation.y = Math.atan2(shore.hx, shore.hz);
      water.scale.set(shore.width, 1, shore.length);
      water.name = "Waterside sector";
      scene.add(water);
    }
  }
  const onWater = (x: number, z: number, pad: number) => {
    if (sea && Math.hypot(x - sea.x, z - sea.z) < sea.r + pad) return true;
    if (!shore) return false;
    const dx = x - shore.x, dz = z - shore.z;
    return ((dx * shore.hz - dz * shore.hx) / (shore.width + pad)) ** 2
      + ((dx * shore.hx + dz * shore.hz) / (shore.length + pad)) ** 2 < 1;
  };
  // ---------- trees, in the species the real venue is planted with: broadleaf parkland at Monza
  // and Silverstone, conifer stands at Spa and Spielberg, slender cypresses in Monaco, and palms
  // wherever palms are what actually lines the circuit (Miami, Jeddah, Sepang, Yas).
  if (cfg.trees || bk.palms) {
    const tmp = new THREE.Object3D();
    // Each 320 m cell carries the detailed tree (lobes, tiers, leaf texture, real shadow) and the
    // cheap one; update() shows the detailed set only in the cells round the car.
    const plant = (geos: [THREE.BufferGeometry, THREE.BufferGeometry], mat: THREE.MeshStandardMaterial, mats: THREE.Matrix4[], shades?: THREE.Color[]) => {
      if (!mats.length) return;
      keep(geos[0]); keep(geos[1]);
      const cells = new Map<string, number[]>();
      for (const [i, matrix] of mats.entries()) {
        const x = Math.floor(matrix.elements[12] / 320), z = Math.floor(matrix.elements[14] / 320);
        const id = `${x},${z}`;
        const indices = cells.get(id);
        if (indices) indices.push(i);
        else cells.set(id, [i]);
      }
      for (const [id, indices] of cells) {
        const [x, z] = id.split(",").map(Number);
        const pair = geos.map((geo, level) => {
          const mesh = keep(new THREE.InstancedMesh(geo, mat, indices.length));
          indices.forEach((i, slot) => {
            mesh.setMatrixAt(slot, mats[i]);
            if (shades) mesh.setColorAt(slot, shades[i]);
          });
          mesh.computeBoundingBox();
          mesh.computeBoundingSphere();
          mesh.name = level ? "Vegetation cell" : "Vegetation cell (near)";
          mesh.castShadow = false;
          mesh.visible = level === 1;
          scene.add(mesh);
          return mesh;
        });
        treeLods.push({ near: pair[0], far: pair[1], x: (x + 0.5) * 320, z: (z + 0.5) * 320 });
      }
    };
    const pad = 380;
    const margin = track.meta.street ? 12 : 26;
    const clear = (x: number, z: number, m: number) => !onWater(x, z, 6) && clearOfTrack(x, z, track, m, -1);
    const trunkGeos: [THREE.BufferGeometry, THREE.BufferGeometry] = [F.trunk(true), F.trunk(false)];
    const trunkMat = keep(new THREE.MeshStandardMaterial({ color: 0x5a4330, roughness: 1, vertexColors: true }));
    // one leaf texture for every crown: colour from the vertex shade and instance tint, relief
    // from the same image as a bump map
    const leafTex = keep(T.foliageTexture());
    const style = bk.veg ?? (cfg.trees > 2000 ? "pine" : "broadleaf");
    const spots: { x: number; z: number; h: number }[] = [];
    let tries = 0;
    while (spots.length < cfg.trees && tries++ < cfg.trees * 12) {
      const x = track.minX - pad + rand() * (track.maxX - track.minX + 2 * pad);
      const z = track.minZ - pad + rand() * (track.maxZ - track.minZ + 2 * pad);
      if (!clear(x, z, margin)) continue;
      spots.push({ x, z, h: 7 + rand() * 9 });
    }
    const trunkAt = (sp: { x: number; z: number }, h: number, thick: number) => {
      tmp.rotation.set(0, 0, 0);
      tmp.position.set(sp.x, G(sp.x, sp.z) + h * 0.2, sp.z);
      tmp.scale.set(thick, h * 0.4, thick);
      tmp.updateMatrix();
      return tmp.matrix.clone();
    };
    // broadleaf: the rounded parkland canopy
    if (style === "broadleaf" || style === "mixed") {
      const list = style === "mixed" ? spots.filter((_, i) => i % 3 !== 0) : spots;
      const foliage: THREE.Matrix4[] = [], trunks: THREE.Matrix4[] = [];
      for (const sp of list) {
        const h = sp.h;
        // the crown sits on a visible trunk, as a parkland tree does: clear stem to about a
        // quarter of the height, crown to the top
        tmp.position.set(sp.x, G(sp.x, sp.z) + h * 0.62, sp.z);
        tmp.rotation.set(0, rand() * 6, 0);
        const s = h * (0.35 + rand() * 0.15);
        tmp.scale.set(s, h * 0.42, s);
        tmp.updateMatrix(); foliage.push(tmp.matrix.clone());
        trunks.push(trunkAt(sp, h * 1.3, 1));
      }
      // Several overlapping lobes with soft normals, baked sky occlusion under and inside the
      // crown, and a leaf texture with relief: a tree, not a painted ball.
      const leafMat = keep(new THREE.MeshStandardMaterial({ color: new THREE.Color(cfg.leaf).multiplyScalar(1.8), map: leafTex, bumpMap: leafTex, bumpScale: 2.2, roughness: 0.9, vertexColors: true }));
      const tint = new THREE.Color();
      plant([F.broadleafCrown(true), F.broadleafCrown(false)], leafMat, foliage, foliage.map(() => tint.setHSL(0.25 + rand() * 0.08, 0.45, 0.22 + rand() * 0.12).clone()));
      plant(trunkGeos, trunkMat, trunks);
    }
    // conifers: a tall dark cone (pine) or a slender near-black column (cypress)
    if (style === "pine" || style === "cypress" || style === "mixed") {
      const list = style === "mixed" ? spots.filter((_, i) => i % 3 === 0) : spots;
      const crowns: THREE.Matrix4[] = [], trunks: THREE.Matrix4[] = [];
      for (const sp of list) {
        const h = style === "cypress" ? 9 + rand() * 5 : sp.h * (1.15 + rand() * 0.5);
        tmp.rotation.set(0, rand() * 6, 0);
        tmp.position.set(sp.x, G(sp.x, sp.z) + (style === "cypress" ? h * 0.5 : h * 0.6), sp.z);
        tmp.scale.set(h * (style === "cypress" ? 0.14 : 0.24), h * (style === "cypress" ? 0.96 : 0.8), h * (style === "cypress" ? 0.14 : 0.24));
        tmp.updateMatrix(); crowns.push(tmp.matrix.clone());
        trunks.push(trunkAt(sp, h * 0.9, 0.8));
      }
      // tiered, ragged conifer skirts (open underneath, so both faces draw) or a lumpy cypress
      // flame; the shade darkens toward the foot and under each tier
      const pineMat = keep(new THREE.MeshStandardMaterial({
        color: new THREE.Color(cfg.leaf).multiplyScalar(style === "cypress" ? 0.8 : 0.9).getHex(), map: leafTex, bumpMap: leafTex, bumpScale: 1.6,
        roughness: 0.95, vertexColors: true, side: style === "cypress" ? THREE.FrontSide : THREE.DoubleSide,
      }));
      const coniferGeos: [THREE.BufferGeometry, THREE.BufferGeometry] = style === "cypress"
        ? [F.cypressCrown(true), F.cypressCrown(false)] : [F.pineCrown(true), F.pineCrown(false)];
      plant(coniferGeos, pineMat, crowns);
      plant(trunkGeos, trunkMat, trunks);
    }
    // palms: a leaning trunk and a crown of drooping fronds
    if (bk.palms) {
      const trunks: THREE.Matrix4[] = [], fronds: THREE.Matrix4[] = [];
      const palmPad = 380;
      let made = 0, attempts = 0;
      while (made < bk.palms && attempts++ < bk.palms * 24) {
        const x = track.minX - palmPad + rand() * (track.maxX - track.minX + 2 * palmPad);
        const z = track.minZ - palmPad + rand() * (track.maxZ - track.minZ + 2 * palmPad);
        if (!clear(x, z, track.meta.street ? 9 : 18)) continue;
        made++;
        const h = 9 + rand() * 7;
        const lean = (rand() - 0.5) * 0.16;
        tmp.rotation.set(lean, rand() * 6.28, lean * 0.6);
        tmp.position.set(x, G(x, z) + h * 0.5, z);
        tmp.scale.set(1.1, h, 1.1);
        tmp.updateMatrix(); trunks.push(tmp.matrix.clone());
        for (let f = 0; f < 7; f++) {
          const a = (f / 7) * Math.PI * 2 + rand() * 0.5;
          tmp.position.set(x + Math.cos(a) * 2.4, G(x, z) + h - 0.5 + rand() * 0.7, z + Math.sin(a) * 2.4);
          tmp.rotation.set(0, a, 1.05 + rand() * 0.3);
          tmp.scale.set(1.7, 4.4 + rand() * 1.4, 0.5);
          tmp.updateMatrix(); fronds.push(tmp.matrix.clone());
        }
      }
      const palmTrunkMat = keep(new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 1 }));
      const frondMat = keep(new THREE.MeshStandardMaterial({ color: 0x2f6b2a, roughness: 0.9, flatShading: true, side: THREE.DoubleSide }));
      const palmTrunk = () => new THREE.CylinderGeometry(0.3, 0.5, 1, 6);
      const frond = () => new THREE.ConeGeometry(1, 1, 4);
      plant([palmTrunk(), palmTrunk()], palmTrunkMat, trunks);
      plant([frond(), frond()], frondMat, fronds);
    }
  }

  // ---------- city blocks
  if (cfg.buildings) {
    const bMat = glow(facadeMaterial(keep), 1.35);
    // a park or desert circuit sees the town from a distance
    const near = track.meta.scenery === "city" ? 36 : 260;
    const tmp = new THREE.Object3D();
    const mats: THREE.Matrix4[] = [];
    const pad = 700;
    const cell = 46;
    for (let x = track.minX - pad; x < track.maxX + pad; x += cell) {
      for (let z = track.minZ - pad; z < track.maxZ + pad; z += cell) {
        if (rand() < 0.25) continue;
        const bx = x + rand() * 10, bz = z + rand() * 10;
        if (onWater(bx, bz, 25) || !clearOfTrack(bx, bz, track, near, -1)) continue;
        const dc = Math.hypot(bx - cx, bz - cz) / span;
        const h = 18 + rand() * (dc < 0.6 ? 150 : 70) * (rand() < 0.15 ? 1.8 : 1);
        const w = 18 + rand() * 18, d = 18 + rand() * 18;
        tmp.position.set(bx, G(bx, bz) - 1 + h / 2, bz); tmp.scale.set(w, h, d); tmp.rotation.set(0, 0, 0); tmp.updateMatrix();
        mats.push(tmp.matrix.clone());
        if (mats.length >= cfg.buildings) break;
      }
      if (mats.length >= cfg.buildings) break;
    }
    const bg = keep(new THREE.BoxGeometry(1, 1, 1));
    const roofMat = keep(new THREE.MeshStandardMaterial({ color: 0x69717a, roughness: 0.84, metalness: 0.16 }));
    // street level: a dark stone and glass podium a storey and a half tall, standing slightly
    // proud of the tower, with a thin canopy over the shop fronts
    const podiumMat = keep(new THREE.MeshStandardMaterial({ color: 0x3a3e44, roughness: 0.35, metalness: 0.45 }));

    // Each city cell has its own bounds; cameras and the shadow pass can reject it independently.
    const cells = new Map<string, number[]>();
    // the stone a real block is faced with: sandstone, limestone, warm render, grey concrete and
    // the odd dark modern cladding, not one blue-grey for the whole town
    const stones: [number, number, number][] = [[0.1, 0.48, 0.72], [0.11, 0.3, 0.84], [0.06, 0.42, 0.62], [0.03, 0.38, 0.5], [0.6, 0.05, 0.78], [0.58, 0.08, 0.6], [0.6, 0.1, 0.42]];
    const tints = mats.map(() => {
      const [h, sat, l] = stones[Math.floor(rand() * stones.length)];
      return new THREE.Color().setHSL(h + (rand() - 0.5) * 0.02, sat, l * (0.92 + rand() * 0.14));
    });
    mats.forEach((m, k) => {
      const key = Math.floor(m.elements[12] / 320) + "," + Math.floor(m.elements[14] / 320);
      const cell = cells.get(key);
      if (cell) cell.push(k); else cells.set(key, [k]);
    });
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), sz = new THREE.Vector3();
    for (const cell of cells.values()) {
      const im = keep(new THREE.InstancedMesh(bg, bMat, cell.length));
      // roof slab and rooftop plant share one draw, podium and canopy another
      const roofs = keep(new THREE.InstancedMesh(bg, roofMat, cell.length * 2));
      const podiums = keep(new THREE.InstancedMesh(bg, podiumMat, cell.length * 2));
      const n2 = cell.length;
      cell.forEach((k, slot) => {
        const matrix = mats[k];
        im.setMatrixAt(slot, matrix); im.setColorAt(slot, tints[k]);
        matrix.decompose(p, q, sz);
        tmp.quaternion.copy(q);
        tmp.position.set(p.x, p.y + sz.y / 2 + 0.65, p.z);
        tmp.scale.set(sz.x * 1.025, 1.3, sz.z * 1.025); tmp.updateMatrix(); roofs.setMatrixAt(slot, tmp.matrix);
        const plantH = 1.6 + (k % 5) * 0.72;
        tmp.position.y += 0.65 + plantH / 2;
        tmp.scale.set(sz.x * (0.28 + (k % 3) * 0.09), plantH, sz.z * 0.42); tmp.updateMatrix(); roofs.setMatrixAt(n2 + slot, tmp.matrix);
        const base = p.y - sz.y / 2;
        tmp.position.set(p.x, base + 1 + 2.75, p.z);
        tmp.scale.set(sz.x + 0.5, 5.5, sz.z + 0.5); tmp.updateMatrix(); podiums.setMatrixAt(slot, tmp.matrix);
        tmp.position.set(p.x, base + 1 + 5.7, p.z);
        tmp.scale.set(sz.x + 2.2, 0.32, sz.z + 2.2); tmp.updateMatrix(); podiums.setMatrixAt(n2 + slot, tmp.matrix);
      });
      im.computeBoundingSphere(); roofs.computeBoundingSphere(); podiums.computeBoundingSphere();
      im.name = "City facade cell"; roofs.name = "City roof cell"; podiums.name = "City street level cell";
      scene.add(im, roofs, podiums);
    }
  }

  // ---------- the horizon the real circuit actually has: its own city, its own mountains or
  // dunes, and one landmark that identifies the place from the car.
  {
    const b = mulberry(track.n * 71 + 5);
    const tmp = new THREE.Object3D();
    const cityMat = glow(facadeMaterial(keep), 1.3);
    const stoneMat = keep(new THREE.MeshStandardMaterial({ color: 0xd9d0bd, roughness: 0.88 }));
    const darkMat = keep(new THREE.MeshStandardMaterial({ color: 0x2f3238, roughness: 0.6, metalness: 0.4 }));
    // a clear patch away from the track and the water for distant scenery to stand on
    const spot = (dist: number) => {
      for (let k = 0; k < 20; k++) {
        const a = (k / 20) * Math.PI * 2 + 0.37;
        const x = cx + Math.cos(a) * dist, z = cz + Math.sin(a) * dist;
        if (clearOfTrack(x, z, track, 60, -1) && !onWater(x, z, 40)) return { x, z };
      }
      return { x: cx + dist * 0.72, z: cz + dist * 0.72 };
    };
    // a real city on the horizon: towers clustered into a downtown, tallest in the middle
    if (bk.skyline) {
      const sc = bk.skyline, count = sc.count ?? 26;
      const at = spot(span * 0.85 + 1500);
      const boxes: THREE.Matrix4[] = [];
      for (let k = 0; k < count; k++) {
        const t = count > 1 ? k / (count - 1) : 0.5;
        const h = sc.height * (0.35 + 0.75 * Math.sin(Math.PI * t)) * (0.6 + b() * 0.7);
        { const bx = at.x + (b() - 0.5) * 950, bz = at.z + (b() - 0.5) * 700; tmp.position.set(bx, G(bx, bz) + h / 2 - 4, bz); }
        tmp.rotation.set(0, b() * 0.5, 0);
        tmp.scale.set(28 + b() * 28, h, 28 + b() * 28);
        tmp.updateMatrix();
        boxes.push(tmp.matrix.clone());
      }
      const im = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(1, 1, 1)), cityMat, boxes.length);
      boxes.forEach((m, k) => im.setMatrixAt(k, m));
      const c = new THREE.Color();
      boxes.forEach((_, k) => im.setColorAt(k, c.set(sc.color).multiplyScalar(0.85 + b() * 0.3)));
      im.frustumCulled = false;
      scene.add(im);
    }
    // long ridges, with snow on the peaks where the real range has it
    if (bk.ridge) {
      const rc = bk.ridge, count = 26;
      const rock = keep(new THREE.MeshStandardMaterial({ color: rc.color, roughness: 1, flatShading: true }));
      const im = new THREE.InstancedMesh(keep(new THREE.ConeGeometry(1, 1, 5, 1)), rock, count);
      const caps: THREE.Matrix4[] = [];
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2 + b() * 0.4;
        const rr = span * 0.9 + 2800 + b() * 2200;
        const h = rc.height * (0.6 + b() * 0.9);
        // a ridge must stay outside the circuit however broad its foot is
        const wide = Math.min(h * (1.4 + b() * 0.9), Math.max(280, rr - (span * 0.8 + 320)));
        tmp.position.set(cx + Math.cos(a) * rr, G(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr) + h / 2 - 40, cz + Math.sin(a) * rr);
        tmp.rotation.set(0, b() * 3, 0);
        tmp.scale.set(wide, h, wide);
        tmp.updateMatrix(); im.setMatrixAt(k, tmp.matrix);
        if (rc.snow) {
          tmp.position.set(cx + Math.cos(a) * rr, G(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr) - 40 + h * 0.85, cz + Math.sin(a) * rr);
          tmp.scale.set(wide * 0.3, h * 0.3, wide * 0.3);
          tmp.updateMatrix(); caps.push(tmp.matrix.clone());
        }
      }
      im.frustumCulled = false;
      scene.add(im);
      if (caps.length) {
        const capMat = keep(new THREE.MeshStandardMaterial({ color: 0xf4f7fa, roughness: 0.95, flatShading: true }));
        const cm = new THREE.InstancedMesh(keep(new THREE.ConeGeometry(1, 1, 5, 1)), capMat, caps.length);
        caps.forEach((m, k) => cm.setMatrixAt(k, m));
        cm.frustumCulled = false;
        scene.add(cm);
      }
    }
    // dunes: long low sand ridges rather than pointy hills
    if (bk.dunes) {
      const sandMat = keep(new THREE.MeshStandardMaterial({ color: 0xd3ac78, roughness: 1, flatShading: true }));
      const im = new THREE.InstancedMesh(keep(new THREE.SphereGeometry(1, 12, 7, 0, Math.PI * 2, 0, Math.PI / 2)), sandMat, 40);
      for (let k = 0; k < 40; k++) {
        const a = (k / 40) * Math.PI * 2 + b() * 0.5;
        const rr = span * 0.9 + 500 + b() * 1600;
        tmp.position.set(cx + Math.cos(a) * rr, G(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr) - 6, cz + Math.sin(a) * rr);
        tmp.rotation.set(0, b() * 3, 0);
        tmp.scale.set(160 + b() * 420, 26 + b() * 44, 90 + b() * 200);
        tmp.updateMatrix(); im.setMatrixAt(k, tmp.matrix);
      }
      im.frustumCulled = false;
      scene.add(im);
    }

    // ---------- the one landmark that says where we are
    const kind = bk.landmark;
    if (kind) {
      const g = new THREE.Group();
      const add = (mesh: THREE.Object3D, x: number, y: number, z: number) => { mesh.position.set(x, y, z); g.add(mesh); return mesh; };
      const at = spot(kind === "volcano" ? 3600 : kind === "spire" ? 1500 : 950);
      if (kind === "tower") {
        // Shanghai: the Oriental Pearl spire over Pudong
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(7, 13, 330, 10)), stoneMat), 0, 165, 0);
        const pearlMat = glow(keep(new THREE.MeshStandardMaterial({ color: 0xdfe7ef, emissive: 0x9fc8ff, emissiveIntensity: 0 })), 0.9);
        for (const [y, r] of [[130, 32], [215, 24], [305, 13]] as [number, number][]) {
          add(new THREE.Mesh(keep(new THREE.SphereGeometry(r, 14, 10)), pearlMat), 0, y, 0);
        }
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.7, 1.6, 150, 6)), stoneMat), 0, 430, 0);
      } else if (kind === "torii") {
        // Suzuka: the shrine gate above the fairground
        const redMat = keep(new THREE.MeshStandardMaterial({ color: 0xc2402a, roughness: 0.8 }));
        for (const s of [-11, 11]) add(new THREE.Mesh(keep(new THREE.CylinderGeometry(1.3, 1.6, 26, 8)), redMat), s, 13, 0);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(34, 1.7, 1.4)), redMat), 0, 28.6, 0);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(30, 2.2, 2.2)), redMat), 0, 26.5, 0);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(22, 1.6, 1.8)), redMat), 0, 22.5, 0);
      } else if (kind === "yachts") {
        // Monaco: the harbour full of boats under the hillside town
        const white = keep(new THREE.MeshStandardMaterial({ color: 0xf0f2f4, roughness: 0.5, metalness: 0.1 }));
        for (let k = 0; k < 14; k++) {
          const hull = add(new THREE.Mesh(keep(new THREE.BoxGeometry(26, 4, 7)), white), Math.cos(k * 2.1) * 210 + (b() - 0.5) * 110, 1.2, Math.sin(k * 2.1) * 210 + (b() - 0.5) * 110);
          add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.25, 0.3, 24, 5)), white), hull.position.x, 12, hull.position.z);
        }
      } else if (kind === "biosphere") {
        // Montreal: the Biosphere dome on its island
        add(new THREE.Mesh(keep(new THREE.IcosahedronGeometry(52, 2)), keep(new THREE.MeshStandardMaterial({ color: 0xc2cad1, metalness: 0.75, roughness: 0.35 }))), 0, 56, 0);
        add(new THREE.Mesh(keep(new THREE.SphereGeometry(46, 16, 12)), keep(new THREE.MeshStandardMaterial({ color: 0x39454d, roughness: 0.9 }))), 0, 56, 0);
      } else if (kind === "hangars") {
        // Silverstone: the old airfield sheds and its control tower. The sheds get a concrete
        // apron, dark hangar doors with a visible frame and roof vents, so the landmark reads as
        // a works airfield rather than three bare half-cylinders on the grass.
        const metal = keep(new THREE.MeshStandardMaterial({ color: 0x9aa1a4, metalness: 0.4, roughness: 0.55 }));
        const doorMat = keep(new THREE.MeshStandardMaterial({ color: 0x4d565c, metalness: 0.3, roughness: 0.7 }));
        const frameMat = keep(new THREE.MeshStandardMaterial({ color: 0xb4b7b3, metalness: 0.55, roughness: 0.45 }));
        const apron = new THREE.Mesh(keep(new THREE.BoxGeometry(208, 0.18, 78)), keep(new THREE.MeshStandardMaterial({ color: 0x8f938f, roughness: 0.95 })));
        add(apron, 0, 0.09, 8);
        for (let k = 0; k < 3; k++) {
          const x0 = k * 54 - 54;
          const shed = new THREE.Mesh(keep(new THREE.CylinderGeometry(21, 21, 76, 16)), metal);
          shed.rotation.z = Math.PI / 2;
          add(shed, x0, 0, 0);
          // The door face sits just proud of the curved end: a flat panel is exactly how the
          // sliding doors on these sheds meet the barrel roof.
          add(new THREE.Mesh(keep(new THREE.BoxGeometry(23, 18, 0.9)), doorMat), x0, 9, 20.15);
          for (const yy of [0.2, 18.0]) add(new THREE.Mesh(keep(new THREE.BoxGeometry(24.2, 0.7, 1.0)), frameMat), x0, yy, 20.2);
          for (const xx of [-11.6, 11.6]) add(new THREE.Mesh(keep(new THREE.BoxGeometry(0.7, 18.4, 1.0)), frameMat), x0 + xx, 9, 20.2);
          // roof vents along the crown
          for (let v = -2; v <= 2; v++) add(new THREE.Mesh(keep(new THREE.BoxGeometry(2.2, 0.5, 2.8)), frameMat), x0 + v * 12, 21.0, 0);
        }
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(6, 16, 6)), darkMat), 74, 8, 12);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(6.8, 1.5, 6.8)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x34434c, emissive: 0xffd9a0, emissiveIntensity: 0 })), 1.5, 0.2)), 74, 13.4, 12);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(11, 4, 11)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x3c4448, emissive: 0xffd9a0, emissiveIntensity: 0 })), 0.8)), 74, 18, 12);
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.10, 0.18, 12, 5)), frameMat), 74, 26, 12);
      } else if (kind === "lighthouse") {
        // Zandvoort: the lighthouse over the dunes
        const white = keep(new THREE.MeshStandardMaterial({ color: 0xf2f4f5, roughness: 0.75 }));
        const redMat = keep(new THREE.MeshStandardMaterial({ color: 0xb8352c, roughness: 0.8 }));
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(4.2, 6.4, 30, 12)), white), 0, 15, 0);
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(5.0, 5.4, 5, 12)), redMat), 0, 24, 0);
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(3.4, 3.6, 5, 12)), glow(keep(new THREE.MeshStandardMaterial({ color: 0xffe9b0, emissive: 0xffd48a, emissiveIntensity: 0 })), 3)), 0, 33, 0);
        add(new THREE.Mesh(keep(new THREE.ConeGeometry(4.6, 3.4, 12)), redMat), 0, 37, 0);
      } else if (kind === "villa") {
        // Monza: a Lombard villa in the royal park
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(64, 16, 26)), stoneMat), 0, 8, 0);
        const roof = new THREE.Mesh(keep(new THREE.ConeGeometry(46, 11, 4)), keep(new THREE.MeshStandardMaterial({ color: 0x9c5238, roughness: 0.9 })));
        roof.rotation.y = Math.PI / 4;
        roof.scale.set(0.78, 1, 0.36);
        add(roof, 0, 21.5, 0);
        for (let k = 0; k < 9; k++) add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.9, 0.9, 10, 8)), stoneMat), -28 + k * 7, 5, 14);
      } else if (kind === "flame") {
        // Baku: the three Flame Towers
        const flameMat = glow(keep(new THREE.MeshStandardMaterial({ color: 0x3c4a5c, metalness: 0.6, roughness: 0.35, emissive: 0x2a6cff, emissiveIntensity: 0 })), 1.2);
        for (const [x, z, h] of [[-46, 0, 170], [40, 18, 200], [4, -46, 150]] as [number, number, number][]) {
          add(new THREE.Mesh(keep(new THREE.ConeGeometry(24, h, 5)), flameMat), x, h / 2, z);
        }
      } else if (kind === "mbs") {
        // Singapore: Marina Bay Sands and the observation wheel
        for (let k = 0; k < 3; k++) add(new THREE.Mesh(keep(new THREE.BoxGeometry(30, 200, 34)), cityMat), k * 64 - 64, 100, 0);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(230, 8, 46)), cityMat), 0, 204, 0);
        addWheel(scene, keep, at.x + 320, at.z - 240, 70, 0xff4fd8);
      } else if (kind === "cota") {
        // Austin: the red observation tower
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(9, 13, 92, 10)), stoneMat), 0, 46, 0);
        add(new THREE.Mesh(keep(new THREE.BoxGeometry(44, 12, 44)), keep(new THREE.MeshStandardMaterial({ color: 0x9c1f2e, roughness: 0.6 }))), 0, 96, 0);
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.8, 2.6, 40, 6)), stoneMat), 0, 122, 0);
      } else if (kind === "volcano") {
        // Mexico City: Popocatépetl behind the circuit
        add(new THREE.Mesh(keep(new THREE.ConeGeometry(1100, 1200, 9)), keep(new THREE.MeshStandardMaterial({ color: 0x5d6157, roughness: 1, flatShading: true }))), 0, 560, 0);
        add(new THREE.Mesh(keep(new THREE.ConeGeometry(320, 300, 9)), keep(new THREE.MeshStandardMaterial({ color: 0xeef3f7, roughness: 0.95, flatShading: true }))), 0, 1030, 0);
      } else if (kind === "sphere") {
        // Las Vegas: the Sphere
        add(new THREE.Mesh(keep(new THREE.SphereGeometry(90, 24, 16)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x8b8f98, roughness: 0.35, metalness: 0.3, emissive: 0x7a3cff, emissiveIntensity: 0 })), 1.1)), 0, 92, 0);
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(30, 40, 6, 12)), darkMat), 0, 3, 0);
      } else if (kind === "spire") {
        // Jeddah: the tapering tower over the corniche
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(6, 46, 620, 3)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x9fb4c6, metalness: 0.5, roughness: 0.35, emissive: 0x9ec8ff, emissiveIntensity: 0 })), 0.7)), 0, 310, 0);
      } else if (kind === "dome") {
        // Yas: the red Ferrari World dome
        add(new THREE.Mesh(keep(new THREE.SphereGeometry(78, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2)), keep(new THREE.MeshStandardMaterial({ color: 0xb3241f, roughness: 0.55, metalness: 0.25 }))), 0, 6, 0);
        add(new THREE.Mesh(keep(new THREE.CylinderGeometry(82, 86, 6, 28)), stoneMat), 0, 3, 0);
      }
      g.position.set(at.x, G(at.x, at.z), at.z);
      g.rotation.y = b() * 6.28;
      scene.add(g);
    }
  }

  // Original Yas Marina-inspired architectural landmark. The trackside footprint
  // is approximate and deliberately set back from barriers, not a surveyed building.
  if (yas) {
    const glass=glow(keep(new THREE.MeshStandardMaterial({color:0x527482,roughness:0.32,metalness:0.25,emissive:0x279fbc,emissiveIntensity:0})),0.85,0.04);
    const shell=keep(new THREE.MeshStandardMaterial({color:0xdbe5e8,roughness:0.42,metalness:0.22}));
    const shellLights=glow(keep(new THREE.MeshStandardMaterial({color:0xdde9ef,roughness:0.5,emissive:0x65c8ff,emissiveIntensity:0})),1.25,0.03);
    // Find space near the hotel sector on either side without placing buildings in the road.
    const hotelS=4380, axis=track.pos(hotelS,0);
    const yaw=Math.atan2(axis.hx,axis.hz);
    const wings: Box[]=[];
    const fins: Box[]=[];
    const roofs: THREE.Mesh[]=[];
    const shellGeo=keep(new THREE.SphereGeometry(1,32,18));
    const hotelPoints: {x:number;z:number;side:number}[]=[];
    for(const side of [-1,1]){
      for(let offset=50;offset<=150;offset+=10){
        const q=track.pos(hotelS,side*offset);
        if(!clearOfTrack(q.x,q.z,track,38,-1))continue;
        const base=G(q.x,q.z);
        hotelPoints.push({x:q.x,z:q.z,side});
        const push=(x:number,z:number,y:number,w:number,h:number,d:number,color:number,arr:Box[])=>{
          arr.push({x:q.x+axis.hz*x+axis.hx*z,z:q.z-axis.hx*x+axis.hz*z,y:base+y,w,h,d,yaw,color});
        };
        for(let floor=0;floor<7;floor++){
          push(0,0,3.2+floor*3.3,32-floor*0.9,2.9,63-floor*1.9,0x537480,wings);
          push(0,0,4.75+floor*3.3,33-floor*0.9,0.20,64-floor*1.9,0xe5ebec,fins);
        }
        // Low rounded gridshell above layered glazing; luminous ribs in a single batch.
        const roof=new THREE.Mesh(shellGeo,shell);
        roof.position.set(q.x,base+24,q.z);roof.rotation.y=yaw;roof.scale.set(18,4.8,35);roofs.push(roof);
        for(let k=-6;k<=6;k++){
          const v=k/7, h=4.4*Math.sqrt(1-v*v);
          push(k*2.25,0,24+h,0.15,0.16,62*Math.sqrt(1-v*v),0xe6f7ff,fins);
        }
        break;
      }
    }
    batchBoxes("Yas hotel glazed wings",glass,wings);
    batchBoxes("Yas hotel luminous facade ribs",shellLights,fins);
    scene.add(...roofs);
    // High glazed bridge over the hotel-sector road, a separate lightweight mesh.
    if(hotelPoints.length===2){
      const a=hotelPoints[0],b=hotelPoints[1],dx=b.x-a.x,dz=b.z-a.z;
      const length=Math.hypot(dx,dz), midX=(a.x+b.x)/2,midZ=(a.z+b.z)/2;
      if(length>0 && length<220){
        const atY=Math.max(G(a.x,a.z),G(b.x,b.z),axis.y)+12;
        const bridge=new THREE.Mesh(keep(new THREE.BoxGeometry(length,3.2,6)),glass);
        bridge.position.set(midX,atY,midZ);bridge.rotation.y=-Math.atan2(dz,dx);scene.add(bridge);
        const cap=new THREE.Mesh(keep(new THREE.BoxGeometry(length,0.28,6.5)),shell);
        cap.position.set(midX,atY+1.74,midZ);cap.rotation.copy(bridge.rotation);scene.add(cap);
      }
    }
    // Marina basin and docks are compact scenery, with one water mesh and batched boats.
    // Use a clear footprint so the new props cannot obscure the playable track.
    let harbor: {x:number;z:number;hx:number;hz:number}|undefined;
    for(const side of [-1,1])for(let offset=100;offset<=250&&!harbor;offset+=20){
      const q=track.pos(4060,side*offset);
      if(clearOfTrack(q.x,q.z,track,85,-1))harbor=q;
    }
    if(harbor){
      const q=harbor, base=G(q.x,q.z)+0.5, hyaw=Math.atan2(q.hx,q.hz);
      const basin=new THREE.Mesh(keep(new THREE.BoxGeometry(82,0.15,126)),keep(new THREE.MeshStandardMaterial({color:0x236b82,roughness:0.18,metalness:0.25})));
      basin.position.set(q.x,base,q.z);basin.rotation.y=hyaw;scene.add(basin);
      const docks:Box[]=[],boats:Box[]=[];
      const add=(x:number,z:number,y:number,w:number,h:number,d:number,color:number,arr:Box[])=>arr.push({x:q.x+q.hz*x+q.hx*z,z:q.z-q.hx*x+q.hz*z,y:base+y,w,h,d,yaw:hyaw,color});
      for(const x of [-40,40])add(x,0,.25,3,.5,126,0xb9c4c5,docks);
      for(const z of [-61,61])add(0,z,.25,82,.5,3,0xb9c4c5,docks);
      for(const z of [-38,0,38]){
        add(0,z,.26,72,.5,2.8,0xc2b9a5,docks);
        for(const x of [-28,-12,12,28]){
          add(x,z+10,.7,4.2,1.3,13,0xf5f4ed,boats);
          add(x,z+9,1.65,3.1,.85,5.8,0xdce9ec,boats);
          add(x,z+8,2.08,2.8,.2,3.4,0x446675,boats);
        }
      }
      batchBoxes("Yas marina pontoons",circuitMetal,docks);
      batchBoxes("Yas marina yachts",circuitMetal,boats);
    }
  }

  if (track.meta.id === "suzuka") addWheel(scene, keep, p0.x + (track.wallL[0] + 120) * track.nx[0], p0.z + (track.wallL[0] + 120) * track.nz[0], 25, 0xffffff);

  // ---------- clouds as soft billboards on a dome, tinted by the time of day
  const clouds = new THREE.Group();
  const cmats = [1, 2, 3].map((k) => keep(new THREE.SpriteMaterial({
    map: keep(T.cloudTexture(k * 17)), fog: false, depthWrite: false, transparent: true, color: 0xffffff, opacity: 0.9,
  })));
  const cloudBase = new THREE.Color(0xffffff), FLASH_C = new THREE.Color(0.82, 0.87, 1);
  // the cool white of the circuit floodlights, blended into the ambient light after dark
  const LAMP_TINT = new THREE.Color(0.75, 0.84, 1);
  // enough for a closed deck; a clear day shows only the first few
  const puffs: [THREE.Sprite, number][] = [];
  for (let k = 0; k < 84; k++) {
    const sp = new THREE.Sprite(cmats[k % 3]);
    const a = rand() * Math.PI * 2, r = 1300 + rand() * 2400;
    sp.position.set(Math.cos(a) * r, 240 + rand() * 520, Math.sin(a) * r);
    const w = 500 + rand() * 900;
    sp.scale.set(w, w * 0.42, 1);
    sp.renderOrder = -0.5;
    clouds.add(sp);
    puffs.push([sp, w]);
  }
  scene.add(clouds);

  // ---------- far mountain silhouettes, tinted toward the horizon (outside the fog)
  const farMat = keep(new THREE.MeshBasicMaterial({ color: cfg.hills, fog: false, vertexColors: true, side: THREE.DoubleSide }));
  {
    // Continuous layered ridge silhouettes. Unlike the old cones they remain fixed in world
    // coordinates, so only clouds drift, not the mountains or the entire horizon.
    const pos: number[] = [], colors: number[] = [], indices: number[] = [];
    const segments = 256;
    const amplitude = track.meta.scenery === "city" ? 85 : track.meta.scenery === "desert" ? 140 : 330;
    const seed = (track.n % 73) * 0.19;
    for (let layer = 0; layer < 3; layer++) {
      const radius = Math.max(2700, span * 0.8 + 950) + layer * 730;
      for (let i = 0; i <= segments; i++) {
        const a = i / segments * Math.PI * 2;
        const f = 0.48 + 0.24 * Math.sin(a * 5 + seed + layer) + 0.15 * Math.sin(a * 11 - layer * 2) + 0.09 * Math.sin(a * 23 + seed * 3) + 0.04 * Math.sin(a * 47);
        const height = amplitude * (0.36 + Math.max(0, f)) * (0.8 + layer * 0.38);
        const base = pos.length / 3;
        pos.push(cx + Math.cos(a) * radius, -60, cz + Math.sin(a) * radius, cx + Math.cos(a) * radius, height, cz + Math.sin(a) * radius);
        const shade = 0.65 + layer * 0.13;
        colors.push(shade * 0.73, shade * 0.77, shade * 0.82, shade, shade, Math.min(1, shade * 1.05));
        if (i < segments) indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }
    const ridge = keep(new THREE.BufferGeometry());
    ridge.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    ridge.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    ridge.setIndex(indices);
    const mesh = new THREE.Mesh(ridge, farMat);
    mesh.name = "Fixed layered distant terrain";
    scene.add(mesh);
  }

  // ---------- distant hills
  {
    const hillMat = keep(new THREE.MeshStandardMaterial({ color: cfg.hills, roughness: 1, flatShading: true }));
    const hg = keep(new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2));
    const count = 46;
    const im = new THREE.InstancedMesh(hg, hillMat, count);
    const tmp = new THREE.Object3D();
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + rand() * 0.1;
      const r = span * 0.8 + 900 + rand() * 600;
      const h = track.meta.scenery === "city" ? 30 + rand() * 60 : track.meta.scenery === "desert" ? 40 + rand() * 90 : 70 + rand() * 160;
      tmp.position.set(cx + Math.cos(a) * r, G(cx + Math.cos(a) * r, cz + Math.sin(a) * r) - 5, cz + Math.sin(a) * r);
      tmp.scale.set(500 + rand() * 600, h, 500 + rand() * 600);
      tmp.rotation.set(0, rand() * 3, 0);
      tmp.updateMatrix();
      im.setMatrixAt(k, tmp.matrix);
    }
    scene.add(im);
  }

  const hillsCol = new THREE.Color(cfg.hills), tmpC = new THREE.Color();
  return {
    sun,
    startLights,
    guide,
    setSky(k, wetness) {
      renderer.toneMappingExposure = k.exposure;
      lampLevel = Math.max(0, Math.min(1, k.lamps));
      scene.environmentIntensity = k.env;
      fog.color.copy(k.fog); fog.near = k.fogNear; fog.far = k.fogFar;
      const u = skyMat.uniforms;
      u.top.value.copy(k.top); u.hor.value.copy(k.hor); u.stars.value = k.stars; u.sunDir.value.copy(k.sunDir);
      u.sunCol.value.copy(k.sun); u.glow.value.copy(k.glow);
      u.cloudCol.value.copy(k.cloud); u.cover.value = k.cover; u.cloudA.value = k.cloudA;
      hemi.color.copy(k.hemiSky); hemi.groundColor.copy(k.hemiGround); hemi.intensity = k.hemiI;
      sun.color.copy(k.sun); sun.intensity = k.sunI;
      sunOffset.copy(k.lightDir).multiplyScalar(220);
      // sky bounce: from the far side of the sun, low over the horizon, so the shaded side of a
      // car keeps its shape instead of crushing to black
      fill.color.copy(k.hemiSky);
      fill.intensity = k.hemiI * 0.26 + k.lamps * 0.12;
      fillOffset.set(-k.lightDir.x * 150, 120, -k.lightDir.z * 150);
      // standing water: invisible on a dry track, a mirror once the surface is wet, and hardest at
      // night where the only light in it is the sky, the lamps and the tail lights
      const stand = Math.max(0, Math.min(1, (wetness - 0.20) / 0.34));
      puddleShow = Math.min(1, stand * (0.7 + 0.5 * k.rain));
      puddleMat.envMapIntensity = 1.05 + 1.25 * k.dark + 0.55 * k.lamps;
      for (const [m, night, day] of glows) m.emissiveIntensity = day + (night - day) * k.lamps;
      if (lampShafts && lampShaftMat && lampHalo && lampHaloMat) {
        // one clock for the drifting haze and the fixture halo, wrapped so the float never grows
        const clock = (performance.now() * 0.001) % 900;
        const lampsOn = Math.min(1.2, k.lamps);
        lampShaftMat.uniforms.uTime.value = clock;
        lampShaftMat.uniforms.uLamps.value = lampsOn;
        lampShaftMat.uniforms.uRain.value = k.rain;
        lampHaloMat.uniforms.uLamps.value = lampsOn * (0.75 + 0.5 * k.dark);
        lampShafts.visible = k.lamps > 0.03 && !coarseLighting;
        lampHalo.visible = k.lamps > 0.03;
      }
      // The far mountains and the cloud deck are drawn without fog, so a thick rain mist has to
      // swallow them as well: both are tinted into the fog colour as visibility closes down,
      // otherwise they would hang sharp and bright above a greyed-out circuit.
      const haze = Math.min(1, Math.max(0, 1 - k.fogFar / 2200));
      // The final horizon tint below also applies rain haze.
      // Under the floodlights the whole circuit reads as lit rather than merely dark: the ambient
      // light takes on the lamps' colour and both lights get a little stronger. Two multiplies,
      // no extra light and no extra pass.
      hemi.color.lerp(LAMP_TINT, 0.5 * k.lamps);
      hemi.intensity *= 1 + 1.0 * k.lamps;
      sun.intensity *= 1 + 0.2 * k.lamps;
      for (const m of cmats) { m.color.copy(k.cloud).lerp(k.fog, 0.6 * haze); m.opacity = k.cloudA * (1 - 0.5 * haze); }
      cloudBase.copy(k.cloud);
      const shown = Math.round(puffs.length * (0.25 + 0.75 * k.cover)), grow = 1 + 0.6 * Math.max(0, (k.cover - 0.6) / 0.4);
      puffs.forEach(([sp, w], i) => { sp.visible = i < shown; sp.scale.set(w * grow, w * 0.42 * grow, 1); });
      // Wet tarmac: darker, but glossy enough to mirror the sky and the floodlights. The sheen
      // comes from the environment map already on the scene, so it costs one uniform per material
      // and no extra render pass. A dry road keeps its matte finish.
      const wetK = setWetSurface(wetness, k.rain, k.lamps).wet;
      for (const [m, r, c] of wets) {
        m.roughness = r * (1 - 0.46 * wetK) + 0.05 * wetK;
        m.metalness = Math.min(1, 0.05 + 0.025 * wetK);
        // the sky and the floodlights now carry further down a soaked surface: the reflection is
        // the point of a wet road, but the darkened albedo keeps it from turning into white flare
        m.envMapIntensity = 0.55 + 0.35 * k.dark + 0.44 * wetK;
        m.color.copy(c).multiplyScalar(1 - 0.56 * wetness);
      }
      // far ridges fade into the horizon colour, darker at night
      farMat.color.copy(hillsCol).multiplyScalar(0.35 + 0.65 * (1 - k.dark)).lerp(tmpC.copy(k.hor), 0.5 - 0.25 * k.dark).lerp(k.fog, 0.9 * haze);
    },
    setPitDoor(bay, open) {
      const d = pitDoors[bay];
      if (!d) return;
      // 문은 화면에 보이는 만큼만 움직인다: 닫힘 0, 열림 1에서 위로 4.3m 말린다.
      d.open += (Math.max(0, Math.min(1, open)) - d.open) * 0.16;
      d.mesh.visible = d.open < 0.995;
      d.mesh.scale.y = Math.max(0.02, 1 - d.open);
      d.mesh.position.y = d.closedY + d.open * 2.24;
    },
    setFlash(f) {
      skyMat.uniforms.flash.value = f;
      // a strike lights the cloud deck from inside; the sprites are tone-mapped, the sky is not
      for (const m of cmats) m.color.copy(cloudBase).lerp(FLASH_C, Math.min(1, f * 1.2));
    },
    update(focus, dt = 0.016, guideAt = focus) {
      advanceWetSurface(dt);
      // detailed trees within ~200 m of the car (distance to the cell's edge, with a margin so a
      // cell on the boundary does not flip back and forth), the cheap set beyond
      // (re-checked at once after a jump: a reset to the track or a camera cut)
      treeLodClock += dt;
      if (treeLods.length && (treeLodClock >= 0.2 || (focus.x - treeLodX) ** 2 + (focus.z - treeLodZ) ** 2 > 1600)) {
        treeLodClock %= 0.2;
        treeLodX = focus.x; treeLodZ = focus.z;
        for (const c of treeLods) {
          const dx = Math.max(0, Math.abs(focus.x - c.x) - 160), dz = Math.max(0, Math.abs(focus.z - c.z) - 160);
          const d = Math.hypot(dx, dz);
          const near = c.near.visible ? d < 215 : d < 190;
          if (near !== c.near.visible) { c.near.visible = near; c.far.visible = !near; }
        }
      }
      // Search at 8 Hz, not on each of the 240 possible rendered frames. The actual light
      // position stays at a fixture and intensity fades with distance rather than following the car.
      lampClock += dt;
      if (lampClock >= 0.125 && localLamps.length) {
        lampClock = 0;
        nearestFixtures.fill(-1); nearestDistances.fill(Infinity);
        if (lampLevel > 0.015) for (let j = 0; j < fixturePositions.length; j++) {
          const l = fixturePositions[j];
          const dx = l.x - focus.x, dz = l.z - focus.z, d2 = dx * dx + dz * dz;
          if (d2 < nearestDistances[0]) { nearestDistances[1] = nearestDistances[0]; nearestFixtures[1] = nearestFixtures[0]; nearestDistances[0] = d2; nearestFixtures[0] = j; }
          else if (d2 < nearestDistances[1]) { nearestDistances[1] = d2; nearestFixtures[1] = j; }
        }
        for (let j = 0; j < localLamps.length; j++) {
          const light = localLamps[j], fixture = fixturePositions[nearestFixtures[j]];
          if (!fixture) { light.intensity = 0; continue; }
          light.position.set(fixture.x, fixture.y, fixture.z);
          light.target.position.set(fixture.tx, fixture.ty, fixture.tz);
          light.intensity = 1700 * lampLevel * (1 - THREE.MathUtils.smoothstep(Math.sqrt(nearestDistances[j]), 25, 65));
        }
      }
      guideFocus.value.copy(guideAt);
      guideClock.value += dt;
      sun.position.copy(focus).add(sunOffset);
      sun.target.position.copy(focus);
      fill.position.copy(focus).add(fillOffset);
      fill.target.position.copy(focus);
      puddleMat.opacity = 0.72 * puddleShow;
      puddles.visible = puddleShow > 0.01;
      sky.position.copy(focus);
      clouds.position.set(focus.x, 0, focus.z); // sky layer travels with the camera, like the sky dome
      // The deck is not a painted sky: it drifts. A slow turn of the whole layer moves the puffs
      // across the circuit, and a gentle swell lifts them, so the sky is never quite the same.
      clouds.rotation.y += dt * 0.0026;
      // the painted deck drifts with it, on its own slower clock so the two layers never lock
      skyMat.uniforms.time.value += dt * 0.35;
      // the crowd bobs as the cars go by; only the people within sight are redrawn, every
      // fourth frame, so a full barrier of them costs almost nothing
      if (fanBody && fanHead && fanArm && fanFlag && fanCap) {
        fanClock += dt;
        // Crowd animation stays at 15 Hz at both 60 and 240 FPS, not 4x the CPU/GPU traffic.
        if (fanClock >= 1 / 15) {
          fanClock %= 1 / 15;
          const t = performance.now() / 1000;
          let first = fans.length, last = -1;
          for (let k = 0; k < fans.length; k++) {
            const f = fans[k];
            const dx = f.x - focus.x, dz = f.z - focus.z;
            if (dx * dx + dz * dz > 120 * 120) continue;
            first = Math.min(first, k); last = k;
            const bob = Math.sin(t * 3.2 + f.ph) * 0.08 + Math.sin(t * 1.9 + f.ph * 2.1) * 0.04;
            fanDummy.rotation.set(0, f.yaw, bob * 0.3);
            fanDummy.scale.setScalar(f.sc);
            fanDummy.position.set(f.x, f.y + 0.52 * f.sc + bob, f.z);
            fanDummy.updateMatrix();
            fanBody.setMatrixAt(k, fanDummy.matrix);
            fanDummy.position.y = f.y + 1.15 * f.sc + bob;
            fanDummy.updateMatrix();
            fanHead.setMatrixAt(k, fanDummy.matrix);
            fanDummy.position.y += 0.035 * f.sc;
            fanDummy.updateMatrix();
            fanCap.setMatrixAt(k, fanDummy.matrix);
            // Both arms swing from the shoulder; the raised hand also carries the flag. The
            // phase comes from the same random seed as the bob, so nobody cheers in lockstep.
            const cheer = 0.5 + 0.5 * Math.sin(t * 3.4 + f.ph * 1.7);
            const arm = 0.25 + 0.95 * cheer;
            for (let side = 0; side < 2; side++) {
              const dir = side ? 1 : -1;
              fanDummy.position.set(
                f.x + Math.cos(f.yaw) * dir * 0.22 * f.sc,
                f.y + 1.03 * f.sc + bob,
                f.z - Math.sin(f.yaw) * dir * 0.22 * f.sc,
              );
              fanDummy.rotation.set(0, f.yaw, dir * (arm + 0.10 * Math.sin(t * 6.4 + f.ph + side)));
              fanDummy.scale.setScalar(f.sc);
              fanDummy.updateMatrix();
              fanArm.setMatrixAt(k * 2 + side, fanDummy.matrix);
            }
            if (f.flag) {
              fanDummy.position.set(
                f.x + Math.cos(f.yaw) * 0.62 * f.sc + Math.sin(f.yaw) * 0.06,
                f.y + 1.30 * f.sc + bob,
                f.z - Math.sin(f.yaw) * 0.62 * f.sc + Math.cos(f.yaw) * 0.06,
              );
              fanDummy.rotation.set(0, f.yaw + Math.sin(t * 5.2 + f.ph) * 0.28, 0.22 + Math.sin(t * 4.1 + f.ph) * 0.12);
              fanDummy.scale.setScalar(f.sc);
              fanDummy.updateMatrix();
              fanFlag.setMatrixAt(k, fanDummy.matrix);
            }
          }
          // Upload only the modified contiguous range. If nobody is near, upload nothing.
          if (last >= first) {
            for (const mesh of [fanBody, fanHead, fanArm, fanFlag, fanCap]) {
              const factor = mesh === fanArm ? 2 : 1;
              mesh.instanceMatrix.addUpdateRange(first * 16 * factor, (last - first + 1) * 16 * factor);
              mesh.instanceMatrix.needsUpdate = true;
            }
          }
        }
      }
    },
    dispose() {
      sun.shadow.dispose();
      for (const light of localLamps) { scene.remove(light, light.target); light.dispose(); }
      for (const d of disposables) d.dispose();
      disposables.length = 0;
    },
  };
}

function addWheel(scene: THREE.Scene, keep: <X extends { dispose(): void }>(resource: X) => X, x: number, z: number, r: number, color: number) {
  const g = new THREE.Group();
  const mat = keep(new THREE.MeshStandardMaterial({ color: 0x9aa0aa, metalness: 0.7, roughness: 0.4, emissive: color, emissiveIntensity: color === 0xffffff ? 0 : 1.2 }));
  const ring = new THREE.Mesh(keep(new THREE.TorusGeometry(r, r * 0.02, 6, 64)), mat);
  g.add(ring);
  for (let k = 0; k < 16; k++) {
    const spoke = new THREE.Mesh(keep(new THREE.BoxGeometry(r * 0.01 + 0.2, r * 2, 0.4)), mat);
    spoke.rotation.z = (k / 16) * Math.PI;
    g.add(spoke);
    const cab = new THREE.Mesh(keep(new THREE.BoxGeometry(r * 0.07, r * 0.07, r * 0.07)), mat);
    const a = (k / 16) * Math.PI * 2;
    cab.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
    g.add(cab);
  }
  const leg = keep(new THREE.BoxGeometry(1.5, r * 1.15, 1.5));
  for (const s of [1, -1]) {
    const l = new THREE.Mesh(leg, mat);
    l.position.set(s * r * 0.3, -r * 0.5, 0);
    l.rotation.z = s * 0.28;
    g.add(l);
  }
  g.position.set(x, r * 1.08, z);
  g.rotation.y = 0.6;
  scene.add(g);
}

// Does this point stand on the road (or the strip just beside it)? Unlike clearOfTrack this looks
// at every part of the circuit, its own stretch included, so scenery cannot end up on the tarmac
// where the layout doubles back under itself.
// City facades at a real scale. The building boxes are one unit cube stretched by each
// instance, so the facade is mapped in metres from the instance's own size: storeys are 3.6 m
// and window bays 3 m on every block, a tower simply has more of them. Glass is smooth and
// reflective, frames painted metal and the stone between them rough (the surface texture
// drives roughness and metalness through the same coordinates).
function facadeMaterial(keep: <X extends { dispose(): void }>(resource: X) => X) {
  const surface = keep(T.facadeTexture("surface"));
  const m = keep(new THREE.MeshStandardMaterial({
    map: keep(T.facadeTexture("day")), emissive: 0xffffff, emissiveMap: keep(T.facadeTexture("night")), emissiveIntensity: 0,
    roughnessMap: surface, metalnessMap: surface, roughness: 1, metalness: 1, envMapIntensity: 1.1,
  }));
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <uv_vertex>", `#include <uv_vertex>
#ifdef USE_INSTANCING
  vec3 facadeScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vec2 facadeUv = uv * vec2(abs(normal.x) > 0.5 ? facadeScale.z : facadeScale.x, facadeScale.y) / vec2(${T.FACADE_M.w.toFixed(1)}, ${T.FACADE_M.h.toFixed(1)});
  #ifdef USE_MAP
    vMapUv = facadeUv;
  #endif
  #ifdef USE_EMISSIVEMAP
    vEmissiveMapUv = facadeUv;
  #endif
  #ifdef USE_ROUGHNESSMAP
    vRoughnessMapUv = facadeUv;
  #endif
  #ifdef USE_METALNESSMAP
    vMetalnessMapUv = facadeUv;
  #endif
#endif`);
  };
  m.customProgramCacheKey = () => "facade-m";
  return m;
}

function onTrack(x: number, z: number, track: Track, pad: number) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < track.n; i++) {
    const dx = track.px[i] - x, dz = track.pz[i] - z;
    const d = dx * dx + dz * dz;
    if (d < bd) { bd = d; bi = i; }
  }
  const lat = (x - track.px[bi]) * track.nx[bi] + (z - track.pz[bi]) * track.nz[bi];
  const edge = lat >= 0 ? track.wallL[bi] : track.wallR[bi];
  return Math.abs(lat) < edge + pad;
}

function mulberry(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let gridCache: { track: Track; grid: Map<string, number[]>; maxWall: number } | null = null;
function clearOfTrack(x: number, z: number, track: Track, margin: number, self: number) {
  if (!gridCache || gridCache.track !== track) {
    const grid = new Map<string, number[]>();
    let maxWall = 0;
    for (let i = 0; i < track.n; i++) {
      maxWall = Math.max(maxWall, track.wallL[i], track.wallR[i]);
      const k = `${Math.floor(track.px[i] / 50)},${Math.floor(track.pz[i] / 50)}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    }
    gridCache = { track, grid, maxWall };
  }
  const gx = Math.floor(x / 50), gz = Math.floor(z / 50);
  const reach = Math.max(1, Math.ceil((gridCache.maxWall + margin) / 50));
  for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
    const list = gridCache.grid.get(`${gx + a},${gz + b}`);
    if (!list) continue;
    for (const i of list) {
      if (self >= 0) {
        const di = Math.abs(i - self);
        if (Math.min(di, track.n - di) < 40) continue;
      }
      const lim = Math.max(track.wallL[i], track.wallR[i]) + margin;
      const dx = track.px[i] - x, dz = track.pz[i] - z;
      if (dx * dx + dz * dz < lim * lim) return false;
    }
  }
  return true;
}
