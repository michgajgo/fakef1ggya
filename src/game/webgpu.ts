/* Minimal WebGPU support.
 *
 * The race itself is drawn with WebGL2: every material in the game carries custom shader patches
 * (the wet road, the carbon weave, the specular anti-aliasing), and those are WebGL programs. So
 * WebGPU is used where it can be added without touching that path: the helmet-visor water layer
 * is drawn on a transparent canvas of its own. When the browser has no WebGPU, or the device cannot
 * be created, the same layer is drawn with the 2D canvas instead, and nothing else changes.
 */

export type GpuAdapterInfo = { vendor: string; architecture: string; description: string };

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Gpu = {
  device: any;
  format: any;
  info: GpuAdapterInfo;
};

let pending: Promise<Gpu | null> | null = null;

// WebGPU types are not in the default TypeScript DOM library on every toolchain: the small surface
// this game uses is typed loosely here rather than pulling in @webgpu/types.
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyGpu = any;

export function requestGpu(): Promise<Gpu | null> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const nav = navigator as AnyGpu;
      const gpu = nav.gpu;
      if (!gpu) return null;
      const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const raw = adapter.info ?? adapter.adapterInfo ?? {};
      return {
        device,
        format: gpu.getPreferredCanvasFormat(),
        info: {
          vendor: String(raw.vendor ?? raw.description ?? ""),
          architecture: String(raw.architecture ?? ""),
          description: String(raw.description ?? ""),
        },
      } as Gpu;
    } catch {
      return null;
    }
  })();
  return pending;
}
