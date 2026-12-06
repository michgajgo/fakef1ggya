// Encrypted Internet relay works across Wi-Fi/mobile networks. Local WebRTC is an optional fast path.
import type { MqttClient } from "mqtt";
export type WheelStatus = "waiting" | "connecting" | "online" | "offline";
export type WheelInput = { steer: number; throttle: number; brake: number; drs: boolean; pit: number; camera: number; reset: number };
export const neutralWheel = (): WheelInput => ({ steer: 0, throttle: 0, brake: 0, drs: false, pit: 0, camera: 0, reset: 0 });
export const normalizeWheelCode = (s: string) => s.replace(/[^0-9]/g, "").slice(0, 6);
export function makeWheelCode() {
  let n: number;
  do { n = crypto.getRandomValues(new Uint32Array(1))[0]; } while (n >= 4294000000);
  return String(n % 1000000).padStart(6, "0");
}
const sessionId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");
export const wheelLink = (code: string) => new URL(import.meta.env.BASE_URL + "controller#" + code, location.origin).href;
const brokers = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt", "wss://api.sondahub.com/mqtt"];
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
type Signal = { kind: string; vibration?: { id: number; strength: number; impact: boolean }; pub?: string; h?: string; p?: string; sdp?: RTCSessionDescriptionInit; data?: WheelInput & {seq: number; at: number}; at?: number };
export class PhoneWheel {
  status: WheelStatus = "waiting";
  input = neutralWheel();
  lastPacket = -Infinity;
  onStatus?: (s: WheelStatus) => void;
  onHaptic?: (strength: number, impact: boolean) => void;
  private vibrationId = 0;
  private receivedVibration = 0;
  private lastDirectSend = -Infinity;
  private latestInput: WheelInput | null = null;
  private flushTimer = 0;
  onVerify?: (code: string) => void;
  verifyCode = "";
  private approved = false;
  private keys: CryptoKeyPair | null = null;
  private pub = "";
  private deriving = false;
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private clients = new Set<MqttClient>();
  private subscribed = new Set<MqttClient>();
  private active: MqttClient | null = null;
  private activeSeen = -Infinity;
  private closed = false;
  private timer = 0;
  private timeout = 0;
  private key: CryptoKey | null = null;
  private topic = "";
  private hostId = "";
  private phoneId = "";
  private lastSeen = -Infinity;
  private clockOffset = new Map<MqttClient | "direct", number>();
  onInput?: () => void;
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
    if (!/^\d{6}$/.test(this.code) || !crypto.subtle) throw Error("unsupported");
    this.keys = await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
    this.pub = to64(new Uint8Array(await crypto.subtle.exportKey("raw",this.keys.publicKey)));
    this.topic = "airgrid-f1/wheel-v3/" + this.code;
    if (this.host) this.hostId = sessionId(); else this.phoneId = sessionId();
    const { default: mqtt } = await import("mqtt");
    if(this.closed)return;
    // Both devices try all discovery paths, so a different first successful broker
    // cannot split the room. Only the chosen shared path carries high-rate input.
    for(const url of brokers) {
      const client=mqtt.connect(url,{clean:true,reconnectPeriod:3000,connectTimeout:6500,keepalive:15,queueQoSZero: false});
      this.clients.add(client);
      client.on("error",()=>{});
      client.on("close",()=>{this.subscribed.delete(client);if(this.active===client)this.active=null;});
      client.on("message",(topic,bytes)=>{
        if(topic===this.topic+(this.host?"/phone":"/host")&&bytes.length<48000)
          void this.signal(bytes.toString(),client).catch(()=>{});
      });
      client.on("connect",()=>{
        if(this.closed)return;
        client.subscribe(this.topic+(this.host?"/phone":"/host"),{qos:0},err=>{
          if(err||this.closed)return;
          this.subscribed.add(client);this.pulse();
        });
      });
    }
    this.timer=window.setInterval(()=>this.pulse(),750);
    this.timeout=window.setTimeout(()=>{if(this.status!=="online")this.fail();},180000);
  }
  private pulse() {
    if(this.closed)return;
    const now=performance.now();
    if(this.status==="online" && now-this.lastSeen>6000){this.fail();return;}
    if(!this.host && !this.key) {this.discovery({kind:"hello",p:this.phoneId,pub:this.pub});return;}
    if(this.host && this.phoneId && !this.approved) {
      this.discovery({kind:"welcome",h:this.hostId,p:this.phoneId,pub:this.pub});return;
    }
    if(!this.key || !this.phoneId || !this.hostId)return;
    if(this.host && this.approved && this.status!=="online") {
      void this.publish({kind:"approved",h:this.hostId,p:this.phoneId,at:now});
      return;
    }
    if(!this.approved)return;
    const msg:Signal={kind:this.host?"welcome":"ready",h:this.hostId,p:this.phoneId,at:now};
    if(this.channel?.readyState==="open"){try{this.channel.send(JSON.stringify(msg));}catch{}}
    void this.publish(msg);
    if(this.offer && this.host && this.channel?.readyState!=="open")void this.publish({...msg,kind:"offer",sdp:this.offer});
    if(this.answer && !this.host && this.channel?.readyState!=="open")void this.publish({...msg,kind:"answer",sdp:this.answer});
  }
  private discovery(msg:Signal) {
    const raw=JSON.stringify(msg);
    for(const client of this.subscribed)if(client.connected)
      client.publish(this.topic+(this.host?"/host":"/phone"),raw,{qos:0,retain:false});
  }
  private async derive(pub:string) {
    if(this.deriving||this.key||!this.keys)return;
    this.deriving=true;
    try {
      const raw=from64(pub);
      if(raw.length!==65)throw Error("public key");
      const peer=await crypto.subtle.importKey("raw",raw,{name:"ECDH",namedCurve:"P-256"},false,[]);
      const secret=await crypto.subtle.deriveBits({name:"ECDH",public:peer},this.keys.privateKey,256);
      const material=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveBits","deriveKey"]);
      const salt=new TextEncoder().encode("FakeF1-wheel-v3/"+this.code+"/"+this.hostId+"/"+this.phoneId);
      const params={name:"HKDF",hash:"SHA-256",salt};
      const key=await crypto.subtle.deriveKey({...params,info:new TextEncoder().encode("controls")},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
      const check=await crypto.subtle.deriveBits({...params,info:new TextEncoder().encode("verify")},material,32);
      if(this.closed)return;
      this.key=key;
      this.verifyCode=String(new DataView(check).getUint32(0)%1000000).padStart(6,"0");
      this.onVerify?.(this.verifyCode);
      this.setStatus("connecting");
      this.pulse();
    }catch{this.fail();}finally{this.deriving=false;}
  }
  approve() {
    if(!this.host||!this.key||this.closed||!this.verifyCode)return;
    this.approved=true;this.lastSeen=performance.now();this.pulse();
  }
  private async publish(msg:Signal, _inputOnly=false) {
    const key=this.key;
    if(this.closed||!key)return;
    try {
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(msg))));
      if(this.closed)return;
      const data=to64(iv)+"."+to64(encrypted);
      // Encrypt once; race the reachable relay paths rather than relying on a possibly stalled broker.
      const clients=[...this.subscribed];
      for(const client of clients) if(client.connected)
        client.publish(this.topic+(this.host?"/host":"/phone"),data,{qos:0,retain:false});
    }catch{/* next heartbeat or fresh input; never queue */}
  }
  private async signal(raw:string,client:MqttClient) {
    if(this.closed)return;
    if(raw.startsWith("{")) {
      if(raw.length>1200||this.approved)return;
      const msg=JSON.parse(raw) as Signal;
      if(typeof msg.pub!=="string"||msg.pub.length>100)return;
      if(this.host&&msg.kind==="hello"&&/^[0-9a-f]{32}$/.test(msg.p??"")&&(!this.phoneId||this.phoneId===msg.p)) {
        this.phoneId=msg.p!;this.discovery({kind:"welcome",h:this.hostId,p:this.phoneId,pub:this.pub});
        await this.derive(msg.pub);
      } else if(!this.host&&msg.kind==="welcome"&&msg.p===this.phoneId&&/^[0-9a-f]{32}$/.test(msg.h??"")&&(!this.hostId||this.hostId===msg.h)) {
        this.hostId=msg.h!;await this.derive(msg.pub);
      }
      return;
    }
    if(!this.key)return;
    const [iv,payload]=raw.split(".");
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(iv)},this.key,from64(payload));
    if(this.closed)return;
    const msg=JSON.parse(new TextDecoder().decode(plain)) as Signal;
    if(msg.h!==this.hostId||msg.p!==this.phoneId)return;
    // Prefer a path on which the peer has actually sent authenticated traffic.
    // Keep the active path until it disconnects, then select the next heartbeat.
    if(!this.active?.connected||performance.now()-this.activeSeen>2200)this.active=client;
    if(this.active===client)this.activeSeen=performance.now();
    if(!this.host&&msg.kind==="approved") {
      this.approved=true;this.lastSeen=performance.now();this.setStatus("online");this.pulse();return;
    }
    if(this.approved)this.handle(msg,false,client);
  }
  private handle(msg:Signal,direct:boolean,client?:MqttClient) {
    if(this.closed||!msg||typeof msg.kind!=="string")return;
    const now=performance.now();
    if(!this.approved)return;
    if(!this.host&&msg.kind==="welcome"&&msg.h===this.hostId&&msg.p===this.phoneId) {
      this.lastSeen=now;this.setStatus("online");return;
    }
    if(!this.hostId||!this.phoneId||msg.h!==this.hostId||msg.p!==this.phoneId)return;
    if(!this.host&&msg.kind==="haptic"&&msg.vibration) {
      const v=msg.vibration;
      if(Number.isSafeInteger(v.id)&&v.id>this.receivedVibration&&Number.isFinite(v.strength)) {
        this.receivedVibration=v.id; this.onHaptic?.(clamp(v.strength,0,1),v.impact===true);
      }
      return;
    }
    if(this.host&&msg.kind==="ready") {
      this.lastSeen=now;
      const path=direct?"direct":client;
      if(path && Number.isFinite(msg.at))this.clockOffset.set(path,Math.min(this.clockOffset.get(path)??Infinity,now-msg.at!));
      this.setStatus("online");
      if(!this.directAttempted){this.directAttempted=true;void this.setupDirect();}
      return;
    }
    if(this.host&&msg.kind==="input"&&msg.data) {
      const p=msg.data;
      if(!Number.isSafeInteger(p.seq)||p.seq<=this.received||!Number.isFinite(p.at))return;
      const offset=now-p.at;
      const path=direct?"direct":client;
      if(!path)return;
      const floor=Math.min(this.clockOffset.get(path)??Infinity,offset);
      this.clockOffset.set(path,floor);
      if(offset-floor>250)return;
      this.received=p.seq;this.lastSeen=now;this.lastPacket=now;this.setStatus("online");
      const count=(v:unknown)=>Number.isSafeInteger(v)?clamp(v,0,1e9):0;
      this.input={steer:clamp(p.steer,-1,1),throttle:clamp(p.throttle,0,1),brake:clamp(p.brake,0,1),drs:p.drs===true,pit:count(p.pit),camera:count(p.camera),reset:count(p.reset)};
      this.onInput?.();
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
  haptic(strength:number,impact:boolean) {
    if(!this.host||!this.approved||this.status!=="online"||this.closed)return;
    const msg:Signal={kind:"haptic",h:this.hostId,p:this.phoneId,vibration:{id:++this.vibrationId,strength:clamp(strength,0,1),impact}};
    const ch=this.channel;
    if(ch?.readyState==="open"&&ch.bufferedAmount < 2048){try{ch.send(JSON.stringify(msg));return;}catch{}}
    void this.publish(msg,true);
  }
  stopInput() { clearTimeout(this.flushTimer); this.flushTimer=0; this.latestInput=null; }
  send(input:WheelInput) {
    if(this.host||this.closed||this.status!=="online")return;
    this.latestInput={...input};
    this.flushInput();
  }
  private flushInput() {
    if(this.closed||!this.latestInput||this.status!=="online")return;
    const now=performance.now(),ch=this.channel;
    const direct=ch?.readyState==="open"&&ch.bufferedAmount < 2048;
    const wait=direct ? 1000/120-(now-this.lastDirectSend) : 1000/60-(now-this.lastRelay);
    if(wait>1||(!direct&&this.relayBusy)) {
      if(!this.flushTimer)this.flushTimer=window.setTimeout(()=>{this.flushTimer=0;this.flushInput();},Math.max(2,Math.ceil(wait)));
      return;
    }
    if(!direct&&![...this.subscribed].some(c=>c.connected)){this.latestInput=null;return;}
    const input=this.latestInput;this.latestInput=null;
    const msg:Signal={kind:"input",h:this.hostId,p:this.phoneId,data:{...input,seq:++this.seq,at:now}};
    if(direct){try{ch.send(JSON.stringify(msg));this.lastDirectSend=now;return;}catch{}}
    if(this.relayBusy||![...this.subscribed].some(c=>c.connected))return;
    // Latest sample wins. No queue of historical steering packets.
    this.lastRelay=now;this.relayBusy=true;
    void this.publish(msg,true).finally(()=>{this.relayBusy=false;if(this.latestInput)this.flushInput();});
  }
  // UI health is deliberately separate from the strict driving watchdog.
  recentInput(now=performance.now()) { return this.status==="online" && now-this.lastPacket<850; }
  read(now=performance.now()) {
    return this.status==="online"&&now - this.lastPacket < 250 ? this.input : null;
  }
  private fail(){if(this.closed)return;this.close();this.setStatus("offline");}
  close(){
    if(this.closed)return;this.closed=true;this.lastPacket=-Infinity;this.input=neutralWheel();
    clearTimeout(this.timeout);clearInterval(this.timer);clearTimeout(this.flushTimer);this.latestInput=null;
    for(const client of this.clients)client.end(true);
    this.clients.clear();this.subscribed.clear();this.active=null;this.dropDirect();
  }
}
