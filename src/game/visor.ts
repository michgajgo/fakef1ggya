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
 * The pass is built from four things a real visor shows:
 *  - beads, compressed vertically by the airflow and with a bright meniscus at the top;
 *  - rivulets: narrow channels that wander down and carry a faster head;
 *  - fresh impacts, each with the ring that spreads out from it;
 *  - a permanent water film that dims and cools everything behind it.
 * All of them are driven by the rain amount, so a drizzle mists the visor and a downpour covers it.
 */

const WGSL = /* wgsl */ `
struct U { res: vec2f, time: f32, amount: f32, speed: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var<uniform> u: U;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

fn hash(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / u.res;
  let aspect = u.res.x / max(u.res.y, 1.0);
  var colour = vec3f(0.0);
  var alpha = 0.0;

  // 1. Running beads at three scales. Each bead is taller than it is wide (the airflow pulls it
  //    down the visor), has a bright bead of light at the top and a dark rim at the bottom.
  for (var k: i32 = 0; k < 3; k = k + 1) {
    let f = f32(k);
    let scale = 13.0 + f * 19.0;
    var q = vec2f(uv.x * aspect, uv.y) * scale;
    q.y = q.y + u.time * (0.22 + f * 0.34) * (0.55 + 0.5 * fract(f * 7.3));
    let cell = floor(q);
    let h1 = hash(cell + vec2f(f * 37.0, f * 11.0));
    let h2 = hash(cell.yx + vec2f(f * 17.0, f * 29.0));
    // heavier rain does not just make each bead darker: more of the possible beads survive
    let keep = select(0.0, 1.0, h1 < 0.20 + 0.76 * u.amount);
    let centre = vec2f(fract(h1 * 7.31), fract(h2 * 5.17));
    let r = (0.050 + 0.15 * fract(h1 * 13.7)) * (0.55 + 0.90 * u.amount);
    var d = fract(q) - centre;
    d.x = d.x * (0.85 + 0.5 * u.speed);
    d.y = d.y * 0.60;
    let dist = length(d);
    let body = keep * (1.0 - smoothstep(r * 0.55, r, dist));
    let hi = keep * (1.0 - smoothstep(0.0, r * 0.52, length(fract(q) - centre - vec2f(-0.08, r * 0.42))));
    let rim = keep * smoothstep(r * 0.72, r, dist) * (1.0 - smoothstep(r, r * 1.18, dist));
    colour = colour + vec3f(0.58, 0.70, 0.84) * (body * 0.05 + hi * 0.135) + vec3f(0.14, 0.22, 0.32) * rim * 0.18;
    alpha = max(alpha, body * (0.10 + 0.14 * u.amount) + hi * (0.17 + 0.20 * u.amount) + rim * 0.07);
  }

  // 2. Rivulets: narrow channels that wander down the visor and carry a faster, brighter head.
  //    Only in proper rain; a light shower beads without running.
  {
    let cols = 11.0;
    let cx = uv.x * aspect * cols;
    let channel = floor(cx);
    let rnd = hash(vec2f(channel, 4.13));
    let wobble = 0.34 + 0.28 * sin(channel * 2.7 + u.time * 0.5 + rnd * 6.0);
    let across = abs(fract(cx) - wobble);
    let width = 0.035 + 0.075 * rnd;
    let mask = (1.0 - smoothstep(width, width * 2.2, across)) * step(0.45, rnd) * u.amount;
    let flow = fract(uv.y * (0.8 + rnd * 1.4) - u.time * (0.12 + 0.18 * u.speed) - rnd * 3.0);
    let head = 1.0 - smoothstep(0.0, 0.16, flow);
    let trail = (1.0 - flow) * (1.0 - flow) * 0.35;
    alpha = max(alpha, mask * (0.035 + 0.16 * head + 0.05 * trail));
    colour = colour + vec3f(0.55, 0.66, 0.80) * mask * (0.05 * head + 0.015);
  }

  // 3. Fresh impacts: each cell blinks through its own cycle, leaving a spreading ring.
  {
    let iq = vec2f(uv.x * aspect, uv.y) * 24.0;
    let cell = floor(iq);
    let h = hash(cell + vec2f(9.0, 2.0));
    let phase = fract(u.time * (0.45 + 0.5 * h) + h * 7.0);
    let c = vec2f(hash(cell + vec2f(1.7, 0.0)), hash(cell + vec2f(4.3, 0.0)));
    let d = length(fract(iq) - c);
    let r = (0.055 + 0.10 * h) * (0.6 + 0.6 * u.amount);
    let live = step(0.55, h) * u.amount;
    let hit = (1.0 - smoothstep(0.0, r, d)) * (1.0 - phase) * (1.0 - phase) * live;
    alpha = max(alpha, hit * 0.22);
    colour = colour + vec3f(0.70, 0.80, 0.92) * hit * 0.10;
    let ringD = abs(d - r * (1.1 + phase * 1.5));
    let ring = (1.0 - smoothstep(0.0, 0.012, ringD)) * (1.0 - phase) * live;
    alpha = max(alpha, ring * 0.10);
  }

  // 4. The permanent film: a wet visor is never optically clean.
  let film = 0.012 + 0.03 * u.amount;
  alpha = alpha + film;
  colour = colour + vec3f(0.10, 0.13, 0.17) * film;

  return vec4f(colour * u.amount, alpha * u.amount);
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
  private w = 1;
  private h = 1;
  private t = 0;
  private on = 0;
  private speed = 0;
  private drops: Drop[] = [];
  private made = 0;
  mode: "webgpu" | "2d" | "off" = "off";

  constructor(host: HTMLElement) {
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
    this.canvas.style.zIndex = "1";
    this.canvas.style.opacity = "0";
    host.appendChild(this.canvas);
    void this.initGpu();
  }

  private async initGpu() {
    const gpu: Gpu | null = await requestGpu();
    if (!gpu) { this.fallback2d(); return; }
    try {
      const device = gpu.device;
      const shader = device.createShaderModule({ code: WGSL });
      // never claim the GPU path for a pass that does not compile: the 2D layer is the floor
      const info = await shader.getCompilationInfo();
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
    } catch {
      this.fallback2d();
    }
  }

  // No WebGPU, or a pass that cannot be built: draw the same water with the 2D canvas. If a
  // WebGPU context already claimed this canvas, a fresh one takes its place (a canvas can only
  // ever hand out one kind of context).
  private fallback2d() {
    this.gpu = null;
    if (this.gpuTouched) {
      const old = this.canvas;
      this.canvas = document.createElement("canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      this.canvas.style.cssText = old.style.cssText;
      old.replaceWith(this.canvas);
      this.resize(this.w, this.h);
    }
    this.setup2d();
    this.mode = this.ctx2d ? "2d" : "off";
  }

  private setup2d() {
    try { this.ctx2d ??= this.canvas.getContext("2d"); } catch { this.ctx2d = null; }
  }

  resize(w: number, h: number) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, Math.round(w));
    this.h = Math.max(1, Math.round(h));
    this.canvas.width = Math.max(1, Math.round(this.w * dpr));
    this.canvas.height = Math.max(1, Math.round(this.h * dpr));
    if (this.gpu) {
      // a WebGPU canvas is resized through its backing store, which the configure() call follows
      this.gpu.context.configure({ device: this.gpu.device, format: this.gpu.format, alphaMode: "premultiplied" });
      this.mode = "webgpu";
    }
  }

  // strength: 0 dry .. 1 a proper downpour. Only the cockpit calls this with strength > 0.
  draw(visible: boolean, dt: number, rain: number, speed: number) {
    const wanted = visible ? Math.min(1, Math.max(0, rain)) : 0;
    this.on += (wanted - this.on) * Math.min(1, dt * 2.4);
    // how fast the air is pulling the water up the visor: 0 at rest, 1 at top speed
    this.speed += (Math.min(1, Math.max(0, speed / 90)) - this.speed) * Math.min(1, dt * 3);
    this.t += dt * (0.65 + Math.min(1.4, speed / 55));
    if (this.on < 0.01 || this.gpu === undefined) {
      if (this.canvas.style.opacity !== "0") this.canvas.style.opacity = "0";
      return;
    }
    this.canvas.style.opacity = String(Math.min(1, this.on));
    if (this.gpu) this.drawGpu();
    else this.draw2d(dt);
  }

  private drawGpu() {
    const g = this.gpu!;
    const data = new Float32Array([this.canvas.width, this.canvas.height, this.t, this.on, this.speed, 0, 0, 0]);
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
    ctx.clearRect(0, 0, W, H);
    // A drizzle beads a little; a downpour beads a lot. Quadratic so the top of the rain range
    // is where the visor really fills up.
    const want = Math.round(6 + 40 * this.on + 130 * this.on * this.on);
    while (this.drops.length < want) {
      this.made++;
      this.drops.push({
        x: Math.random(), y: Math.random(),
        r: (1.0 + Math.random() * 4.2 + (this.made % 7 === 0 ? 3 : 0)) * (0.72 + 0.5 * this.on),
        v: 0.003 + Math.random() * (0.008 + 0.02 * this.on),
        ph: Math.random() * 6.28,
        tail: 2 + Math.random() * 7,
      });
    }
    if (this.drops.length > want) this.drops.length = want;
    const s = Math.min(W, H) / 720;
    for (const d of this.drops) {
      d.y += d.v * (0.5 + this.on) * (1 + this.speed * 1.6) * dt * 60 * 0.016;
      if (d.y > 1.02) { d.y = -0.02; d.x = Math.random(); }
      const wobble = Math.sin(this.t * 0.8 + d.ph) * 0.6 * s;
      const x = d.x * W + wobble, y = d.y * H, r = d.r * s;
      // the trail the bead drags behind it: wider than a hairline, thinner than the bead
      if (d.tail > 2.5) {
        const tail = d.tail * s * (0.6 + this.speed * 0.9);
        const tg = ctx.createLinearGradient(x, y - tail, x, y);
        tg.addColorStop(0, "rgba(190,214,238,0)");
        tg.addColorStop(1, "rgba(190,214,238,0.13)");
        ctx.strokeStyle = tg;
        ctx.lineWidth = Math.max(0.6, r * 0.5);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x, y - tail);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
      grad.addColorStop(0, "rgba(232,243,255,0.34)");
      grad.addColorStop(0.5, "rgba(126,158,188,0.10)");
      grad.addColorStop(1, "rgba(34,52,72,0.20)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      // the bead of light at the top of each drop
      ctx.fillStyle = "rgba(240,250,255,0.28)";
      ctx.beginPath();
      ctx.arc(x - r * 0.28, y - r * 0.38, Math.max(0.6, r * 0.3), 0, Math.PI * 2);
      ctx.fill();
      // a dark meniscus along the bottom, which is what makes it read as a bead of water
      ctx.strokeStyle = "rgba(18,32,48,0.18)";
      ctx.lineWidth = Math.max(0.5, r * 0.22);
      ctx.beginPath();
      ctx.arc(x, y, r * 0.86, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
    }
  }

  dispose() {
    this.canvas.remove();
    this.drops.length = 0;
    this.gpu = null;
  }
}
