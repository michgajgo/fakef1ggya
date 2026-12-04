import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

// The last step of the picture: bloom on the bright things (sun glints, floodlights, the wet road),
// then a gentle filmic grade — a little more contrast and colour, a soft lens vignette, and an
// unsharp mask that puts the texture detail back that a blown-up picture loses. It runs on the
// already tone-mapped image, so it can never blow out the exposure the sky sets.
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uVignette: { value: 0.16 },
    uSharpen: { value: 0.22 },
    uContrast: { value: 1.045 },
    uSaturation: { value: 1.06 },
    // 0 standing still .. 1 at top speed: a small radial smear that follows the camera's speed
    uMotion: { value: 0 },
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform float uVignette, uSharpen, uContrast, uSaturation, uMotion;
    varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // speed blur: four taps along the line from the centre, strongest at the edges of the
      // picture and almost absent in the middle where the car is, so the road smears at speed
      if (uMotion > 0.002) {
        vec2 dir = vUv - 0.5;
        float edge = smoothstep(0.10, 0.60, length(dir));
        float amt = uMotion * 0.014 * edge;
        vec3 blurred = c
          + texture2D(tDiffuse, vUv - dir * amt * 0.34).rgb
          + texture2D(tDiffuse, vUv - dir * amt * 0.67).rgb
          + texture2D(tDiffuse, vUv - dir * amt).rgb;
        c = mix(c, blurred * 0.25, 0.85);
      }
      // unsharp mask: four neighbours, texel-accurate, so fine tarmac and fence wire stay crisp
      vec2 o = 1.0 / max(uRes, vec2(1.0));
      vec3 n = texture2D(tDiffuse, vUv + vec2(o.x, 0.0)).rgb
             + texture2D(tDiffuse, vUv - vec2(o.x, 0.0)).rgb
             + texture2D(tDiffuse, vUv + vec2(0.0, o.y)).rgb
             + texture2D(tDiffuse, vUv - vec2(0.0, o.y)).rgb;
      c += (c - n * 0.25) * uSharpen;
      // contrast around mid grey, then saturation
      c = (c - 0.5) * uContrast + 0.5;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSaturation);
      // lens vignette: darkens the very corners, keeps the centre untouched
      float d = length(vUv - 0.5) * 1.4142;
      c *= 1.0 - uVignette * smoothstep(0.42, 1.0, d);
      // a little dither: stops the sky's smooth gradient showing as bands on an 8-bit screen
      c += (hash(vUv * uRes + 0.5) - 0.5) / 255.0;
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
};

export class PostFX {
  readonly composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private enabled = true;
  private motion = 0;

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
    this.composer.addPass(new RenderPass(scene, camera));
    // only the genuinely hot things bloom: a sunlit white wall sits around 1.0 in linear light, so
    // the threshold is set well above it and only glints, lamps and the sun disc catch
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.22, 0.45, 1.75);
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
    this.composer.render();
  }

  setSize(w: number, h: number, pixelRatio: number) {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(w, h);
    (this.grade.uniforms.uRes.value as THREE.Vector2).set(w * pixelRatio, h * pixelRatio);
    // Bloom is a blur: drawing it at 60% of the picture's pixels is invisible in the result and
    // takes a large slice off the most expensive pass, which is what a corner or a pack of cars
    // used to pay for.
    this.bloom.setSize(w * pixelRatio * 0.6, h * pixelRatio * 0.6);
  }

  // a machine that cannot hold the frame rate loses the bloom before it loses its resolution
  setEnabled(on: boolean) {
    this.enabled = on;
  }

  // The camera's own speed, in the same units as the shader: the blur is kept subtle and is
  // skipped entirely when it would hardly be seen, so it costs nothing on a slow machine.
  setMotion(amount: number) {
    this.motion = Math.max(0, Math.min(0.85, amount));
    if (this.enabled) (this.grade.uniforms.uMotion.value as number) = this.motion;
  }

  get isOn() {
    return this.enabled;
  }

  dispose() {
    this.composer.dispose();
  }
}
