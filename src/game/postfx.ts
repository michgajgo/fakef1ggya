import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import type { RaceMetrics, RacePass } from "./raceMetrics";

/*
 * The last step of the picture: bloom on the bright things (sun glints, floodlights, the LED
 * boards, the wet road's bright reflections, the rear taillights on a dark race, the sparks at a
 * hit), then a gentle filmic grade — a little more contrast and saturation, a soft lens vignette,
 * a touch of unsharp that puts the tarmac and wire detail back that a blown-up picture loses, and a
 * light bloom on the lamps so a night race reads as floodlit rather than flat grey. It runs on the
 * already tone-mapped image, so it can never blow out the exposure the sky sets — only the things
 * that were brighter than white get the halo.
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
    uSharpen: { value: 0.30 },
    uContrast: { value: 1.025 },
    uSaturation: { value: 1.06 },
    uNightBloom: { value: 0.0 },
    // camera lens layer: the view's screen-space trail, the sun flare and a little grain
    uPan: { value: new THREE.Vector2(0, 0) },
    uSpeedBlur: { value: 0.0 },
    uAberr: { value: 0.00035 },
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
      // rush that grows outward from the centre. The car the camera follows sits low in the frame
      // and barely moves across it, so a soft zone around it stays sharp while the world outside
      // that zone smears past the way a real camera does at 300 km/h.
      float edgeMask = smoothstep(0.004, 0.030, r2);
      float subject = smoothstep(0.10, 0.30, length((uv - vec2(0.5, 0.80)) * vec2(1.2, 0.9)));
      vec2 vel = (uPan + toC * (0.008 + 0.042 * r2) * uSpeedBlur * edgeMask) * (0.12 + 0.88 * subject);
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
      // ---- a whisper of chromatic split at the lens edge: a pixel of red/blue separation, which
      // is what makes a sharp render read as filmed rather than computed
      if (uAberr > 1e-7) {
        float ca = uAberr * (0.25 + 3.2 * r2);
        vec2 caDir = toC * ca;
        c.r = mix(c.r, texture2D(tDiffuse, uv + caDir).r, 0.6);
        c.b = mix(c.b, texture2D(tDiffuse, uv - caDir).b, 0.6);
      }
      // Contrast-adaptive sharpen (FidelityFX CAS style): four texel-accurate neighbours. Where the
      // neighbourhood is flat the detail is lifted hard, so tarmac, kerbs and fence wire come back
      // crisp after the picture is stretched; on a strong edge it steps back so nothing rings.
      vec2 o = 1.0 / max(uRes, vec2(1.0));
      vec3 l = texture2D(tDiffuse, vUv + vec2(o.x, 0.0)).rgb;
      vec3 r = texture2D(tDiffuse, vUv - vec2(o.x, 0.0)).rgb;
      vec3 u = texture2D(tDiffuse, vUv + vec2(0.0, o.y)).rgb;
      vec3 d = texture2D(tDiffuse, vUv - vec2(0.0, o.y)).rgb;
      vec3 n = (l + r + u + d) * 0.25;
      float y0 = dot(c, LUMA), yn = dot(n, LUMA);
      float mn = min(y0, yn), mx = max(y0, yn);
      float amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 0.06), 0.0, 1.0));
      vec3 edge = clamp(c - n, vec3(-0.05), vec3(0.05));
      // step the sharpen back while the trail is running, so it cannot undo the blur
      c += edge * (uSharpen * (1.0 - 0.65 * uSpeedBlur) * (0.45 + 0.55 * amp) + uNightBloom * 0.16);

      // ---- sun flare: a wide halo, the hot core, a thin anamorphic streak and three ghosts
      // strung along the sun-to-centre axis. Added after the sharpen so its soft rings stay soft.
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

      // ---- filmic S-curve: deepens the shadows a little without clipping them, which is what
      // gives a broadcast picture its punch. The tone-aware contrast below keeps highlights intact.
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.18);
      // contrast around mid grey, then saturation
      // Preserve already tone-mapped highlight and shadow detail instead of clipping bright lamps.
      float toneWeight = 4.0 * clamp(y0, 0.0, 1.0) * (1.0 - clamp(y0, 0.0, 1.0));
      c += (c - 0.5) * (uContrast - 1.0 + uNightBloom * 0.035) * toneWeight;
      float l2 = dot(c, LUMA);
      c = mix(vec3(l2), c, 1.0 + (uSaturation - 1.0 + uNightBloom * 0.05) * toneWeight);
      // lens vignette: darkens the very corners, keeps the centre untouched
      float dv = length(vUv - 0.5) * 1.4142;
      c *= 1.0 - uVignette * smoothstep(0.42, 1.0, dv);
      // a fine, moving film grain, then a little dither: both also hide the sky gradient's
      // 8-bit banding on a smooth screen
      c += (hash(uv * uRes + fract(uTime) * 137.0) - 0.5) * uGrain;
      c += (hash(vUv * uRes + 0.5) - 0.5) / 255.0;
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
};

export class PostFX {
  readonly composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private smaa: SMAAPass;
  private enabled = true;
  private bloomScale = 0.55;
  private pixelWidth = 1;
  private pixelHeight = 1;
  private sized = false;
  private metrics: RaceMetrics | null = null;
  // Camera motion is measured against the previous frame's view: a probe point far ahead is
  // projected with both matrices and the difference is how far the world slid across the screen.
  private vp = new THREE.Matrix4();
  private prevVP = new THREE.Matrix4();
  private prevProbe = new THREE.Vector3();
  private probeA = new THREE.Vector3();
  private probeB = new THREE.Vector3();
  private forward = new THREE.Vector3();
  private hasProbe = false;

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
    this.addPass(new RenderPass(scene, camera), "scene");
    // only the genuinely hot things bloom: a sunlit white wall sits around 1.0 in linear light, so
    // the threshold is set well above it and only glints, lamps, LED boards and the wet road catch
    // A natural bloom is mostly a wide, faint halo with a small hot core, not a uniform glow. The
    // threshold sits above white paint (about 1.0 in linear light), so only lamps, glints, LED
    // boards, the wet road and sparks bleed; the strength is low enough that a white kerb keeps
    // its edge, and the wide radius is what makes the halo feel like a lens rather than a blur.
    // Natural bloom: a faint halo with a small hot core. Threshold above white paint so kerbs stay sharp.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.145, 0.55, 1.3);
    // One NaN or infinite pixel (a glint where a normal degenerates at grazing light) is spread by
    // the blur over the whole picture and the screen turned black once the car was moving. The
    // bright pass now drops non-finite values and caps the hottest ones before anything is blurred.
    const hp = this.bloom.materialHighPassFilter;
    hp.fragmentShader = hp.fragmentShader.replace(
      "vec4 texel = texture2D( tDiffuse, vUv );",
      `vec4 texel = texture2D( tDiffuse, vUv );
      if ( any( isnan( texel ) ) || any( isinf( texel ) ) ) texel = vec4( 0.0 );
      texel.rgb = min( texel.rgb, vec3( 48.0 ) );`,
    );
    hp.needsUpdate = true;
    this.addPass(this.bloom, "bloom");
    this.addPass(new OutputPass(), "output");
    // The HDR scene buffer carries no multisamples (that is what kept wide screens fast), so the
    // tone-mapped picture is antialiased here: SMAA finds the stepped edges of kerbs, wings, the
    // halo and the fence and blends only those, at a fraction of 4x MSAA's cost at 1600 lines.
    // It runs before the grade, so the sharpen restores texture detail without re-sharpening steps.
    this.smaa = new SMAAPass();
    this.addPass(this.smaa, "aa");
    this.grade = new ShaderPass(GradeShader);
    this.addPass(this.grade, "grade");
  }

  private addPass(pass: Pass, name: RacePass) {
    const render = pass.render.bind(pass);
    pass.render = (renderer, write, read, dt, mask) => {
      const metrics = this.metrics;
      if (!metrics) return render(renderer, write, read, dt, mask);
      const label = name === "scene" && renderer.shadowMap.needsUpdate ? "scene+shadow" : name;
      const start = metrics.begin(label);
      try { render(renderer, write, read, dt, mask); }
      finally { metrics.end(label, start); }
    };
    this.composer.addPass(pass);
  }

  render(scene: THREE.Scene, camera: THREE.Camera, metrics: RaceMetrics | null) {
    if (!this.enabled) {
      this.renderer.render(scene, camera);
      return;
    }
    // grain clock: wrapped so the float stays precise after a long session
    (this.grade.uniforms.uTime as { value: number }).value = (performance.now() / 1000) % 3600;
    this.metrics = metrics;
    try { this.composer.render(); }
    finally { this.metrics = null; }
  }

  /*
   * Feed the lens layer from the camera. `speed` is 0..1 (how hard the car is going), `sunDir` the
   * direction of the sun in world space, and `detailed` false once the machine has started missing
   * frames (or on the frame-first setting): the trail and the colour split then switch off, while
   * the flare, the grade and the sharpen stay.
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
    // here. A zero in the uniform makes the shader skip the taps entirely.
    const pan = this.grade.uniforms.uPan.value as THREE.Vector2;
    if (detailed) pan.set(THREE.MathUtils.clamp(panX * 0.6, -0.03, 0.03), THREE.MathUtils.clamp(panY * 0.6, -0.03, 0.03));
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
    const pw = Math.max(1, Math.round(w * pixelRatio)), ph = Math.max(1, Math.round(h * pixelRatio));
    if (this.sized && pw === this.pixelWidth && ph === this.pixelHeight) return;
    this.sized = true;
    this.composer.setSize(pw, ph);
    (this.grade.uniforms.uRes.value as THREE.Vector2).set(pw, ph);
    // Bloom is a blur: drawing it at 60% of the picture's pixels is invisible in the result and
    // takes a large slice off the most expensive pass, which is what a corner or a pack of cars
    // used to pay for.
    this.pixelWidth = pw;
    this.pixelHeight = ph;
    this.bloom.setSize(this.pixelWidth * this.bloomScale, this.pixelHeight * this.bloomScale);
  }

  // a machine that cannot hold the frame rate loses the bloom before it loses its resolution
  reduceBloomCost(skip = false) {
    if (skip) { this.bloom.enabled = false; return; }
    if (this.bloomScale <= 0.25) return;
    this.bloomScale = 0.25;
    this.bloom.setSize(this.pixelWidth * this.bloomScale, this.pixelHeight * this.bloomScale);
  }

  // the last step before the whole chain is dropped: keep the edges clean as long as possible
  dropAntialias() {
    this.smaa.enabled = false;
  }

  get antialias() {
    return this.smaa.enabled ? "SMAA" : "none";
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
    (this.grade.uniforms.uContrast as { value: number }).value = 1.025 - 0.03 * k;
    (this.grade.uniforms.uSaturation as { value: number }).value = 1.06 + 0.015 * k;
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
