import * as THREE from "three";

/*
 * Procedural textures used to be painted into <canvas> elements that joined the document. Even
 * when they are never displayed, a DOM canvas still costs the browser a layer and a style/layout
 * slot, and every repaint of one competes with the page for the main thread. OffscreenCanvas is the
 * same 2D API on a surface that belongs to no document: the textures are painted there, handed
 * straight to three's uploader, and never touch layout. Browsers without it (older Safari) fall
 * back to a detached <canvas>, which behaves identically for our use.
 */

export type Scratch = HTMLCanvasElement | OffscreenCanvas;

export function makeCanvas(w: number, h: number): [Scratch, CanvasRenderingContext2D] {
  if (typeof OffscreenCanvas !== "undefined") {
    const c = new OffscreenCanvas(w, h);
    // the noise textures read pixels back with getImageData; saying so up front lets the browser
    // keep them on the CPU side instead of copying the surface back from the GPU for every read
    return [c, c.getContext("2d", { willReadFrequently: true }) as unknown as CanvasRenderingContext2D];
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

export function canvasTexture(c: Scratch): THREE.CanvasTexture {
  return new THREE.CanvasTexture(c as HTMLCanvasElement);
}
