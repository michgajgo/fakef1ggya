import { useEffect, useMemo, useState } from "react";
import { fmtTime } from "../game/engine";
import { sampleTrace, traceTimeAt, type LapTrace } from "../game/lapTrace";
import type { Track } from "../game/track";

export function TrialReplay({ track, trace }: { track: Track; trace: LapTrace }) {
  const duration = trace.points.at(-1)![0];
  const [time, setTime] = useState(0);
  const [playFrom, setPlayFrom] = useState<number | null>(null);
  const { route, toMap } = useMemo(() => {
    const scale = Math.min(304 / Math.max(1, track.maxX - track.minX), 144 / Math.max(1, track.maxZ - track.minZ));
    const midX = (track.maxX + track.minX) / 2, midZ = (track.maxZ + track.minZ) / 2;
    const toMap = (s: number, offset: number) => {
      const p = track.pos(s, offset);
      return { x: 160 + (p.x - midX) * scale, y: 80 + (p.z - midZ) * scale };
    };
    const route = Array.from({ length: 321 }, (_, i) => {
      const p = toMap(i * track.length / 320, 0);
      return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    }).join(" ");
    return { route, toMap };
  }, [track]);

  useEffect(() => {
    if (playFrom === null) return;
    let frame = 0, start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const t = Math.min(duration, playFrom + (now - start) / 1000);
      setTime(t);
      if (t < duration) frame = requestAnimationFrame(tick); else setPlayFrom(null);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [duration, playFrom]);

  const pose = { s: 0, d: 0, yaw: 0 };
  sampleTrace(trace, time, pose);
  const cursor = toMap(pose.s, pose.d);
  const splits = [0, 1, 2, 3].map((k) => traceTimeAt(trace, track.length * k / 3));
  return (
    <div className="mt-2 rounded border border-white/15 bg-black/25 p-3">
      <svg viewBox="0 0 320 160" className="mx-auto max-h-44 w-full" role="img" aria-label="최고 랩의 서킷 위 위치">
        <polyline points={route} fill="none" stroke="#78849b" strokeWidth="2.5" strokeLinejoin="round" />
        <circle cx={cursor.x} cy={cursor.y} r="4" fill="#78e5ff" stroke="#141820" strokeWidth="1.5" />
      </svg>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" className="lg-btn min-h-11 px-3" onClick={() => setPlayFrom(playFrom === null ? (time >= duration ? 0 : time) : null)}>{playFrom === null ? "재생" : "일시정지"}</button>
        <label className="min-w-32 flex-1 text-xs">
          <span className="block">재생 위치 <span className="tabular-nums">{fmtTime(time)} / {fmtTime(duration)}</span></span>
          <input type="range" className="h-8 w-full accent-[#78e5ff]" min={0} max={duration} step="any" value={time}
            aria-valuetext={`${time.toFixed(1)}초 / ${duration.toFixed(1)}초`} onChange={(e) => { setPlayFrom(null); setTime(+e.target.value); }} />
        </label>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
        {splits.slice(1).map((t, i) => <div key={i}><dt>{i + 1}구간</dt><dd className="font-semibold">{fmtTime(t - splits[i])}</dd></div>)}
      </dl>
    </div>
  );
}
