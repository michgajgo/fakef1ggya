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
      const col = s.gesture === "drs" ? "rgba(201,155,255,0.95)" : "rgba(43,212,107,0.95)";
      for (const hand of s.points) {
        ctx.strokeStyle = col;
        ctx.lineWidth = large ? 3 : 2;
        ctx.beginPath();
        for (const [a, b] of BONES) { ctx.moveTo(hand[a].x * w, hand[a].y * h); ctx.lineTo(hand[b].x * w, hand[b].y * h); }
        ctx.stroke();
        ctx.fillStyle = "#fff";
        for (const p of hand) { ctx.beginPath(); ctx.arc(p.x * w, p.y * h, large ? 2.6 : 1.8, 0, Math.PI * 2); ctx.fill(); }
      }
      if (s.wheel) {
        const mx = s.wheel.x * w, my = s.wheel.y * h, r = s.wheel.r * h * 1.04;
        const a = ((s.rawAngle - s.center) * Math.PI) / 180;
        ctx.strokeStyle = s.source === "hands" ? "rgba(255,255,255,0.6)" : "rgba(245,197,24,0.6)";
        ctx.lineWidth = large ? 7 : 4;
        ctx.beginPath(); ctx.arc(mx, my, r, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = "#e10600";
        ctx.lineWidth = large ? 4 : 3;
        ctx.beginPath(); ctx.moveTo(mx - Math.cos(a) * r, my - Math.sin(a) * r); ctx.lineTo(mx + Math.cos(a) * r, my + Math.sin(a) * r); ctx.stroke();
        // top marker shows the turn like a real wheel's centre stripe
        ctx.fillStyle = "#f5c518";
        ctx.beginPath(); ctx.arc(mx + Math.sin(a) * r, my - Math.cos(a) * r, large ? 7 : 4, 0, Math.PI * 2); ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [vision, large]);
  return <canvas ref={ref} width={large ? 640 : 320} height={large ? 360 : 180} className="block h-auto w-full rounded bg-black" />;
}
