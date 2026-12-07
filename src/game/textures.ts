import * as THREE from "three";
import { canvasTexture, makeCanvas, type Scratch } from "./offscreen";

// Painted on an OffscreenCanvas: none of these textures is ever displayed as a DOM element, so
// keeping them out of the document saves layout work and a layer per texture (see offscreen.ts).
function canvas(w: number, h: number) {
  return makeCanvas(w, h);
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function tex(c: Scratch, repeat = true, srgb = true) {
  const t = canvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 16; // three clamps to what the GPU supports
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// A soft black-to-transparent strip laid along the foot of every barrier: a cheap contact AO
// that grounds walls and buildings even when the sun is high and the real shadow is tiny.
export function ambientFadeTexture() {
  const [c, g] = canvas(64, 8);
  const grd = g.createLinearGradient(0, 0, 64, 0);
  grd.addColorStop(0, "rgba(0,0,0,0.66)");
  grd.addColorStop(0.28, "rgba(0,0,0,0.34)");
  grd.addColorStop(0.62, "rgba(0,0,0,0.10)");
  grd.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 8);
  return tex(c, false);
}

export function asphaltTexture() {
  const S = 1024;
  const [c, g] = canvas(S, S);
  const r = rng(7);
  // darker than the run-off and the kerbs around it: the road has to read as a solid dark
  // ribbon at a distance instead of a thin grey line between two pale surfaces
  g.fillStyle = "#45464a";
  g.fillRect(0, 0, S, S);
  // large tonal patches first: older, darker tarmac and paler, polished areas
  for (let k = 0; k < 90; k++) {
    g.fillStyle = r() < 0.5 ? `rgba(18,18,22,${0.02 + r() * 0.04})` : `rgba(120,122,128,${0.012 + r() * 0.026})`;
    g.beginPath();
    g.ellipse(r() * S, r() * S, 40 + r() * 160, 20 + r() * 80, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  // repair patches: a few rectangles of newer, smoother tarmac
  for (let k = 0; k < 5; k++) {
    g.fillStyle = `rgba(18,19,23,${0.07 + r() * 0.09})`;
    g.fillRect(r() * S * 0.8, r() * S * 0.8, 90 + r() * 190, 50 + r() * 130);
  }
  const img = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const q = r();
    const n = (r() - 0.5) * 12 + (q < 0.025 ? 21 : q < 0.07 ? -13 : 0);
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n + 2;
  }
  g.putImageData(img, 0, 0);
  // aggregate: thousands of little stones catching and losing the light
  for (let k = 0; k < 34000; k++) {
    const x = r() * S, y = r() * S, s = 0.5 + r() * 1.1;
    g.fillStyle = r() < 0.48 ? `rgba(150,152,158,${0.07 + r() * 0.13})` : `rgba(10,10,13,${0.06 + r() * 0.12})`;
    g.fillRect(x, y, s, s);
  }
  // hairline cracks and tar seams: the snaking repair lines a real circuit has everywhere
  for (let k = 0; k < 16; k++) {
    g.strokeStyle = `rgba(16,16,20,${0.14 + r() * 0.16})`;
    g.lineWidth = 1.1 + r() * 1.6;
    let x = r() * S, y = r() * S;
    g.beginPath(); g.moveTo(x, y);
    for (let q = 0; q < 9; q++) { x += (r() - 0.5) * 70; y += (r() - 0.5) * 70; g.lineTo(x, y); }
    g.stroke();
  }
  // fine surface grain on top of everything, so no area reads as flat paint
  const img2 = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img2.data.length; i += 4) {
    const n = (r() - 0.5) * 6;
    img2.data[i] += n; img2.data[i + 1] += n; img2.data[i + 2] += n;
  }
  g.putImageData(img2, 0, 0);
  return tex(c);
}

// Roughness for the tarmac: broad polished areas, newer coarse patches and the odd smooth, dark
// repair. It is what stops the whole road shining with one even sheen under the sun.
export function asphaltRoughTexture() {
  const S = 512;
  const [c, g] = canvas(S, S);
  const r = rng(97);
  g.fillStyle = "#d8d8d8";
  g.fillRect(0, 0, S, S);
  for (let k = 0; k < 44; k++) {
    const smooth = r() < 0.5;
    g.fillStyle = smooth ? `rgba(90,90,90,${0.05 + r() * 0.1})` : `rgba(255,255,255,${0.04 + r() * 0.08})`;
    g.beginPath();
    g.ellipse(r() * S, r() * S, 30 + r() * 130, 18 + r() * 70, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  const img = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 22;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return tex(c, true, false);
}

// Surface relief for the road: small stones and pot-hole dimples as a normal map. Cheaper than
// bump mapping in the shader and it makes the tarmac catch the light as a real surface.
export function asphaltNormalTexture() {
  const S = 512;
  const [c, g] = canvas(S, S);
  const r = rng(23);
  // fine grain, blurred twice into little lumps
  let h = new Float32Array(S * S);
  for (let i = 0; i < h.length; i++) h[i] = r();
  for (let pass = 0; pass < 2; pass++) {
    const o = new Float32Array(h.length);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += h[((y + dy + S) % S) * S + ((x + dx + S) % S)];
        o[y * S + x] = sum / 9;
      }
    }
    h = o;
  }
  // broad undulation: coarse grid, bilinear
  const G = 24, grid = new Float32Array(G * G);
  for (let i = 0; i < grid.length; i++) grid[i] = r();
  const sample = (x: number, y: number) => {
    const fx = (x / S) * G, fy = (y / S) * G;
    const x0 = Math.floor(fx) % G, y0 = Math.floor(fy) % G, x1 = (x0 + 1) % G, y1 = (y0 + 1) % G;
    const tx = fx - Math.floor(fx), ty = fy - Math.floor(fy);
    const a = grid[y0 * G + x0] * (1 - tx) + grid[y0 * G + x1] * tx;
    const b = grid[y1 * G + x0] * (1 - tx) + grid[y1 * G + x1] * tx;
    return a * (1 - ty) + b * ty;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) h[y * S + x] = h[y * S + x] * 0.5 + sample(x, y) * 0.5;
  const out = g.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = h[y * S + ((x + 1) % S)] - h[y * S + ((x - 1 + S) % S)];
      const dy = h[((y + 1) % S) * S + x] - h[((y - 1 + S) % S) * S + x];
      let nx = -dx * 26, ny = -dy * 26, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const i = (y * S + x) * 4;
      out.data[i] = (nx * 0.5 + 0.5) * 255;
      out.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      out.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      out.data[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  return tex(c, true, false);
}

// A cumulus for the sky billboards: a dense, flat-based mass of puffs with a sunlit top and a
// grey-blue underside, then a ragged, noise-eaten edge so it reads as cloud rather than smoke.
export function cloudTexture(seed: number) {
  const W = 1024, H = 512;
  const [c, g] = canvas(W, H);
  const r = rng(seed);
  const base = H * 0.68;
  // the body: wide puffs along the base, smaller and rounder ones climbing the top
  for (let k = 0; k < 96; k++) {
    const u = r();
    const centre = 0.5 + (u - 0.5) * 0.5;
    const lift = Math.pow(r(), 1.5);
    const x = W * centre + (r() - 0.5) * W * 0.12;
    const y = base - lift * H * 0.36;
    const rad = (0.03 + r() * 0.055) * H * (1.15 - 0.4 * lift) * (1.25 - Math.abs(centre - 0.5));
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, "rgba(255,255,255,0.42)");
    gr.addColorStop(0.55, "rgba(252,253,255,0.22)");
    gr.addColorStop(1, "rgba(246,248,253,0)");
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  // light from above, shadowed base: the same flat, heavy underside a real cumulus has
  const sh = g.createLinearGradient(0, base - H * 0.48, 0, base + H * 0.06);
  sh.addColorStop(0, "rgba(255,255,255,0.32)");
  sh.addColorStop(0.5, "rgba(0,0,0,0)");
  sh.addColorStop(1, "rgba(118,132,158,0.46)");
  g.globalCompositeOperation = "source-atop";
  g.fillStyle = sh;
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = "source-over";
  // break the silhouette: a coarse noise field multiplied into the alpha leaves the middle solid
  // and chews the edges into wisps, which is what makes a flat alpha blob look like vapour
  const img = g.getImageData(0, 0, W, H);
  const G = 26, grid = new Float32Array(G * G);
  for (let i = 0; i < grid.length; i++) grid[i] = r();
  const sample = (x: number, y: number) => {
    const fx = (x / W) * G, fy = (y / H) * G;
    const x0 = Math.floor(fx) % G, y0 = Math.floor(fy) % G, x1 = (x0 + 1) % G, y1 = (y0 + 1) % G;
    const tx = fx - Math.floor(fx), ty = fy - Math.floor(fy);
    const a = grid[y0 * G + x0] * (1 - tx) + grid[y0 * G + x1] * tx;
    const b = grid[y1 * G + x0] * (1 - tx) + grid[y1 * G + x1] * tx;
    return (a * (1 - ty) + b * ty) * 0.7 + 0.3 * (0.5 + 0.5 * Math.sin(x * 0.11 + y * 0.07));
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4 + 3;
      const a = img.data[i];
      if (!a) continue;
      img.data[i] = Math.min(255, a * (0.52 + 0.9 * sample(x, y)));
    }
  }
  g.putImageData(img, 0, 0);
  return tex(c, false);
}

export function grassTexture(base: string, stripe: string) {
  // 1536: small enough to build quickly on a tablet, four times the pixels of the old 1024 sheet,
  // so a blade is about a centimetre wide on the ground instead of a smeared green streak.
  const S = 1536;
  const [c, g] = canvas(S, S);
  const r = rng(11);
  // A cut lawn is never one flat green. Two soft gradients underneath the blade detail carry the
  // broad shift from lush shadow to sunlit, slightly dry grass, which is what stops the outfield
  // reading as painted green felt at a distance.
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  const lush = g.createLinearGradient(0, 0, S * 0.75, S);
  lush.addColorStop(0, "rgba(10,36,8,0.30)");
  lush.addColorStop(0.5, "rgba(0,0,0,0)");
  lush.addColorStop(1, "rgba(150,160,70,0.26)");
  g.fillStyle = lush; g.fillRect(0, 0, S, S);
  // broad mottling: clumps of darker, thicker grass, paler dry patches and bare soil showing
  // through where the mowers never reach
  for (let k = 0; k < 340; k++) {
    const t = r();
    g.fillStyle = t < 0.42 ? `rgba(8,28,6,${0.06 + r() * 0.11})`
      : t < 0.78 ? `rgba(150,168,74,${0.05 + r() * 0.09})`
        : t < 0.94 ? `rgba(122,98,52,${0.04 + r() * 0.06})`
          : `rgba(70,54,32,${0.05 + r() * 0.07})`;
    g.beginPath(); g.ellipse(r() * S, r() * S, 24 + r() * 190, 16 + r() * 110, r() * 3, 0, Math.PI * 2); g.fill();
  }
  // mown stripes: soft-edged bands, only a little lighter, at two widths so they never tile visibly
  g.globalAlpha = 0.18;
  g.fillStyle = stripe;
  g.fillRect(0, 0, S / 2, S);
  for (let k = 0; k < 19; k++) {
    const x = (k / 19) * S;
    const grd = g.createLinearGradient(x, 0, x + S / 19, 0);
    grd.addColorStop(0, "rgba(0,0,0,0.34)"); grd.addColorStop(0.5, "rgba(0,0,0,0)"); grd.addColorStop(1, "rgba(255,255,255,0.24)");
    g.fillStyle = grd; g.fillRect(x, 0, S / 19, S);
  }
  g.globalAlpha = 1;
  // individual blades: dense short strokes in three depth layers, dark roots to a bright tip.
  // 46k blades on a 1536 sheet is roughly one blade every 19 pixels, which is what gives the
  // turf its fine nap even where the camera is only a metre above it.
  for (let k = 0; k < 46000; k++) {
    const x = r() * S, y = r() * S, len = 4 + r() * 13, lean = (r() - 0.5) * 7;
    const lum = r();
    g.strokeStyle = lum < 0.44
      ? `rgba(12,34,7,${0.2 + r() * 0.26})`
      : lum < 0.9
        ? `rgba(${84 + r() * 86 | 0},${140 + r() * 82 | 0},${40 + r() * 58 | 0},${0.14 + r() * 0.24})`
        : `rgba(${168 + r() * 62 | 0},${198 + r() * 48 | 0},${94 + r() * 42 | 0},${0.1 + r() * 0.18})`;
    g.lineWidth = 0.5 + r() * 1.05;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + lean * 0.5, y - len * 0.6, x + lean, y - len); g.stroke();
  }
  // a second pass of pale, sunlit tips: only the tallest blades catch the light, and it is this
  // sparse highlight that reads as depth instead of a flat painted green
  for (let k = 0; k < 9000; k++) {
    const x = r() * S, y = r() * S, len = 6 + r() * 12, lean = (r() - 0.5) * 8;
    g.strokeStyle = `rgba(${186 + r() * 46 | 0},${214 + r() * 34 | 0},${118 + r() * 46 | 0},${0.06 + r() * 0.12})`;
    g.lineWidth = 0.5 + r() * 0.8;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + lean * 0.4, y - len * 0.7, x + lean, y - len); g.stroke();
  }
  // clover tufts, tiny flowers and a little leaf litter, so the surface is not only blades
  for (let k = 0; k < 520; k++) {
    const x = r() * S, y = r() * S, s = 1.4 + r() * 2.6;
    g.fillStyle = r() < 0.7 ? `rgba(26,64,20,${0.24 + r() * 0.32})` : r() < 0.92 ? `rgba(232,232,210,${0.3 + r() * 0.4})` : `rgba(206,186,84,${0.25 + r() * 0.3})`;
    for (let q = 0; q < 3; q++) {
      g.beginPath(); g.arc(x + Math.cos(q * 2.1) * s, y + Math.sin(q * 2.1) * s, 0.8 + r() * 1.1, 0, Math.PI * 2); g.fill();
    }
  }
  const img = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 26;
    img.data[i] += n * 0.5; img.data[i + 1] += n; img.data[i + 2] += n * 0.3;
  }
  g.putImageData(img, 0, 0);
  return tex(c);
}

// The painted run-off beside the kerbs: asphalt aggregate under a coat of paint, worn thin by
// tyres and rain, with fine stone showing through and tyre marks scuffed across it. Tinted by the
// mesh's own vertex colours (green, blue or gravel grey), so one texture serves every circuit.
export function runoffTexture() {
  const S = 512;
  const [c, g] = canvas(S, S);
  const r = rng(53);
  g.fillStyle = "#b9bcc0";
  g.fillRect(0, 0, S, S);
  // broad wear: pale, polished strips and darker, damp seams
  for (let k = 0; k < 40; k++) {
    g.fillStyle = r() < 0.5 ? `rgba(70,72,76,${0.03 + r() * 0.07})` : `rgba(255,255,255,${0.04 + r() * 0.08})`;
    g.beginPath(); g.ellipse(r() * S, r() * S, 20 + r() * 120, 14 + r() * 70, r() * 3, 0, Math.PI * 2); g.fill();
  }
  // aggregate stones catching the light
  for (let k = 0; k < 14000; k++) {
    const x = r() * S, y = r() * S, s = 0.6 + r() * 1.4;
    g.fillStyle = r() < 0.5 ? `rgba(255,255,255,${0.03 + r() * 0.09})` : `rgba(48,48,52,${0.03 + r() * 0.08})`;
    g.fillRect(x, y, s, s);
  }
  // tyre scuffs running along the strip
  for (let k = 0; k < 9; k++) {
    const x = r() * S;
    g.strokeStyle = `rgba(30,32,34,${0.06 + r() * 0.08})`;
    g.lineWidth = 3 + r() * 12;
    g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + (r() - 0.5) * 40, S * 0.35, x + (r() - 0.5) * 40, S * 0.7, x + (r() - 0.5) * 30, S); g.stroke();
  }
  // a hairline seam and edge grime, so the paint never looks like a flat filled polygon
  const img = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 14;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return tex(c);
}

// A soft, streaky sheet for the wet road: additive, so black adds nothing and only the
// bright smears of the lamps and the sky show up, the way light spreads on rainwater.
export function wetSheenTexture() {
  const S = 256;
  const [c, g] = canvas(S, S);
  const r = rng(29);
  g.fillStyle = "#000000";
  g.fillRect(0, 0, S, S);
  for (let k = 0; k < 90; k++) {
    const x = r() * S, y = r() * S, w = 6 + r() * 40, h = 14 + r() * 90;
    const grd = g.createRadialGradient(x, y, 0, x, y, Math.max(w, h));
    const a = 0.08 + r() * 0.2;
    grd.addColorStop(0, `rgba(255,252,240,${a})`);
    grd.addColorStop(0.45, `rgba(255,246,228,${a * 0.4})`);
    grd.addColorStop(1, "rgba(255,245,225,0)");
    g.fillStyle = grd;
    g.save(); g.translate(x, y); g.scale(w / Math.max(w, h), h / Math.max(w, h)); g.beginPath();
    g.arc(0, 0, Math.max(w, h), 0, Math.PI * 2); g.fill(); g.restore();
  }
  // long, thin reflections stretched along the road
  for (let k = 0; k < 40; k++) {
    const x = r() * S, y = r() * S, len = 30 + r() * 120;
    g.strokeStyle = `rgba(255,248,232,${0.03 + r() * 0.07})`;
    g.lineWidth = 1 + r() * 4;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 6, y + len); g.stroke();
  }
  return tex(c);
}

// The pool of light a floodlight throws on rainwater: a long smear that is brightest where the
// lamp stands and breaks up into streaks further down the road. Additive, so black adds nothing.
export function wetStreakTexture() {
  const S = 128, H = 256;
  const [c, g] = canvas(S, H);
  const r = rng(41);
  g.clearRect(0, 0, S, H);
  // the smear itself, tapering along the road
  for (let k = 0; k < 34; k++) {
    const u = k / 34;
    const y = H * Math.pow(u, 1.5);
    const a = 0.5 * Math.pow(1 - u, 1.7);
    const w = S * (0.1 + 0.36 * (1 - u));
    g.fillStyle = `rgba(255,244,218,${a})`;
    g.beginPath();
    g.ellipse(S / 2 + (r() - 0.5) * 7, y, w / 2, 6 + r() * 12, 0, 0, Math.PI * 2);
    g.fill();
  }
  // thin reflections running down the wet surface
  for (let k = 0; k < 16; k++) {
    const x = S / 2 + (r() - 0.5) * S * 0.5, y = H * 0.15 + r() * H * 0.7;
    g.strokeStyle = `rgba(255,246,226,${0.05 + r() * 0.12})`;
    g.lineWidth = 1 + r() * 2.5;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 5, y + 20 + r() * 70); g.stroke();
  }
  return tex(c);
}

// Roughness for the road surface: dark patches are smooth standing water (they mirror the lamps and
// the sky), light areas are damp tarmac. It is what makes a wet road read as wet rather than as
// grey plastic: the shine comes and goes in pools instead of covering the whole surface evenly.
export function puddleTexture() {
  const S = 512;
  const [c, g] = canvas(S, S);
  const r = rng(53);
  g.fillStyle = "#dddddd";
  g.fillRect(0, 0, S, S);
  // damp tarmac grain
  const img = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 26;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  // puddles: irregular dark blobs, soft at the edge, a few of them joined into longer pools
  for (let k = 0; k < 46; k++) {
    const x = r() * S, y = r() * S;
    const rx = 18 + r() * 70, ry = 14 + r() * 54;
    const rot = r() * Math.PI;
    const blobs = 1 + ((r() * 4) | 0);
    for (let b = 0; b < blobs; b++) {
      const bx = x + (r() - 0.5) * rx * 1.4, by = y + (r() - 0.5) * ry * 1.4;
      const grd = g.createRadialGradient(bx, by, 0, bx, by, Math.max(rx, ry) * (0.5 + r() * 0.5));
      grd.addColorStop(0, `rgba(24,24,24,${0.55 + r() * 0.35})`);
      grd.addColorStop(0.7, `rgba(30,30,30,${0.25 + r() * 0.2})`);
      grd.addColorStop(1, "rgba(40,40,40,0)");
      g.fillStyle = grd;
      g.save();
      g.translate(bx, by); g.rotate(rot); g.scale(1, ry / rx);
      g.beginPath(); g.arc(0, 0, rx, 0, Math.PI * 2); g.fill();
      g.restore();
    }
  }
  const t = tex(c, true, false);
  return t;
}

// Rain hitting a wet road: a thin ring that spreads and fades. Used for the splashes around the car.
export function rippleTexture() {
  const S = 128;
  const [c, g] = canvas(S, S);
  g.clearRect(0, 0, S, S);
  const grd = g.createRadialGradient(S / 2, S / 2, S * 0.28, S / 2, S / 2, S * 0.5);
  grd.addColorStop(0, "rgba(255,255,255,0)");
  grd.addColorStop(0.55, "rgba(255,255,255,0.55)");
  grd.addColorStop(0.8, "rgba(255,255,255,0.18)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function concreteTexture(tone = "#3a3d44") {
  const [c, g] = canvas(256, 256);
  const r = rng(3);
  g.fillStyle = tone;
  g.fillRect(0, 0, 256, 256);
  const img = g.getImageData(0, 0, 256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 18;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = "rgba(0,0,0,0.25)";
  g.lineWidth = 2;
  g.strokeRect(0, 0, 256, 256);
  return tex(c);
}

const SPONSORS = [
  ["AIR/GRID", "#e10600", "#ffffff"],
  ["APEX OIL", "#101318", "#ffcc00"],
  ["HANDLE", "#ffffff", "#15181f"],
  ["NOVA TYRES", "#ffd400", "#111111"],
  ["BAZE", "#2a5bff", "#ffffff"],
  ["KERB&CO", "#0e6b3a", "#ffffff"],
  ["PITLANE", "#15181f", "#ff4d4d"],
  ["SECTOR 3", "#7b2ff7", "#ffffff"],
];

export function sponsorTexture() {
  const [c, g] = canvas(2048, 128);
  let x = 0, k = 0;
  while (x < 2048) {
    const [name, bg, fg] = SPONSORS[k % SPONSORS.length];
    const w = 256;
    g.fillStyle = bg;
    g.fillRect(x, 0, w, 128);
    g.fillStyle = fg;
    g.font = "900 58px 'Arial Black', Arial, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(name, x + w / 2, 68, w - 24);
    x += w; k++;
  }
  return tex(c);
}

export function fenceTexture() {
  const [c, g] = canvas(128, 128);
  g.clearRect(0, 0, 128, 128);
  g.strokeStyle = "rgba(200,205,215,0.85)";
  g.lineWidth = 3;
  for (let i = -128; i < 256; i += 16) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 128, 128); g.stroke();
    g.beginPath(); g.moveTo(i + 128, 0); g.lineTo(i, 128); g.stroke();
  }
  const t = tex(c);
  return t;
}

export function seatTexture() {
  const [c, g] = canvas(256, 64);
  const random = rng(21);
  g.fillStyle = "#222e3a";
  g.fillRect(0, 0, 256, 64);
  // a real crowd at distance reads as a muted, evenly filled band of blues and greys with the odd
  // warm speck, not as confetti: keep the shirt colours close together and the highlights low
  const colors = ["#2b5a86", "#33648f", "#3a6b92", "#2f5f88"];
  const shirts = ["#7d5a4c", "#a08a68", "#4a5a6a", "#596b78", "#928878", "#8a6046", "#5e4c48", "#3d4e5e"];
  for (let k = 0; k < 8; k++) {
    const x = k * 32 + 2;
    g.fillStyle = "#1b2a36";
    g.fillRect(x + 2, 8, 29, 52);
    g.fillStyle = colors[Math.floor(random() * colors.length)];
    g.fillRect(x + 2, 5, 23, 48);
    g.fillRect(x, 8, 27, 42);
    g.fillStyle = "#ffffff1a";
    g.fillRect(x + 3, 9, 21, 2);
    g.fillStyle = "#00000033";
    g.fillRect(x + 2, 34, 24, 4);
    if (k !== 3) {
      g.globalAlpha = 0.72;
      g.fillStyle = shirts[k];
      g.beginPath(); g.ellipse(x + 13, 37, 8, 14, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = k % 3 ? "#a98b74" : "#84695a";
      g.beginPath(); g.ellipse(x + 13, 19, 4.4, 6, 0, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 1;
    }
  }
  return tex(c);
}

// One texture per lighting state for a garage bay, lounge glazing and roof panels.
// One repeating surface covers the driving lane, painted divider and garage apron.
export function pitApronTexture() {
  const [c, g] = canvas(512, 512);
  const rand = rng(371);
  g.fillStyle = "#555257";
  g.fillRect(0, 0, 512, 512);
  g.fillStyle = "#aca297";
  g.fillRect(310, 0, 202, 512);
  g.fillStyle = "#e7c052";
  g.fillRect(283, 0, 41, 512);
  g.fillStyle = "#286451";
  g.fillRect(287, 0, 33, 512);
  for (const y of [70, 198, 326, 454]) {
    g.fillStyle = "#d9b960";
    g.beginPath();
    g.moveTo(292, y + 9); g.lineTo(303, y); g.lineTo(315, y + 9);
    g.lineTo(315, y + 13); g.lineTo(303, y + 5); g.lineTo(292, y + 13);
    g.fill();
  }
  for (const x of [151, 220]) {
    const rubber = g.createLinearGradient(x - 17, 0, x + 17, 0);
    rubber.addColorStop(0, "transparent"); rubber.addColorStop(0.5, "#17171b32"); rubber.addColorStop(1, "transparent");
    g.fillStyle = rubber; g.fillRect(x - 17, 0, 34, 512);
  }
  g.fillStyle = "#534e494d";
  g.fillRect(324, 255, 188, 2);
  for (let y = 0; y < 512; y += 8) {
    g.fillStyle = "#403d39"; g.fillRect(492, y, 10, 4);
  }
  const pixels = g.getImageData(0, 0, 512, 512);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const grain = (rand() - 0.5) * 23;
    for (let k = 0; k < 3; k++) pixels.data[i + k] += grain;
  }
  g.putImageData(pixels, 0, 0);
  return tex(c);
}

export function garageSignTexture(teams: {id: string; primary: string}[]) {
  const [c, g] = canvas(512, 64 * teams.length);
  teams.forEach((team, i) => {
    const y = i * 64;
    g.fillStyle = "#252a30"; g.fillRect(0, y, 512, 64);
    g.fillStyle = team.primary; g.fillRect(0, y, 18, 64);
    g.fillStyle = "#f2f2e9"; g.font = "bold 36px sans-serif";
    g.fillText(String(i + 1).padStart(2, "0") + "   " + team.id.toUpperCase(), 33, y + 46, 465);
  });
  return tex(c, false);
}

export function pitFacadeTexture(lit = false) {
  const [c, g] = canvas(512, 256);
  const random = rng(41);
  const rect = (fill: string, x: number, y: number, w: number, h: number) => {
    g.fillStyle = fill;
    g.fillRect(x, y, w, h);
  };
  rect(lit ? "#000" : "#aeaa9f", 0, 0, 512, 256);
  if (!lit) {
    for (let y = 0; y < 256; y += 24) {
      rect("#77776e55", 0, y, 512, 1);
      for (let x = y % 48; x < 512; x += 64) rect("#77776e45", x, y, 1, 24);
    }
    rect("#393e42", 0, 25, 512, 59);
    rect("#777e7f", 0, 88, 512, 7);
    rect("#5b605f", 0, 108, 512, 50);
    rect("#bebaad", 0, 156, 512, 10);
    rect("#848278", 0, 248, 512, 8);
  }
  for (let x = 14; x < 490; x += 40) {
    const warm = random() > 0.4;
    rect(lit ? (warm ? "#8c6a37" : "#22516a") : (warm ? "#495960" : "#556772"), x, 44, 36, 35);
    rect(lit ? (warm ? "#715b37" : "#0b2735") : "#2c3940", x, 112, 36, 38);
    if (!lit) rect("#a4b9bd42", x + 2, 48, 32, 3);
  }
  for (const x of [16, 259]) {
    if (!lit) {
      rect("#20242a", x, 174, 232, 78);
      rect("#565c62", x + 4, 181, 224, 66);
      for (let y = 185; y < 246; y += 5) {
        rect("#363e44", x + 4, y, 224, 1);
        rect("#8c919405", x + 4, y + 1, 224, 1);
      }
      rect("#2f3538", x + 15, 191, 202, 12);
    }
    rect(lit ? "#7f8173" : "#e3dfcf", x + 17, 177, 198, 2);
  }
  return tex(c);
}

export function checkerTexture() {
  const [c, g] = canvas(256, 32);
  for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) {
    g.fillStyle = (x + y) % 2 ? "#111" : "#f4f4f4";
    g.fillRect(x * 8, y * 8, 8, 8);
  }
  const t = tex(c, false);
  t.magFilter = THREE.NearestFilter;
  return t;
}

export function boardTexture(text: string) {
  const [c, g] = canvas(128, 128);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = "#111";
  g.lineWidth = 8;
  g.strokeRect(4, 4, 120, 120);
  g.fillStyle = "#111";
  g.font = "900 64px Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 64, 68);
  return tex(c, false);
}

// Building facade at a real scale: the texture covers 8 window bays (3 m each) by 16 storeys
// (3.6 m each), and the building shader maps it in metres, so a window is the same size on a
// six-storey block and on a tower. Day colour, night windows and the surface response (glass
// smooth and reflective, stone rough) share one layout so they line up exactly.
export const FACADE_M = { w: 24, h: 57.6 };
type FacadeKind = "day" | "night" | "surface";
export function facadeTexture(kind: FacadeKind) {
  const W = 512, H = 1024, bay = 64, floor = 64;
  const [c, g] = canvas(W, H);
  const r = rng(91);
  // stone / panel ground: warm grey, with a faint vertical weathering streak per bay
  g.fillStyle = kind === "day" ? "#cfcac0" : kind === "night" ? "#000000" : "rgb(0,230,0)";
  g.fillRect(0, 0, W, H);
  for (let fy = 0; fy < H / floor; fy++) {
    const y0 = fy * floor;
    for (let bx = 0; bx < W / bay; bx++) {
      const x0 = bx * bay;
      const wx = x0 + 9, wy = y0 + 15, ww = bay - 18, wh = floor - 22;
      const v = r(), blind = r(), lit = r(), tone = r();
      if (kind === "day") {
        // spandrel weathering, a darker sill shadow under each window and a light sill edge
        g.fillStyle = `rgba(70,64,58,${0.04 + v * 0.06})`;
        g.fillRect(x0, y0, bay, floor);
        g.fillStyle = "rgba(40,38,36,0.35)";
        g.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
        // glass: sky reflection bright at the top, darker toward the sill
        const grd = g.createLinearGradient(0, wy, 0, wy + wh);
        const k = 0.85 + tone * 0.25;
        grd.addColorStop(0, `rgb(${Math.round(150 * k)},${Math.round(172 * k)},${Math.round(194 * k)})`);
        grd.addColorStop(0.55, `rgb(${Math.round(92 * k)},${Math.round(110 * k)},${Math.round(130 * k)})`);
        grd.addColorStop(1, `rgb(${Math.round(60 * k)},${Math.round(72 * k)},${Math.round(88 * k)})`);
        g.fillStyle = grd;
        g.fillRect(wx, wy, ww, wh);
        // blinds drawn part way down in some rooms
        if (blind < 0.3) {
          g.fillStyle = `rgba(222,214,196,${0.75 + v * 0.2})`;
          g.fillRect(wx, wy, ww, wh * (0.25 + blind * 2));
          g.fillStyle = "rgba(0,0,0,0.08)";
          for (let s = wy + 3; s < wy + wh * (0.25 + blind * 2); s += 3) g.fillRect(wx, s, ww, 1);
        }
        // frame, mullion and transom
        g.fillStyle = "#3a3d42";
        g.fillRect(wx, wy, ww, 2); g.fillRect(wx, wy + wh - 2, ww, 2);
        g.fillRect(wx, wy, 2, wh); g.fillRect(wx + ww - 2, wy, 2, wh);
        g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
        g.fillRect(wx, wy + 12, ww, 2);
        g.fillStyle = "rgba(255,255,255,0.55)";
        g.fillRect(wx - 3, wy + wh + 3, ww + 6, 2);
      } else if (kind === "night") {
        if (lit < 0.42) {
          const warm = r() < 0.75;
          g.fillStyle = warm ? `rgb(255,${190 + Math.round(r() * 40)},${110 + Math.round(r() * 60)})` : `rgb(${190 + Math.round(r() * 30)},215,255)`;
          g.globalAlpha = 0.45 + v * 0.55;
          g.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
          if (blind < 0.3) { g.globalAlpha *= 0.45; g.fillRect(wx + 2, wy + 2, ww - 4, (wh - 4) * (0.25 + blind * 2)); }
          g.globalAlpha = 1;
          g.fillStyle = "#000";
          g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
        }
      } else {
        // green = roughness, blue = metalness: glass is smooth and reflective, frames are
        // painted metal, the stone between them is rough and dielectric
        g.fillStyle = "rgb(0,130,40)";
        g.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
        g.fillStyle = blind < 0.3 ? "rgb(0,90,150)" : `rgb(0,${Math.round(28 + tone * 30)},210)`;
        g.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      }
    }
    if (kind === "day") {
      // floor slab line: a soft horizontal shadow every storey
      g.fillStyle = "rgba(60,56,50,0.22)";
      g.fillRect(0, y0 + floor - 3, W, 3);
    }
  }
  return tex(c, true, kind !== "surface");
}

// Leaf clusters for the tree crowns: a grey-scale map (multiplied by the tree's own green) and
// the same image as a bump map, so a crown reads as many small leaves catching the light
// instead of a smooth painted ball.
export function foliageTexture() {
  const [c, g] = canvas(256, 256);
  const r = rng(23);
  g.fillStyle = "#8c8c8c";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    const x = r() * 256, y = r() * 256, s = 2 + r() * 5, a = r() * Math.PI;
    const l = Math.round(125 + r() * 130);
    g.fillStyle = `rgb(${l},${l},${l})`;
    g.save(); g.translate(x, y); g.rotate(a);
    g.beginPath(); g.ellipse(0, 0, s, s * 0.45, 0, 0, Math.PI * 2); g.fill();
    // wrap so the tile has no seam
    g.restore();
    for (const [dx, dy] of [[256, 0], [-256, 0], [0, 256], [0, -256]]) {
      if (x + dx < -8 || x + dx > 264 || y + dy < -8 || y + dy > 264) continue;
      g.save(); g.translate(x + dx, y + dy); g.rotate(a);
      g.beginPath(); g.ellipse(0, 0, s, s * 0.45, 0, 0, Math.PI * 2); g.fill();
      g.restore();
    }
  }
  // gaps between clusters, where the light does not reach
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(10,12,8,${0.25 + r() * 0.35})`;
    g.beginPath(); g.arc(r() * 256, r() * 256, 1 + r() * 2.5, 0, Math.PI * 2); g.fill();
  }
  return tex(c, true, true);
}
