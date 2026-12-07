import { useEffect, useRef } from "react";
import type { Vision } from "../game/vision";

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

// Mirrored webcam with the tracked hands, the wheel between the palms, the shoulder line
// and, when the player sits far away, the zoomed square the tracker searches.
export default function CameraView({ vision, large }: { vision: Vision; large?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0, last = 0;
    const cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < (large ? 30 : 45)) return; // the camera itself is ~30 fps; spare the game
      last = now;
      const v = vision.video, s = vision.state;
      // match the camera's shape (16:9 or 4:3) so nothing is stretched
      const W = large ? 640 : 320;
      const H = Math.round(W / ((v.videoWidth || 4) / (v.videoHeight || 3)));
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const w = W, h = H;
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      if (v.readyState >= 2) ctx.drawImage(v, 0, 0, w, h);
      ctx.restore();
      ctx.fillStyle = "rgba(10,12,18,0.22)";
      ctx.fillRect(0, 0, w, h);
      if (s.zoom) {
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = "rgba(78,161,255,0.85)";
        ctx.lineWidth = 2;
        ctx.strokeRect(s.zoom.x * w, s.zoom.y * h, s.zoom.w * w, s.zoom.h * h);
        ctx.setLineDash([]);
      }
      if (s.shoulders) {
        ctx.strokeStyle = "rgba(245,197,24,0.85)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(s.shoulders[0].x * w, s.shoulders[0].y * h);
        ctx.lineTo(s.shoulders[1].x * w, s.shoulders[1].y * h);
        ctx.stroke();
      }
      const rgb = s.gesture === "drs" ? "188,140,255" : "43,212,107";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const hand of s.points) {
        const pt = (i: number): [number, number] => [hand[i].x * w, hand[i].y * h];
        const wrist = pt(0), knee = pt(9);
        // the hand's own size, so the skeleton keeps its proportions at any distance
        const span = Math.max(8, Math.hypot(knee[0] - wrist[0], knee[1] - wrist[1]));
        // a translucent glove across the palm: wrist, thumb base and the four knuckles
        const palmPts = [0, 1, 2, 5, 9, 13, 17].map(pt);
        ctx.beginPath();
        ctx.moveTo(palmPts[0][0], palmPts[0][1]);
        for (const q of palmPts.slice(1)) ctx.lineTo(q[0], q[1]);
        ctx.closePath();
        ctx.fillStyle = `rgba(${rgb},0.20)`;
        ctx.fill();
        // bones: a dark underlay, a coloured core and a thin bright edge, tapered from the wrist
        const bone = (a: number, b: number) => {
          const A = pt(a), B = pt(b);
          const wgt = a === 0 || b === 0 ? 1 : a === 5 || b === 5 ? 0.85 : 0.68;
          ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]);
          ctx.strokeStyle = "rgba(0,0,0,0.42)";
          ctx.lineWidth = span * 0.19 * wgt + (large ? 2.2 : 1.4);
          ctx.stroke();
          ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]);
          ctx.strokeStyle = `rgba(${rgb},0.92)`;
          ctx.lineWidth = span * 0.12 * wgt + (large ? 1.2 : 0.8);
          ctx.stroke();
          ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]);
          ctx.strokeStyle = "rgba(255,255,255,0.55)";
          ctx.lineWidth = Math.max(0.7, span * 0.035 * wgt);
          ctx.stroke();
        };
        for (const [a, b] of BONES) bone(a, b);
        // joints: rings at the knuckles, solid tips on the fingers
        for (let i = 0; i < hand.length; i++) {
          const q = pt(i);
          const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
          const r = span * (tip ? 0.075 : i === 0 ? 0.085 : 0.055);
          ctx.beginPath(); ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
          ctx.fillStyle = tip ? "#ffffff" : "rgba(255,255,255,0.82)";
          ctx.fill();
          ctx.strokeStyle = `rgba(${rgb},0.95)`;
          ctx.lineWidth = Math.max(0.8, span * 0.025);
          ctx.stroke();
        }
      }
      if (s.wheel) {
        const mx = s.wheel.x * w, my = s.wheel.y * h, r = s.wheel.r * h * 1.04;
        const a = ((s.rawAngle - s.center) * Math.PI) / 180;
        const trusted = s.source === "hands";
        // rim: a soft outer ring, the dark rim band and a bright inner edge, so it reads as a wheel
        ctx.beginPath(); ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.strokeStyle = trusted ? "rgba(255,255,255,0.14)" : "rgba(245,197,24,0.14)";
        ctx.lineWidth = r * 0.20; ctx.stroke();
        ctx.beginPath(); ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.strokeStyle = trusted ? "rgba(255,255,255,0.78)" : "rgba(245,197,24,0.7)";
        ctx.lineWidth = large ? 3 : 2.2; ctx.stroke();
        // tick marks every 45°, so the amount of lock is easy to read
        ctx.strokeStyle = "rgba(255,255,255,0.42)";
        ctx.lineWidth = large ? 2 : 1.4;
        for (let k = 0; k < 8; k++) {
          const t = (k / 8) * Math.PI * 2;
          const c = Math.cos(t), n = Math.sin(t);
          ctx.beginPath();
          ctx.moveTo(mx + c * r * 0.88, my + n * r * 0.88);
          ctx.lineTo(mx + c * r * 1.06, my + n * r * 1.06);
          ctx.stroke();
        }
        // centre stripe: the leader that shows the steering angle at a glance
        ctx.strokeStyle = "#e10600";
        ctx.lineWidth = large ? 4.5 : 3;
        ctx.beginPath(); ctx.moveTo(mx - Math.cos(a) * r, my - Math.sin(a) * r); ctx.lineTo(mx + Math.cos(a) * r, my + Math.sin(a) * r); ctx.stroke();
        // hub and the yellow top marker (like a real wheel's centre mark)
        ctx.beginPath(); ctx.arc(mx, my, r * 0.10, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(10,12,18,0.72)"; ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = large ? 2 : 1.2; ctx.stroke();
        ctx.fillStyle = "#f5c518";
        ctx.beginPath(); ctx.arc(mx + Math.sin(a) * r, my - Math.cos(a) * r, large ? 7 : 4, 0, Math.PI * 2); ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [vision, large]);
  return <canvas ref={ref} width={large ? 640 : 320} height={large ? 360 : 180} className="block h-auto w-full rounded bg-black" />;
}
