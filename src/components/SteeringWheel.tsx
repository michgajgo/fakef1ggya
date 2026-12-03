import { useEffect, useRef } from "react";

// F1-style wheel: rev lights across the top, gear in the display. `angle` in degrees, + = right.
// `live`, when given, returns the angle in degrees every animation frame; the wheel then follows
// the driver's hands within the same frame instead of waiting for the next HUD update.
export default function SteeringWheel({ angle, rpm, gear, small, className, live }: { angle: number; rpm: number; gear: string; small?: boolean; className?: string; live?: () => number }) {
  const lit = Math.max(0, Math.min(15, Math.round(((rpm - 6000) / 6000) * 15)));
  const size = small ? 64 : 140;
  const spin = useRef<SVGGElement>(null);
  useEffect(() => {
    if (!live) return;
    let raf = 0;
    const tick = () => {
      const g = spin.current;
      if (g) {
        const a = Math.max(-180, Math.min(180, live()));
        g.setAttribute("transform", `rotate(${a} 100 66)`);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live]);
  return (
    <svg width={className ? undefined : size} height={className ? undefined : size * 0.62} viewBox="0 0 200 124" className={className} style={{ overflow: "visible" }} aria-hidden="true">
      <g ref={spin} transform={`rotate(${angle} 100 66)`}>
        <path d="M18 40 Q18 14 46 14 L154 14 Q182 14 182 40 L190 78 Q194 108 166 112 L140 112 Q128 112 122 100 L78 100 Q72 112 60 112 L34 112 Q6 108 10 78 Z" fill="#17191f" stroke="#3a3e48" strokeWidth="3" />
        <rect x="18" y="34" width="22" height="58" rx="10" fill="#0b0c10" />
        <rect x="160" y="34" width="22" height="58" rx="10" fill="#0b0c10" />
        <rect x="64" y="34" width="72" height="44" rx="4" fill="#06070a" stroke="#2a2d35" />
        <text x="100" y="68" textAnchor="middle" fontSize="30" fontWeight="700" fill="#fff" fontFamily="Titillium Web, sans-serif">{gear}</text>
        {Array.from({ length: 15 }, (_, k) => {
          const on = k < lit;
          const col = k < 5 ? "#2bd46b" : k < 10 ? "#ff2a2a" : "#7b6bff";
          return <circle key={k} cx={44 + k * 8} cy={24} r={3} fill={on ? col : "#2a2d35"} />;
        })}
        <circle cx="56" cy="88" r="5" fill="#e10600" />
        <circle cx="144" cy="88" r="5" fill="#f5c518" />
      </g>
    </svg>
  );
}
