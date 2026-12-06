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
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform float uVignette, uSharpen, uContrast, uSaturation, uNightBloom;
    varying vec2 vUv;
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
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
      c += edge * (uSharpen * (0.45 + 0.55 * amp) + uNightBloom * 0.16);
      // contrast around mid grey, then saturation
      // Preserve already tone-mapped highlight and shadow detail instead of clipping bright lamps.
      float toneWeight = 4.0 * clamp(y0, 0.0, 1.0) * (1.0 - clamp(y0, 0.0, 1.0));
      c += (c - 0.5) * (uContrast - 1.0 + uNightBloom * 0.035) * toneWeight;
      float l2 = dot(c, LUMA);
      c = mix(vec3(l2), c, 1.0 + (uSaturation - 1.0 + uNightBloom * 0.05) * toneWeight);
      // lens vignette: darkens the very corners, keeps the centre untouched
      float dv = length(vUv - 0.5) * 1.4142;
      c *= 1.0 - uVignette * smoothstep(0.42, 1.0, dv);
      // a little dither: stops the sky's smooth gradient showing as bands on an 8-bit screen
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
    this.metrics = metrics;
    try { this.composer.render(); }
    finally { this.metrics = null; }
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
