import * as THREE from "three";
import type { Track } from "./track";
import * as T from "./textures";
import { TEAMS, type Scenery } from "./circuits";
import type { SkyState } from "./sky";

type SceneryCfg = {
  grass: [string, string]; ground: "grass" | "city" | "sand"; hills: string; leaf: number; gravel: number;
  trees: number; buildings: number; lampGap: number;
};

const SCENERY: Record<Scenery, SceneryCfg> = {
  city: { grass: ["#2e4a2a", "#2a4527"], ground: "city", hills: "#3d4656", leaf: 0x2f5a2c, gravel: 0xa8926a, trees: 380, buildings: 520, lampGap: 28 },
  park: { grass: ["#3f7a2c", "#397128"], ground: "grass", hills: "#53704a", leaf: 0x2f5e26, gravel: 0x9c8455, trees: 1500, buildings: 200, lampGap: 40 },
  grass: { grass: ["#4a7f30", "#43772c"], ground: "grass", hills: "#5a7450", leaf: 0x37632a, gravel: 0x9c8455, trees: 900, buildings: 0, lampGap: 52 },
  forest: { grass: ["#3b7329", "#356b26"], ground: "grass", hills: "#456a40", leaf: 0x2a5622, gravel: 0x96804f, trees: 3200, buildings: 0, lampGap: 52 },
  desert: { grass: ["#c9a874", "#c09d69"], ground: "sand", hills: "#a8876a", leaf: 0x5d7a3a, gravel: 0xac9364, trees: 160, buildings: 60, lampGap: 32 },
};

export type World = {
  sun: THREE.DirectionalLight;
  startLights: THREE.MeshStandardMaterial[];
  update(focus: THREE.Vector3): void;
  setSky(sky: SkyState): void;
  // 0 none .. 1 a full lightning strike: lights the sky dome and the cloud deck
  setFlash(flash: number): void;
  dispose(): void;
};

const disposables: { dispose(): void }[] = [];
const keep = <X extends { dispose(): void }>(x: X) => (disposables.push(x), x);

export function buildWorld(scene: THREE.Scene, track: Track, renderer: THREE.WebGLRenderer): World {
  disposables.length = 0;
  const cfg = SCENERY[track.meta.scenery];
  const n = track.n, hw = track.hw;
  const fog = new THREE.Fog(0xc9dbea, 400, 2600);
  scene.fog = fog;
  // materials whose glow follows the time of day: [material, glow at night]
  const glows: [THREE.MeshStandardMaterial, number, number][] = [];
  const glow = <M extends THREE.MeshStandardMaterial>(m: M, night: number, day = 0) => (glows.push([m, night, day]), m);
  // surfaces that turn dark and glossy when it rains: [material, dry roughness, dry colour]
  const wets: [THREE.MeshStandardMaterial, number, THREE.Color][] = [];
  // the smears the floodlights leave on the wet road (assigned below)
  let streakMat: THREE.MeshBasicMaterial | null = null;
  let smears: THREE.InstancedMesh | null = null;
  // the crowd along the barriers (assigned below, animated in update)
  let fans: { x: number; y: number; z: number; yaw: number; ph: number; sc: number }[] = [];
  let fanBody: THREE.InstancedMesh | null = null;
  let fanHead: THREE.InstancedMesh | null = null;
  let fanFrame = 0;
  const fanDummy = new THREE.Object3D();
  const wet = <M extends THREE.MeshStandardMaterial>(m: M) => (wets.push([m, m.roughness, m.color.clone()]), m);
  const cx = (track.minX + track.maxX) / 2, cz = (track.minZ + track.maxZ) / 2;
  const span = Math.max(track.maxX - track.minX, track.maxZ - track.minZ);

  // ---------- sky
  const skyGeo = keep(new THREE.SphereGeometry(5000, 32, 16));
  const skyMat = keep(new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, stars: { value: 0 }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color() }, glow: { value: new THREE.Color() }, flash: { value: 0 } },
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position.z = gl_Position.w; }",
    fragmentShader: `uniform vec3 top; uniform vec3 hor; uniform float stars; uniform vec3 sunDir; uniform vec3 sunCol; uniform vec3 glow; uniform float flash; varying vec3 vP;
      float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164)))*43758.5453); }
      void main(){ float y = max(vP.y, 0.0); vec3 c = mix(hor, top, pow(y, 0.55));
        if (vP.y < 0.0) c = hor * 0.8;
        float s = max(dot(vP, sunDir), 0.0);
        float up = smoothstep(-0.06, 0.02, sunDir.y);
        // warm band along the horizon on the sun's side at dawn and dusk
        float band = pow(1.0 - y, 6.0) * pow(max(dot(normalize(vec3(vP.x, 0.0, vP.z)), normalize(vec3(sunDir.x, 0.0, sunDir.z))), 0.0), 3.0);
        c += glow * band * 0.55;
        c += up * (pow(s, 900.0)*sunCol*4.0 + pow(s, 10.0)*glow*0.35);
        if (stars > 0.01) { vec3 q = floor(vP*420.0); float st = step(0.9972, h(q)) * (0.6 + 0.4*h(q+1.7)); c += st * smoothstep(0.02, 0.3, y) * stars * vec3(0.95); }
        // the moon, opposite the sun
        float m = max(dot(vP, -sunDir), 0.0);
        c += stars * (smoothstep(0.99985, 0.99992, m) * vec3(0.85, 0.88, 0.95) + pow(m, 300.0) * vec3(0.10, 0.12, 0.18));
        // a strike turns the whole dome a cold, near-white blue for a moment
        c += flash * (0.55 + 0.45 * y) * vec3(0.72, 0.78, 1.0);
        gl_FragColor = vec4(c, 1.0); }`,
  }));
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.renderOrder = -1;
  scene.add(sky);

  // ---------- lights
  const hemi = new THREE.HemisphereLight(0xbcd8ff, 0x4a5a32, 0.9);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  // no shadow maps: the light alone is enough, and the frame is much cheaper without the pass
  sun.castShadow = false;
  sun.shadow.mapSize.set(1536, 1536);
  const sc = sun.shadow.camera;
  sc.left = -62; sc.right = 62; sc.top = 62; sc.bottom = -62; sc.near = 1; sc.far = 500;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  const sunOffset = new THREE.Vector3(0, 220, 0);

  // ---------- ground
  const groundTex = cfg.ground === "city" ? T.concreteTexture("#3a3d44") : cfg.ground === "sand" ? T.concreteTexture("#b89a6c") : T.grassTexture(cfg.grass[0], cfg.grass[1]);
  keep(groundTex);
  groundTex.repeat.set((span + 6000) / 24, (span + 6000) / 24);
  // split into tiles: one huge quad loses depth precision near the camera and shows through the road
  const groundSeg = Math.min(128, Math.ceil((span + 6000) / 60));
  const ground = new THREE.Mesh(keep(new THREE.PlaneGeometry(span + 6000, span + 6000, groundSeg, groundSeg)), keep(new THREE.MeshStandardMaterial({ map: groundTex, bumpMap: groundTex, bumpScale: 0.18, roughness: 1 })));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(cx, -0.06, cz);
  ground.receiveShadow = true;
  scene.add(ground);

  // ---------- ribbons along the track
  const P = (i: number, d: number, y: number) => {
    const k = ((i % n) + n) % n;
    return [track.px[k] + track.nx[k] * d, track.py[k] + y, track.pz[k] + track.nz[k] * d];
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
  const offsetMat = (m: THREE.Material, units: number) => {
    m.polygonOffset = true; m.polygonOffsetFactor = -units; m.polygonOffsetUnits = -units * 4;
    return keep(m);
  };

  // road surface with rubbered-in racing line (vertex colours)
  const asphalt = keep(T.asphaltTexture());
  const asphaltN = keep(T.asphaltNormalTexture());
  const puddles = keep(T.puddleTexture());
  const roadMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: asphalt, normalMap: asphaltN, normalScale: new THREE.Vector2(0.95, 0.95), vertexColors: true, roughness: 0.86, roughnessMap: puddles, metalness: 0.02, color: 0xc2c7cf })), 2);
  const road: Strip = { pos: [], uv: [], col: [] };
  const lanes = 8;
  for (let i = 0; i < n; i++) {
    for (let l = 0; l < lanes; l++) {
      const d0 = -hw + (2 * hw * l) / lanes, d1 = -hw + (2 * hw * (l + 1)) / lanes;
      // 9 m per texture tile: finer grain than before, so the tarmac reads as a surface up close
      const v0 = (i * track.step) / 9, v1 = ((i + 1) * track.step) / 9;
      const rub = (k: number, d: number) => {
        const off = Math.abs(d - track.raceD[k % n]);
        const corner = Math.min(1, Math.abs(track.kappa[k % n]) * 55);
        const c = 1 - (0.24 + 0.23 * corner) * Math.exp(-(off * off) / (3.3 + corner));
        return [c, c, c * 1.01];
      };
      addQuad(road, P(i, d1, 0.02), P(i + 1, d1, 0.02), P(i, d0, 0.02), P(i + 1, d0, 0.02),
        [[d1 / 9, v0], [d1 / 9, v1], [d0 / 9, v0], [d0 / 9, v1]],
        [rub(i, d1), rub(i + 1, d1), rub(i, d0), rub(i + 1, d0)]);
    }
  }
  const roadMesh = toMesh(road, roadMat);
  // Wet-road sheen: an additive sheet lying just over the asphalt. Black adds nothing, so only
  // the light a wet road would throw back shows up, and it grows with the rain: lamps and the
  // sky smear along the surface instead of sitting on it as a flat mirror.
  const sheenTex = keep(T.wetSheenTexture());
  sheenTex.repeat.set(0.5, 0.4);
  const sheenMat = keep(new THREE.MeshBasicMaterial({
    map: sheenTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
    depthWrite: false, color: 0xd8dae0, toneMapped: false,
  }));
  const sheen = new THREE.Mesh(roadMesh.geometry, sheenMat);
  sheen.position.y = 0.03;
  sheen.renderOrder = 1;
  sheen.frustumCulled = false;
  // a full-track additive pass is not free: in the dry it is switched off entirely rather than
  // drawn at zero opacity, which was costing a whole extra copy of the road every frame
  sheen.visible = false;
  scene.add(sheen);

  // run-off between the kerb and the wall
  const runoffTex = keep(cfg.ground === "city" ? T.concreteTexture("#4a4d55") : asphalt);
  const runoffMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: runoffTex, roughness: 0.95, color: cfg.ground === "city" ? 0x9aa0aa : 0x8a8f96 })), 1);
  const gravelMat = offsetMat(new THREE.MeshStandardMaterial({ color: cfg.gravel, roughness: 1 }), 1);
  const runoff: Strip = { pos: [], uv: [] }, gravel: Strip = { pos: [], uv: [] };
  const corner = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let k = -15; k <= 15; k++) m = Math.max(m, Math.abs(track.kappa[(i + k + n) % n]));
    corner[i] = m;
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (const side of [1, -1]) {
      const wa = side > 0 ? track.wallL[i] : track.wallR[i];
      const wb = side > 0 ? track.wallL[j] : track.wallR[j];
      const inner = hw;
      const strip = !track.meta.street ? Math.min(wa - inner, 4) : wa - inner;
      const v0 = (i * track.step) / 8, v1 = ((i + 1) * track.step) / 8;
      addQuad(runoff, P(i, side * inner, 0.012), P(i + 1, side * inner, 0.012), P(i, side * (inner + strip), 0.012), P(i + 1, side * (inner + Math.min(strip, wb - inner)), 0.012),
        [[0, v0], [0, v1], [1, v0], [1, v1]]);
      if (!track.meta.street && corner[i] > 1 / 160 && wa - inner > 6) {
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

  // kerbs in corners, red/white blocks
  const kerbMat = offsetMat(wet(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 })), 3);
  const kerb: Strip = { pos: [], uv: [], col: [] };
  // vertex colours are linear, so the sRGB red is converted: kept as raw numbers it washed out
  // to pale pink in full sun, and the kerb looked like a row of white tiles beside the grass
  const red = new THREE.Color("#c8102e").toArray(), white = new THREE.Color("#eceff2").toArray();
  for (let i = 0; i < n; i++) {
    if (corner[i] < 1 / 220) continue;
    const blk = Math.floor((i * track.step) / 3) % 2 ? red : white;
    for (const side of [1, -1]) {
      addQuad(kerb, P(i, side * hw, 0.035), P(i + 1, side * hw, 0.035), P(i, side * (hw + 1.4), 0.09), P(i + 1, side * (hw + 1.4), 0.09),
        [[0, 0], [0, 1], [1, 0], [1, 1]], [blk, blk, blk, blk]);
    }
  }
  toMesh(kerb, kerbMat);

  // walls with sponsor boards, debris fence on street circuits
  const sponsor = keep(T.sponsorTexture());
  const wallMat = keep(new THREE.MeshStandardMaterial({ map: sponsor, roughness: 0.6, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: sponsor, emissiveIntensity: 0 }));
  glow(wallMat, 0.25);
  const topMat = keep(new THREE.MeshStandardMaterial({ color: track.meta.street ? 0xd9d9d9 : 0x9a9ea6, roughness: 0.8 }));
  const wall: Strip = { pos: [], uv: [] }, wallTop: Strip = { pos: [], uv: [] }, fence: Strip = { pos: [], uv: [] };
  const wallH = 1.05;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (const side of [1, -1]) {
      const wa = side > 0 ? track.wallL[i] : track.wallR[i];
      const wb = side > 0 ? track.wallL[j] : track.wallR[j];
      // the right-hand wall is read facing the other way: run its boards backwards so the text is not mirrored
      const u0 = (side * i * track.step) / 16, u1 = (side * (i + 1) * track.step) / 16;
      const a0 = P(i, side * wa, 0), a1 = P(j, side * wb, 0);
      const b0 = P(i, side * wa, wallH), b1 = P(j, side * wb, wallH);
      addQuad(wall, a0, a1, b0, b1, [[u0, 0], [u1, 0], [u0, 1], [u1, 1]]);
      const c0 = P(i, side * (wa + 0.35), wallH), c1 = P(j, side * (wb + 0.35), wallH);
      addQuad(wallTop, b0, b1, c0, c1, [[0, 0], [0, 1], [1, 0], [1, 1]]);
      if (track.meta.street) {
        const f0 = P(i, side * (wa + 0.2), wallH + 2.6), f1 = P(j, side * (wb + 0.2), wallH + 2.6);
        addQuad(fence, P(i, side * (wa + 0.2), wallH), P(j, side * (wb + 0.2), wallH), f0, f1, [[u0 * 6, 0], [u1 * 6, 0], [u0 * 6, 3], [u1 * 6, 3]]);
      }
    }
  }
  toMesh(wall, wallMat).castShadow = true;
  toMesh(wallTop, topMat);
  if (fence.pos.length) {
    const ft = keep(T.fenceTexture());
    toMesh(fence, keep(new THREE.MeshStandardMaterial({ map: ft, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.6 })), false);
  }

  // bridge embankment / pillars where the track is raised (Suzuka crossover)
  const skirt: Strip = { pos: [], uv: [] };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (track.py[i] < 0.2 && track.py[j] < 0.2) continue;
    const wl = track.wallL[i] + 0.35, wr = track.wallR[i] + 0.35, wl1 = track.wallL[j] + 0.35, wr1 = track.wallR[j] + 0.35;
    addQuad(skirt, P(i, -wr, -1.2), P(j, -wr1, -1.2), P(i, wl, -1.2), P(j, wl1, -1.2), [[0, 0], [1, 0], [0, 1], [1, 1]]);
    const open = track.py[i] > 7; // keep the deck open over the lower road
    for (const side of [1, -1]) {
      const wa = (side > 0 ? track.wallL[i] : track.wallR[i]) + 0.35, wb = (side > 0 ? track.wallL[j] : track.wallR[j]) + 0.35;
      const top0 = P(i, side * wa, wallH), top1 = P(j, side * wb, wallH);
      const bot = open ? -1.2 : -track.py[i];
      const bot1 = open ? -1.2 : -track.py[j];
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
    const p = track.pos(-12 - k * 8, k % 2 ? -2.6 : 2.6);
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
  gantry.add(beam);
  for (const x of [wl0, -wr0]) {
    const post = new THREE.Mesh(keep(new THREE.BoxGeometry(0.6, 7.6, 0.6)), steel);
    post.position.set(x, 3.8, 0);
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
  // Grandstands (the stepped crowd blocks) are gone: user request, they kept leaning over the road
  // on the tighter layouts no matter how they were cut up. The crowd standing behind the barriers
  // is still there further down.
  const roofMat = keep(new THREE.MeshStandardMaterial({ color: 0xe8e8ea, roughness: 0.5, metalness: 0.3 }));
  const structMat = keep(new THREE.MeshStandardMaterial({ color: 0x5a5e66, roughness: 0.8 }));
  const pit = track.pit;
  // ---------- pit lane: surface, pit wall with gaps at both ends, garages per team, box markings
  {
    const side = pit.side;
    const iA = Math.floor((pit.sIn - 6) / track.step), iB = Math.ceil((pit.sOut + 6) / track.step);
    const laneTex = asphalt;
    const laneMat = offsetMat(wet(new THREE.MeshStandardMaterial({ map: laneTex, roughness: 0.82, color: 0xc4c7ce })), 2);
    const lane: Strip = { pos: [], uv: [] }, lines2: Strip = { pos: [], uv: [] };
    const pitWall: Strip = { pos: [], uv: [] }, pitTop: Strip = { pos: [], uv: [] };
    const iWa = Math.round(pit.wallA / track.step), iWb = Math.round(pit.wallB / track.step);
    for (let i = iA; i < iB; i++) {
      const v0 = (i * track.step) / 12, v1 = ((i + 1) * track.step) / 12;
      const a = (k: number, d: number, y: number) => P(k, side * d, y);
      addQuad(lane, a(i, hw + 1.4, 0.022), a(i + 1, hw + 1.4, 0.022), a(i, pit.dOuter, 0.022), a(i + 1, pit.dOuter, 0.022), [[0, v0], [0, v1], [1, v0], [1, v1]]);
      // white line between fast lane and boxes, and the outer edge
      for (const dl of [pit.dFast + 1.6, pit.dOuter - 0.3]) addQuad(lines2, a(i, dl, 0.03), a(i + 1, dl, 0.03), a(i, dl + 0.15, 0.03), a(i + 1, dl + 0.15, 0.03), [[0, 0], [0, 1], [1, 0], [1, 1]]);
      if (i >= iWa && i < iWb) {
        const w0 = pit.dWall, w1 = pit.dWall + 0.5, H = 1.1;
        addQuad(pitWall, a(i, w0, 0), a(i + 1, w0, 0), a(i, w0, H), a(i + 1, w0, H), [[0, 0], [1, 0], [0, 1], [1, 1]]);
        addQuad(pitWall, a(i, w1, H), a(i + 1, w1, H), a(i, w1, 0), a(i + 1, w1, 0), [[0, 0], [1, 0], [0, 1], [1, 1]]);
        addQuad(pitTop, a(i, w0, H), a(i + 1, w0, H), a(i, w1, H), a(i + 1, w1, H), [[0, 0], [0, 1], [1, 0], [1, 1]]);
      }
    }
    toMesh(lane, laneMat);
    toMesh(lines2, lineMat);
    const pwMat = keep(new THREE.MeshStandardMaterial({ color: 0xe9e9ec, roughness: 0.6 }));
    toMesh(pitWall, pwMat).castShadow = true;
    toMesh(pitTop, keep(new THREE.MeshStandardMaterial({ color: 0xc8102e, roughness: 0.5 })));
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
    // garages and box frames in team colours
    const winTex = keep(T.windowTexture(false));
    const winLit = keep(T.windowTexture(true));
    winTex.repeat.set(12, 1);
    const pitMat = keep(new THREE.MeshStandardMaterial({ map: winTex, roughness: 0.4, metalness: 0.3, emissive: 0xffffff, emissiveMap: winLit, emissiveIntensity: 0 }));
    glow(pitMat, 0.7);
    const gap = pit.boxes.length > 1 ? pit.boxes[1] - pit.boxes[0] : 30;
    const upper = new THREE.Mesh(keep(new THREE.BoxGeometry(pit.sOut - pit.sIn - 60, 6, 14)), [structMat, structMat, roofMat, structMat, pitMat, pitMat]);
    {
      const mid = (pit.boxes[0] + pit.boxes[pit.boxes.length - 1]) / 2;
      const q = track.pos(mid, side * (pit.dOuter + 7));
      upper.position.set(q.x, q.y + 9, q.z);
      upper.rotation.y = Math.atan2(q.hx, q.hz) + Math.PI / 2;
      upper.castShadow = true;
      scene.add(upper);
    }
    const boxGeo = keep(new THREE.BoxGeometry(gap - 1.2, 6, 0.6));
    const doorGeo = keep(new THREE.PlaneGeometry(gap - 2.4, 4.6));
    const markGeo = keep(new THREE.PlaneGeometry(3.6, 8.2));
    const outlineGeo = keep(new THREE.PlaneGeometry(4.3, 9.0));
    const signGeo = keep(new THREE.BoxGeometry(3.4, 1.3, 0.16));
    const signPole = keep(new THREE.CylinderGeometry(0.09, 0.09, 5.4, 6));
    const inside = keep(new THREE.MeshStandardMaterial({ color: 0xdfe3ea, emissive: 0xffffff, emissiveIntensity: 0.18, roughness: 0.7 }));
    glow(inside, 0.55, 0.18);
    pit.boxes.forEach((bs, t) => {
      const team = TEAMS[t % TEAMS.length];
      const col = keep(new THREE.MeshStandardMaterial({ color: team.primary, roughness: 0.5, metalness: 0.2 }));
      const q = track.pos(bs, side * (pit.dOuter + 0.6));
      const yaw = Math.atan2(q.hx, q.hz);
      const front = new THREE.Mesh(boxGeo, col);
      front.position.set(q.x, q.y + 6.8, q.z);
      front.rotation.y = yaw + Math.PI / 2;
      scene.add(front);
      // lit garage opening
      const door = new THREE.Mesh(doorGeo, inside);
      const dq = track.pos(bs, side * (pit.dOuter + 0.4));
      door.position.set(dq.x, dq.y + 2.3, dq.z);
      door.rotation.y = yaw - (side * Math.PI) / 2;
      scene.add(door);
      // The box itself: a big white-edged team-coloured frame that glows a little, so it can be
      // picked out from the fast lane at a glance, in the rain or at night.
      const mq = track.pos(bs, side * pit.dBox);
      const outline = new THREE.Mesh(outlineGeo, offsetMat(keep(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false })), 4));
      outline.rotation.set(-Math.PI / 2, 0, yaw);
      outline.position.set(mq.x, mq.y + 0.03, mq.z);
      const mark = new THREE.Mesh(markGeo, offsetMat(keep(new THREE.MeshStandardMaterial({ color: team.primary, emissive: team.primary, emissiveIntensity: 0 })), 5));
      glow(mark.material as THREE.MeshStandardMaterial, 1.1, 0.55);
      mark.rotation.set(-Math.PI / 2, 0, yaw);
      mark.position.set(mq.x, mq.y + 0.05, mq.z);
      scene.add(outline, mark);
      // a lit sign hanging over the box: your own box is obvious from the pit entry
      const sq = track.pos(bs, side * (pit.dOuter - 1.8));
      const pole = new THREE.Mesh(signPole, steel);
      pole.position.set(sq.x, sq.y + 2.7, sq.z);
      const sign = new THREE.Mesh(signGeo, glow(keep(new THREE.MeshStandardMaterial({ color: team.primary, emissive: team.primary, emissiveIntensity: 0 })), 1.5, 0.85));
      sign.position.set(sq.x, sq.y + 5.6, sq.z);
      sign.rotation.y = Math.atan2(sq.hx, sq.hz) + Math.PI / 2;
      scene.add(pole, sign);
    });
    // pillars between garages
    const pillar = keep(new THREE.BoxGeometry(1.2, 10, 1.2));
    for (let k = 0; k <= pit.boxes.length; k++) {
      const s = pit.boxes[0] - gap / 2 + k * gap;
      const q = track.pos(s, side * (pit.dOuter + 0.6));
      const m = new THREE.Mesh(pillar, structMat);
      m.position.set(q.x, q.y + 5, q.z);
      m.castShadow = true;
      scene.add(m);
    }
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
    for (let s = 0; s < L; s += 4.5) {
      // thicker at the start straight and at the corners, thin along the quiet parts
      const p = s < 330 || s > L - 50 ? 0.8 : distToCorners(s) < 110 ? 0.55 : 0.13;
      for (const side of [1, -1]) {
        if (rf() > p) continue;
        if (side === pit.side && s > pit.sIn - 25 && s < pit.sOut + 25) continue;
        const { i } = track.idx(s);
        const w = side > 0 ? track.wallL[i] : track.wallR[i];
        const q = track.pos(s + (rf() - 0.5) * 3, side * (w + 1.6 + rf() * 2.8));
        spots.push({ x: q.x, y: q.y, z: q.z, yaw: Math.atan2(q.hx, q.hz) });
      }
    }
    // a cap keeps the draw calls to two whatever the circuit length
    const take = Math.min(spots.length, 760);
    const stride = spots.length / Math.max(1, take);
    const bodyGeo = keep(new THREE.CapsuleGeometry(0.24, 0.55, 4, 6));
    const headGeo = keep(new THREE.SphereGeometry(0.17, 8, 6));
    const bodyMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.85 }));
    const headMat = keep(new THREE.MeshStandardMaterial({ color: 0xe8c5a2, roughness: 0.8 }));
    fanBody = new THREE.InstancedMesh(bodyGeo, bodyMat, take);
    fanHead = new THREE.InstancedMesh(headGeo, headMat, take);
    fanBody.frustumCulled = false; fanHead.frustumCulled = false;
    const SHIRTS = [0xe10600, 0xf2f2f2, 0xffd400, 0x2a5bff, 0xff7a00, 0x0e6b3a, 0x16181d, 0xc8102e, 0x00b2a9, 0x7b2ff7];
    const shirt = new THREE.Color();
    fans = [];
    for (let k = 0; k < take; k++) {
      const sp = spots[Math.floor(k * stride)];
      const scale = 0.86 + rf() * 0.32;
      fans.push({ ...sp, ph: rf() * 6.3, sc: scale });
      fanBody.setColorAt(k, shirt.setHex(SHIRTS[(rf() * SHIRTS.length) | 0]));
      fanDummy.rotation.set(0, sp.yaw, 0);
      fanDummy.scale.setScalar(scale);
      fanDummy.position.set(sp.x, sp.y + 0.52 * scale, sp.z);
      fanDummy.updateMatrix();
      fanBody.setMatrixAt(k, fanDummy.matrix);
      fanDummy.position.y = sp.y + 1.15 * scale;
      fanDummy.updateMatrix();
      fanHead.setMatrixAt(k, fanDummy.matrix);
    }
    scene.add(fanBody, fanHead);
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
    const sm: { x: number; y: number; z: number; yaw: number }[] = [];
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
      const [hx, hy, hz] = P(i, side * (w - 2.4), 0);
      tmp.position.set(hx, y + 14, hz); tmp.updateMatrix();
      heads.push(tmp.matrix.clone());
      // the lamp's own reflection stretches down the road from the foot of the pole
      const [ax, , az] = P(i + 3, side * (w - 2.2), 0);
      sm.push({ x: hx, y: hy, z: hz, yaw: Math.atan2(ax - hx, az - hz) });
    }
    const poleM = new THREE.InstancedMesh(keep(new THREE.CylinderGeometry(0.12, 0.18, 14, 6)), steel, poles.length);
    poles.forEach((m, k) => poleM.setMatrixAt(k, m));
    const headM = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(1.6, 0.35, 1.1)), glow(keep(new THREE.MeshStandardMaterial({ color: 0xd8dade, emissive: 0xfff4dd, emissiveIntensity: 0 })), 3.2), heads.length);
    heads.forEach((m, k) => headM.setMatrixAt(k, m));
    scene.add(poleM, headM);
    // Wet-road reflections of those lamps: a long additive smear on the tarmac under each one.
    // Black adds nothing, so only the light a real wet road would throw back shows up.
    streakMat = keep(new THREE.MeshBasicMaterial({
      map: keep(T.wetStreakTexture()), transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false, color: 0xffd9ae, side: THREE.DoubleSide,
    }));
    const smearM = new THREE.InstancedMesh(keep(new THREE.PlaneGeometry(3.2, 24)), streakMat, sm.length);
    const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const about = new THREE.Quaternion();
    const o = new THREE.Object3D();
    sm.forEach((s2, k) => {
      o.position.set(s2.x, s2.y + 0.045, s2.z);
      about.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s2.yaw);
      o.quaternion.copy(about).multiply(flat);
      o.scale.set(1, 1, 1);
      o.updateMatrix();
      smearM.setMatrixAt(k, o.matrix);
    });
    smearM.frustumCulled = false;
    smearM.renderOrder = 2;
    smearM.visible = false; // dry tarmac reflects nothing: do not pay for it
    smears = smearM;
    scene.add(smearM);
  }

  // ---------- trees
  const rand = mulberry(track.n * 13 + 7);
  if (cfg.trees) {
    const foliage: THREE.Matrix4[] = [], trunks: THREE.Matrix4[] = [];
    const tmp = new THREE.Object3D();
    const pad = 380;
    let tries = 0;
    while (foliage.length < cfg.trees && tries++ < cfg.trees * 12) {
      const x = track.minX - pad + rand() * (track.maxX - track.minX + 2 * pad);
      const z = track.minZ - pad + rand() * (track.maxZ - track.minZ + 2 * pad);
      if (!clearOfTrack(x, z, track, track.meta.street ? 12 : 26, -1)) continue;
      const h = 7 + rand() * 9;
      tmp.position.set(x, h * 0.55, z);
      tmp.rotation.set(0, rand() * 6, 0);
      const s = h * (0.35 + rand() * 0.15);
      tmp.scale.set(s, h * 0.55, s);
      tmp.updateMatrix(); foliage.push(tmp.matrix.clone());
      tmp.position.set(x, h * 0.2, z); tmp.scale.set(1, h * 0.4, 1); tmp.updateMatrix(); trunks.push(tmp.matrix.clone());
    }
    const leafGeo = keep(new THREE.IcosahedronGeometry(1, 1));
    const leafMat = keep(new THREE.MeshStandardMaterial({ color: cfg.leaf, roughness: 0.9, flatShading: true }));
    const fm = new THREE.InstancedMesh(leafGeo, leafMat, foliage.length);
    const trm = new THREE.InstancedMesh(keep(new THREE.CylinderGeometry(0.2, 0.3, 1, 5)), keep(new THREE.MeshStandardMaterial({ color: 0x4a3626 })), trunks.length);
    const col = new THREE.Color();
    foliage.forEach((m, k) => { fm.setMatrixAt(k, m); col.setHSL(0.25 + rand() * 0.08, 0.45, 0.22 + rand() * 0.12); fm.setColorAt(k, col); });
    trunks.forEach((m, k) => trm.setMatrixAt(k, m));
    scene.add(fm, trm);
  }

  // ---------- city blocks
  if (cfg.buildings) {
    const winTex = keep(T.windowTexture(true));
    const dayTex = keep(T.windowTexture(false));
    const bMat = glow(keep(new THREE.MeshStandardMaterial({ map: dayTex, emissive: 0xffffff, emissiveMap: winTex, emissiveIntensity: 0, roughness: 0.4, metalness: 0.5 })), 0.95);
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
        if (!clearOfTrack(bx, bz, track, near, -1)) continue;
        const dc = Math.hypot(bx - cx, bz - cz) / span;
        const h = 18 + rand() * (dc < 0.6 ? 150 : 70) * (rand() < 0.15 ? 1.8 : 1);
        const w = 18 + rand() * 18, d = 18 + rand() * 18;
        tmp.position.set(bx, h / 2, bz); tmp.scale.set(w, h, d); tmp.rotation.set(0, 0, 0); tmp.updateMatrix();
        mats.push(tmp.matrix.clone());
        if (mats.length >= cfg.buildings) break;
      }
      if (mats.length >= cfg.buildings) break;
    }
    const bg = keep(new THREE.BoxGeometry(1, 1, 1));
    const im = new THREE.InstancedMesh(bg, bMat, mats.length);
    const col = new THREE.Color();
    mats.forEach((m, k) => { im.setMatrixAt(k, m); col.setHSL(0.6 + rand() * 0.1, 0.15, 0.6 + rand() * 0.4); im.setColorAt(k, col); });
    scene.add(im);
  }

  // ---------- a signature landscape for each kind of view, so circuits that share a scenery
  // type still do not look the same from the car: red mesas out in the desert, stands of dark
  // conifers in the forest, and a taller cluster of towers just outside a city circuit.
  {
    const r2 = mulberry(track.n * 71 + 5);
    const tmp = new THREE.Object3D();
    const ring = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number, near: number, far: number, lo: number, hi: number, wide: number, yAt = -12) => {
      const im = new THREE.InstancedMesh(keep(geo), mat, count);
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2 + r2() * 0.7;
        const rr = near + r2() * (far - near);
        const hh = lo + r2() * (hi - lo);
        tmp.position.set(cx + Math.cos(a) * rr, yAt + hh / 2, cz + Math.sin(a) * rr);
        tmp.scale.set(wide * (0.5 + r2() * 0.9), hh, wide * (0.5 + r2() * 0.9));
        tmp.rotation.set((r2() - 0.5) * 0.2, r2() * 3, (r2() - 0.5) * 0.2);
        tmp.updateMatrix();
        im.setMatrixAt(k, tmp.matrix);
      }
      im.frustumCulled = false;
      scene.add(im);
    };
    if (cfg.ground === "sand") {
      // layered mesas: wide, flat-topped and much redder than the hills behind them
      ring(new THREE.CylinderGeometry(0.62, 1, 1, 7, 1), keep(new THREE.MeshStandardMaterial({ color: 0x9c5b3a, roughness: 1, flatShading: true })), 22, span * 0.6 + 420, span * 0.9 + 1500, 70, 240, 210);
      ring(new THREE.CylinderGeometry(0.45, 1, 1, 5, 1), keep(new THREE.MeshStandardMaterial({ color: 0x7d4630, roughness: 1, flatShading: true })), 14, span * 0.5 + 300, span * 0.7 + 900, 35, 110, 130);
    } else if (cfg.trees > 2000) {
      // conifer stands: tall, thin and dark, standing above the round broadleaf canopy
      ring(new THREE.ConeGeometry(0.5, 1, 6, 1), keep(new THREE.MeshStandardMaterial({ color: 0x1e3a1c, roughness: 1, flatShading: true })), 70, span * 0.5 + 240, span * 0.85 + 1200, 45, 130, 70);
    } else if (cfg.ground === "city") {
      // a second, taller skyline behind the near blocks, lit the same way at night
      const tower = glow(keep(new THREE.MeshStandardMaterial({ color: 0x6c7482, roughness: 0.5, metalness: 0.45, emissive: 0xffffff, emissiveIntensity: 0 })), 0.5);
      ring(new THREE.BoxGeometry(1, 1, 1), tower, 18, span * 0.55 + 320, span * 0.7 + 820, 150, 330, 46, 0);
    }
  }

  if (track.meta.id === "singapore") {
    const bMat = glow(keep(new THREE.MeshStandardMaterial({ map: keep(T.windowTexture(false)), emissive: 0xffffff, emissiveMap: keep(T.windowTexture(true)), emissiveIntensity: 0, roughness: 0.4, metalness: 0.5 })), 0.95);
    // Marina Bay Sands-like towers and an observation wheel as skyline landmarks
    const lm = new THREE.Group();
    for (let k = 0; k < 3; k++) {
      const t = new THREE.Mesh(keep(new THREE.BoxGeometry(22, 190, 36)), bMat);
      t.position.set(k * 60, 95, 0);
      lm.add(t);
    }
    const deck = new THREE.Mesh(keep(new THREE.BoxGeometry(200, 6, 40)), glow(keep(new THREE.MeshStandardMaterial({ color: 0x1a1f2a, emissive: 0x3a6cff, emissiveIntensity: 0 })), 0.6));
    deck.position.set(60, 195, 0);
    lm.add(deck);
    lm.position.set(track.maxX + 260, 0, track.maxZ + 120);
    scene.add(lm);
    addWheel(scene, track.maxX + 160, track.minZ + 120, 80, 0xff4fd8);
  }
  if (track.meta.id === "suzuka") addWheel(scene, p0.x + (track.wallL[0] + 120) * track.nx[0], p0.z + (track.wallL[0] + 120) * track.nz[0], 25, 0xffffff);

  // ---------- clouds as soft billboards on a dome, tinted by the time of day
  const clouds = new THREE.Group();
  const cmats = [1, 2, 3].map((k) => keep(new THREE.SpriteMaterial({
    map: keep(T.cloudTexture(k * 17)), fog: false, depthWrite: false, transparent: true, color: 0xffffff, opacity: 0.9,
  })));
  const cloudBase = new THREE.Color(0xffffff), FLASH_C = new THREE.Color(0.82, 0.87, 1);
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
  const farMat = keep(new THREE.MeshBasicMaterial({ color: cfg.hills, fog: false }));
  {
    const mm = farMat;
    const mg = keep(new THREE.ConeGeometry(1, 1, 7, 1, true));
    const count = 70;
    const im = new THREE.InstancedMesh(mg, mm, count);
    const tmp = new THREE.Object3D();
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + rand() * 0.08;
      const r = 3900 + rand() * 500;
      const h = track.meta.scenery === "city" || track.meta.scenery === "desert" ? 90 + rand() * 200 : 180 + rand() * 420;
      tmp.position.set(Math.cos(a) * r, h / 2 - 30, Math.sin(a) * r);
      tmp.scale.set(350 + rand() * 450, h, 350 + rand() * 450);
      tmp.rotation.set(0, rand() * 3, 0);
      tmp.updateMatrix();
      im.setMatrixAt(k, tmp.matrix);
    }
    im.frustumCulled = false;
    clouds.add(im);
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
      tmp.position.set(cx + Math.cos(a) * r, -5, cz + Math.sin(a) * r);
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
    setSky(k) {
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
      for (const m of cmats) { m.color.copy(k.cloud); m.opacity = k.cloudA; }
      cloudBase.copy(k.cloud);
      const shown = Math.round(puffs.length * (0.25 + 0.75 * k.cover)), grow = 1 + 0.6 * Math.max(0, (k.cover - 0.6) / 0.4);
      puffs.forEach(([sp, w], i) => { sp.visible = i < shown; sp.scale.set(w * grow, w * 0.42 * grow, 1); });
      // Wet tarmac: almost black, but glossy enough that the floodlights draw long smears down
      // it. The darkness is what keeps it from washing out: the reflections sit on black rather
      // than on a surface that turns into one white sheet.
      for (const [m, r, c] of wets) {
        // water is not a metal: the shine of a wet road is a thin film of water, so the paint
        // stays dark and the reflection grows at glancing angles instead of turning the whole
        // surface into a grey mirror of the sky
        m.roughness = r - (r - 0.34) * k.rain;
        m.metalness += (0.05 - m.metalness) * k.rain;
        m.envMapIntensity = 0.5 + 0.3 * k.dark + 0.55 * k.rain;
        m.color.copy(c).multiplyScalar(1 - 0.72 * k.rain);
      }
      // a faint veil over the tarmac, just enough to read as water lying on it. In the dry the
      // whole overlay is switched off instead of being drawn at zero opacity.
      const wetNow = k.rain > 0.02;
      sheen.visible = wetNow;
      sheenMat.opacity = 0.08 * k.rain * (0.45 + 0.55 * k.lamps) * (0.8 + 0.2 * (1 - k.dark));
      // the lamp smears are the bright part of a wet road at night
      if (streakMat) streakMat.opacity = 0.34 * k.rain * (0.2 + 0.8 * k.lamps) * (0.4 + 0.6 * k.dark);
      if (smears) smears.visible = wetNow;
      // far ridges fade into the horizon colour, darker at night
      farMat.color.copy(hillsCol).multiplyScalar(0.35 + 0.65 * (1 - k.dark)).lerp(tmpC.copy(k.hor), 0.5 - 0.25 * k.dark);
    },
    setFlash(f) {
      skyMat.uniforms.flash.value = f;
      // a strike lights the cloud deck from inside; the sprites are tone-mapped, the sky is not
      for (const m of cmats) m.color.copy(cloudBase).lerp(FLASH_C, Math.min(1, f * 1.2));
    },
    update(focus) {
      sun.position.copy(focus).add(sunOffset);
      sun.target.position.copy(focus);
      sky.position.copy(focus);
      clouds.position.set(focus.x, 0, focus.z); // sky layer travels with the camera, like the sky dome
      // the crowd bobs as the cars go by; only the people within sight are redrawn, every
      // fourth frame, so a full barrier of them costs almost nothing
      if (fanBody && fanHead) {
        fanFrame++;
        if (fanFrame % 4 === 0) {
          const t = performance.now() / 1000;
          for (let k = 0; k < fans.length; k++) {
            const f = fans[k];
            const dx = f.x - focus.x, dz = f.z - focus.z;
            if (dx * dx + dz * dz > 120 * 120) continue;
            const bob = Math.sin(t * 3.2 + f.ph) * 0.08 + Math.sin(t * 1.9 + f.ph * 2.1) * 0.04;
            fanDummy.rotation.set(0, f.yaw, bob * 0.3);
            fanDummy.scale.setScalar(f.sc);
            fanDummy.position.set(f.x, f.y + 0.52 * f.sc + bob, f.z);
            fanDummy.updateMatrix();
            fanBody.setMatrixAt(k, fanDummy.matrix);
            fanDummy.position.y = f.y + 1.15 * f.sc + bob;
            fanDummy.updateMatrix();
            fanHead.setMatrixAt(k, fanDummy.matrix);
          }
          fanBody.instanceMatrix.needsUpdate = true;
          fanHead.instanceMatrix.needsUpdate = true;
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
      disposables.length = 0;
    },
  };
}

function addWheel(scene: THREE.Scene, x: number, z: number, r: number, color: number) {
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

let gridCache: { track: Track; grid: Map<string, number[]> } | null = null;
function clearOfTrack(x: number, z: number, track: Track, margin: number, self: number) {
  if (!gridCache || gridCache.track !== track) {
    const grid = new Map<string, number[]>();
    for (let i = 0; i < track.n; i++) {
      const k = `${Math.floor(track.px[i] / 50)},${Math.floor(track.pz[i] / 50)}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    }
    gridCache = { track, grid };
  }
  const gx = Math.floor(x / 50), gz = Math.floor(z / 50);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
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
