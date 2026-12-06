import { requestGpu, type Gpu } from "./webgpu";

/* Water on the helmet visor.
 *
 * The cockpit camera sits behind a visor, so rain does not only fall on the track: it beads on the
 * visor, runs down it in rivulets and is thrown back by the airflow. That layer is drawn on its own
 * transparent canvas over the game, which is both correct (it is in front of everything) and safe
 * for the frame: the WebGL scene and its programs are never touched.
 *
 * With WebGPU the water is a WGSL full-screen pass computed on the GPU. Without it, or if the
 * device cannot be made, the same water is drawn with the 2D canvas API, so every browser gets the
 * effect. The engine only shows the layer from the cockpit, and only while it rains.
 *
 * A real visor is not a field of identical dots. It has a wet film, a dense skin of tiny
 * condensation beads, larger lenses that distort the view through their centre, long strands that
 * wander down the glass, fresh impacts and the bright meniscus where water meets air. The pass
 * builds all of those in screen space and lets the airflow stretch and narrow them at speed.
 */

const WGSL = /* wgsl */ `
struct U { res: vec2f, time: f32, amount: f32, speed: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var<uniform> u: U;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

fn h21(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453123);
}

fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = mix(h21(i), h21(i + vec2f(1.0, 0.0)), w.x);
  let b = mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), w.x);
  return mix(a, b, w.y);
}

fn fbm(p: vec2f) -> f32 {
  var q = p;
  var v = 0.0;
  var amp = 0.5;
  for (var i: i32 = 0; i < 3; i = i + 1) {
    v = v + amp * vnoise(q);
    q = q * 2.07 + vec2f(17.3, 9.1);
    amp = amp * 0.5;
  }
  return v;
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / u.res;
  let aspect = u.res.x / max(u.res.y, 1.0);
  // screen space with square cells: beads are round on any aspect ratio
  let sp = vec2f(uv.x * aspect, uv.y);
  let rain = clamp(u.amount, 0.0, 1.0);
  let fast = clamp(u.speed, 0.0, 1.0);
  let t = u.time;
  // premultiplied water: dark lenses absorb the picture, their rims and highlights add light
  var rgb = vec3f(0.0);
  var a = 0.0;

  // 1. The film. A wet visor is never optically clean: faint condensation clouds sit behind
  //    everything else and dim the far field.
  let cloud = fbm(sp * vec2f(5.4, 8.2) + vec2f(t * 0.018, -t * 0.012));
  let edge = smoothstep(0.0, 0.10, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
  let filmA = rain * (0.010 + 0.026 * cloud) * (0.70 + 0.30 * edge);
  rgb = rgb + vec3f(0.15, 0.20, 0.26) * filmA;
  a = max(a, filmA);

  // 2. Condensation: two dense scales of pinhead droplets. They are almost clear in the middle
  //    and carry a tiny cool highlight, which is what makes the glass look wet rather than dirty.
  for (var k: i32 = 0; k < 2; k = k + 1) {
    let f = f32(k);
    let scale = 58.0 + f * 38.0;
    var q = sp * scale;
    q.y = q.y + t * (0.04 + 0.14 * fast);
    let cell = floor(q);
    let h = h21(cell + vec2f(f * 19.0, 3.7));
    let keep = step(h, 0.09 + 0.57 * rain);
    let c = vec2f(h21(cell + vec2f(1.7, 0.0)), h21(cell + vec2f(4.3, 0.0)));
    let d = fract(q) - c;
    let r = (0.045 + 0.10 * h21(cell + vec2f(6.2, 2.3))) * (0.65 + 0.35 * rain);
    let dist = length(d);
    let body = keep * (1.0 - smoothstep(r * 0.35, r, dist));
    let spec = keep * (1.0 - smoothstep(0.0, r * 0.48, length(d - vec2f(-0.18, 0.22) * r)));
    let wa = body * (0.013 + 0.018 * rain) + spec * (0.017 + 0.015 * rain);
    rgb = rgb + vec3f(0.05, 0.075, 0.10) * body * (0.013 + 0.016 * rain);
    rgb = rgb + vec3f(0.46, 0.59, 0.73) * spec * (0.017 + 0.015 * rain);
    a = max(a, wa);
  }

  // 3. Lenses at three sizes. Each cell keeps a bead with a random size; the bigger ones are
  //    stretched down the glass, with a dark lower rim and a bright bead of light near their top.
  //    A thin wetted trail above each large bead is what turns a dot into a running drop.
  for (var k: i32 = 0; k < 3; k = k + 1) {
    let f = f32(k);
    let scale = 10.5 + f * 10.5;
    var q = sp * scale;
    q.y = q.y + t * (0.07 + 0.30 * fast) * (0.8 + f * 0.24);
    q.x = q.x + sin(t * 0.14 + f * 2.1) * 0.025;
    let cell = floor(q);
    let h1 = h21(cell + vec2f(f * 23.0, 7.0));
    let h2 = h21(cell + vec2f(f * 7.0, 19.0));
    let keep = step(h1, 0.055 + 0.48 * rain * rain);
    let c = vec2f(fract(h1 * 7.31), fract(h2 * 5.17));
    let baseR = (0.055 + 0.16 * fract(h1 * 13.7)) * (0.70 + 0.52 * rain);
    var d = fract(q) - c;
    d.x = d.x * (1.0 + 0.75 * fast);
    d.y = d.y * 0.68;
    let dist = length(d);
    let body = keep * (1.0 - smoothstep(baseR * 0.35, baseR, dist));
    let rim = keep * smoothstep(baseR * 0.72, baseR, dist) * (1.0 - smoothstep(baseR, baseR * 1.22, dist));
    let hi = keep * (1.0 - smoothstep(0.0, baseR * 0.36, length(d - vec2f(-0.22, 0.30) * baseR)));
    let low = keep * smoothstep(baseR * 0.10, baseR * 0.95, length(d - vec2f(0.18, -0.55) * baseR)) * body;
    let tail = keep * (1.0 - smoothstep(0.0, baseR * 0.72, abs(d.x)))
      * smoothstep(0.0, 0.12, -d.y) * (1.0 - smoothstep(0.12, 0.78, -d.y));
    let bodyA = body * (0.070 + 0.090 * rain);
    let rimA = rim * (0.110 + 0.080 * rain);
    let hiA = hi * (0.220 + 0.180 * rain);
    let lowA = low * (0.040 + 0.032 * rain);
    let tailA = tail * (0.018 + 0.022 * rain);
    rgb = rgb + vec3f(0.035, 0.060, 0.085) * bodyA;
    rgb = rgb + vec3f(0.55, 0.70, 0.86) * rimA;
    rgb = rgb + vec3f(0.94, 0.985, 1.0) * hiA;
    rgb = rgb + vec3f(0.015, 0.025, 0.040) * lowA;
    rgb = rgb + vec3f(0.58, 0.70, 0.83) * tailA;
    a = max(a, bodyA + tailA);
    a = max(a, rimA);
    a = max(a, hiA);
    a = max(a, lowA);
  }

  // 4. Rivulets. Channels wander down the visor with a slow sideways meander, carry a faster
  //    bright head and leave a wet strand with beads caught along it. Two scales keep the flow
  //    from looking like a row of identical stripes.
  for (var k: i32 = 0; k < 2; k = k + 1) {
    let f = f32(k);
    let cols = 7.0 + f * 6.0;
    let cx = sp.x * cols;
    let channel = floor(cx);
    let seed = h21(vec2f(channel, 3.0 + f * 9.0));
    let wob = 0.5
      + 0.22 * sin(sp.y * (3.4 + f * 1.8) + seed * 6.283 + sin(sp.y * 0.9 + t * 0.33) * 0.9)
      + 0.10 * sin(sp.y * (8.5 + f * 3.0) - t * 0.55 + seed * 11.0);
    let across = abs(fract(cx) - wob);
    let width = (0.016 + 0.042 * seed) * (0.62 + 0.55 * rain);
    let live = step(0.55, seed) * rain;
    let strand = (1.0 - smoothstep(width, width * 2.3, across)) * live;
    let phase = fract(sp.y * (0.62 + f * 0.28) - t * (0.09 + 0.30 * fast) + seed * 8.0);
    let head = (1.0 - smoothstep(0.0, 0.10, phase)) * strand;
    let trail = (1.0 - phase) * (1.0 - phase) * 0.42 * strand;
    let beadPhase = fract(sp.y * (24.0 + f * 9.0) - t * (0.72 + 1.35 * fast) + seed * 5.0);
    let bead = (1.0 - smoothstep(0.0, 0.10, abs(beadPhase - 0.5))) * strand;
    let strandA = trail * (0.035 + 0.055 * rain);
    let headA = head * (0.15 + 0.13 * rain);
    let beadA = bead * (0.05 + 0.055 * rain);
    rgb = rgb + vec3f(0.045, 0.075, 0.105) * strandA;
    rgb = rgb + vec3f(0.72, 0.84, 0.96) * headA;
    rgb = rgb + vec3f(0.82, 0.91, 1.0) * beadA;
    a = max(a, strandA);
    a = max(a, headA);
    a = max(a, beadA);
  }

  // 5. Fresh impacts: a bright pinprick with a ring spreading out from it, quickly gone. These
  //    matter most at low speed, when the visor is not yet covered by running water.
  {
    let iq = sp * 21.0;
    let cell = floor(iq);
    let h = h21(cell + vec2f(9.0, 2.0));
    let phase = fract(t * (0.52 + 0.55 * h) + h * 7.0);
    let c = vec2f(h21(cell + vec2f(1.7, 0.0)), h21(cell + vec2f(4.3, 0.0)));
    let d = length(fract(iq) - c);
    let r = (0.045 + 0.085 * h) * (0.60 + 0.55 * rain);
    let live = step(0.66, h) * rain;
    let hit = (1.0 - smoothstep(0.0, r, d)) * (1.0 - phase) * (1.0 - phase) * live;
    let ring = (1.0 - smoothstep(0.0, 0.014, abs(d - r * (0.85 + phase * 1.8)))) * (1.0 - phase) * live;
    rgb = rgb + vec3f(0.78, 0.87, 0.98) * hit * 0.20;
    rgb = rgb + vec3f(0.62, 0.76, 0.90) * ring * 0.16;
    a = max(a, hit * 0.22);
    a = max(a, ring * 0.18);
  }

  // 6. Airflow streaks: at speed the film is pulled into fine diagonal threads. They sit under
  //    the beads and only appear in real rain, which gives the downpour its sense of motion.
  {
    let sq = vec2f(sp.x * 26.0 + sp.y * 0.8, sp.y * 5.2 + t * (2.8 + 5.0 * fast));
    let sc = floor(sq);
    let hs = h21(sc);
    let fx = fract(sq.x) - 0.5;
    let fy = fract(sq.y);
    let line = (1.0 - smoothstep(0.0, 0.035, abs(fx)))
      * smoothstep(0.0, 0.20, fy) * (1.0 - smoothstep(0.55, 1.0, fy));
    let ws = line * step(0.80, hs) * rain * (0.045 + 0.055 * fast);
    rgb = rgb + vec3f(0.52, 0.64, 0.78) * ws;
    a = max(a, ws);
  }

  // A last edge tint: water pools slightly at the frame, so the corners never look dry.
  let pool = (1.0 - edge) * rain * 0.025;
  rgb = rgb + vec3f(0.10, 0.14, 0.19) * pool;
  a = max(a, pool);

  let amount = 0.62 + 0.24 * rain;
  return vec4f(clamp(rgb * amount, vec3f(0.0), vec3f(1.0)), clamp(a * amount, 0.0, 1.0));
}
`;

type Drop = { x: number; y: number; r: number; v: number; ph: number; tail: number };
/* eslint-disable @typescript-eslint/no-explicit-any */
type GpuLayer = { device: any; context: any; pipeline: any; buffer: any; bind: any; format: any };

/* eslint-disable @typescript-eslint/no-explicit-any */
export class Visor {
  private canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private gpu: GpuLayer | null | undefined; // undefined: still probing; null: no WebGPU
  private gpuTouched = false;
  private disposed = false;
  private w = 1;
  private h = 1;
  private t = 0;
  private on = 0;
  private speed = 0;
  private drops: Drop[] = [];
  private beadBins = new Int16Array(24 * 16);
  private made = 0;
  private drawAccum = 0;
  private readonly gpuUniforms = new Float32Array(8);
  // Phones and tablets keep the 2D fallback: a second GPU context is not worth the risk there.
  // The 2D layer is the expensive path (hundreds of gradients every frame), so it is drawn at one
  // device pixel per CSS pixel and 20 Hz on touch instead of retina at 30 Hz.
  private readonly coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  mode: "webgpu" | "2d" | "off" = "off";

  constructor(host: HTMLElement) {
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
    this.canvas.style.zIndex = "1";
    this.canvas.style.opacity = "0";
    this.canvas.style.visibility = "hidden";
    host.appendChild(this.canvas);
    // Avoid a second GPU context on phone-class devices. Rain density is retained in the 2D path.
    if (matchMedia("(pointer: coarse)").matches) this.fallback2d();
    else void this.initGpu();
  }

  private async initGpu() {
    // A browser can expose navigator.gpu and still never hand back an adapter (software renderers
    // and locked-down tablets do this). Do not leave the visor in limbo waiting for it: after a
    // short probe the 2D layer takes over, and an adapter that arrives later is ignored.
    const gpu: Gpu | null = await Promise.race([
      requestGpu(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1400)),
    ]);
    if (this.disposed) return;
    if (!gpu || this.gpu === null) { this.fallback2d(); return; }
    try {
      const device = gpu.device;
      const shader = device.createShaderModule({ code: WGSL });
      // never claim the GPU path for a pass that does not compile: the 2D layer is the floor
      const info = await shader.getCompilationInfo();
      if (this.disposed) return;
      if (info.messages.some((m: { type: string }) => m.type === "error")) throw new Error("WGSL failed to compile");
      const ctx = this.canvas.getContext("webgpu") as any;
      if (!ctx) throw new Error("no webgpu canvas context");
      this.gpuTouched = true;
      const pipeline = device.createRenderPipeline({
        layout: "auto",
        vertex: { module: shader, entryPoint: "vs" },
        fragment: {
          module: shader,
          entryPoint: "fs",
          targets: [{
            format: gpu.format,
            blend: {
              color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
              alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
            },
          }],
        },
        primitive: { topology: "triangle-list" },
      });
      const buffer = device.createBuffer({ size: 32, usage: (globalThis as any).GPUBufferUsage.UNIFORM | (globalThis as any).GPUBufferUsage.COPY_DST });
      const bind = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer } }],
      });
      ctx.configure({ device, format: gpu.format, alphaMode: "premultiplied" });
      this.gpu = { device, context: ctx, pipeline, buffer, bind, format: gpu.format };
      this.mode = "webgpu";
      this.resize(this.w, this.h);
      void device.lost.then(() => { if (!this.disposed && this.gpu?.device === device) this.fallback2d(); });
    } catch {
      this.fallback2d();
    }
  }

  // No WebGPU, or a pass that cannot be built: draw the same water with the 2D canvas. If a
  // WebGPU context already claimed this canvas, a fresh one takes its place (a canvas can only
  // ever hand out one kind of context).
  private fallback2d() {
    if (this.disposed) return;
    this.gpu?.buffer.destroy();
    this.gpu?.context.unconfigure();
    this.gpu = null;
    if (this.gpuTouched) {
      const old = this.canvas;
      this.canvas = document.createElement("canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      this.canvas.style.cssText = old.style.cssText;
      old.replaceWith(this.canvas);
      this.gpuTouched = false;
      this.resize(this.w, this.h);
    }
    this.setup2d();
    this.mode = this.ctx2d ? "2d" : "off";
  }

  private setup2d() {
    try { this.ctx2d ??= this.canvas.getContext("2d"); } catch { this.ctx2d = null; }
  }

  resize(w: number, h: number) {
    const dpr = this.coarse ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, Math.round(w));
    this.h = Math.max(1, Math.round(h));
    const bw = Math.max(1, Math.round(this.w * dpr)), bh = Math.max(1, Math.round(this.h * dpr));
    if (this.canvas.width === bw && this.canvas.height === bh) return;
    this.canvas.width = bw;
    this.canvas.height = bh;
    if (this.gpu) {
      // a WebGPU canvas is resized through its backing store, which the configure() call follows
      this.gpu.context.configure({ device: this.gpu.device, format: this.gpu.format, alphaMode: "premultiplied" });
      this.mode = "webgpu";
    }
  }

  // strength: 0 dry .. 1 a proper downpour. Only the cockpit calls this with strength > 0.
  draw(visible: boolean, dt: number, rain: number, speed: number) {
    if (this.disposed) return;
    if (!visible) {
      this.canvas.style.visibility = "hidden";
      this.canvas.style.opacity = "0";
      this.on = 0;
      this.drawAccum = 0;
      return;
    }
    const wanted = Math.min(1, Math.max(0, rain));
    this.on += (wanted - this.on) * Math.min(1, dt * 2.4);
    // how fast the air is pulling the water up the visor: 0 at rest, 1 at top speed
    this.speed += (Math.min(1, Math.max(0, speed / 90)) - this.speed) * Math.min(1, dt * 3);
    this.t += dt * (0.65 + Math.min(1.4, speed / 55));
    if (this.on < 0.01 || this.gpu === undefined) {
      if (this.canvas.style.opacity !== "0") this.canvas.style.opacity = "0";
      this.canvas.style.visibility = "hidden";
      return;
    }
    this.canvas.style.visibility = "visible";
    this.canvas.style.opacity = String(Math.min(1, this.on));
    // The overlay has its own refresh budget; rendering the road at 240 Hz does not need 240
    // full-screen water passes. Integrate all elapsed time so droplets move at the same speed.
    this.drawAccum += dt;
    if (this.drawAccum < (this.gpu ? 1 / 60 : this.coarse ? 1 / 20 : 1 / 30)) return;
    const elapsed = Math.min(0.1, this.drawAccum);
    this.drawAccum = 0;
    if (this.gpu) {
      try { this.drawGpu(); } catch { this.fallback2d(); this.draw2d(elapsed); }
    } else this.draw2d(elapsed);
  }

  private drawGpu() {
    const g = this.gpu!;
    const data = this.gpuUniforms;
    data[0] = this.canvas.width; data[1] = this.canvas.height; data[2] = this.t; data[3] = this.on; data[4] = this.speed;
    g.device.queue.writeBuffer(g.buffer, 0, data);
    // The pass belongs to this encoder: finishing a *new* encoder would submit an empty command
    // buffer and leave the visor canvas transparent, however good the shader is.
    const enc = g.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: g.context.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: "clear",
        storeOp: "store",
      }],
    });
    pass.setPipeline(g.pipeline);
    pass.setBindGroup(0, g.bind);
    pass.draw(3);
    pass.end();
    g.device.queue.submit([enc.finish()]);
  }

  private draw2d(dt: number) {
    const ctx = this.ctx2d;
    if (!ctx) return;
    const W = this.canvas.width, H = this.canvas.height;
    const s = Math.min(W, H) / 720;
    const on = this.on, sp = this.speed;
    ctx.clearRect(0, 0, W, H);

    // 1. wet film and condensation cloud
    const film = ctx.createLinearGradient(0, 0, 0, H);
    film.addColorStop(0, `rgba(168,202,232,${0.020 + 0.026 * on})`);
    film.addColorStop(0.55, `rgba(118,150,180,${0.012 + 0.020 * on})`);
    film.addColorStop(1, `rgba(38,58,78,${0.018 + 0.030 * on})`);
    ctx.fillStyle = film;
    ctx.fillRect(0, 0, W, H);
    // pinhead condensation: a texture, not snow. At speed the airflow strips the smallest
    // droplets away, so there are fewer of them and they crawl slowly instead of sitting still.
    const motes = Math.round((34 - 20 * sp) * (0.55 + 0.45 * on));
    ctx.fillStyle = `rgba(116,146,174,${0.018 + 0.020 * on})`;
    for (let i = 0; i < motes; i++) {
      const x = ((i * 73.17 + 11.3) % 1) * W;
      const y = ((i * 41.73 + 7.9 + this.t * 0.012 * (1 + sp * 2)) % 1) * H;
      const r = (0.30 + ((i * 17) % 7) * 0.10) * s;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. running strands: a wandering trail with a faster head and beads caught along it
    const strands = Math.max(1, Math.round(1 + 8 * on * on));
    for (let i = 0; i < strands; i++) {
      const seed = (i * 0.618033 + 0.21) % 1;
      const speed = 0.055 + 0.16 * on + (i % 3) * 0.018;
      const headY = (((this.t * speed + seed * 1.31) % 1.22) - 0.10) * H;
      const length = Math.min(H * 0.66, (110 + 160 * on + 80 * sp) * s);
      const xAt = (y: number) => (i + 0.5 + Math.sin(y / H * (5.0 + (i % 4)) + seed * 9 + this.t * 0.35) * 0.32 + Math.sin(y / H * 13.0 + seed * 5) * 0.08) / strands * W;
      const top = Math.max(-20, headY - length);
      const steps = 8;
      const grad = ctx.createLinearGradient(0, top, 0, headY);
      grad.addColorStop(0, "rgba(180,206,232,0)");
      grad.addColorStop(0.55, `rgba(120,154,184,${0.055 + 0.06 * on})`);
      grad.addColorStop(1, `rgba(198,224,246,${0.13 + 0.13 * on})`);
      // a dark water core under the highlight: the strand is a channel, not a white thread
      ctx.strokeStyle = `rgba(12,30,48,${0.06 + 0.05 * on})`;
      ctx.lineWidth = Math.max(2.0, (3.0 + seed * 3.6) * s);
      ctx.lineCap = "round";
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const y = top + (headY - top) * (k / steps);
        if (k === 0) ctx.moveTo(xAt(y), y);
        else ctx.lineTo(xAt(y), y);
      }
      ctx.stroke();
      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.max(0.9, (1.2 + seed * 2.2) * s);
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const y = top + (headY - top) * (k / steps);
        if (k === 0) ctx.moveTo(xAt(y), y);
        else ctx.lineTo(xAt(y), y);
      }
      ctx.stroke();
      // the bright head where the strand is currently running
      const hx = xAt(headY);
      const hg = ctx.createRadialGradient(hx, headY, 0, hx, headY, Math.max(1.2, 3.2 * s));
      hg.addColorStop(0, `rgba(245,251,255,${0.22 + 0.18 * on})`);
      hg.addColorStop(1, "rgba(190,216,240,0)");
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(hx, headY, Math.max(1.2, 3.2 * s), 0, Math.PI * 2);
      ctx.fill();
      // beads sitting in the channel
      if (on > 0.45) {
        ctx.fillStyle = `rgba(226,241,255,${0.10 + 0.08 * on})`;
        for (let k = 1; k < 5; k++) {
          const y = headY - length * (k / 5.5);
          const r = (0.9 + ((i + k) % 3) * 0.55) * s;
          ctx.beginPath();
          ctx.arc(xAt(y), y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 3. beads: a mix of sizes, each with a lens body, a bright meniscus and a wet tail
    const want = Math.round(3 + 36 * on + 54 * on * on);
    while (this.drops.length < want) {
      this.made++;
      const big = this.made % 8 === 0;
      this.drops.push({
        x: Math.random(), y: Math.random(),
        r: (1.3 + Math.random() * 4.8 + (big ? 4.0 : 0)) * (0.72 + 0.46 * on),
        v: 0.0025 + Math.random() * (0.006 + 0.018 * on),
        ph: Math.random() * 6.28,
        tail: 2 + Math.random() * (big ? 13 : 7),
      });
    }
    if (this.drops.length > want) this.drops.length = want;
    for (const d of this.drops) {
      // Gravity drains the water downward at rest, airflow pulls it upward at speed.
      d.y += d.v * (0.55 + on) * (1 - 3.1 * sp) * dt * 60 * 0.016;
      d.x += (d.x - 0.5) * sp * dt * 0.025;
      if (d.y > 1.03 || d.y < -0.04 || d.x < -0.02 || d.x > 1.02) {
        d.y = sp > 0.33 ? 1.02 : -0.03; d.x = 0.04 + Math.random() * 0.92;
      }
    }
    if (on > 0.45) {
      // Coalesce touching beads on the cheap mobile path. Compare only nearby cells and carry
      // the water and momentum into one lens rather than spawning both beads again.
      const grid = this.beadBins, drops = this.drops;
      grid.fill(-1);
      for (let i = 0; i < drops.length; i++) {
        const a = drops[i];
        const cx = Math.max(0, Math.min(23, Math.floor(a.x * 24)));
        const cy = Math.max(0, Math.min(15, Math.floor(a.y * 16)));
        let merged = false;
        for (let j = Math.max(0, cy - 1); j <= Math.min(15, cy + 1) && !merged; j++) {
          for (let k = Math.max(0, cx - 1); k <= Math.min(23, cx + 1); k++) {
            const b = drops[grid[j * 24 + k]];
            if (!b) continue;
            const dx = (a.x - b.x) * W, dy = (a.y - b.y) * H;
            if (dx * dx + dy * dy > ((a.r + b.r) * s * 0.58) ** 2) continue;
            const weight = a.r ** 2 / (a.r ** 2 + b.r ** 2);
            b.x += (a.x - b.x) * weight; b.y += (a.y - b.y) * weight;
            b.r = Math.min(14, Math.hypot(a.r, b.r));
            b.v = Math.min(0.045, Math.max(a.v, b.v) * 1.1);
            b.tail = Math.min(21, Math.max(a.tail, b.tail) + 2);
            a.r = 0;
            merged = true;
            break;
          }
        }
        if (!merged) grid[cy * 24 + cx] = i;
      }
      let keep = 0;
      for (const d of drops) if (d.r > 0) drops[keep++] = d;
      drops.length = keep;
    }
    for (const d of this.drops) {
      const wobble = Math.sin(this.t * 0.8 + d.ph) * 0.6 * s;
      const x = d.x * W + wobble, y = d.y * H, r = d.r * s;
      const tail = d.tail * s * (0.6 + sp * 1.15) * (sp > 0.33 ? -1 : 1);
      if (d.tail > 2.5) {
        const tg = ctx.createLinearGradient(x, y - tail, x, y);
        tg.addColorStop(0, "rgba(190,214,238,0)");
        tg.addColorStop(1, `rgba(196,218,240,${0.08 + 0.08 * on})`);
        ctx.strokeStyle = tg;
        ctx.lineWidth = Math.max(0.55, r * 0.46);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x, y - tail);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      // A water lens is mostly a dark, magnified patch of the scene with a bright rim. A white
      // dot in the middle is what made the old visor read as snow; keep the centre cool and
      // almost clear, put the light in a small crescent at the top left and darken the lower rim.
      const stretch = 1.22 + 0.50 * sp;
      const rx = r * (0.76 - 0.14 * sp);
      const hx = x - rx * 0.28, hy = y - r * stretch * 0.34;
      const grad = ctx.createRadialGradient(hx, hy, r * 0.04, x, y, r * stretch);
      grad.addColorStop(0, "rgba(132,158,184,0.12)");
      grad.addColorStop(0.24, "rgba(34,57,80,0.28)");
      grad.addColorStop(0.68, "rgba(8,22,38,0.30)");
      grad.addColorStop(0.93, "rgba(2,8,15,0.34)");
      grad.addColorStop(1, "rgba(126,156,182,0.05)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, r * stretch, 0, 0, Math.PI * 2);
      ctx.fill();
      // A dim full ring gives the lens an edge; a much brighter crescent on the light side stops
      // it reading as a flat dark smudge without turning it into a soap bubble.
      ctx.strokeStyle = `rgba(170,202,230,${0.055 + 0.045 * on})`;
      ctx.lineWidth = Math.max(0.4, r * 0.10);
      ctx.beginPath();
      ctx.ellipse(x, y, rx * 0.95, r * stretch * 0.96, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(204,228,248,${0.16 + 0.12 * on})`;
      ctx.lineWidth = Math.max(0.5, r * 0.13);
      ctx.beginPath();
      ctx.ellipse(x, y, rx * 0.95, r * stretch * 0.96, 0, Math.PI * 1.04, Math.PI * 1.78);
      ctx.stroke();
      // small specular bead at the top left, not a white centre
      ctx.fillStyle = `rgba(244,251,255,${0.32 + 0.18 * on})`;
      ctx.beginPath();
      ctx.arc(hx + rx * 0.02, hy + r * 0.10, Math.max(0.45, r * 0.14), 0, Math.PI * 2);
      ctx.fill();
      // the second, dimmer reflection from the sky on the lower right
      ctx.fillStyle = `rgba(206,230,250,${0.10 + 0.07 * on})`;
      ctx.beginPath();
      ctx.arc(x + rx * 0.34, y + r * 0.30, Math.max(0.4, r * 0.09), 0, Math.PI * 2);
      ctx.fill();
      // dark meniscus along the bottom, where the lens meets the glass
      ctx.strokeStyle = "rgba(4,14,24,0.22)";
      ctx.lineWidth = Math.max(0.5, r * 0.22);
      ctx.beginPath();
      ctx.arc(x, y + r * 0.05, r * 0.82, Math.PI * 0.18, Math.PI * 0.82);
      ctx.stroke();
    }

    // 4. impacts: small rings that spread out and fade
    for (let i = 0; i < 7; i++) {
      const phase = (this.t * (0.55 + (i % 3) * 0.14) + i * 0.37) % 1;
      if (phase > 0.75) continue;
      const x = ((i * 0.318 + 0.11) % 1) * W;
      const y = ((i * 0.537 + 0.19) % 1) * H;
      const r = (2.2 + phase * 15) * s;
      ctx.strokeStyle = `rgba(210,232,252,${(1 - phase / 0.75) * 0.16 * on})`;
      ctx.lineWidth = Math.max(0.5, 1.1 * s);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  dispose() {
    this.disposed = true;
    this.gpu?.buffer.destroy();
    this.gpu?.context.unconfigure();
    this.canvas.remove();
    this.drops.length = 0;
    this.gpu = null;
  }
}
