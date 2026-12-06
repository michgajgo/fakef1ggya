// The broker carries encrypted pairing messages ONLY. Driving packets use a direct,
// host-candidate-only WebRTC channel; no STUN, TURN or Internet relay for controls.
import type { MqttClient } from "mqtt";
export type WheelStatus = "waiting" | "connecting" | "online" | "offline";
export type WheelInput = { steer: number; throttle: number; brake: number; drs: boolean; pit: number; camera: number; reset: number };
export const neutralWheel = (): WheelInput => ({ steer: 0, throttle: 0, brake: 0, drs: false, pit: 0, camera: 0, reset: 0 });
export const normalizeWheelCode = (s: string) => s.toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 32);
export const makeWheelCode = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");
export const wheelLink = (code: string) => new URL(import.meta.env.BASE_URL + "controller#" + code, location.origin).href;
const broker = "wss://broker.emqx.io:8084/mqtt";
const to64 = (v: Uint8Array) => btoa(Array.from(v, b => String.fromCharCode(b)).join(""));
const from64 = (v: string) => Uint8Array.from(atob(v), c => c.charCodeAt(0));
const clamp = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;
function localCandidate(line: string) {
  const a = line.trim().split(/\s+/);
  if (a[6] !== "typ" || a[7] !== "host") return false;
  const ip = a[4]?.toLowerCase() ?? "";
  return ip.endsWith(".local") || /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(ip);
}
function localDescription(d: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  const lines = (d.sdp ?? "").split(/\r?\n/);
  const clean = lines.filter(l => !l.startsWith("a=candidate:") || localCandidate(l));
  if (!clean.some(l => l.startsWith("a=candidate:"))) throw Error("로컬 네트워크 연결 주소가 없어요.");
  return { type: d.type, sdp: clean.join("\r\n") };
}
async function gather(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); pc.removeEventListener("icegatheringstatechange", check); resolve(); };
    const check = () => { if (pc.iceGatheringState === "complete") done(); };
    const timer = window.setTimeout(done, 5000);
    pc.addEventListener("icegatheringstatechange", check); check();
  });
}
type Signal = { type: "hello" } | { type: "offer" | "answer"; sdp: RTCSessionDescriptionInit };
export class PhoneWheel {
  status: WheelStatus = "waiting";
  input = neutralWheel();
  lastPacket = -Infinity;
  onStatus?: (s: WheelStatus) => void;
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private client: MqttClient | null = null;
  private closed = false;
  private timer = 0;
  private timeout = 0;
  private key: CryptoKey | null = null;
  private topic = "";
  private pending: Signal = { type: "hello" };
  private busy = false;
  private seq = 0;
  private received = -1;
  private lastSignal = 0;
  constructor(readonly code: string, readonly host: boolean) { void this.start().catch(() => this.fail()); }
  private setStatus(s: WheelStatus) { if (s !== this.status) { this.status = s; this.onStatus?.(s); } }
  private async start() {
    if (!/^[0-9a-f]{32}$/.test(this.code) || !crypto.subtle || !window.RTCPeerConnection) throw Error("unsupported");
    const raw = Uint8Array.from(this.code.match(/../g)!, s => parseInt(s, 16));
    this.key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    this.topic = "airgrid-f1/wheel-v1/" + Array.from(hash, x => x.toString(16).padStart(2, "0")).join("");
    if (this.closed) return;
    const pc = this.pc = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: "all" });
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) this.fail();
    };
    if (this.host) this.bind(pc.createDataChannel("wheel", { ordered: false, maxRetransmits: 0 }));
    else pc.ondatachannel = e => { if (e.channel.label === "wheel" && !this.channel) this.bind(e.channel); else e.channel.close(); };
    if (this.host) {
      await pc.setLocalDescription(await pc.createOffer()); await gather(pc);
      if (!pc.localDescription) throw Error("offer");
      this.pending = { type: "offer", sdp: localDescription(pc.localDescription) };
    }
    const { default: mqtt } = await import("mqtt");
    if (this.closed) return;
    const client = this.client = mqtt.connect(broker, { clean: true, reconnectPeriod: 0, connectTimeout: 8000, keepalive: 15 });
    client.on("error", () => this.fail());
    client.on("close", () => { if (this.status !== "online" && this.client === client) this.fail(); });
    client.on("message", (topic, bytes) => { if (topic === this.topic + (this.host ? "/phone" : "/host") && bytes.length < 48000) void this.signal(bytes.toString()).catch(() => {}); });
    client.on("connect", () => {
      if (this.closed) return;
      client.subscribe(this.topic + (this.host ? "/phone" : "/host"), { qos: 0 }, err => {
        if (err) { this.fail(); return; }
        void this.publish();
        this.timer = window.setInterval(() => void this.publish(), 750);
      });
    });
    this.timeout = window.setTimeout(() => this.fail(), 90000);
  }
  private async publish() {
    const key = this.key, client = this.client;
    if (this.closed || !key || !client?.connected) return;
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(this.pending))));
      if (!this.closed && this.client === client) client.publish(this.topic + (this.host ? "/host" : "/phone"), to64(iv) + "." + to64(encrypted), { qos: 0, retain: false });
    } catch { /* next pairing tick */ }
  }
  private async signal(raw: string) {
    if (this.closed || !this.key || !this.pc || this.busy || this.status === "online") return;
    const [iv, payload] = raw.split(".");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: from64(iv) }, this.key, from64(payload));
    if (this.closed || this.busy) return;
    const msg = JSON.parse(new TextDecoder().decode(plain)) as Signal;
    if (msg.type === "hello" && this.host) { if (performance.now() - this.lastSignal > 300) { this.lastSignal = performance.now(); void this.publish(); } return; }
    if (msg.type !== "offer" && msg.type !== "answer") return;
    const pc = this.pc;
    if (!pc || (this.host ? msg.type !== "answer" : msg.type !== "offer") || pc.remoteDescription) return;
    this.busy = true; this.setStatus("connecting");
    try {
      await pc.setRemoteDescription(localDescription(msg.sdp));
      if (!this.host) {
        await pc.setLocalDescription(await pc.createAnswer()); await gather(pc);
        if (!pc.localDescription) throw Error("answer");
        this.pending = { type: "answer", sdp: localDescription(pc.localDescription) };
        await this.publish();
      }
    } catch { this.fail(); } finally { this.busy = false; }
  }
  private bind(ch: RTCDataChannel) {
    this.channel = ch;
    ch.onopen = () => {
      if (this.closed) return;
      clearTimeout(this.timeout); clearInterval(this.timer);
      const client = this.client; this.client = null; client?.end(true);
      this.setStatus("online");
    };
    ch.onclose = () => this.fail();
    ch.onerror = () => this.fail();
    if (this.host) ch.onmessage = e => {
      if (typeof e.data !== "string" || e.data.length > 350) return;
      try {
        const p = JSON.parse(e.data);
        if (!Number.isSafeInteger(p.seq) || p.seq <= this.received) return;
        this.received = p.seq;
        const count = (v: unknown) => Number.isSafeInteger(v) ? clamp(v, 0, 1e9) : 0;
        this.input = { steer: clamp(p.steer, -1, 1), throttle: clamp(p.throttle, 0, 1), brake: clamp(p.brake, 0, 1), drs: p.drs === true, pit: count(p.pit), camera: count(p.camera), reset: count(p.reset) };
        this.lastPacket = performance.now();
      } catch { /* invalid packet */ }
    };
  }
  send(input: WheelInput) {
    const ch = this.channel;
    if (!this.host && ch?.readyState === "open" && ch.bufferedAmount < 2048) {
      try { ch.send(JSON.stringify({ ...input, seq: ++this.seq })); } catch { /* stale input expires at host */ }
    }
  }
  read(now = performance.now()) {
    return this.status === "online" && now - this.lastPacket < 250 ? this.input : null;
  }
  private fail() { if (this.closed) return; this.close(); this.setStatus("offline"); }
  close() {
    if (this.closed) return; this.closed = true; this.lastPacket = -Infinity; this.input = neutralWheel();
    clearTimeout(this.timeout); clearInterval(this.timer);
    const client = this.client; this.client = null; client?.end(true);
    this.channel?.close(); this.pc?.close(); this.channel = null; this.pc = null;
  }
}
