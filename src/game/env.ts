import * as THREE from "three";
import type { SkyState } from "./sky";

// The reflections on the car paint, the kerbs and the wet road come from the scene environment.
// A neutral studio room makes everything look plastic; this paints a small panorama of the actual
// sky — the gradient, the ground and a hot spot where the sun is — and bakes it into a PMREM. It is
// rebuilt only when the sky has really changed, so it costs a few milliseconds now and then, never
// a frame.
export class SkyEnv {
  private pmrem: THREE.PMREMGenerator;
  private cv = document.createElement("canvas");
  private tex: THREE.CanvasTexture;
  private current: THREE.Texture | null = null;
  private lastTop = new THREE.Color(-1, -1, -1);
  private lastHor = new THREE.Color(-1, -1, -1);
  private lastSun = new THREE.Color(-1, -1, -1);
  private lastGround = new THREE.Color(-1, -1, -1);
  private lastAt = -1e9;
  private lastSunDir = new THREE.Vector3();

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene) {
    // 512 x 256 keeps the horizon band and the sun's halo sharp enough to read in the paint and
    // in a wet road; the panorama is rebuilt only when the sky has really moved, so the extra
    // pixels are paid for a few times a minute, never per frame
    this.cv.width = 512;
    this.cv.height = 256;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.mapping = THREE.EquirectangularReflectionMapping;
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
  }

  update(k: SkyState, now = performance.now()) {
    const moved =
      this.lastTop.getHex() !== k.top.getHex() ||
      this.lastHor.getHex() !== k.hor.getHex() ||
      this.lastSun.getHex() !== k.sun.getHex() ||
      this.lastGround.getHex() !== k.hemiGround.getHex() ||
      this.lastSunDir.distanceToSquared(k.sunDir) > 0.0004;
    if (!moved || now - this.lastAt < 4000) return;
    this.lastAt = now;
    this.lastTop.copy(k.top);
    this.lastHor.copy(k.hor);
    this.lastSun.copy(k.sun);
    this.lastGround.copy(k.hemiGround);
    this.lastSunDir.copy(k.sunDir);

    const g = this.cv.getContext("2d")!;
    const W = this.cv.width, H = this.cv.height;
    // The sky is not as bright as a studio light box: lift the panorama so the ambient it feeds the
    // scene still matches the sunny, high-key look the rest of the sky lighting was tuned for,
    // while the reflections keep their real colour.
    const lift = 1.5;
    const hex = (c: THREE.Color) => {
      const q = c.clone().multiplyScalar(lift);
      return "#" + new THREE.Color(Math.min(1, q.r), Math.min(1, q.g), Math.min(1, q.b)).getHexString();
    };
    const grd = g.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0, hex(k.top));
    grd.addColorStop(0.42, hex(k.top.clone().lerp(k.hor, 0.55)));
    grd.addColorStop(0.5, hex(k.hor));
    grd.addColorStop(0.56, hex(k.hemiGround.clone().lerp(k.hor, 0.45)));
    grd.addColorStop(1, hex(k.hemiGround));
    g.fillStyle = grd;
    g.fillRect(0, 0, W, H);
    // the sun (or the moon's glow at night): a bright spot in its true place, so a highlight
    // travels across the bodywork as the afternoon goes on
    const az = Math.atan2(k.sunDir.z, k.sunDir.x); // -PI..PI
    const el = Math.asin(THREE.MathUtils.clamp(k.sunDir.y, -1, 1));
    const sx = ((az + Math.PI) / (Math.PI * 2)) * W;
    const sy = (0.5 - el / Math.PI) * H;
    const halo = g.createRadialGradient(sx, sy, 0, sx, sy, H * 0.34);
    const sunCol = hex(k.sun);
    halo.addColorStop(0, sunCol);
    halo.addColorStop(0.12, sunCol + "cc");
    halo.addColorStop(0.45, sunCol + "33");
    halo.addColorStop(1, sunCol + "00");
    g.fillStyle = halo;
    g.fillRect(0, 0, W, H);
    this.tex.needsUpdate = true;
    // generate the mip chain of the panorama before it is fed to the PMREM
    this.renderer.initTexture(this.tex);

    const next = this.pmrem.fromEquirectangular(this.tex).texture;
    this.scene.environment = next;
    this.current?.dispose();
    this.current = next;
  }

  dispose() {
    this.current?.dispose();
    this.tex.dispose();
    this.pmrem.dispose();
  }
}
