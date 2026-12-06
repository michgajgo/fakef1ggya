// Encrypted Internet relay works across Wi-Fi/mobile networks. Local WebRTC is an optional fast path.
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
type Signal = { kind: string; h?: string; p?: string; sdp?: RTCSessionDescriptionInit; data?: WheelInput & {seq: number; at: number}; at?: number };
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
  private hostId = "";
  private phoneId = "";
  private lastSeen = -Infinity;
  private clockOffset = Infinity;
  private seq = 0;
  private received = -1;
  private lastRelay = -Infinity;
  private relayBusy = false;
  private rtcBusy = false;
  private directAttempted = false;
  private offer: RTCSessionDescriptionInit | null = null;
  private answer: RTCSessionDescriptionInit | null = null;
  constructor(readonly code: string, readonly host: boolean) { void this.start().catch(() => this.fail()); }
  private setStatus(s: WheelStatus) { if (s !== this.status) { this.status = s; this.onStatus?.(s); } }
  private async start() {
    if (!/^[0-9a-f]{32}$/.test(this.code) || !crypto.subtle) throw Error("unsupported");
    const raw = Uint8Array.from(this.code.match(/../g)!, s => parseInt(s, 16));
    this.key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    this.topic = "airgrid-f1/wheel-v2/" + Array.from(hash,x=>x.toString(16).padStart(2,"0")).join("");
    if (this.host) this.hostId = makeWheelCode(); else this.phoneId = makeWheelCode();
    const { default: mqtt } = await import("mqtt");
    if (this.closed) return;
    const client = this.client = mqtt.connect(broker, { clean: true, reconnectPeriod: 0, connectTimeout: 8000, keepalive: 15, queueQoSZero: false });
    client.on("error", () => { if (this.channel?.readyState !== "open") this.fail(); });
    client.on("close", () => { if (this.channel?.readyState !== "open") this.fail(); });
    client.on("message", (topic, bytes) => {
      if (topic === this.topic + (this.host ? "/phone" : "/host") && bytes.length < 48000) void this.signal(bytes.toString()).catch(()=>{});
    });
    client.on("connect", () => {
      if (this.closed) return;
      client.subscribe(this.topic+(this.host?"/phone":"/host"),{qos:0},err=>{
        if(err) {this.fail();return;}
        this.pulse();
        this.timer=window.setInterval(()=>this.pulse(),500);
      });
    });
    this.timeout=window.setTimeout(()=>{if(this.status!=="online")this.fail();},120000);
  }
  private pulse() {
    if(this.closed)return;
    const now=performance.now();
    if(this.status==="online" && now-this.lastSeen>5000){this.fail();return;}
    if(!this.host && !this.hostId) {void this.publish({kind:"hello",p:this.phoneId,at:now});return;}
    if(!this.phoneId || !this.hostId)return;
    const msg:Signal={kind:this.host?"welcome":"ready",h:this.hostId,p:this.phoneId,at:now};
    if(this.channel?.readyState==="open") {try{this.channel.send(JSON.stringify(msg));}catch{}}
    void this.publish(msg);
    if(this.offer && this.host && this.channel?.readyState!=="open") void this.publish({...msg,kind:"offer",sdp:this.offer});
    if(this.answer && !this.host && this.channel?.readyState!=="open") void this.publish({...msg,kind:"answer",sdp:this.answer});
  }
  private async publish(msg:Signal) {
    const key=this.key, client=this.client;
    if(this.closed||!key||!client?.connected)return;
    try {
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(msg))));
      if(!this.closed&&this.client===client&&client.connected)
        client.publish(this.topic+(this.host?"/host":"/phone"),to64(iv)+"."+to64(encrypted),{qos:0,retain:false});
    }catch{/* next heartbeat or fresh input; never queue */}
  }
  private async signal(raw:string) {
    if(this.closed||!this.key)return;
    const [iv,payload]=raw.split(".");
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(iv)},this.key,from64(payload));
    if(!this.closed) this.handle(JSON.parse(new TextDecoder().decode(plain)) as Signal,false);
  }
  private handle(msg:Signal,direct:boolean) {
    if(this.closed||!msg||typeof msg.kind!=="string")return;
    const now=performance.now();
    if(this.host&&msg.kind==="hello"&&!direct&&/^[0-9a-f]{32}$/.test(msg.p??"")&&(!this.phoneId||this.phoneId===msg.p)) {
      this.phoneId=msg.p!; this.lastSeen=now;
      if(Number.isFinite(msg.at))this.clockOffset=Math.min(this.clockOffset,now-msg.at!);
      if(this.status!=="online")this.setStatus("connecting");
      void this.publish({kind:"welcome",h:this.hostId,p:this.phoneId});
      return;
    }
    if(!this.host&&msg.kind==="welcome"&&msg.p===this.phoneId&&/^[0-9a-f]{32}$/.test(msg.h??"")&&(!this.hostId||this.hostId===msg.h)) {
      const first=!this.hostId;
      this.hostId=msg.h!;this.lastSeen=now;this.setStatus("online");
      if(first){void this.publish({kind:"ready",h:this.hostId,p:this.phoneId,at:now});}
      return;
    }
    if(!this.hostId||!this.phoneId||msg.h!==this.hostId||msg.p!==this.phoneId)return;
    if(this.host&&msg.kind==="ready") {
      this.lastSeen=now;
      if(Number.isFinite(msg.at))this.clockOffset=Math.min(this.clockOffset,now-msg.at!);
      this.setStatus("online");
      if(!this.directAttempted){this.directAttempted=true;void this.setupDirect();}
      return;
    }
    if(this.host&&msg.kind==="input"&&msg.data) {
      const p=msg.data;
      if(!Number.isSafeInteger(p.seq)||p.seq<=this.received||!Number.isFinite(p.at))return;
      const offset=now-p.at;
      this.clockOffset=Math.min(this.clockOffset,offset);
      if(offset-this.clockOffset>250)return;
      this.received=p.seq;this.lastSeen=now;this.lastPacket=now;this.setStatus("online");
      const count=(v:unknown)=>Number.isSafeInteger(v)?clamp(v,0,1e9):0;
      this.input={steer:clamp(p.steer,-1,1),throttle:clamp(p.throttle,0,1),brake:clamp(p.brake,0,1),drs:p.drs===true,pit:count(p.pit),camera:count(p.camera),reset:count(p.reset)};
      return;
    }
    if(!direct&&msg.sdp&&((!this.host&&msg.kind==="offer")||(this.host&&msg.kind==="answer")))void this.acceptDirect(msg.sdp);
  }
  private makePeer() {
    if(this.pc)return this.pc;
    const pc=this.pc=new RTCPeerConnection({iceServers: [],iceTransportPolicy:"all"});
    pc.onconnectionstatechange=()=>{if(["failed","closed","disconnected"].includes(pc.connectionState))this.dropDirect();};
    if(this.host)this.bind(pc.createDataChannel("wheel",{ordered: false, maxRetransmits: 0}));
    else pc.ondatachannel=e=>{if(e.channel.label==="wheel"&&!this.channel)this.bind(e.channel);else e.channel.close();};
    return pc;
  }
  private async setupDirect() {
    if(this.closed||!window.RTCPeerConnection||this.rtcBusy)return;
    this.rtcBusy=true;
    try {
      const pc=this.makePeer();await pc.setLocalDescription(await pc.createOffer());await gather(pc);
      if(!this.closed&&this.pc===pc&&pc.localDescription)this.offer=localDescription(pc.localDescription);
    } catch{this.dropDirect();} finally{this.rtcBusy=false;}
  }
  private async acceptDirect(sdp:RTCSessionDescriptionInit) {
    if(this.closed||!window.RTCPeerConnection||this.rtcBusy||this.pc?.remoteDescription)return;
    this.rtcBusy=true;
    try {
      const pc=this.makePeer();await pc.setRemoteDescription(localDescription(sdp));
      if(!this.host){await pc.setLocalDescription(await pc.createAnswer());await gather(pc);if(!this.closed&&this.pc===pc&&pc.localDescription)this.answer=localDescription(pc.localDescription);}
    }catch{this.dropDirect();}finally{this.rtcBusy=false;}
  }
  private bind(ch:RTCDataChannel) {
    this.channel=ch;
    ch.onclose=()=>{if(this.channel===ch)this.dropDirect();};
    ch.onerror=()=>{if(this.channel===ch)this.dropDirect();};
    ch.onmessage=e=>{if(typeof e.data==="string"&&e.data.length<1000){try{this.handle(JSON.parse(e.data),true);}catch{}}};
  }
  private dropDirect() {
    const ch=this.channel,pc=this.pc;this.channel=null;this.pc=null;this.offer=this.answer=null;
    if(ch){ch.onclose=null;ch.onerror=null;ch.close();}
    if(pc){pc.onconnectionstatechange=null;pc.close();}
  }
  send(input:WheelInput) {
    if(this.host||this.closed||this.status!=="online")return;
    const now=performance.now(),ch=this.channel;
    const direct=ch?.readyState==="open";
    const msg:Signal={kind:"input",h:this.hostId,p:this.phoneId,data:{...input,seq:++this.seq,at:now}};
    if(direct&&ch.bufferedAmount < 2048){try{ch.send(JSON.stringify(msg));return;}catch{}}
    // Keep a single in-flight encrypted packet. Never enqueue stale controller inputs.
    if(this.relayBusy||now-this.lastRelay<1000/30-1||!this.client?.connected)return;
    this.lastRelay=now;this.relayBusy=true;
    void this.publish(msg).catch(()=>{}).finally(()=>{this.relayBusy=false;});
  }
  read(now=performance.now()) {
    return this.status==="online"&&now - this.lastPacket < 250 ? this.input : null;
  }
  private fail(){if(this.closed)return;this.close();this.setStatus("offline");}
  close(){
    if(this.closed)return;this.closed=true;this.lastPacket=-Infinity;this.input=neutralWheel();
    clearTimeout(this.timeout);clearInterval(this.timer);
    const client=this.client;this.client=null;client?.end(true);this.dropDirect();
  }
}
