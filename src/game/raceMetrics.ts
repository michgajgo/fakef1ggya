import type { WebGLRenderer } from "three";

export type RacePass = "physics" | "scene" | "scene+shadow" | "bloom" | "output" | "aa" | "grade" | "mirror" | "mirrorOverlay" | "visorSubmit";
type GpuPass = Exclude<RacePass, "physics" | "visorSubmit">;
type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

class Samples {
  private values = new Float64Array(480);
  private cursor = 0;
  private count = 0;
  push(n: number) {
    if (!Number.isFinite(n) || n < 0) return;
    this.values[this.cursor] = n;
    this.cursor = (this.cursor + 1) % this.values.length;
    this.count = Math.min(this.values.length, this.count + 1);
  }
  stats() {
    if (!this.count) return null;
    const sorted = this.values.slice(0, this.count).sort();
    const mean = sorted.reduce((sum, n) => sum + n, 0) / this.count;
    const index = (p: number) => Math.ceil(this.count * p) - 1;
    const tail = sorted.slice(-Math.ceil(this.count * 0.01));
    return { samples: this.count, mean, p95: sorted[index(0.95)], p99: sorted[index(0.99)],
      averageFps: mean > 0 ? 1000 / mean : null, low1Fps: tail[0] > 0 ? 1000 * tail.length / tail.reduce((a, b) => a + b, 0) : null };
  }
}

// Opt-in diagnostics only. Never wait for the GPU, nest queries or reuse a disjoint result.
export class RaceMetrics {
  private gl: WebGL2RenderingContext;
  private ext: TimerExt | null;
  private pending: { pass: GpuPass; query: WebGLQuery }[] = [];
  private active: { pass: GpuPass; query: WebGLQuery } | null = null;
  private cpu = new Map<RacePass, Samples>();
  private gpu = new Map<GpuPass, Samples>();
  private interval = new Samples();
  private frameCpu = new Samples();
  private lastRender = 0;
  private frames = 0;
  private calls = 0;
  private triangles = 0;
  private shadowFrames = 0;

  constructor(private renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension("EXT_disjoint_timer_query_webgl2");
    renderer.info.autoReset = false;
  }

  resetCadence() { this.lastRender = 0; }

  startFrame() {
    this.renderer.info.reset();
    const { gl, ext } = this;
    if (!ext || !this.pending.length) return;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { this.clearQueries(); return; }
    while (this.pending.length) {
      const { query, pass } = this.pending[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      this.add(this.gpu, pass, gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(query);
      this.pending.shift();
    }
  }

  finishFrame(now: number, workMs: number) {
    if (this.lastRender && now > this.lastRender) this.interval.push(now - this.lastRender);
    this.lastRender = now;
    this.frameCpu.push(workMs);
    this.frames++;
    this.calls = this.renderer.info.render.calls;
    this.triangles = this.renderer.info.render.triangles;
  }

  begin(pass: RacePass) {
    if (pass === "scene+shadow") this.shadowFrames++;
    if (this.ext && pass !== "physics" && pass !== "visorSubmit" && !this.active && this.pending.length < 24) {
      // Jitter the sampling interval so periodic mirror/shadow updates aren't sampled in lockstep.
      if ((this.frames + (this.frames >>> 4)) % 11 === 0) {
        const query = this.gl.createQuery();
        if (query) {
          this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
          this.active = { query, pass };
        }
      }
    }
    return performance.now();
  }

  end(pass: RacePass, start: number | undefined) {
    if (start === undefined) return;
    this.add(this.cpu, pass, performance.now() - start);
    if (this.ext && this.active?.pass === pass) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.pending.push(this.active);
      this.active = null;
    }
  }

  private add<T>(map: Map<T, Samples>, key: T, n: number) {
    let s = map.get(key);
    if (!s) { s = new Samples(); map.set(key, s); }
    s.push(n);
  }

  snapshot() {
    const byPass = (map: ReadonlyMap<RacePass, Samples>) => Object.fromEntries(Array.from(map, ([key, v]) => [key, v.stats()]));
    const { memory, programs } = this.renderer.info;
    return { frames: this.frames, frameIntervalMs: this.interval.stats(), frameCpuMs: this.frameCpu.stats(),
      cpuMs: byPass(this.cpu), gpuMs: this.ext ? byPass(this.gpu) : null, shadowFrames: this.shadowFrames,
      calls: this.calls, triangles: this.triangles, geometries: memory.geometries, textures: memory.textures, programs: programs?.length ?? null };
  }

  private clearQueries() {
    for (const { query } of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
  }

  dispose() {
    if (this.active && this.ext) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.active.query);
      this.active = null;
    }
    this.clearQueries();
    this.renderer.info.autoReset = true;
  }
}
