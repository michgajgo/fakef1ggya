import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { webcrypto } from "node:crypto";
import ts from "typescript";
Object.defineProperty(globalThis,"crypto",{value:webcrypto,configurable:true});
globalThis.window=globalThis;
const clients=new Set();
let side="host";
const relay443="wss://api.sondahub.com/mqtt";
class Client extends EventEmitter {
  constructor(url,side){super();this.url=url;this.side=side;this.connected=false;this.topics=new Set();clients.add(this);
    // Model distinct networks: each has a different reachable primary, only 443 is shared.
    if(url===relay443 || (side==="host"?url.includes("emqx"):url.includes("hivemq")))setTimeout(()=>{this.connected=true;this.emit("connect");},5);
  }
  subscribe(topic,opts,cb){this.topics.add(topic);cb(null);}
  publish(topic,raw){for(const other of clients)if(other.connected&&other.url===this.url&&other.topics.has(topic))queueMicrotask(()=>other.emit("message",topic,Buffer.from(raw)));}
  end(){this.connected=false;clients.delete(this);}
}
globalThis.__wheelMqtt={connect:(url)=>new Client(url,side)};
const src=readFileSync(new URL("../src/lib/phoneWheel.ts",import.meta.url),"utf8");
const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace('await import("mqtt")','({default:globalThis.__wheelMqtt})');
const {PhoneWheel,makeWheelCode,normalizeWheelCode,neutralWheel}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const until=async(fn,ms=5000)=>{const end=Date.now()+ms;while(!fn()){assert.ok(Date.now()<end,"pairing deadline");await new Promise(r=>setTimeout(r,15));}};
assert.match(makeWheelCode(),/^\d{6}$/);
assert.equal(normalizeWheelCode("00 1234abc"),"001234");
const host=new PhoneWheel("001234",true);
let phone;
try{
 await until(()=>[...clients].filter(c=>c.side==="host").length===3);
 side="phone";phone=new PhoneWheel("001234",false);
 await until(()=>host.verifyCode&&phone.verifyCode);
 assert.equal(host.verifyCode,phone.verifyCode);
 assert.notEqual(host.status,"online");
 phone.send({...neutralWheel(),throttle:1});
 assert.equal(host.read(),null);
 host.approve();
 await until(()=>host.status==="online"&&phone.status==="online");
 phone.send({...neutralWheel(),steer:.4,throttle:1});
 await until(()=>host.read()?.throttle===1);
 assert.equal(host.read().steer,.4);
 let rumble=null;
 phone.onHaptic=(strength,impact)=>{rumble={strength,impact};};
 host.haptic(.8,true);
 await until(()=>rumble!==null);
 assert.deepEqual(rumble,{strength:.8,impact:true});
 // Rapid updates must preserve the latest requested angle, not the first buffered angle.
 for(let i=0;i<20;i++)phone.send({...neutralWheel(),steer:i/20});
 await until(()=>host.read()?.steer===.95);
 phone.stopInput();
 await new Promise(r=>setTimeout(r,280));
 assert.equal(host.read(),null);
 console.log("six-digit ECDH pairing, separate simulated networks via port 443, verified approval, input and timeout passed");
}finally{host.close();phone?.close();delete globalThis.__wheelMqtt;}
