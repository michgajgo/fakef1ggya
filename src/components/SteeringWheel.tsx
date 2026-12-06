import { useEffect, useRef } from "react";

// A modern (2022+ rules) F1 wheel, drawn as the driver would see it from the cockpit: a wide yoke
// with two moulded grips, the shift-light bar across the top, a glass dash in the middle, the
// button clusters and the two rotary dials of the real thing. `angle` in degrees, + = right.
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
      <defs>
        <linearGradient id="f1w-carbon" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2b303a" />
          <stop offset="0.45" stopColor="#171a20" />
          <stop offset="1" stopColor="#0b0d11" />
        </linearGradient>
        <linearGradient id="f1w-grip" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#23272f" />
          <stop offset="0.5" stopColor="#101318" />
          <stop offset="1" stopColor="#05070a" />
        </linearGradient>
        <linearGradient id="f1w-screen" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#16202a" />
          <stop offset="1" stopColor="#04070a" />
        </linearGradient>
        <linearGradient id="f1w-paddle" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5d6675" />
          <stop offset="1" stopColor="#23272f" />
        </linearGradient>
      </defs>
      <g ref={spin} transform={`rotate(${angle} 100 66)`}>
        {/* shift paddles behind the wheel, seen either side of the rim */}
        <path d="M22 34 L34 30 L34 98 L22 102 Z" fill="url(#f1w-paddle)" stroke="#0a0c10" strokeWidth="1.5" />
        <path d="M178 34 L166 30 L166 98 L178 102 Z" fill="url(#f1w-paddle)" stroke="#0a0c10" strokeWidth="1.5" />

        {/* main carbon body: wide yoke, grips bulging at the sides, scooped out at the bottom */}
        <path
          d="M36 20 Q33 11 44 10 L156 10 Q167 11 164 20 L168 48 Q170 56 166 63 L158 86 Q154 99 142 101 L124 104 Q113 106 110 95 L106 85 Q104 80 100 80 Q96 80 94 85 L90 95 Q87 106 76 104 L58 101 Q46 99 42 86 L34 63 Q30 56 32 48 Z"
          fill="url(#f1w-carbon)"
          stroke="#3b424f"
          strokeWidth="2.5"
        />
        {/* moulded grips */}
        <path d="M40 30 Q34 40 36 56 L42 82 Q44 92 54 94 L60 95 Q66 95 66 86 L64 40 Q63 30 54 29 Z" fill="url(#f1w-grip)" stroke="#0a0c10" strokeWidth="1" />
        <path d="M160 30 Q166 40 164 56 L158 82 Q156 92 146 94 L140 95 Q134 95 134 86 L136 40 Q137 30 146 29 Z" fill="url(#f1w-grip)" stroke="#0a0c10" strokeWidth="1" />
        {/* grip stitching */}
        <g stroke="#3a414d" strokeWidth="0.8" opacity="0.8">
          <path d="M45 36 L45 88 M50 34 L50 91 M150 34 L150 91 M155 36 L155 88" />
        </g>

        {/* shift-light bar: fifteen LEDs in three colour bands */}
        <rect x="46" y="15.5" width="108" height="12" rx="3" fill="#07090c" stroke="#2b313b" strokeWidth="1" />
        {Array.from({ length: 15 }, (_, k) => {
          const on = k < lit;
          const col = k < 5 ? "#2bd46b" : k < 10 ? "#ff2a2a" : "#7b6bff";
          return <rect key={k} x={49 + k * 7} y={19} width="4.6" height="4.6" rx="1.1" fill={on ? col : "#23272f"} />;
        })}

        {/* dash: glass screen with the gear */}
        <rect x="66" y="32" width="68" height="40" rx="5" fill="url(#f1w-screen)" stroke="#39414d" strokeWidth="1.2" />
        <rect x="69" y="35" width="62" height="26" rx="3" fill="#050a0d" />
        <text x="100" y="58" textAnchor="middle" fontSize="27" fontWeight="700" fill="#e8f4ff" fontFamily="Titillium Web, sans-serif">{gear}</text>
        {/* small strip under the dash: brake bias style read-out marks, purely decorative */}
        <g fill="#2bd46b" opacity={lit > 0 ? 0.9 : 0.35}>
          <rect x="72" y="65" width="10" height="2" rx="1" />
          <rect x="86" y="65" width="10" height="2" rx="1" />
          <rect x="100" y="65" width="10" height="2" rx="1" />
          <rect x="114" y="65" width="10" height="2" rx="1" opacity="0.4" />
        </g>

        {/* left button cluster: red / blue / black multi-function buttons */}
        <g>
          <circle cx="52" cy="48" r="4.4" fill="#e10600" stroke="#0a0c10" strokeWidth="1" />
          <circle cx="52" cy="62" r="4.4" fill="#2b6cf6" stroke="#0a0c10" strokeWidth="1" />
          <circle cx="62" cy="55" r="3.8" fill="#f5c518" stroke="#0a0c10" strokeWidth="1" />
        </g>
        {/* right button cluster */}
        <g>
          <circle cx="148" cy="48" r="4.4" fill="#2bd46b" stroke="#0a0c10" strokeWidth="1" />
          <circle cx="148" cy="62" r="4.4" fill="#e10600" stroke="#0a0c10" strokeWidth="1" />
          <circle cx="138" cy="55" r="3.8" fill="#cfd6e2" stroke="#0a0c10" strokeWidth="1" />
        </g>

        {/* rotary dials at the bottom of each grip (brake bias / differential), with tick marks */}
        <g>
          <circle cx="52" cy="82" r="7.5" fill="#0c0f14" stroke="#59616f" strokeWidth="1.4" />
          <circle cx="52" cy="82" r="3" fill="#9aa4b3" />
          <path d="M52 75.2 L52 78" stroke="#e8eef7" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="148" cy="82" r="7.5" fill="#0c0f14" stroke="#59616f" strokeWidth="1.4" />
          <circle cx="148" cy="82" r="3" fill="#9aa4b3" />
          <path d="M148 75.2 L148 78" stroke="#e8eef7" strokeWidth="1.6" strokeLinecap="round" />
        </g>

        {/* thumb encoders on the inner edge of each grip */}
        <rect x="68" y="76" width="10" height="5" rx="2" fill="#2a303a" stroke="#454d5b" strokeWidth="0.8" />
        <rect x="122" y="76" width="10" height="5" rx="2" fill="#2a303a" stroke="#454d5b" strokeWidth="0.8" />

        {/* bolts in the carbon face */}
        <g fill="#6f7887">
          <circle cx="44" cy="22" r="1.5" />
          <circle cx="156" cy="22" r="1.5" />
          <circle cx="42" cy="90" r="1.5" />
          <circle cx="158" cy="90" r="1.5" />
        </g>
      </g>
    </svg>
  );
}
