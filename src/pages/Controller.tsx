import { useEffect, useRef, useState } from "react";
import { orientationQuaternion, wheelDegrees, steeringValue, gravityWheelAngle, signedAngleDelta, type Quaternion } from "../lib/gyroWheel";
import { PhoneWheel, neutralWheel, normalizeWheelCode, type WheelStatus } from "../lib/phoneWheel";

export default function Controller() {
  const [code, setCode] = useState(() => normalizeWheelCode(location.hash.slice(1)));
  const [status, setStatus] = useState<WheelStatus>("offline");
  const [verify, setVerify] = useState("");
  const link = useRef<PhoneWheel | null>(null);
  const state = useRef(neutralWheel());
  const [steer, setSteer] = useState(0);
  const [pedals, setPedals] = useState({ throttle: 0, brake: 0 });
  const [drs, setDrs] = useState(false);
  const [gyro, setGyro] = useState<"off" | "waiting" | "ready" | "stale" | "denied">("off");
  const [degrees, setDegrees] = useState(0);
  const [range, setRange] = useState(60);
  const [vibrationOn, setVibrationOn] = useState(true);
  const vibrationEnabled = useRef(true);
  const lastVibration = useRef(-Infinity);
  const sensor = useRef({ enabled: false, base: null as Quaternion | null, latest: null as Quaternion | null, last: -Infinity, shown: -Infinity, filtered: 0, range: 60, ready: false, needsCenter: false, calibrating: false, samples: 0, since: 0, gravityBase: null as number | null, gravityLatest: null as number | null, orientationAt: -Infinity, angle: 0 });
  const clear = () => {
    const s = state.current;
    s.steer = s.throttle = s.brake = 0; s.drs = false;
    sensor.current.base = null; sensor.current.latest = null; sensor.current.last = -Infinity; sensor.current.ready = false; sensor.current.filtered = 0; sensor.current.needsCenter = false; sensor.current.calibrating = false; sensor.current.samples = 0; sensor.current.gravityBase = sensor.current.gravityLatest = null; sensor.current.orientationAt = -Infinity; sensor.current.angle = 0;
    setSteer(0); setDegrees(0); setPedals({ throttle: 0, brake: 0 }); setDrs(false);
    setGyro(sensor.current.enabled ? "waiting" : "off");
    link.current?.stopInput();
    if (navigator.vibrate) navigator.vibrate(0);
  };
  function connect() {
    if (code.length !== 6) return;
    link.current?.close(); setVerify(""); state.current = neutralWheel(); clear();
    const p = new PhoneWheel(code, false); link.current = p;
    setStatus(p.status);
    p.onVerify = setVerify;
    p.onHaptic = (strength, impact) => {
      if (!vibrationEnabled.current || !navigator.vibrate || document.visibilityState !== "visible" || !sensor.current.ready) return;
      const now = performance.now();
      if (!impact && now - lastVibration.current < 125) return;
      lastVibration.current = now;
      navigator.vibrate(impact ? Math.round(35 + strength * 100) : Math.round(10 + strength * 40));
    };
    p.onStatus = s => { setStatus(s); if (s === "offline") { setVerify(""); clear(); } };
  }
  async function enableGyro() {
    sensor.current.enabled = false; clear();
    if (!window.isSecureContext || typeof DeviceOrientationEvent === "undefined") { setGyro("denied"); return; }
    try {
      // iOS requires an explicit click for the motion permission. No camera/mic request.
      const api = DeviceOrientationEvent as typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> };
      const motion = typeof DeviceMotionEvent !== "undefined" ? DeviceMotionEvent as typeof DeviceMotionEvent & { requestPermission?: () => Promise<string> } : null;
      // Start both permission requests inside the original user activation.
      const results = await Promise.all([api.requestPermission ? api.requestPermission().catch(() => "denied") : Promise.resolve("granted"), motion?.requestPermission ? motion.requestPermission().catch(() => "denied") : Promise.resolve("granted")]);
      if (results.every(v => v !== "granted")) { setGyro("denied"); return; }
      sensor.current.enabled = true;
      clear(); sensor.current.calibrating = true; setGyro("waiting");
    } catch { setGyro("denied"); }
  }
  function center() {
    const g = sensor.current;
    if (!g.enabled) return;
    // Calibrate from a short stable burst, not an arbitrary first sample.
    g.base = null; g.gravityBase = null; g.angle = 0; g.filtered = 0; g.ready = false; g.needsCenter = false; g.calibrating = true; g.samples = 0;
    state.current.steer = state.current.throttle = state.current.brake = 0;
    setSteer(0); setDegrees(0); setPedals({ throttle: 0, brake: 0 }); setGyro("waiting");
    link.current?.stopInput();
  }
  useEffect(() => {
    function loseSensor() {
      const g = sensor.current;
      g.ready = false; g.needsCenter = true; g.filtered = 0; g.calibrating = false; g.samples = 0; g.gravityBase = null;
      link.current?.stopInput();
      state.current.steer = state.current.throttle = state.current.brake = 0; state.current.drs = false;
      setSteer(0); setDegrees(0); setPedals({ throttle: 0, brake: 0 }); setDrs(false); setGyro("stale");
    }
    function applyAngle(angle: number, now: number) {
      const g = sensor.current, previous = g.last;
      g.last = now; g.angle = angle;
      const wasReady = g.ready, target = steeringValue(angle, g.range);
      const dt = Math.min(0.1, Math.max(0.001, (now - previous) / 1000));
      const delta = Math.abs(target - g.filtered);
      g.filtered += (target - g.filtered) * (delta > 0.035 ? 1 : 1 - Math.exp(-dt * 110));
      if (Math.abs(target) < 0.0001 && Math.abs(g.filtered) < 0.004) g.filtered = 0;
      state.current.steer = g.filtered; g.ready = true; g.calibrating = false;
      if (!wasReady) setGyro("ready");
      link.current?.send(state.current); // event-driven, no wait for the next UI/heartbeat tick
      if (now - g.shown >= 33) { g.shown = now; setSteer(g.filtered); setDegrees(angle); }
    }
    const orientation = (e: DeviceOrientationEvent) => {
      const g = sensor.current;
      if (!g.enabled || document.visibilityState !== "visible" || e.alpha === null || e.beta === null || e.gamma === null ||
          !Number.isFinite(e.alpha) || !Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
      const now = performance.now();
      if (g.ready && now - g.last > 1000) loseSensor();
      const q = orientationQuaternion(e.alpha, e.beta, e.gamma);
      g.latest = q; g.orientationAt = now;
      if (g.needsCenter) return;
      if (g.calibrating || !g.base) {
        // One intentional activation/recenter establishes zero from the next real sample.
        // Do not require repeated orientation events: stationary devices may coalesce them.
        if (g.ready && !g.calibrating) return; // gravity was selected first; avoid jumping axes
        g.base = q;
        if (g.gravityLatest !== null) g.gravityBase = g.gravityLatest;
        g.filtered = 0; applyAngle(0, now); return;
      }
      const angle = wheelDegrees(g.base,q);
      if (angle === null) { loseSensor(); return; }
      applyAngle(angle,now);
    };
    const motion = (e: DeviceMotionEvent) => {
      const g = sensor.current, a = e.accelerationIncludingGravity;
      if (!g.enabled || document.visibilityState !== "visible" || !a || a.x === null || a.y === null) return;
      const angle = gravityWheelAngle(a.x,a.y);
      if (angle === null) return;
      const now = performance.now();
      if (g.ready && now - g.last > 1000) loseSensor();
      g.gravityLatest = angle;
      if (g.needsCenter) return;
      if (g.calibrating && now - g.orientationAt > 100) {
        g.gravityBase=angle; g.base=null; g.filtered=0; applyAngle(0,now); return;
      }
      if (!g.ready) return;
      // Align the fallback to the current orientation reading before switching sources.
      if (g.base && now-g.orientationAt < 100) { g.gravityBase=angle-g.angle; return; }
      if (g.gravityBase === null) g.gravityBase=angle-g.angle;
      applyAngle(signedAngleDelta(angle,g.gravityBase),now);
    };
    window.addEventListener("devicemotion",motion);
    window.addEventListener("deviceorientation", orientation);
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const g = sensor.current, now = performance.now();
      if (!g.ready || now - g.last > 1000) {
        if (g.ready) loseSensor();
        // Silence the stream: the host timeout brakes without engaging reverse.
        // Require a fresh sample and explicit recenter after a sensor outage.
        return;
      } else link.current?.send(state.current);
    }, 1000 / 60);
    const hidden = () => { if (document.visibilityState !== "visible") { clear(); link.current?.close(); link.current = null; setStatus("offline"); } };
    const leave = () => { clear(); link.current?.close(); link.current = null; setStatus("offline"); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    window.addEventListener("blur", clear);
    return () => { clearInterval(t); window.removeEventListener("deviceorientation", orientation); window.removeEventListener("devicemotion",motion); document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", leave); window.removeEventListener("blur", clear); link.current?.close(); };
  }, []);
  const pedal = (key: "throttle" | "brake", value: number) => {
    if (value && (!sensor.current.ready || performance.now() - sensor.current.last > 1000)) return;
    state.current[key] = value;
    setPedals({ throttle: state.current.throttle, brake: state.current.brake });
    if (sensor.current.ready && performance.now() - sensor.current.last <= 1000) link.current?.send(state.current);
  };
  const online = status === "online";
  return <main className="fixed inset-0 flex flex-col overflow-auto bg-[#0d1016] p-3 text-white select-none" style={{ touchAction: "none", paddingTop: "max(12px, env(safe-area-inset-top))", paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div><div className="text-xs tracking-[.3em] text-[#aab2c3]">FAKEF1 / REMOTE</div><h1 className="text-xl font-bold">스마트폰 핸들</h1></div>
      <span className={online ? "text-green-400" : "text-amber-300"}>{online ? "● 연결됨" : status === "offline" ? "○ 연결 안 됨" : "◌ 연결 대기 중"}</span>
      {online && <button className="rounded bg-white/10 px-4 py-2" onClick={() => { clear(); link.current?.close(); setStatus("offline"); }}>연결 해제</button>}
    </header>
    {!online ? <section className="m-auto w-full max-w-md space-y-4 rounded-xl border border-white/10 bg-white/5 p-5">
      <p>주행 기기에서 스마트폰 핸들을 선택한 뒤 연결 코드를 입력하세요. 두 기기는 같은 Wi-Fi일 필요가 없어요. LTE·5G 또는 다른 Wi-Fi에서도 인터넷 연결이 있으면 사용할 수 있어요.</p>
      <input aria-label="연결 코드" className="w-full rounded bg-black p-3 font-mono text-sm" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={code} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="6자리 연결 코드" onChange={e => setCode(normalizeWheelCode(e.target.value))} />
      <button className="w-full rounded bg-[#e10600] py-3 font-bold disabled:opacity-40" disabled={code.length !== 6} onClick={connect}>{status === "offline" ? "핸들 연결" : "다시 연결"}</button>
      {verify && status === "connecting" && <div className="rounded-lg border border-green-400/40 p-3 text-center"><p className="text-xs">아이패드에도 아래 확인 번호가 표시됩니다. 같은 번호인지 확인한 뒤 아이패드에서 연결 허용을 누르세요.</p><div className="my-2 font-mono text-3xl tracking-[.2em] text-green-300">{verify}</div></div>}
      <p className="text-xs text-[#aab2c3]">같은 네트워크에서는 직접 연결을 시도하고, 다른 네트워크에서는 암호화된 인터넷 중계를 사용해요. 연결이 실패하면 인터넷 연결을 확인하고 주행 화면에서 새 코드를 만들어 주세요.</p>
    </section> : <section className="flex flex-1 flex-col justify-center gap-3 landscape:flex-row landscape:items-center">
      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2">
        <div aria-label="자이로 조향 표시" className="relative aspect-square w-[min(55vw,34vh,260px)] min-w-[132px] rounded-full border border-white/10">
          <svg viewBox="0 0 220 220" className="h-full w-full" style={{ transform: "rotate(" + degrees + "deg)" }}>
            <circle cx="110" cy="110" r="94" fill="#11151b" stroke="#444c58" strokeWidth="19"/>
            <path d="M26 78 Q110 99 194 78 L182 142 128 160 110 190 92 160 38 142Z" fill="#282f39" stroke="#6b7280" strokeWidth="3"/>
            <rect x="77" y="100" width="66" height="39" rx="5" fill="#080b10" stroke="#79828d"/>
            <text x="110" y="125" textAnchor="middle" fill="#e5e7eb" fontSize="15" fontWeight="bold">F1</text>
            <path d="M101 16H119" stroke="#e10600" strokeWidth="8" strokeLinecap="round"/>
            <circle cx="55" cy="112" r="7" fill="#f5c518"/><circle cx="165" cy="112" r="7" fill="#22c55e"/>
          </svg>
        </div>
        <div className="text-xs tabular-nums text-[#aab2c3]">기기 회전 {Math.round(degrees)}° · 조향 {Math.round(steer * 100)}%</div>
        <div className="flex flex-wrap justify-center gap-2"><button className="rounded bg-white/10 px-3 py-2 text-sm" onClick={enableGyro}>{gyro === "ready" ? "센서 다시 켜기" : "자이로 센서 켜기"}</button><button className="rounded bg-white/10 px-3 py-2 text-sm" disabled={gyro !== "ready" && gyro !== "stale"} onClick={center}>중앙 보정</button><select aria-label="최대 조향 각도" className="rounded bg-[#252a33] px-2 text-sm" value={range} onChange={e => { const n = Number(e.target.value); sensor.current.range = n; setRange(n); }}><option value={45}>민감 ±45°</option><option value={60}>표준 ±60°</option><option value={90}>정밀 ±90°</option></select></div>
        <div className="text-center text-xs text-[#aab2c3]" role="status">{gyro === "ready" ? "휴대폰 전체를 좌우로 돌려 조향하세요." : gyro === "denied" ? "동작 센서 권한이 없거나 미지원 브라우저입니다. HTTPS 및 브라우저 설정을 확인하세요." : gyro === "stale" ? "센서 신호 중단 · 휴대폰을 움직인 뒤 중앙 보정을 누르세요." : gyro === "waiting" ? "휴대폰을 중앙에 잡으세요. 첫 정상 센서값으로 자동 보정합니다." : "자이로 센서를 켜면 안정된 자세를 중앙으로 잡습니다."}</div>
        <div className="flex flex-wrap justify-center gap-2"><button className="rounded-lg border border-white/20 px-3 py-3 text-sm" onClick={() => { const enabled = !vibrationEnabled.current; vibrationEnabled.current = enabled; setVibrationOn(enabled); if (navigator.vibrate) navigator.vibrate(enabled ? 20 : 0); }} disabled={typeof navigator.vibrate !== "function"}>{typeof navigator.vibrate !== "function" ? "진동 미지원" : vibrationOn ? "진동 ON" : "진동 OFF"}</button>{(["pit", "camera", "reset"] as const).map((k, i) => <button key={k} className="rounded-lg border border-white/20 bg-white/10 px-4 py-3 text-sm font-bold active:bg-white/30" onClick={() => { if (!sensor.current.ready || performance.now() - sensor.current.last > 1000) return; state.current[k]++; link.current?.send(state.current); }}>{["PIT", "시점", "복귀"][i]}</button>)}</div>
      </div>
      <div className="flex flex-1 items-stretch justify-center gap-3 landscape:max-w-[42vw]">
        {(["brake", "throttle"] as const).map((k) => <button key={k} className={"min-h-24 flex-1 touch-none rounded-xl border text-lg font-bold " + (k === "throttle" ? "border-green-500/60 bg-green-950" : "border-red-500/60 bg-red-950")} style={{ opacity: pedals[k] ? 1 : 0.7 }} onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); pedal(k, 1); }} onPointerUp={() => pedal(k, 0)} onPointerCancel={() => pedal(k, 0)} onLostPointerCapture={() => pedal(k, 0)}>{k === "throttle" ? "자동 가속 · 수동 부스트" : "브레이크"}</button>)}
        <button className={"rounded-xl border border-yellow-500/50 px-3 font-bold " + (drs ? "bg-yellow-400 text-black" : "bg-white/10")} onClick={() => { if (!sensor.current.ready || performance.now() - sensor.current.last > 1000) return; state.current.drs = !state.current.drs; setDrs(state.current.drs); link.current?.send(state.current); }}>DRS</button>
      </div>
    </section>}
    <footer className="text-center text-xs text-[#aab2c3]">가로 화면 및 화면 회전 잠금 권장 · 휴대폰 자체를 핸들처럼 회전 · 카메라와 마이크 미사용</footer>
  </main>;
}
