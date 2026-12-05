import { requestGpu, type Gpu } from "./webgpu";

/* Water on the helmet visor.
 *
 * The cockpit camera sits behind a visor, so rain does not only fall on the track: it beads and
 * runs down the visor in front of the driver. That layer is drawn on its own transparent canvas
 * over the game, which is both correct (it is in front of everything) and safe for the frame: the
 * WebGL scene and its programs are never touched.
 *
 * With WebGPU the beads are a WGSL full-screen pass computed on the GPU. Without it, or if the
 * device cannot be made, the same beads are drawn with the 2D canvas API, so every browser gets
 * the effect. The engine only shows the layer from the cockpit, and only while it rains.
 */

const WGSL = /* wgsl */ `
struct U { res: vec2f, time: f32, amount: f32 };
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
  // Four layers of beads, big slow ones to fine fast ones. The last layer only appears once the
  // rain is heavy, so a drizzle beads a little and a downpour covers the visor.
  for (var k: i32 = 0; k < 4; k = k + 1) {
    let f = f32(k);
    var wet = 1.0;
    if (k == 3) { wet = smoothstep(0.45, 0.95, u.amount); }
    let scale = 9.0 + f * 13.0;
    var q = vec2f(uv.x * aspect, uv.y) * scale;
    q.y = q.y + u.time * (0.30 + f * 0.30) * (0.6 + 0.5 * fract(f * 7.3));
    let cell = floor(q);
    let h1 = hash(cell + vec2f(f * 37.0, f * 11.0));
    let h2 = hash(cell.yx + vec2f(f * 17.0, f * 29.0));
    // more of the possible beads survive as the rain gets heavier: density, not just opacity
    let keep = select(0.0, 1.0, fract(h1 * 3.7) < 0.30 + 0.70 * u.amount);
    let centre = vec2f(fract(h1 * 7.31), fract(h2 * 5.17));
    // and the beads themselves grow a little in a downpour
    let r = (0.10 + 0.32 * fract(h1 * 13.7)) * (0.6 + 0.75 * u.amount);
    let d = length(fract(q) - centre);
    let body = smoothstep(r, r * 0.45, d) * keep * wet;
    // water bends the light: a dark rim at the bottom and a bright bead at the top
    let hi = smoothstep(r * 0.5, 0.0, length(fract(q) - centre - vec2f(0.0, r * 0.45))) * keep * wet;
    colour = colour + vec3f(0.55, 0.66, 0.78) * (body * 0.04 + hi * 0.09);
    alpha = max(alpha, body * (0.08 + 0.14 * u.amount) + hi * (0.12 + 0.16 * u.amount));
  }
  // the film of water that is always on a visor in the rain
  alpha = alpha + 0.01 + 0.03 * u.amount;
  return vec4f(colour * u.amount, alpha * u.amount);
}
`;

type Drop = { x: number; y: number; r: number; v: number; ph: number };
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
      const buffer = device.createBuffer({ size: 16, usage: (globalThis as any).GPUBufferUsage.UNIFORM | (globalThis as any).GPUBufferUsage.COPY_DST });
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

  // No WebGPU, or a pass that cannot be built: draw the same beads with the 2D canvas. If a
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
    const data = new Float32Array([this.canvas.width, this.canvas.height, this.t, this.on]);
    g.device.queue.writeBuffer(g.buffer, 0, data);
    const pass = g.device.createCommandEncoder().beginRenderPass({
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
    g.device.queue.submit([g.device.createCommandEncoder().finish()]);
  }

  private draw2d(dt: number) {
    const ctx = this.ctx2d;
    if (!ctx) return;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    // A drizzle beads a little; a downpour beads a lot. Quadratic so the top of the rain range
    // is where the visor really fills up.
    const want = Math.round(6 + 40 * this.on + 120 * this.on * this.on);
    while (this.drops.length < want) {
      this.made++;
      this.drops.push({
        x: Math.random(), y: Math.random(),
        r: (1.0 + Math.random() * 4.2 + (this.made % 7 === 0 ? 3 : 0)) * (0.72 + 0.5 * this.on),
        v: 0.003 + Math.random() * (0.008 + 0.02 * this.on),
        ph: Math.random() * 6.28,
      });
    }
    if (this.drops.length > want) this.drops.length = want;
    const s = Math.min(W, H) / 720;
    for (const d of this.drops) {
      d.y += d.v * (0.5 + this.on) * dt * 60 * 0.016;
      if (d.y > 1.02) { d.y = -0.02; d.x = Math.random(); }
      const wobble = Math.sin(this.t * 0.8 + d.ph) * 0.6 * s;
      const x = d.x * W + wobble, y = d.y * H, r = d.r * s;
      const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
      grad.addColorStop(0, "rgba(225,238,250,0.30)");
      grad.addColorStop(0.55, "rgba(120,150,178,0.10)");
      grad.addColorStop(1, "rgba(40,60,80,0.16)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      // the bead of light at the top of each drop
      ctx.fillStyle = "rgba(235,246,255,0.22)";
      ctx.beginPath();
      ctx.arc(x - r * 0.28, y - r * 0.34, Math.max(0.6, r * 0.32), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  dispose() {
    this.canvas.remove();
    this.drops.length = 0;
    this.gpu = null;
  }
}
