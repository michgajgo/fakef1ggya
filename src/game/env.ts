import * as THREE from "three";
import type { SkyState } from "./sky";

const WIDTH = 512;
const HEIGHT = 256;

// Linear HDR radiance feeds the PMREM, so the sun can be much brighter than white
// in a car's clearcoat or a puddle while the ground stays diffuse.
export class SkyEnv {
  private pmrem: THREE.PMREMGenerator;
  private pixels = new Uint16Array(WIDTH * HEIGHT * 4);
  private texture = new THREE.DataTexture(this.pixels, WIDTH, HEIGHT, THREE.RGBAFormat, THREE.HalfFloatType);
  private target: THREE.WebGLCubeRenderTarget | null = null;
  private lastTop = new THREE.Color(-1, -1, -1);
  private lastHorizon = new THREE.Color(-1, -1, -1);
  private lastGround = new THREE.Color(-1, -1, -1);
  private lastSunDir = new THREE.Vector3();
  private lastCover = -1;
  private lastAt = -Infinity;
  private rowColor = new THREE.Color();
  private direction = new Float32Array(WIDTH * HEIGHT * 3);

  constructor(renderer: THREE.WebGLRenderer, private scene: THREE.Scene) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.texture.mapping = THREE.EquirectangularReflectionMapping;
    this.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    for (let y = 0; y < HEIGHT; y++) {
      const elevation = ((y + 0.5) / HEIGHT - 0.5) * Math.PI;
      const height = Math.sin(elevation);
      const horizontal = Math.cos(elevation);
      for (let x = 0; x < WIDTH; x++) {
        const azimuth = ((x + 0.5) / WIDTH - 0.5) * 2 * Math.PI;
        const i = y * WIDTH + x;
        this.direction[i * 3] = horizontal * Math.cos(azimuth);
        this.direction[i * 3 + 1] = height;
        this.direction[i * 3 + 2] = horizontal * Math.sin(azimuth);
        this.pixels[i * 4 + 3] = 0x3c00; // half-float 1.0
      }
    }
  }

  update(sky: SkyState, now = performance.now(), force = false) {
    if (!force && now - this.lastAt < 4000) return;
    const changed =
      this.lastTop.getHex() !== sky.top.getHex() ||
      this.lastHorizon.getHex() !== sky.hor.getHex() ||
      this.lastGround.getHex() !== sky.hemiGround.getHex() ||
      this.lastSunDir.distanceToSquared(sky.sunDir) > 0.0006 ||
      Math.abs(this.lastCover - sky.cover) > 0.02;
    if (!changed) return;
    this.lastAt = now;
    this.lastTop.copy(sky.top);
    this.lastHorizon.copy(sky.hor);
    this.lastGround.copy(sky.hemiGround);
    this.lastSunDir.copy(sky.sunDir);
    this.lastCover = sky.cover;

    const half = THREE.DataUtils.toHalfFloat;
    const sunStrength = 9 * (1 - sky.cover * 0.95) * (1 - sky.dark);
    const sun = sky.sunDir;
    for (let y = 0; y < HEIGHT; y++) {
      const row = y * WIDTH;
      const elevation = this.direction[row * 3 + 1];
      const transition = THREE.MathUtils.smoothstep(Math.abs(elevation), 0, elevation < 0 ? 0.3 : 0.92);
      const base = this.rowColor.copy(sky.hor)
        .lerp(elevation < 0 ? sky.hemiGround : sky.top, transition)
        .multiplyScalar(1.4);
      for (let i = row; i < row + WIDTH; i++) {
        const cosine = this.direction[i * 3] * sun.x + elevation * sun.y + this.direction[i * 3 + 2] * sun.z;
        const halo = Math.max(0, (cosine - 0.96) / 0.04);
        const radiance = sunStrength * halo * halo * (0.13 + 0.87 * halo ** 9);
        this.pixels[i * 4] = half(base.r + sky.sun.r * radiance);
        this.pixels[i * 4 + 1] = half(base.g + sky.sun.g * radiance);
        this.pixels[i * 4 + 2] = half(base.b + sky.sun.b * radiance);
      }
    }
    this.texture.needsUpdate = true;
    this.target = this.pmrem.fromEquirectangular(this.texture, this.target);
    this.scene.environment = this.target.texture;
  }

  dispose() {
    this.scene.environment = null;
    this.target?.dispose();
    this.texture.dispose();
    this.pmrem.dispose();
  }
}
