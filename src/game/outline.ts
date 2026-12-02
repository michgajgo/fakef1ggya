import outlines from "./outlines.json";

type Outline = { d: string; start: { x: number; y: number }; dir: number };

// Downsampled outline as an SVG path in a 0..400 box, north up (made with the track files).
export function outlinePath(id: string): Outline {
  const all = outlines as Record<string, Outline>;
  return all[id] ?? all.singapore;
}
