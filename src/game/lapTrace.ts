// Local-only time trial trace. Timing records predate this format and are not changed.
export type LapPoint = [time: number, distance: number, offset: number, yaw: number];
export type LapTrace = { version: 1; length: number; points: LapPoint[] };
const MAX_POINTS = 3602;
const rounded = (n: number) => Math.round(n * 1000) / 1000;

export class LapRecorder {
  private points: LapPoint[] = [];
  private invalid = false;

  start(offset: number, yaw: number) {
    this.points = [[0, 0, rounded(offset), rounded(yaw)]];
    this.invalid = false;
  }

  invalidate() { this.invalid = true; }

  capture(time: number, distance: number, offset: number, yaw: number, finish = false) {
    const previous = this.points.at(-1);
    if (!previous || this.invalid || (!finish && time - previous[0] < 0.1)) return;
    const point: LapPoint = [rounded(time), rounded(distance), rounded(offset), rounded(yaw)];
    if (!point.every(Number.isFinite) || point[1] < previous[1] - 0.5 || this.points.length >= MAX_POINTS) {
      this.invalid = true;
    } else if (point[0] > previous[0]) {
      point[1] = Math.max(previous[1], point[1]);
      this.points.push(point);
    }
  }

  finish(length: number, time: number, offset: number, yaw: number): LapTrace | null {
    this.capture(time, length, offset, yaw, true);
    if (this.invalid || time < 20 || this.points.length < 3 || Math.abs((this.points.at(-1)?.[1] ?? 0) - length) > 0.01) return null;
    return { version: 1, length, points: this.points };
  }
}

export function readLapTrace(storage: Storage, key: string, length: number): LapTrace | null {
  try {
    const encoded = storage.getItem(key);
    if (!encoded || encoded.length > 220_000) return null;
    const trace = JSON.parse(encoded) as LapTrace;
    const points = trace?.points;
    if (trace?.version !== 1 || trace.length !== length || !Array.isArray(points) || points.length < 3 || points.length > MAX_POINTS) return null;
    let time = -1, distance = -1;
    for (const pt of points) {
      if (!Array.isArray(pt) || pt.length !== 4 || !pt.every(Number.isFinite)) return null;
      if (pt[0] <= time || pt[1] < distance || pt[0] > 365 || pt[1] < 0 || pt[1] > length + 0.01 || Math.abs(pt[2]) > 100 || Math.abs(pt[3]) > Math.PI * 2) return null;
      [time, distance] = pt;
    }
    return points[0][0] === 0 && points[0][1] === 0 && time >= 20 && Math.abs(distance - length) <= 0.01 ? trace : null;
  } catch { return null; }
}

function bracket(points: LapPoint[], value: number, axis: 0 | 1) {
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][axis] <= value) lo = mid; else hi = mid;
  }
  return lo;
}

export function traceTimeAt(trace: LapTrace, distance: number) {
  if (distance <= 0) return 0;
  const a = bracket(trace.points, distance, 1), p = trace.points[a], q = trace.points[a + 1];
  const k = q[1] === p[1] ? 1 : Math.max(0, Math.min(1, (distance - p[1]) / (q[1] - p[1])));
  return p[0] + (q[0] - p[0]) * k;
}

export function sampleTrace(trace: LapTrace, time: number, out: { s: number; d: number; yaw: number }) {
  const a = bracket(trace.points, time, 0), p = trace.points[a], q = trace.points[a + 1];
  const k = Math.max(0, Math.min(1, (time - p[0]) / (q[0] - p[0])));
  out.s = p[1] + (q[1] - p[1]) * k;
  out.d = p[2] + (q[2] - p[2]) * k;
  out.yaw = p[3] + Math.atan2(Math.sin(q[3] - p[3]), Math.cos(q[3] - p[3])) * k;
}
