// The other players in a guest room, drawn on the same track as ghost cars.
// They are scenery only: they never touch the physics, the grid, the timing tower or the
// player's lap counting, so a room changes nothing about how the game itself drives.
import * as THREE from "three";
import { TEAMS } from "./circuits";
import { buildCar, type CarRig } from "./carModel";
import type { Track } from "./track";

export type RemoteCar = { id: string; name: string; team: number; num: number; s: number; d: number; lap: number };

type Item = {
  rig: CarRig;
  tag: THREE.Sprite;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  name: string;
  s: number;
  d: number;
  toS: number;
  toD: number;
  seen: number;
  spin: number;
};

const TAG_W = 256;
const TAG_H = 64;
const GONE_MS = 9000;

export class Ghosts {
  private items = new Map<string, Item>();
  private at = { x: 0, y: 0, z: 0, hx: 0, hz: 0 };

  constructor(private scene: THREE.Scene, private track: Track) {}

  // the latest list of remote players, refreshed a few times a second
  set(list: RemoteCar[]) {
    const now = performance.now();
    for (const car of list) {
      let item = this.items.get(car.id);
      if (!item) {
        const team = TEAMS[num(car.team, 0, TEAMS.length - 1, 0)] ?? TEAMS[0];
        const rig = buildCar(team, num(car.num, 1, 99, 1));
        const canvas = document.createElement("canvas");
        canvas.width = TAG_W;
        canvas.height = TAG_H;
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
        tag.scale.set(2.5, 0.62, 1);
        this.scene.add(rig.root);
        this.scene.add(tag);
        item = { rig, tag, canvas, texture, name: "", s: car.s, d: car.d, toS: car.s, toD: car.d, seen: now, spin: 0 };
        this.items.set(car.id, item);
      }
      if (item.name !== car.name) this.paint(item, car.name);
      item.toS = car.s;
      item.toD = car.d;
      item.seen = now;
    }
    // a player who has not reported for a while has left the room
    for (const [id, item] of this.items) {
      if (now - item.seen <= GONE_MS) continue;
      this.drop(item);
      this.items.delete(id);
    }
  }

  update(dt: number) {
    if (!this.items.size) return;
    const L = this.track.length;
    const step = Math.min(0.2, Math.max(0, dt));
    const k = 1 - Math.exp(-step * 9);
    for (const item of this.items.values()) {
      // the shortest way round: the start line is not a wall
      let ds = item.toS - item.s;
      ds = ((ds + L / 2) % L + L) % L - L / 2;
      const moved = ds * k;
      item.s = ((item.s + moved) % L + L) % L;
      item.d += (item.toD - item.d) * k;
      this.track.pos(item.s, item.d, this.at);
      const root = item.rig.root;
      root.position.set(this.at.x, this.at.y, this.at.z);
      root.rotation.order = "YXZ";
      root.rotation.y = Math.atan2(this.at.hx, this.at.hz);
      root.rotation.x = -Math.atan(this.track.sample(this.track.slope, item.s));
      root.rotation.z = 0;
      item.spin += moved / 0.36;
      for (const wheel of item.rig.wheels) wheel.rotation.x = item.spin;
      item.tag.position.set(this.at.x, this.at.y + 2.45, this.at.z);
    }
  }

  dispose() {
    for (const item of this.items.values()) this.drop(item);
    this.items.clear();
  }

  // a name plate above the car, so two friends on track are told apart
  private paint(item: Item, name: string) {
    item.name = name;
    const ctx = item.canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, TAG_W, TAG_H);
    ctx.font = "bold 34px Pretendard, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const text = name.slice(0, 12);
    const w = Math.min(TAG_W - 8, ctx.measureText(text).width + 34);
    ctx.fillStyle = "rgba(10, 12, 18, 0.72)";
    ctx.beginPath();
    ctx.roundRect((TAG_W - w) / 2, 9, w, 46, 12);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, TAG_W / 2, 33);
    item.texture.needsUpdate = true;
  }

  private drop(item: Item) {
    this.scene.remove(item.rig.root);
    this.scene.remove(item.tag);
    item.rig.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => m.dispose());
    });
    item.texture.dispose();
    (item.tag.material as THREE.SpriteMaterial).dispose();
  }
}

function num(value: unknown, min: number, max: number, fallback: number) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}
