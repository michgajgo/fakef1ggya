import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

/*
 * The last step of the picture: bloom on the bright things (sun glints, floodlights, the LED
 * boards, the wet road's bright reflections, the rear taillights on a dark race, the sparks at a
 * hit), then a lens layer — motion trail, a sun flare, a hint of chromatic split at the edges and
 * a little grain — and a filmic grade: contrast, saturation, a soft vignette and an unsharp that
 * puts the tarmac and wire detail back that a blown-up picture loses.
 *
 * The camera layer is what sells speed the way a broadcast camera does: when the view sweeps, the
 * edges of the frame trail a few pixels behind the centre, and the sun throws a soft halo and a
 * couple of ghosts across the lens. It is deliberately strongest away from the centre, so the car
 * the camera is following stays sharp while the world rushes past it.
 *
 * Night: the floodlights, the LED panels, the taillights and the wet road are the only bright things
 * in the picture, so let them bleed harder and warm the grade a touch, so a dark race looks lit. By
 * day those gains are off, so white kerbs, the white line and gloves stay crisp instead of getting a
 * halo.
 */

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uVignette: { value: 0.06 },
    uSharpen: { value: 0.34 },
    uContrast: { value: 1.05 },
    uSaturation: { value: 1.09 },
    uNightBloom: { value: 0.0 },
    // camera motion: the screen-space trail of the view and how fast the car is going
    uPan: { value: new THREE.Vector2(0, 0) },
    uSpeedBlur: { value: 0.0 },
    uAberr: { value: 0.00035 },
    // sun flare: where the sun sits on screen, how much of it reaches the lens, and its colour
    uFlare: { value: 0.0 },
    uSunScreen: { value: new THREE.Vector2(0.5, 1.2) },
    uSunColor: { value: new THREE.Color(1.0, 0.93, 0.82) },
    uTime: { value: 0.0 },
    uGrain: { value: 0.007 },
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform float uVignette, uSharpen, uContrast, uSaturation, uNightBloom;
    uniform vec2 uPan;
    uniform float uSpeedBlur, uAberr, uFlare, uTime, uGrain;
    uniform vec2 uSunScreen;
    uniform vec3 uSunColor;
    varying vec2 vUv;
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 uv = vUv;
      vec2 toC = uv - 0.5;
      float r2 = dot(toC, toC);

      // ---- camera motion blur. The trail is the view's own screen-space movement plus a radial
      // rush that grows outward from the centre, so the car stays crisp and the barriers, the
      // kerbs and the crowd smear past it the way a real camera does at 300 km/h.
      float edge = smoothstep(0.004, 0.030, r2);
      // the car the camera is following sits low in the frame and barely moves across it: keep a
      // soft zone around it sharp, and let the world outside that zone trail. Without this the
      // player's own car smeared at speed, which is the one thing a chase camera must not do.
      float subject = smoothstep(0.10, 0.30, length((uv - vec2(0.5, 0.80)) * vec2(1.2, 0.9)));
      vec2 vel = (uPan + toC * (0.008 + 0.042 * r2) * uSpeedBlur * edge) * (0.12 + 0.88 * subject);
      vec3 c;
      if (dot(vel, vel) > 4e-8) {
        c  = texture2D(tDiffuse, uv).rgb * 0.40;
        c += texture2D(tDiffuse, uv - vel * 0.55).rgb * 0.22;
        c += texture2D(tDiffuse, uv - vel * 1.10).rgb * 0.16;
        c += texture2D(tDiffuse, uv - vel * 1.65).rgb * 0.12;
        c += texture2D(tDiffuse, uv - vel * 2.20).rgb * 0.10;
      } else {
        c = texture2D(tDiffuse, uv).rgb;
      }

      // ---- a whisper of chromatic split at the lens edge: one pixel of red/blue separation,
      // which is what makes a sharp render read as filmed rather than computed
      if (uAberr > 1e-7) {
        float ca = uAberr * (0.25 + 3.2 * r2);
        vec2 caDir = toC * ca;
        c.r = mix(c.r, texture2D(tDiffuse, uv + caDir).r, 0.6);
        c.b = mix(c.b, texture2D(tDiffuse, uv - caDir).b, 0.6);
      }

      // ---- sun flare: a wide halo, the hot core, a thin anamorphic streak and three ghosts
      // strung along the sun-to-centre axis, added before the grade so it sits in the light
      if (uFlare > 0.001) {
        vec2 sun = uSunScreen;
        float dCore = length(uv - sun);
        float halo = smoothstep(0.58, 0.0, dCore);
        float core = smoothstep(0.10, 0.0, dCore);
        float streak = smoothstep(0.0035, 0.0, abs(uv.y - sun.y)) * smoothstep(0.58, 0.0, abs(uv.x - sun.x));
        vec2 axis = vec2(0.5) - sun;
        vec3 ghosts = vec3(0.0);
        ghosts += smoothstep(0.050, 0.0, length(uv - (sun + axis * 0.85))) * vec3(0.30, 0.52, 1.00);
        ghosts += smoothstep(0.036, 0.0, length(uv - (sun + axis * 1.42))) * vec3(1.00, 0.66, 0.34);
        ghosts += smoothstep(0.024, 0.0, length(uv - (sun + axis * 1.92))) * vec3(0.46, 1.00, 0.66);
        vec3 flare = uSunColor * (halo * halo * 0.07 + core * 0.30 + streak * 0.06) + ghosts * 0.10;
        c += flare * uFlare;
      }

      // ---- contrast-adaptive sharpen (FidelityFX CAS style): four texel-accurate neighbours.
      // Where the neighbourhood is flat the detail is lifted hard, so tarmac, kerbs and fence
      // wire come back crisp after the picture is stretched; on a strong edge it steps back so
      // nothing rings.
      vec2 o = 1.0 / max(uRes, vec2(1.0));
      vec3 l = texture2D(tDiffuse, uv + vec2(o.x, 0.0)).rgb;
      vec3 r = texture2D(tDiffuse, uv - vec2(o.x, 0.0)).rgb;
      vec3 u = texture2D(tDiffuse, uv + vec2(0.0, o.y)).rgb;
      vec3 d = texture2D(tDiffuse, uv - vec2(0.0, o.y)).rgb;
      vec3 n = (l + r + u + d) * 0.25;
      float y0 = dot(c, LUMA), yn = dot(n, LUMA);
      float mn = min(y0, yn), mx = max(y0, yn);
      float amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 0.06), 0.0, 1.0));
      vec3 edgeDetail = clamp(c - n, vec3(-0.05), vec3(0.05));
      c += edgeDetail * (uSharpen * (0.45 + 0.55 * amp) + uNightBloom * 0.16);

      // ---- filmic contrast: a soft S-curve that deepens the shadows without clipping them,
      // then the usual contrast/saturation around mid grey
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.20);
      c = (c - 0.5) * (uContrast + uNightBloom * 0.035) + 0.5;
      float l2 = dot(c, LUMA);
      c = mix(vec3(l2), c, uSaturation + uNightBloom * 0.05);

      // lens vignette: darkens the very corners, keeps the centre untouched
      float dv = length(toC) * 1.4142;
      c *= 1.0 - uVignette * smoothstep(0.42, 1.0, dv);

      // grain: a fine, moving film grain; it also hides the sky's 8-bit banding
      float g = hash(uv * uRes + fract(uTime) * 137.0) - 0.5;
      c += g * uGrain;
      c += (hash(uv * uRes + 0.5) - 0.5) / 255.0;

      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
};

export class PostFX {
  readonly composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private enabled = true;
  private bloomScale = 0.55;
  private pixelWidth = 1;
  private pixelHeight = 1;

  // Camera motion is measured against the previous frame's view: a probe point far ahead is
  // projected with both matrices and the difference is how far the world slid across the screen.
  private vp = new THREE.Matrix4();
  private prevVP = new THREE.Matrix4();
  private prevProbe = new THREE.Vector3();
  private probeA = new THREE.Vector3();
  private probeB = new THREE.Vector3();
  private forward = new THREE.Vector3();
  private hasProbe = false;
  private lastTime = 0;

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, samples = 4) {
    // a float, multisampled target: the scene keeps its clean antialiased edges while bloom works
    // on real HDR values instead of clipped 8-bit ones. A phone screen already runs at two or
    // three device pixels per point, so it gets no extra multisampling (see Engine).
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      samples,
    });
    this.composer = new EffectComposer(renderer, target);
    this.composer.setPixelRatio(1);
    // Only the scene buffer carries geometry. The output pass writes into the other buffer,
    // and the final grade presents it. Those two swaps return the scene buffer to readBuffer.
    // The output pass shades a full-screen triangle, so resolving MSAA and depth here is wasted.
    this.composer.writeBuffer.samples = 0;
    this.composer.writeBuffer.depthBuffer = false;
    this.composer.addPass(new RenderPass(scene, camera));
    // only the genuinely hot things bloom: a sunlit white wall sits around 1.0 in linear light, so
    // the threshold is set well above it and only glints, lamps, LED boards and the wet road catch
    // A natural bloom is mostly a wide, faint halo with a small hot core, not a uniform glow. The
    // threshold sits above white paint (about 1.0 in linear light), so only lamps, glints, LED
    // boards, the wet road and sparks bleed; the strength is low enough that a white kerb keeps
    // its edge, and the wide radius is what makes the halo feel like a lens rather than a blur.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.145, 0.55, 1.3);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
  }

  render(scene: THREE.Scene, camera: THREE.Camera) {
    if (!this.enabled) {
      this.renderer.render(scene, camera);
      return;
    }
    const now = performance.now() / 1000;
    // clock for the grain: wrap it so the float stays precise after a long session
    this.lastTime = now % 3600;
    (this.grade.uniforms.uTime as { value: number }).value = this.lastTime;
    this.composer.render();
  }

  /*
   * Feed the lens layer from the camera. `speed` is 0..1 (how hard the car is going), `sunDir` the
   * direction of the sun in world space, and `detailed` false once the machine has started missing
   * frames: the trail and the colour split then step back, while the flare and the grade stay.
   */
  setCinematic(camera: THREE.PerspectiveCamera, speed: number, sunDir: THREE.Vector3, night: number, rain: number, detailed: boolean) {
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    camera.getWorldDirection(this.forward);

    // screen movement of the view: reproject the probe the previous frame left 200 m ahead
    let panX = 0, panY = 0;
    if (this.hasProbe) {
      this.probeA.copy(this.prevProbe).applyMatrix4(this.vp);
      this.probeB.copy(this.prevProbe).applyMatrix4(this.prevVP);
      panX = (this.probeA.x - this.probeB.x) * 0.5;
      panY = (this.probeA.y - this.probeB.y) * 0.5;
      // a camera cut (view change, reset, teleport) is not motion: drop the trail for a frame
      if (!Number.isFinite(panX) || !Number.isFinite(panY) || Math.abs(panX) > 0.06 || Math.abs(panY) > 0.06) panX = panY = 0;
    }
    this.prevVP.copy(this.vp);
    this.prevProbe.copy(camera.position).addScaledVector(this.forward, 200);
    this.hasProbe = true;

    // Under pressure the trail is the first thing to go: it is the only extra full-screen work
    // here, and the flare, the grade and the sharpen cost almost nothing. The shader takes a
    // uniform branch, so a zero here skips the taps entirely.
    const shutter = detailed ? 0.6 : 0;
    const pan = this.grade.uniforms.uPan.value as THREE.Vector2;
    if (detailed) pan.set(THREE.MathUtils.clamp(panX * shutter, -0.03, 0.03), THREE.MathUtils.clamp(panY * shutter, -0.03, 0.03));
    else pan.set(0, 0);

    const s = Math.max(0, Math.min(1, (speed - 0.22) / 0.78));
    (this.grade.uniforms.uSpeedBlur as { value: number }).value = detailed ? s * s : 0;
    (this.grade.uniforms.uAberr as { value: number }).value = detailed ? 0.00035 + 0.00085 * s : 0;

    // sun on screen: the sun is effectively at infinity, so project a far point along its direction
    let flare = 0;
    if (sunDir.y > 0.02) {
      this.probeA.copy(camera.position).addScaledVector(sunDir, 4000).applyMatrix4(this.vp);
      const sx = this.probeA.x * 0.5 + 0.5, sy = this.probeA.y * 0.5 + 0.5;
      const facing = this.forward.dot(sunDir);
      if (this.probeA.z < 1 && sx > -0.25 && sx < 1.25 && sy > -0.25 && sy < 1.25) {
        // only when the camera is really pointed at the sun: a low sun behind a barrier must not
        // paint a flare through it, which is the one give-away of a screen-space lens effect
        flare = THREE.MathUtils.smoothstep(facing, 0.45, 0.90);
        flare *= Math.min(1, sunDir.y * 5);
        flare *= 1 - 0.85 * Math.max(0, Math.min(1, night));
        flare *= 1 - 0.6 * Math.max(0, Math.min(1, rain));
        // soften at the frame edge instead of popping the flare on and off
        flare *= 1 - THREE.MathUtils.smoothstep(Math.abs(sx - 0.5), 0.55, 1.25);
        flare *= 1 - THREE.MathUtils.smoothstep(Math.abs(sy - 0.5), 0.55, 1.25);
        (this.grade.uniforms.uSunScreen.value as THREE.Vector2).set(sx, sy);
      }
    }
    (this.grade.uniforms.uFlare as { value: number }).value = flare * (detailed ? 1 : 0.7);
    (this.grade.uniforms.uGrain as { value: number }).value = detailed ? 0.007 : 0.005;
  }

  setSize(w: number, h: number, pixelRatio: number) {
    // Size the buffers once in physical pixels, including after a resolution change.
    this.composer.setSize(Math.round(w * pixelRatio), Math.round(h * pixelRatio));
    (this.grade.uniforms.uRes.value as THREE.Vector2).set(w * pixelRatio, h * pixelRatio);
    // Bloom is a blur: drawing it at 60% of the picture's pixels is invisible in the result and
    // takes a large slice off the most expensive pass, which is what a corner or a pack of cars
    // used to pay for.
    this.pixelWidth = w * pixelRatio;
    this.pixelHeight = h * pixelRatio;
    this.bloom.setSize(this.pixelWidth * this.bloomScale, this.pixelHeight * this.bloomScale);
  }

  // a machine that cannot hold the frame rate loses the bloom before it loses its resolution
  reduceBloomCost() {
    if (this.bloomScale <= 0.25) return;
    this.bloomScale = 0.25;
    this.bloom.setSize(this.pixelWidth * this.bloomScale, this.pixelHeight * this.bloomScale);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
  }

  // After dark the floodlights, the LED boards, the wet tarmac and the taillights are the only bright
  // things in the picture: let them bleed harder, sharpen the lights and warm the grade, so a night
  // race looks floodlit rather than merely dark. By day those gains are off, so white kerbs, the line
  // and gloves stay defined instead of getting a halo.
  setNight(n: number) {
    const k = Math.max(0, Math.min(1, n));
    // Only lamps and lit boards may bloom. The threshold stays above white paint (about 1.0 in
    // linear light), so the white kerbs, line markings, gloves and the steering wheel no longer
    // get the shader blur that used to sit on every white surface after dark. The floodlights, LED
    // panels and the taillights are many times brighter than white, so they still bleed.
    this.bloom.strength = 0.11 + 0.085 * k;
    this.bloom.radius = 0.44 + 0.16 * k;
    this.bloom.threshold = 1.5 - 0.3 * k;
    (this.grade.uniforms.uContrast as { value: number }).value = 1.05 - 0.03 * k;
    (this.grade.uniforms.uSaturation as { value: number }).value = 1.09 + 0.015 * k;
    (this.grade.uniforms.uVignette as { value: number }).value = 0.06 - 0.02 * k;
    (this.grade.uniforms.uNightBloom as { value: number }).value = k * 1.2;
  }

  get isOn() {
    return this.enabled;
  }

  dispose() {
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
  }
}
