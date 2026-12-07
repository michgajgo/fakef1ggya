import * as THREE from "three";
import { sampleTrace, type LapTrace } from "./lapTrace";
import type { Track } from "./track";

// Independent visual only: never part of the collision grid, rain reflections or ranking.
export class TimeTrialGhost {
  private root = new THREE.Group();
  private materials = [0x78e5ff, 0xd1f5ff].map((color) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.38, depthWrite: false }));
  private box = new THREE.BoxGeometry(1, 1, 1);
  private tyre = new THREE.CylinderGeometry(0.34, 0.34, 0.28, 10).rotateZ(Math.PI / 2);
  private pose = { s: 0, d: 0, yaw: 0 };
  private pos = { x: 0, y: 0, z: 0, hx: 0, hz: 0 };

  constructor(private scene: THREE.Scene, private track: Track) {
    const box = (x: number, y: number, z: number, w: number, h: number, l: number, tone = 0) => {
      const mesh = new THREE.Mesh(this.box, this.materials[tone]);
      mesh.position.set(x, y, z);
      mesh.scale.set(w, h, l);
      this.root.add(mesh);
    };
    box(0, 0.28, -0.18, 1.65, 0.11, 3.45);
    box(0, 0.45, 0.62, 0.52, 0.25, 3.65);
    box(0, 0.58, -0.67, 0.8, 0.32, 1.65);
    box(0, 0.29, 2.34, 1.86, 0.08, 0.37, 1);
    box(0, 0.91, -2.03, 1.72, 0.09, 0.4, 1);
    for (const x of [-0.88, 0.88]) for (const z of [-1.56, 1.56]) {
      const mesh = new THREE.Mesh(this.tyre, this.materials[0]);
      mesh.position.set(x, 0.34, z);
      this.root.add(mesh);
    }
    this.root.name = "Personal best ghost";
    this.root.visible = false;
    scene.add(this.root);
  }

  update(trace: LapTrace | null, time: number, playerS: number, playerD: number) {
    this.root.visible = false;
    if (!trace || time < 0 || time >= trace.points.at(-1)![0]) return;
    sampleTrace(trace, time, this.pose);
    const { s, d, yaw } = this.pose, L = this.track.length;
    const gap = ((s - playerS + L * 0.5) % L + L) % L - L * 0.5;
    // Fade near the camera car rather than covering the cockpit at the timing line.
    const opacity = Math.min(0.38, Math.hypot(gap, d - playerD) * 0.065);
    if (opacity < 0.035 || Math.abs(gap) > 210) return;
    for (const mat of this.materials) mat.opacity = opacity;
    this.track.pos(s, d, this.pos);
    this.root.position.set(this.pos.x, this.pos.y + 0.02, this.pos.z);
    this.root.rotation.set(-Math.atan(this.track.sample(this.track.slope, s)), Math.atan2(this.pos.hx, this.pos.hz) + yaw, 0, "YXZ");
    this.root.visible = true;
  }

  dispose() {
    this.scene.remove(this.root);
    this.box.dispose();
    this.tyre.dispose();
    for (const mat of this.materials) mat.dispose();
  }
}
