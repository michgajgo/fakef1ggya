import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Track } from "./track";
import { rippleTexture } from "./textures";

// Pooled spark particles for car-to-car and wall contact.
export class Sparks {
  private n = 240;
  private pos = new Float32Array(this.n * 3);
  private vel = new Float32Array(this.n * 3);
  private life = new Float32Array(this.n);
  private col = new Float32Array(this.n * 3);
  private next = 0;
  private geo = new THREE.BufferGeometry();
  private points: THREE.Points;
  private live = 0;

  constructor(scene: THREE.Scene) {
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("color", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({ size: 0.16, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    scene.add(this.points);
  }

  emit(x: number, y: number, z: number, count: number, hx: number, hz: number, speed: number) {
    for (let k = 0; k < count; k++) {
      const i = this.next;
      this.next = (this.next + 1) % this.n;
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
      // sparks trail behind the cars and fan out sideways
      const f = speed * (0.4 + Math.random() * 0.5);
      this.vel[i * 3] = hx * f + (Math.random() - 0.5) * 7;
      this.vel[i * 3 + 1] = 1 + Math.random() * 4;
      this.vel[i * 3 + 2] = hz * f + (Math.random() - 0.5) * 7;
      this.life[i] = 0.35 + Math.random() * 0.35;
    }
    this.live = 1;
    this.points.visible = true;
  }

  update(dt: number) {
    if (!this.live) return;
    let any = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -999; continue; }
      any = 1;
      this.life[i] -= dt;
      this.vel[i * 3 + 1] -= 14 * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] = Math.max(0.02, this.pos[i * 3 + 1] + this.vel[i * 3 + 1] * dt);
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const h = Math.max(0, this.life[i]) / 0.7;
      this.col[i * 3] = 1.6 * h + 0.2; this.col[i * 3 + 1] = 0.8 * h * h + 0.05; this.col[i * 3 + 2] = 0.25 * h * h * h;
    }
    this.live = any;
    this.points.visible = !!any;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  dispose() { this.geo.dispose(); (this.points.material as THREE.Material).dispose(); }
}

// The player's pit crew: waits beside the box, runs to the wheels during a stop, crouches and
// shakes the wheel guns, raises the two jacks and the lollipop, fits a new front wing when the
// stop includes a repair, then throws its arms up and waves the car away.
type Kind = "wheel" | "jack" | "lollipop";
type Mech = {
  m: THREE.Group;
  arms: THREE.Group[];
  elbows: THREE.Group[];
  gun: THREE.Mesh | null;
  jack: THREE.Mesh | null;
  lolli: THREE.Group | null;
  tyre: THREE.Mesh | null;
  rest: THREE.Vector3;
  work: THREE.Vector3;
  kind: Kind;
};

export class Crew {
  group = new THREE.Group();
  private people: Mech[] = [];
  // two more mechanics carry a new front wing when the stop includes a repair
  private wingCrew: { m: THREE.Group; arms: THREE.Group[]; elbows: THREE.Group[]; rest: THREE.Vector3; work: THREE.Vector3 }[] = [];
  private spare: THREE.Mesh;
  private oldWing: THREE.Mesh;
  private out = 1;
  private t = 0; // 0: waiting beside the box, 1: standing at the car
  private w = 0; // 1: in the middle of the stop (guns on, jacks up)
  private tw = 0;
  private wave = 0;
  private had = false;
  private clock = 0;
  private hose: THREE.Group | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];

  constructor(scene: THREE.Scene, track: Track, color: string, box = track.pit.boxes[0]) {
    const P = track.pit, side = P.side;
    const p = track.pos(box, side * P.dBox);
    this.group.position.set(p.x, p.y, p.z);
    this.group.rotation.y = Math.atan2(p.hx, p.hz);
    const suit = new THREE.MeshStandardMaterial({ color, roughness: 0.7 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1a1b1f, roughness: 0.8 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.95 });
    const sign = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.45, side: THREE.DoubleSide, emissive: 0x333333 });
    const uniform = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.68 });
    this.mats.push(suit, uniform, dark, rubber, sign);
    // Rigid uniform pieces share a single draw per mechanic. Arms retain their pivots.
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, tint: THREE.ColorRepresentation) => {
      const count = geo.getAttribute("position").count;
      const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
      const c = new THREE.Color(tint);
      for (let i = 0; i < count; i++) colors.setXYZ(i, c.r, c.g, c.b);
      geo.setAttribute("color", colors);
      parts.push(geo);
    };
    part(new THREE.CylinderGeometry(0.205, 0.17, 0.55, 8).scale(1, 1, 0.8).translate(0, 0.81, 0), color);
    part(new THREE.CylinderGeometry(0.18, 0.18, 0.07, 8).scale(1, 1, 0.82).translate(0, 0.60, 0), 0x292d32);
    for (const x of [-0.11, 0.11]) {
      part(new THREE.CylinderGeometry(0.093, 0.075, 0.51, 7).translate(x, 0.33, 0), color);
      part(new THREE.BoxGeometry(0.16, 0.12, 0.24).translate(x, 0.07, 0.035), 0x202429);
    }
    part(new THREE.SphereGeometry(0.178, 12, 8).translate(0, 1.25, 0), 0xf4eee3);
    part(new THREE.SphereGeometry(0.184, 8, 3, Math.PI * 0.15, Math.PI * 0.7, 1.13, 0.7).translate(0, 1.25, 0), 0x1a3542);
    const body = mergeGeometries(parts)!;
    for (const piece of parts) piece.dispose();
    const arm = new THREE.CapsuleGeometry(0.07, 0.46, 3, 6);
    const gun = new THREE.BoxGeometry(0.14, 0.14, 0.34);
    const jackBar = new THREE.BoxGeometry(0.7, 0.09, 0.12);
    const pole = new THREE.CylinderGeometry(0.035, 0.035, 1.1, 6);
    const disc = new THREE.CircleGeometry(0.26, 18);
    const tyreGeo = new THREE.TorusGeometry(0.33, 0.12, 8, 16);
    this.geos.push(body, arm, gun, jackBar, pole, disc, tyreGeo);
    const wingGeo = new THREE.BoxGeometry(1.9, 0.05, 0.42);
    this.geos.push(wingGeo);

    // arms hang from a shoulder pivot and bend at an elbow, so they reach forward to the wheel
    // hub, pull a gun in, or go straight up when the car is sent away
    const makeArms = (m: THREE.Group) => {
      const elbows: THREE.Group[] = [];
      const arms = [-1, 1].map((sg) => {
        const pivot = new THREE.Group();
        pivot.position.set(sg * 0.24, 1.02, 0);
        const a = new THREE.Mesh(arm, suit);
        a.position.y = -0.26;
        pivot.add(a);
        const elbow = new THREE.Group();
        elbow.position.set(0, -0.44, 0);
        const fore = new THREE.Mesh(arm, suit);
        fore.position.y = -0.18;
        fore.scale.set(0.86, 0.82, 0.86);
        elbow.add(fore);
        pivot.add(elbow);
        m.add(pivot);
        elbows.push(elbow);
        return pivot;
      });
      return { arms, elbows };
    };
    const person = (kind: Kind, rest: THREE.Vector3, work: THREE.Vector3, carry: boolean) => {
      const m = new THREE.Group();
      // no shadow for the crew: at a pit stop they are small in the frame, and their draws are
      // better spent on the cars and the circuit in the shadow pass
      const b = new THREE.Mesh(body, uniform);
      m.add(b);
      const { arms, elbows } = makeArms(m);
      let g: THREE.Mesh | null = null, j: THREE.Mesh | null = null, lolli: THREE.Group | null = null, tyre: THREE.Mesh | null = null;
      if (kind === "wheel") {
        g = new THREE.Mesh(gun, dark);
        g.position.set(0, -0.42, 0.03);
        g.rotation.x = Math.PI / 2;
        elbows[1].add(g);
        if (carry) {
          tyre = new THREE.Mesh(tyreGeo, rubber);
          tyre.rotation.y = Math.PI / 2;
          tyre.position.set(0, 0.78, 0.34);
          m.add(tyre);
        }
      } else if (kind === "jack") {
        j = new THREE.Mesh(jackBar, dark);
        j.position.set(0, 0.05, 0.16);
        m.add(j);
      } else {
        // the lollipop man: raised while waiting, lowered across the car during the stop
        lolli = new THREE.Group();
        lolli.position.set(0, 0.72, 0.32);
        const poleM = new THREE.Mesh(pole, dark); poleM.position.y = 0.55;
        const discM = new THREE.Mesh(disc, sign); discM.position.y = 1.16;
        lolli.add(poleM, discM);
        lolli.rotation.x = -0.12;
        m.add(lolli);
      }
      m.position.copy(rest);
      this.group.add(m);
      this.people.push({ m, arms, elbows, gun: g, jack: j, lolli, tyre, rest, work, kind });
    };

    // car's local frame: x = left/right, z = forward; the crew waits on the garage side
    const out = side; // +x of the group points to the track's left normal
    this.out = out;
    const wheels = [[0.95, 1.8], [-0.95, 1.8], [0.95, -1.8], [-0.95, -1.8]];
    // 대기 위치는 열린 차고 문 앞이다: 스톱이 시작되면 문 안에서 밖으로 걸어 나온다.
    // 네 명 모두 새 타이어를 들고 나온다.
    wheels.forEach(([x, z], k) => {
      person("wheel", new THREE.Vector3(out * (k % 2 ? 2.58 : 2.02), 0, z * (k % 2 ? 1.16 : 0.8)), new THREE.Vector3(x * 1.55, 0, z), true);
    });
    person("jack", new THREE.Vector3(out * 2.52, 0, 3.2), new THREE.Vector3(0, 0, 3.4), false);
    person("jack", new THREE.Vector3(out * 2.52, 0, -3.2), new THREE.Vector3(0, 0, -3.3), false);
    person("lollipop", new THREE.Vector3(out * 2.36, 0, 4.8), new THREE.Vector3(-0.9, 0, 3.7), false);

    this.spare = new THREE.Mesh(wingGeo, dark);
    this.group.add(this.spare);
    // the broken nose wing: pulled off, dropped and dragged out of the box during a repair
    this.oldWing = new THREE.Mesh(wingGeo, dark);
    this.oldWing.visible = false;
    this.group.add(this.oldWing);
    for (const x of [1.05, -1.05]) {
      const g = new THREE.Group();
      const b = new THREE.Mesh(body, uniform);
      g.add(b);
      const { arms, elbows } = makeArms(g);
      const rest = new THREE.Vector3(out * 2.5, 0, 5.9 + x * 0.4);
      const work = new THREE.Vector3(x, 0, 3.0);
      g.position.copy(rest);
      g.visible = false;
      this.group.add(g);
      this.wingCrew.push({ m: g, arms, elbows, rest, work });
    }
    this.spare.visible = false;

    // ---------- box furniture
    // A pit box that is only people reads like a diorama. These are the objects a real box is
    // full of, kept to a few draws: two tyre stacks, a tool cart, the gun's air line, a lit
    // garage strip and a board. None of them touch the car's path.
    const stackGeo = tyreGeo;
    const stacks = new THREE.InstancedMesh(stackGeo, rubber, 8);
    const sd = new THREE.Object3D();
    for (let i = 0; i < 8; i++) {
      const z = i < 4 ? -6.4 : 6.7;
      sd.position.set(out * 3.1, 0.13 + (i % 4) * 0.245, z);
      sd.rotation.set(-Math.PI / 2, 0, 0);
      sd.scale.setScalar(1.12);
      sd.updateMatrix();
      stacks.setMatrixAt(i, sd.matrix);
    }
    stacks.instanceMatrix.needsUpdate = true;
    stacks.castShadow = true;
    this.group.add(stacks);

    const cartMat = new THREE.MeshStandardMaterial({ color: 0x24282f, roughness: 0.42, metalness: 0.45 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x9aa0aa, roughness: 0.3, metalness: 0.9 });
    const cartGeo = new THREE.BoxGeometry(0.98, 0.62, 0.58);
    const drawerGeo = new THREE.BoxGeometry(0.80, 0.018, 0.02);
    const wheelGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.05, 8).rotateX(Math.PI / 2);
    this.geos.push(cartGeo, drawerGeo, wheelGeo);
    this.mats.push(cartMat, steelMat);
    const cart = new THREE.Group();
    cart.position.set(out * 3.25, 0, -4.6);
    const chest = new THREE.Mesh(cartGeo, cartMat);
    chest.position.y = 0.44;
    chest.castShadow = true;
    cart.add(chest);
    for (let i = 0; i < 3; i++) {
      const h = new THREE.Mesh(drawerGeo, steelMat);
      h.position.set(0, 0.26 + i * 0.16, -0.30);
      cart.add(h);
    }
    for (const x of [-0.38, 0.38]) for (const z of [-0.19, 0.19]) {
      const w = new THREE.Mesh(wheelGeo, steelMat);
      w.position.set(x, 0.075, z);
      cart.add(w);
    }
    this.group.add(cart);

    // gun air line: a slack curve from the cart along the floor, swinging a little with the crew
    const hosePivot = new THREE.Group();
    hosePivot.position.set(out * 3.25, 0, -4.3);
    const hoseCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.10, 0),
      new THREE.Vector3(-out * 0.55, 0.06, 0.7),
      new THREE.Vector3(-out * 1.3, 0.05, 1.1),
      new THREE.Vector3(-out * 2.0, 0.05, 0.55),
      new THREE.Vector3(-out * 2.25, 0.06, -0.35),
    ]);
    const hoseGeo = new THREE.TubeGeometry(hoseCurve, 22, 0.045, 5, false);
    this.geos.push(hoseGeo);
    const hoseMesh = new THREE.Mesh(hoseGeo, dark);
    hosePivot.add(hoseMesh);
    this.group.add(hosePivot);
    this.hose = hosePivot;

    // a cool-white strip over the garage opening, and a thin lit edge on the floor
    const barMat = new THREE.MeshBasicMaterial({ color: 0xdcefff, toneMapped: false });
    const glowMat = new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    this.mats.push(barMat, glowMat);
    const barGeo = new THREE.BoxGeometry(0.16, 0.07, 3.4);
    const glowGeo = new THREE.BoxGeometry(0.34, 0.30, 4.0);
    this.geos.push(barGeo, glowGeo);
    const bar = new THREE.Mesh(barGeo, barMat);
    bar.position.set(out * 3.35, 2.72, 0);
    const barGlow = new THREE.Mesh(glowGeo, glowMat);
    barGlow.position.copy(bar.position);
    this.group.add(bar, barGlow);

    // pit board: readable from the cockpit, on the garage side of the box
    const boardCv = document.createElement("canvas");
    boardCv.width = 256; boardCv.height = 160;
    const bg = boardCv.getContext("2d")!;
    bg.fillStyle = color; bg.fillRect(0, 0, 256, 160);
    bg.fillStyle = "rgba(0,0,0,0.22)"; bg.fillRect(0, 0, 256, 34);
    bg.fillStyle = "#ffffff"; bg.font = "900 74px 'Titillium Web', Arial, sans-serif"; bg.textAlign = "center"; bg.textBaseline = "middle";
    bg.fillText("BOX", 128, 98);
    bg.fillStyle = "rgba(255,255,255,0.75)"; bg.font = "700 20px 'Titillium Web', Arial, sans-serif";
    bg.fillText("PIT", 128, 26);
    const boardTex = new THREE.CanvasTexture(boardCv);
    boardTex.colorSpace = THREE.SRGBColorSpace;
    boardTex.anisotropy = 8;
    const boardMat = new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.5, emissive: 0xffffff, emissiveMap: boardTex, emissiveIntensity: 0.22, side: THREE.DoubleSide });
    const boardGeo = new THREE.PlaneGeometry(0.9, 0.56);
    const poleGeo = new THREE.CylinderGeometry(0.028, 0.028, 1.35, 6);
    this.geos.push(boardGeo, poleGeo);
    this.mats.push(boardMat);
    this.textures.push(boardTex);
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.set(out * 3.45, 1.55, -2.9);
    board.rotation.y = -Math.PI / 2;
    const boardPole = new THREE.Mesh(poleGeo, steelMat);
    boardPole.position.set(out * 3.45, 0.68, -2.9);
    this.group.add(board, boardPole);

    scene.add(this.group);
  }

  // working: car is in the box; repair: the stop also changes a wing; progress: 0..1 through the
  // stop (the engine's stop timer). The order is the real one: run in, guns on and wheels off,
  // new tyres on, wing fitted, then arms up and the car away. frontRepair says the broken wing is
  // at the front, so the old nose wing is pulled off and dragged aside.
  update(dt: number, working: boolean, repair = false, progress = 0, frontRepair = repair, fault = 0) {
    this.clock += dt;
    // the air line breathes with the stop: slack while waiting, pulled taut as the guns go on
    if (this.hose) this.hose.rotation.y = Math.sin(this.clock * 0.85) * 0.018 - (working ? 0.06 : 0);
    const prev = this.t;
    // in a little slower than out, so the guns are on the wheels before the car has settled
    this.t += ((working ? 1 : 0) - this.t) * Math.min(1, dt * (working ? 3.2 : 4.4));
    this.t = Math.max(0, Math.min(1, this.t));
    const running = Math.abs(this.t - prev) > 0.001;
    const e = this.t * this.t * (3 - 2 * this.t);
    const deepGoal = working && e > 0.8 ? 1 : 0;
    this.w += (deepGoal - this.w) * Math.min(1, dt * 4.5);
    if (working) { this.had = true; this.wave = 0; }
    else if (this.had) {
      if (e > 0.15) this.wave = Math.min(1, this.wave + dt * 3);
      else { this.wave = Math.max(0, this.wave - dt * 2.6); if (this.wave === 0) this.had = false; }
    }
    // wheels come off first, then go on: the gun works the nut for the first half of the stop,
    // and the new tyre only reaches the hub after that. That order is what the eye reads.
    const prog = Math.max(0, Math.min(1, progress));
    // A bound wheel gun keeps its gunner working past the point a clean stop releases the wheel:
    // the extra stop time is visible on the car, not only in the pit timer.
    const gunStop = 0.55 + (fault > 0.05 ? 0.22 : 0);
    const onGun = working ? 1 - Math.min(1, Math.max(0, (prog - gunStop) / 0.16)) : 0;
    const tyreOn = working ? Math.min(1, Math.max(0, (prog - 0.38) / 0.28)) : 0;

    for (const [k, p] of this.people.entries()) {
      p.m.position.lerpVectors(p.rest, p.work, e);
      // face the car while working, turned a little into the wheel
      const toCar = Math.atan2(-p.m.position.x, -p.m.position.z);
      p.m.rotation.y = toCar + (p.kind === "wheel" ? (k % 2 ? 0.28 : -0.28) * e : 0);
      // running across the box: a short bob and a forward lean
      const bob = running ? Math.abs(Math.sin(this.clock * 15 + k)) * 0.09 * (e < 0.97 ? 1 : 0) : 0;
      p.m.position.y = bob;
      const lean = p.kind === "wheel" ? 0.4 : p.kind === "jack" ? 0.3 : 0.03;
      p.m.rotation.x = running ? 0.2 * Math.min(1, e * 2) : lean * this.w;
      // deep in the stop: the wheel men kneel, the jack men bend over, the lollipop stands tall
      const crouch = p.kind === "wheel" ? 0.36 : p.kind === "jack" ? 0.3 : 0.04;
      p.m.scale.y = 1 - crouch * this.w;
      const idle = -0.12 + Math.sin(this.clock * 1.6 + k) * 0.04;
      const reach = p.kind === "wheel" ? -0.98 : p.kind === "jack" ? -0.86 : -1.32;
      const jig = Math.sin(this.clock * (p.kind === "wheel" ? 9 : 6.5) + k * 1.7) * (p.kind === "wheel" ? 0.1 : 0.06)
        * (fault > 0.05 && p.kind === "wheel" ? 1.9 : 1);
      p.arms.forEach((a, j) => {
        const base = idle + (reach + jig - idle) * this.w;
        // a stop is over: hands in the air, waving the car out
        const cheer = -2.5 + Math.sin(this.clock * 8 + k + j) * 0.32;
        a.rotation.x = p.kind === "lollipop" ? -1.3 : base + (cheer - base) * this.wave;
        a.rotation.z = (j ? 1 : -1) * (0.09 + 0.1 * this.w);
      });
      // elbows: pulled in around the gun, straight again when the hands go up
      p.elbows.forEach((el, j) => {
        const bend = p.kind === "wheel" ? -0.3 : p.kind === "jack" ? -0.42 : -0.18;
        const wave = -0.3 + Math.sin(this.clock * 8 + k + j) * 0.12;
        el.rotation.x = bend * this.w + wave * this.wave;
        el.rotation.z = (j ? 1 : -1) * 0.05 * this.w;
      });
      // the wheel gun chatters against the nut while the gunner works it, then comes off
      if (p.gun) {
        p.gun.rotation.x = Math.PI / 2 + (onGun * 1 + this.w * 0.35) * Math.sin(this.clock * 30 + k) * 0.14;
        p.gun.position.z = 0.03 + onGun * 0.05;
      }
      if (p.jack) {
        // the jack goes under the car and the handle is pushed down as the car lifts
        p.jack.position.y = 0.05 + this.w * 0.33;
        p.jack.position.z = 0.16 + this.w * 0.1;
        p.jack.rotation.z = this.w * 0.14;
      }
      if (p.lolli) p.lolli.rotation.x = -0.12 - this.w * 1.2 - this.wave * 0.18;
      if (p.tyre) {
        // carried at the chest, lowered onto the hub, then released on the wheel
        p.tyre.visible = !working || tyreOn < 0.99;
        p.tyre.position.set(0, 0.78 - 0.34 * tyreOn, 0.34 + 0.16 * tyreOn);
        p.tyre.rotation.y = Math.PI / 2;
        p.tyre.rotation.z = (1 - tyreOn) * 0.12 + Math.sin(this.clock * 15 + k) * 0.03;
      }
    }

    this.tw += (working && repair ? 1 : -1) * dt * 1.9;
    this.tw = Math.max(0, Math.min(1, this.tw));
    const ew = this.tw * this.tw * (3 - 2 * this.tw);
    // the new wing is lowered into place in the middle of the stop, then the carriers step back
    const fitting = working ? Math.max(0, Math.min(1, (progress - 0.3) / 0.4)) : 0;
    for (const p of this.wingCrew) {
      p.m.visible = ew > 0.001;
      p.m.position.lerpVectors(p.rest, p.work, ew);
      p.m.rotation.y = Math.atan2(-p.m.position.x, 3.4 - p.m.position.z);
      p.m.rotation.x = 0.18 * ew * (1 - fitting) + 0.4 * fitting;
      p.m.scale.y = 1 - 0.18 * fitting;
      p.arms.forEach((a, j) => { a.rotation.x = -0.25 - ew * 0.9 + Math.sin(this.clock * 7 + j) * 0.04 * ew; });
      p.elbows.forEach((el, j) => { el.rotation.x = -0.45 * ew - Math.sin(this.clock * 5 + j) * 0.05; });
    }
    this.spare.visible = ew > 0.001;
    if (this.spare.visible) {
      const a = this.wingCrew[0].m.position, b = this.wingCrew[1].m.position;
      this.spare.position.set((a.x + b.x) / 2, 0.92 - ew * 0.55 - 0.12 * fitting, (a.z + b.z) / 2 + 0.25);
      this.spare.rotation.y = Math.atan2(a.z - b.z, b.x - a.x);
      this.spare.rotation.z = 0.2 * (1 - fitting) + Math.sin(this.clock * 6) * 0.04 * fitting;
    }
    // the broken nose wing comes off first, drops to the floor and is pulled out of the box
    this.oldWing.visible = frontRepair && working && progress > 0.02 && progress < 0.95;
    if (this.oldWing.visible) {
      const off = Math.max(0, Math.min(1, progress / 0.36));
      const slide = Math.max(0, Math.min(1, (progress - 0.36) / 0.5));
      this.oldWing.position.set(this.out * (0.15 + slide * 1.6), 0.5 - off * 0.36 + slide * 0.02, 3.15 + slide * 0.5);
      this.oldWing.rotation.set(off * 0.25, 0.25 + slide * 0.7, slide * 0.35 + off * 0.2);
    }
  }

  dispose() { this.geos.forEach((g) => g.dispose()); this.mats.forEach((m) => m.dispose()); this.textures.forEach((t) => t.dispose()); }
}

// Wings and bits knocked off a car: fly, bounce, slide to rest, then vanish.
export class Debris {
  private chipGeometry = new THREE.TetrahedronGeometry(0.11);
  private chipMaterial = new THREE.MeshStandardMaterial({ color: 0x222730, roughness: 0.72 });
  private items: { o: THREE.Object3D; v: THREE.Vector3; w: THREE.Vector3; ground: number; life: number }[] = [];
  constructor(private scene: THREE.Scene) {}

  chips(q: { x: number; y: number; z: number; hx: number; hz: number }, count: number) {
    for (let i = 0; i < count; i++) {
      const chip = new THREE.Mesh(this.chipGeometry, this.chipMaterial);
      chip.position.set(q.x, q.y + 0.28, q.z);
      chip.scale.set(1 + Math.random(), 0.7, 1);
      const side = (Math.random() - 0.5) * 8;
      this.add(chip, new THREE.Vector3(q.hx * 4 + q.hz * side, 1 + Math.random() * 3, q.hz * 4 - q.hx * side), q.y, 4);
    }
  }

  add(o: THREE.Object3D, v: THREE.Vector3, ground: number, life = 14) {
    if (this.items.length >= 32) this.scene.remove(this.items.shift()!.o);
    const w = new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 8);
    this.scene.add(o);
    this.items.push({ o, v, w, ground, life });
  }

  update(dt: number) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const d = this.items[i];
      d.life -= dt;
      if (d.life <= 0) { this.scene.remove(d.o); this.items.splice(i, 1); continue; }
      const resting = d.v.lengthSq() < 0.01 && d.o.position.y <= d.ground + 0.06;
      if (resting) continue;
      // Substep debris independently of display refresh; keep the existing bounded object pool.
      const sub = Math.max(1, Math.min(16, Math.ceil(dt / 0.008)));
      const h = dt / sub;
      for (let k = 0; k < sub; k++) {
        d.v.y -= 9.81 * h;
        const drag = Math.exp(-0.18 * h);
        d.v.x *= drag; d.v.z *= drag;
        d.o.position.addScaledVector(d.v, h);
        d.o.rotation.x += d.w.x * h; d.o.rotation.y += d.w.y * h; d.o.rotation.z += d.w.z * h;
        if (d.o.position.y <= d.ground + 0.05) {
          d.o.position.y = d.ground + 0.05;
          const impact = Math.max(0, -d.v.y);
          d.v.y = impact > 1.1 ? impact * 0.27 : 0;
          const speed = Math.hypot(d.v.x, d.v.z);
          const friction = Math.max(0, speed - (0.55 * 9.81 * h + impact * 0.16)) / Math.max(speed, 0.0001);
          d.v.x *= friction; d.v.z *= friction;
          d.w.multiplyScalar(Math.exp(-h * 5 - impact * 0.09));
          d.o.rotation.x *= Math.exp(-h * 5);
          d.o.rotation.z *= Math.exp(-h * 5);
        }
      }
    }
  }

  dispose() {
    for (const d of this.items) this.scene.remove(d.o);
    this.items = [];
    this.chipGeometry.dispose();
    this.chipMaterial.dispose();
  }
}

export class Smoke {
  private readonly texture: THREE.CanvasTexture;
  private readonly puffs: { sprite: THREE.Sprite; vx: number; vz: number; age: number }[];
  private next = 0;

  constructor(scene: THREE.Scene) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext("2d")!;
    const fade = ctx.createRadialGradient(24, 24, 2, 24, 24, 23);
    fade.addColorStop(0, "rgba(255,255,255,0.85)");
    fade.addColorStop(0.45, "rgba(255,255,255,0.48)");
    fade.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, 48, 48);
    this.texture = new THREE.CanvasTexture(canvas);
    this.puffs = Array.from({ length: 24 }, () => {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x9da1a9, map: this.texture, transparent: true, depthWrite: false }));
      sprite.visible = false;
      scene.add(sprite);
      return { sprite, vx: 0, vz: 0, age: 0 };
    });
  }

  emit(x: number, y: number, z: number, vx: number, vz: number, count: number) {
    for (let i = 0; i < count; i++) {
      const p = this.puffs[this.next++ % this.puffs.length];
      p.sprite.position.set(x + (Math.random() - 0.5) * 0.45, y + i * 0.12, z);
      p.sprite.scale.setScalar(0.55 + i * 0.20);
      p.sprite.material.opacity = 0.46;
      p.vx = vx + (Math.random() - 0.5) * 1.5;
      p.vz = vz + (Math.random() - 0.5) * 1.5;
      p.age = i * 0.09;
      p.sprite.visible = true;
    }
  }

  update(dt: number) {
    for (const p of this.puffs) {
      if (!p.sprite.visible) continue;
      p.age += dt;
      p.sprite.visible = p.age < 1.55;
      p.sprite.position.x += p.vx * dt;
      p.sprite.position.y += 0.83 * dt;
      p.sprite.position.z += p.vz * dt;
      p.sprite.scale.setScalar(0.55 + p.age * 1.55);
      p.sprite.material.opacity = 0.46 * Math.max(0, 1 - p.age / 1.55);
    }
  }

  dispose() {
    for (const { sprite } of this.puffs) { sprite.removeFromParent(); sprite.material.dispose(); }
    this.texture.dispose();
  }
}

// Rain streaks in a box that travels with the camera. Every streak is a camera-facing quad, not a
// line: it is soft across its width, has a bright head and a feathered tail, and is never thinner
// than about a pixel, so it stays smooth at any distance instead of aliasing into needles.
// Four in five streaks fill a dense near box; the rest a wider, deeper one, so rain still shows
// past the near box's reach. The drops are lit where they fall: the sky's own light, forward scattering when
// looking towards the sun, and the floods after dark.
const RAIN_VERT = /* glsl */ `
attribute vec4 aSeed; // per streak: position in its box (0..1), layer (0 near, 1 far)
uniform float uTime;
uniform vec3 uCamPos;
uniform vec3 uBox;
uniform vec3 uBoxFar;
uniform vec3 uVel;
uniform vec2 uWind;
uniform float uLen;
uniform float uPixelAngle;
uniform vec3 uAmbient;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
varying float vA;
varying vec2 vQ;
varying vec3 vCol;

void main() {
  bool far = aSeed.w > 0.5;
  vec3 box = far ? uBoxFar : uBox;
  vec3 head = aSeed.xyz * box;
  float fall = 9.0 * (0.85 + 0.3 * aSeed.x);
  head.y = mod(head.y - uTime * fall, box.y);
  head.xz += uWind * uTime * 0.35;
  // wrap around the camera: the box follows it without the drops travelling with it
  head.xz = mod(head.xz - uCamPos.xz + 0.5 * box.xz, box.xz) - 0.5 * box.xz + uCamPos.xz;
  head.y += uCamPos.y - 0.5 * box.y;
  // the streak runs along the drop's motion relative to the camera, so at speed it slants past
  vec3 rel = vec3(uWind.x, -fall, uWind.y) - uVel;
  float speed = max(length(rel), 0.001);
  vec3 dir = rel / speed;
  vec3 tail = head + dir * uLen * clamp(speed / 20.0, 0.6, 3.0);

  float reach = far ? 0.5 * uBoxFar.x : 0.5 * uBox.x;
  float midDist = length(0.5 * (head + tail) - uCamPos);
  if (midDist > reach + 1.5) {
    vA = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec3 p = mix(head, tail, position.y);
  vec3 toCam = uCamPos - p;
  float dist = max(length(toCam), 0.05);
  vec3 side = cross(dir, toCam / dist);
  float sideLen = length(side);
  side = sideLen > 1e-4 ? side / sideLen : vec3(1.0, 0.0, 0.0);
  // a drop is about 1.5 mm across; drawn no thinner than about a pixel, and fainter to match
  float halfTrue = 0.0014;
  float halfMin = dist * uPixelAngle * (far ? 1.05 : 1.18);
  float halfWidth = max(halfTrue, halfMin);
  p += side * position.x * halfWidth;
  vQ = vec2(position.x, position.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);

  // fade right at the lens, and at the layer's reach; the far layer fades in where the near one ends
  float fade = smoothstep(0.6, 2.0, dist) * (1.0 - smoothstep(0.7 * reach, reach, dist));
  if (far) fade *= smoothstep(0.35 * uBox.x, 0.5 * uBox.x, dist);
  vA = fade * clamp(halfTrue / halfWidth, far ? 0.30 : 0.58, 1.0);

  vec3 view = -toCam / dist;
  vCol = uAmbient + uSunColor * pow(max(dot(view, uSunDir), 0.0), 6.0);
}
`;

const RAIN_FRAG = /* glsl */ `
uniform float uOpacity;
varying float vA;
varying vec2 vQ;
varying vec3 vCol;
void main() {
  // soft across the streak, a rounded head and a feathered tail
  float across = exp(-vQ.x * vQ.x * 3.5);
  float along = smoothstep(0.0, 0.12, vQ.y) * (1.0 - 0.65 * smoothstep(0.25, 1.0, vQ.y));
  float a = uOpacity * vA * across * along;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vCol, a);
}
`;

export class Rain {
  private geo = new THREE.InstancedBufferGeometry();
  private mat: THREE.ShaderMaterial;
  private mesh: THREE.Mesh;
  private max: number;
  private time = 0;
  private wind = new THREE.Vector2(2.2, 1.1);
  private base = new THREE.Color(0xb8c2cc);
  level = 0;

  constructor(scene: THREE.Scene, count = 10200) {
    this.max = count;
    const geo = this.geo;
    geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      seeds[i * 4] = Math.random();
      seeds[i * 4 + 1] = Math.random();
      seeds[i * 4 + 2] = Math.random();
      // four in five streaks fill the near box; the rest reach further past it
      seeds[i * 4 + 3] = i % 10 >= 8 ? 1 : 0;
    }
    geo.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 4));
    geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uCamPos: { value: new THREE.Vector3() },
        uBox: { value: new THREE.Vector3(24, 16, 24) },
        uBoxFar: { value: new THREE.Vector3(96, 40, 96) },
        uVel: { value: new THREE.Vector3() },
        uWind: { value: new THREE.Vector2() },
        uLen: { value: 1.02 },
        uPixelAngle: { value: 0.0015 },
        uAmbient: { value: new THREE.Color(0xb8c2cc) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(0, 0, 0) },
        uOpacity: { value: 0.4 },
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  // colour follows the light: pale grey by day, dim at night, a little brighter under the floodlights
  setLook(level: number, fog: THREE.Color, lamps: number, dark: number) {
    this.level = level;
    this.mesh.visible = level > 0;
    const u = this.mat.uniforms;
    const c = u.uAmbient.value as THREE.Color;
    c.copy(fog).lerp(this.base, 0.35 + 0.45 * lamps * dark).multiplyScalar((0.62 + 0.85 * (1 - dark)) * (0.85 + 0.25 * lamps));
    // drops scatter the light mostly forward: looking towards a low sun lights them up
    (u.uSunColor.value as THREE.Color).setRGB(1, 0.95, 0.85).multiplyScalar(0.5 * (1 - dark));
    (u.uSunDir.value as THREE.Vector3).copy(FLAT_UP);
  }

  // sunDir: where the light actually is, so a drop between the camera and a low sun glows
  setSun(dir: THREE.Vector3) { (this.mat.uniforms.uSunDir.value as THREE.Vector3).copy(dir).normalize(); }

  // vx, vz: the camera's own speed, which turns the streaks toward it at racing speed
  update(dt: number, focus: THREE.Vector3, cam: THREE.Camera, vx: number, vz: number) {
    if (!this.level) return;
    const u = this.mat.uniforms;
    this.time += dt;
    if (this.time > 4 * 3600) this.time = 0;
    u.uTime.value = this.time;
    const camPos = cam.getWorldPosition(TMP_CAMPOS);
    (u.uCamPos.value as THREE.Vector3).copy(camPos);
    (u.uVel.value as THREE.Vector3).lerp(TMP_V.set(vx, 0, vz), 1 - Math.exp(-dt * 8));
    // gusty, not a fixed sheet: the wind veers and strengthens over a few seconds, so the
    // streaks lean into a corner and straighten again instead of falling in one rigid direction.
    this.wind.set(
      2.3 + Math.sin(this.time * 0.21) * 1.5 + Math.sin(this.time * 0.67 + 1.7) * 0.5,
      1.0 + Math.cos(this.time * 0.17 + 0.6) * 0.9,
    );
    (u.uWind.value as THREE.Vector2).copy(this.wind);
    this.geo.instanceCount = Math.max(1, Math.round(this.max * Math.pow(Math.min(1, this.level), 0.8)));
    // a pixel's angle at the screen's middle, for the streaks' smallest width
    const pc = cam as THREE.PerspectiveCamera;
    const fov = pc.isPerspectiveCamera ? pc.fov : 60;
    u.uPixelAngle.value = (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2)) / 1000;
    u.uOpacity.value = 0.64 + 0.34 * Math.min(1, this.level);
    void focus;
  }

  dispose() { this.geo.dispose(); this.mat.dispose(); }
}
const TMP_V = new THREE.Vector3();
const TMP_CAMPOS = new THREE.Vector3();
const FLAT_UP = new THREE.Vector3(0, 1, 0);

// Spray thrown up by the rear tyres on a wet road: soft grey puffs that grow and fade.
export class Spray {
  private n = 1400;
  private pos = new Float32Array(this.n * 3);
  private vel = new Float32Array(this.n * 3);
  private life = new Float32Array(this.n);
  private max = new Float32Array(this.n);
  private size = new Float32Array(this.n);
  private alpha = new Float32Array(this.n);
  private next = 0;
  private live = 0;
  private geo = new THREE.BufferGeometry();
  private mat: THREE.ShaderMaterial;
  private points: THREE.Points;

  constructor(scene: THREE.Scene) {
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aAlpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color(0xc8ccd2) }, uScale: { value: 500 } }]),
      vertexShader: `attribute float aSize; attribute float aAlpha; uniform float uScale; varying float vA;
        #include <fog_pars_vertex>
        void main(){ vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); vA = aAlpha;
          gl_PointSize = min(180.0, aSize * uScale / max(0.5, -mvPosition.z)); gl_Position = projectionMatrix * mvPosition;
          vA *= smoothstep(3.0, 9.0, -mvPosition.z); // thin out right in front of the lens
          #include <fog_vertex>
        }`,
      fragmentShader: `uniform vec3 uColor; varying float vA;
        #include <fog_pars_fragment>
        void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.05, d) * vA; if (a < 0.004) discard;
          gl_FragColor = vec4(uColor, a);
          #include <fog_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    scene.add(this.points);
  }

  setColor(c: THREE.Color) { (this.mat.uniforms.uColor.value as THREE.Color).copy(c); }

  // one puff from a rear tyre: it starts with part of the car's speed and is left behind
  emit(x: number, y: number, z: number, vx: number, vz: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx * (0.45 + Math.random() * 0.2) + (Math.random() - 0.5) * 4;
    this.vel[i * 3 + 1] = 1.6 + Math.random() * 3.0;
    this.vel[i * 3 + 2] = vz * (0.45 + Math.random() * 0.2) + (Math.random() - 0.5) * 4;
    // a rooster tail hangs in the air behind the car for a second or more before it thins out
    this.max[i] = this.life[i] = 1.0 + Math.random() * 0.85;
    this.live = 1;
    this.points.visible = true;
  }

  // scale: pixels per metre at one metre away (the canvas height over the field of view)
  update(dt: number, scale: number) {
    if (!this.live) return;
    this.mat.uniforms.uScale.value = scale;
    let any = 0;
    const drag = Math.exp(-dt * 1.9);
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      any = 1;
      this.life[i] -= dt;
      const age = 1 - Math.max(0, this.life[i]) / this.max[i];
      this.vel[i * 3] *= drag; this.vel[i * 3 + 2] *= drag;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * drag - 1.1 * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] = Math.max(0.1, this.pos[i * 3 + 1] + this.vel[i * 3 + 1] * dt);
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.size[i] = 0.8 + age * 4.4;
      this.alpha[i] = 0.30 * Math.min(1, age * 6) * (1 - age);
    }
    this.live = any;
    this.points.visible = !!any;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }

  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

// Rain landing on the road: rings that spread out and fade on the tarmac around the car, so the
// surface reads as wet even when no light is reflected in it.
export class Splash {
  private n = 240;
  private mesh: THREE.InstancedMesh;
  private life = new Float32Array(this.n);
  private max = new Float32Array(this.n);
  private at = new Float32Array(this.n * 3);
  private next = 0;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(scene: THREE.Scene) {
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: rippleTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      toneMapped: false, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.n);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    const c = new THREE.Color(0, 0, 0);
    this.dummy.position.set(0, -50, 0);
    this.dummy.rotation.set(-Math.PI / 2, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.n; i++) { this.mesh.setMatrixAt(i, this.dummy.matrix); this.mesh.setColorAt(i, c); }
    scene.add(this.mesh);
  }

  // level: 0 dry .. 1 heavy rain. Rings are dropped on the road height under the car, which is
  // flat enough over the few metres they cover.
  update(dt: number, x: number, y: number, z: number, level: number) {
    this.mesh.visible = level > 0.02;
    if (!this.mesh.visible) return;
    let add = level * dt * 255 + (Math.random() < 0.3 ? 1 : 0);
    while (add > 0) {
      add -= 1;
      if (Math.random() > 0.5) continue;
      const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 30;
      const i = this.next;
      this.next = (this.next + 1) % this.n;
      this.at[i * 3] = x + Math.cos(a) * r;
      this.at[i * 3 + 1] = y + 0.05;
      this.at[i * 3 + 2] = z + Math.sin(a) * r;
      this.max[i] = this.life[i] = 0.5 + Math.random() * 0.6;
    }
    const d = this.dummy;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const age = 1 - Math.max(0, this.life[i]) / this.max[i];
      const s = 0.35 + age * 1.75;
      d.position.set(this.at[i * 3], this.life[i] > 0 ? this.at[i * 3 + 1] : -50, this.at[i * 3 + 2]);
      d.rotation.set(-Math.PI / 2, 0, 0);
      d.scale.set(s, s, s);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
      const f = Math.pow(1 - age, 1.4) * (0.20 + 0.42 * level);
      this.mesh.setColorAt(i, this.col.setRGB(0.55 * f, 0.6 * f, 0.68 * f));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
