// Synthesised V6 turbo-hybrid: two detuned saws through a waveshaper and a resonant low-pass,
// a noise bed for wind and tyre scrub, and a short click on gear changes.
// The shaper runs oversampled and is fed below full scale: a hard-clipped saw folds back as
// harsh inharmonic tones, worst when the microphone pulls the device to a lower sample rate.
// Shared page lifecycle: iPadOS may freeze animation frames while audio keeps running.
let pageActive = true;
export function audioForeground() { return pageActive && document.visibilityState === "visible"; }
const audioLifecycle = new Set<(active: boolean) => void>();
export function onAudioForeground(fn: (active: boolean) => void) {
  audioLifecycle.add(fn);
  return () => { audioLifecycle.delete(fn); };
}
const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function clearMediaSession() {
  // This document never owns a Now Playing session on iPadOS. Don't instantiate one
  // even to clear it. AudioContext/AudioSession interruptions still stop game output.
  if (appleMobile) return;
  const s = navigator.mediaSession;
  if (!s) return;
  for (const action of ["play", "pause", "stop", "seekbackward", "seekforward", "seekto", "nexttrack", "previoustrack", "skipad", "togglemicrophone", "togglecamera", "hangup"] as const)
    try { s.setActionHandler(action as MediaSessionAction, null); } catch { /* unsupported action */ }
  try { s.setPositionState(); } catch { /* optional */ }
  try { s.metadata = null; } catch { /* optional */ }
  try { s.playbackState = "none"; } catch { /* optional */ }
}
// Ambient game audio mixes with other apps and respects the device's silent setting.
let micOpen = false;
let micSwitchUntil = -Infinity;
let micEpoch = 0;
function micSwitching() { return performance.now() < micSwitchUntil; }
function systemInterrupted() {
  return (navigator as Navigator & { audioSession?: { state?: string } }).audioSession?.state === "interrupted";
}
function setSessionType(type: "play-and-record" | "ambient") {
  const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (s && s.type !== type) try { s.type = type; } catch { /* not allowed here */ }
}
// called by the team radio when the microphone opens and closes
export function audioSession(type: "play-and-record" | "ambient") {
  const next = type === "play-and-record";
  if (micOpen === next) { setSessionType(type); return; }
  micOpen = next;
  micSwitchUntil = performance.now() + 3000;
  setSessionType(type);
  scheduleMicRecovery();
}
const PREF = "airgrid.audioPaused";
let paused = false;
try { paused = localStorage.getItem(PREF) === "1" || sessionStorage.getItem("airgrid.audioHeld") === "1"; } catch { /* restricted storage */ }
export const soundPaused = () => paused;
const listeners = new Set<() => void>();
export function observeSound(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
const engines = new Set<EngineAudio>();
const played = new WeakSet<AudioContext>();
let ownsControls = false;
function mayPlay() { return !paused && audioForeground(); }
export function setSoundPaused(value: boolean, persist = true) {
  paused = value;
  try { if (persist) localStorage.setItem(PREF, value ? "1" : "0"); sessionStorage.setItem("airgrid.audioHeld", value ? "1" : "0"); } catch { /* private mode */ }
  if (value) releaseOutput();
  for (const fn of listeners) fn();
}
function releaseOutput() {
  ++micEpoch;
  micSwitchUntil = -Infinity;
  for (const e of engines) e.close();
  releaseClips();
  clearMediaSession(); ownsControls = false;
}
function watchContext(ctx: AudioContext) {
  let ran = ctx.state === "running";
  const running = () => {
    ran = true;
    played.add(ctx);
    if (appleMobile || ownsControls || !mayPlay()) return;
    ownsControls = true;
    // Accept pause/stop if the OS nevertheless exposes controls; never install a play handler.
    for (const a of ["pause", "stop"] as const) try { navigator.mediaSession?.setActionHandler(a, () => setSoundPaused(true)); } catch { /* optional */ }
  };
  ctx.onstatechange = function () {
    if (ctx.state === "running") running();
    else if (ran && ctx.state !== "closed" && mayPlay() && !micSwitching()) setSoundPaused(true, false);
  };
  if (ran) running();
}
// WebKit updates state before dispatching statechange. An incoming radio cue in
// that interval must not open a second output or resume the interrupted one.
function mayStartOutput() {
  if (!mayPlay()) return false;
  const interrupted = (c: AudioContext) => String(c.state) === "interrupted" || (played.has(c) && c.state === "suspended");
  if ((clipCtx && interrupted(clipCtx)) || Array.from(engines).some(e => interrupted(e.ctx))) {
    if (!micSwitching()) setSoundPaused(true, false);
    return false;
  }
  return true;
}
// Microphone route changes can temporarily suspend both existing contexts. Do not turn a
// permission/session transition into a permanent global mute. Only recover existing output,
// never create a media element or restart after a background/explicit stop.
function scheduleMicRecovery() {
  const epoch = ++micEpoch;
  for (const delay of [120, 400, 1000, 2200]) window.setTimeout(() => {
    if (epoch !== micEpoch || !mayPlay() || systemInterrupted()) return;
    for (const engine of engines) engine.recoverMicOutput();
    const ctx = clipCtx;
    if (ctx && ctx.state !== "running" && ctx.state !== "closed")
      void ctx.resume().then(() => { if (!mayPlay() || epoch !== micEpoch) {
        if (!mayPlay()) void ctx.suspend().catch(() => {});
      } }).catch(() => {});
  }, delay);
}
export function beginRaceAudioIntent() {
  // A new, explicit Start click may clear a previous lifecycle hold, not a user mute.
  if (!audioForeground()) return;
  try { if (localStorage.getItem(PREF) === "1") return; } catch { if (paused) return; }
  if (paused) setSoundPaused(false, false);
}
export class EngineAudio {
  ctx: AudioContext;
  private o1: OscillatorNode;
  private o2: OscillatorNode;
  private o3: OscillatorNode;
  private o4: OscillatorNode;
  private lp: BiquadFilterNode;
  // resonant peak over the exhaust tone: what makes a V6 sound hard-edged instead of a hum
  private rasp: BiquadFilterNode;
  // turbo whistle: only there once the revs are up and the driver is on the throttle
  private turbo: OscillatorNode;
  private turboG: GainNode;
  private turboF: BiquadFilterNode;
  private noise: AudioBufferSourceNode;
  private eng: GainNode;
  private wind: GainNode;
  private windF: BiquadFilterNode;
  private hiss: GainNode;
  private scrub: GainNode;
  private scrubF: BiquadFilterNode;
  private squeal: GainNode;
  private squealFilter: BiquadFilterNode;
  private master: GainNode;
  private crowd: GainNode;
  private rainG: GainNode;
  private rainLow: GainNode;
  private rainPatter: GainNode;
  private rainLfo: OscillatorNode;
  private rainLfoGain: GainNode;
  private muted = false;
  private ducked = false;
  private closed = false;
  // while a gear change ducks the exhaust, update() must not schedule the gain back up
  private cutUntil = 0;
  // parameter automation runs at 60 Hz: scheduling every AudioParam at 120 fps was enough
  // main-thread audio work to make phones stutter
  private lastCtl = -1;
  private lastSpatial = -Infinity;
  private readonly ambiencePanners: PannerNode[] = [];
  private readonly ambienceOffsets = [[-7, 3, 2], [7, 3, -2], [0, 7, -8]];
  // The nearest cars are heard in space too. Each has its own HRTF panner, so a car on the left
  // is heard on the left and one fifty metres back arrives quieter and behind the driver.
  private rivals: { o: OscillatorNode; f: BiquadFilterNode; g: GainNode; p: PannerNode; id: number; distance: number }[] = [];

  constructor(private readonly onClose?: () => void) {
    // the browser's default buffer: asking for the smallest one made a busy tablet underrun
    // (the crackle between notes), and the difference in latency is not audible in the car
    const ctx = (this.ctx = new AudioContext({ latencyHint: "playback" }));
    this.master = ctx.createGain();
    // the mix sits close to full scale: the old 0.6 (and the 0.55 set by level()) left the car
    // so quiet on a phone speaker that it sounded like the race had no sound at all
    this.master.gain.value = 0.9;
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = 90;
      const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 900; f.Q.value = 2.5;
      const g = ctx.createGain(); g.gain.value = 0;
      const p = ctx.createPanner();
      p.panningModel = "HRTF"; p.distanceModel = "inverse";
      p.refDistance = 8; p.maxDistance = 180; p.rolloffFactor = 1.3;
      o.connect(f).connect(g).connect(p).connect(this.master);
      o.start();
      this.rivals.push({ o, f, g, p, id: -1, distance: 0 });
    }
    // A gentle glue, not a wall. The old -12 dB / 8:1 limiter was working on almost every
    // sample, which pumped the mix and took the edge off the exhaust. This catches the peaks
    // where several sounds land together; a soft ceiling catches whatever is left.
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -9; lim.knee.value = 14; lim.ratio.value = 3; lim.attack.value = 0.012; lim.release.value = 0.3;
    // below 30 Hz a phone speaker only rattles: take it out before it eats headroom
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 30; hp.Q.value = 0.7;
    // linear up to 0.72, soft above it, so a crash on top of the engine distorts nothing
    const soft = ctx.createWaveShaper();
    const sc = new Float32Array(4096), knee = 0.72;
    for (let i = 0; i < sc.length; i++) {
      const x = (i / (sc.length - 1)) * 2 - 1, a = Math.abs(x);
      const y = a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee));
      sc[i] = x < 0 ? -y : y;
    }
    soft.curve = sc; soft.oversample = "2x";
    this.master.connect(lim).connect(hp).connect(soft).connect(ctx.destination);
    // the phone's audio can pause when the microphone opens or closes: pick it up again
    // Never fight an OS suspension by automatically resuming in onstatechange.
    engines.add(this); watchContext(ctx);

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(x * 1.8); }
    shaper.curve = curve;
    shaper.oversample = "2x";
    const drive = ctx.createGain(); drive.gain.value = 0.4; // two saws and a square sum to 2.25: keep them inside the curve
    drive.connect(shaper);
    // a narrow peak riding on top of the low-pass: the metallic rasp of the exhaust note
    this.rasp = ctx.createBiquadFilter();
    this.rasp.type = "peaking";
    this.rasp.Q.value = 2.2;
    this.rasp.gain.value = 2.0;
    this.lp = ctx.createBiquadFilter();
    this.lp.type = "lowpass";
    // a high Q here rang at the cutoff and made the note buzz like a kazoo
    this.lp.Q.value = 0.95;
    this.eng = ctx.createGain();
    this.eng.gain.value = 0;
    this.o1 = ctx.createOscillator(); this.o1.type = "sawtooth";
    this.o2 = ctx.createOscillator(); this.o2.type = "sawtooth"; this.o2.detune.value = 14;
    this.o3 = ctx.createOscillator(); this.o3.type = "square";
    const g3 = ctx.createGain(); g3.gain.value = 0.12;
    // An octave above the body note: the hard, bright edge of a V6 that a pair of saws alone
    // cannot make. Quiet enough that it adds bite without turning into a buzz.
    this.o4 = ctx.createOscillator(); this.o4.type = "sawtooth"; this.o4.detune.value = -6;
    const g4 = ctx.createGain(); g4.gain.value = 0.08;
    this.o1.connect(drive); this.o2.connect(drive); this.o3.connect(g3).connect(drive); this.o4.connect(g4).connect(drive);
    shaper.connect(this.lp).connect(this.rasp).connect(this.eng).connect(this.master);

    const noise = (this.noise = ctx.createBufferSource());
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noise.buffer = buf; noise.loop = true;
    this.windF = ctx.createBiquadFilter(); this.windF.type = "bandpass"; this.windF.Q.value = 0.6;
    this.wind = ctx.createGain(); this.wind.gain.value = 0;
    noise.connect(this.windF).connect(this.wind).connect(this.master);
    // the thin rush of air over the halo and wing mirrors, which only arrives at speed. It sits
    // higher and softer than it did: the old band around 4.8 kHz was the "쉬이익" hiss that rode
    // on top of the engine down every straight
    const hf = ctx.createBiquadFilter(); hf.type = "highpass"; hf.frequency.value = 6800; hf.Q.value = 0.5;
    this.hiss = ctx.createGain(); this.hiss.gain.value = 0;
    noise.connect(hf).connect(this.hiss).connect(this.master);
    this.scrubF = ctx.createBiquadFilter(); this.scrubF.type = "bandpass"; this.scrubF.frequency.value = 2200; this.scrubF.Q.value = 1.1;
    this.scrub = ctx.createGain(); this.scrub.gain.value = 0;
    noise.connect(this.scrubF).connect(this.scrub).connect(this.master);
    this.squealFilter = ctx.createBiquadFilter();
    this.squealFilter.type = "bandpass";
    this.squealFilter.Q.value = 8;
    this.squeal = ctx.createGain();
    this.squeal.gain.value = 0;
    noise.connect(this.squealFilter).connect(this.squeal).connect(this.master);
    const cf = ctx.createBiquadFilter(); cf.type = "lowpass"; cf.frequency.value = 700;
    this.crowd = ctx.createGain(); this.crowd.gain.value = 0;
    noise.connect(cf).connect(this.crowd).connect(this.master);
    // Rain has three parts: the high hiss of drops on the tarmac, the low body of water
    // everywhere, and a patter layer that swells and settles instead of sitting as one flat
    // shhh. The old single band sounded like a broken radio next to the engine.
    const rh = ctx.createBiquadFilter(); rh.type = "highpass"; rh.frequency.value = 900;
    const rl = ctx.createBiquadFilter(); rl.type = "lowpass"; rl.frequency.value = 4200;
    this.rainG = ctx.createGain(); this.rainG.gain.value = 0;
    noise.connect(rh).connect(rl).connect(this.rainG);
    const surround = (input: AudioNode, delay: number) => {
      const pan = ctx.createPanner();
      pan.panningModel = "HRTF"; pan.distanceModel = "inverse";
      pan.refDistance = 10; pan.maxDistance = 45; pan.rolloffFactor = 0.5;
      const decorrelate = ctx.createDelay(0.1); decorrelate.delayTime.value = delay;
      input.connect(decorrelate).connect(pan).connect(this.master);
      this.ambiencePanners.push(pan);
    };
    surround(this.rainG, 0.013);
    const rlb = ctx.createBiquadFilter(); rlb.type = "lowpass"; rlb.frequency.value = 420; rlb.Q.value = 0.7;
    this.rainLow = ctx.createGain(); this.rainLow.gain.value = 0;
    noise.connect(rlb).connect(this.rainLow).connect(this.master);
    const rpb = ctx.createBiquadFilter(); rpb.type = "bandpass"; rpb.frequency.value = 2200; rpb.Q.value = 0.6;
    this.rainPatter = ctx.createGain(); this.rainPatter.gain.value = 0;
    noise.connect(rpb).connect(this.rainPatter);
    surround(this.rainPatter, 0.031);
    const roof = ctx.createGain(); roof.gain.value = 0.32;
    this.rainPatter.connect(roof); surround(roof, 0.047);
    // slow, shallow movement: rain gets heavier and lighter as squalls pass over
    this.rainLfo = ctx.createOscillator(); this.rainLfo.frequency.value = 0.11;
    this.rainLfoGain = ctx.createGain(); this.rainLfoGain.gain.value = 0;
    this.rainLfo.connect(this.rainLfoGain).connect(this.rainPatter.gain);
    // the whistle of the turbo, heard above the exhaust rather than in it
    this.turbo = ctx.createOscillator(); this.turbo.type = "sine"; this.turbo.frequency.value = 1900;
    this.turboF = ctx.createBiquadFilter(); this.turboF.type = "bandpass"; this.turboF.Q.value = 11; this.turboF.frequency.value = 2600;
    this.turboG = ctx.createGain(); this.turboG.gain.value = 0;
    this.turbo.connect(this.turboF).connect(this.turboG).connect(this.master);
    this.o1.start(); this.o2.start(); this.o3.start(); this.o4.start(); this.turbo.start(); this.rainLfo.start(); noise.start();
  }

  resume() {
    if (this.closed || !mayStartOutput()) return;
    if (!audioForeground()) { this.pauseForBackground(); return; }
    if (!micOpen) setSessionType("ambient");
    this.level();
    if (this.ctx.state !== "running") void this.ctx.resume().then(() => {
      if (!this.closed && !audioForeground()) this.pauseForBackground();
    }).catch(() => {});
  }

  recoverMicOutput() {
    if (this.closed || !mayPlay() || systemInterrupted() || !micSwitching()) return;
    this.level();
    if (this.ctx.state !== "running") void this.ctx.resume().then(() => {
      if (!this.closed && !mayPlay()) this.pauseForBackground();
    }).catch(() => {});
  }

  // Listener axes follow the actual lens, including pitch and roll (no planar approximation).
  placeRivals(list: { id: number; x: number; y: number; z: number; speed: number; throttle: number }[],
    x: number, y: number, z: number, fx: number, fy: number, fz: number, ux: number, uy: number, uz: number) {
    if (!audioForeground() || this.ctx.state !== "running") return;
    const t = this.ctx.currentTime;
    const dt = t - this.lastSpatial;
    if (dt < 1 / 60) return;
    this.lastSpatial = t;
    const l = this.ctx.listener;
    const rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
    for (let i = 0; i < this.ambiencePanners.length; i++) {
      const p = this.ambiencePanners[i], [ox, oy, oz] = this.ambienceOffsets[i];
      const px = x + rx * ox + ux * oy + fx * oz;
      const py = y + ry * ox + uy * oy + fy * oz;
      const pz = z + rz * ox + uz * oy + fz * oz;
      if (p.positionX) { p.positionX.setTargetAtTime(px, t, 0.045); p.positionY.setTargetAtTime(py, t, 0.045); p.positionZ.setTargetAtTime(pz, t, 0.045); }
      else p.setPosition(px, py, pz);
    }
    if (l.positionX) {
      l.positionX.setTargetAtTime(x, t, 0.02); l.positionY.setTargetAtTime(y, t, 0.02); l.positionZ.setTargetAtTime(z, t, 0.02);
      l.forwardX.setTargetAtTime(fx, t, 0.02); l.forwardY.setTargetAtTime(fy, t, 0.02); l.forwardZ.setTargetAtTime(fz, t, 0.02);
      l.upX.setTargetAtTime(ux, t, 0.02); l.upY.setTargetAtTime(uy, t, 0.02); l.upZ.setTargetAtTime(uz, t, 0.02);
    } else {
      l.setPosition(x, y, z); l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
    // A rival crossing the top-three selection order must not borrow another car's pitch/position.
    for (const v of this.rivals) if (!list.some((c) => c.id === v.id)) v.id = -1;
    for (const v of this.rivals) {
      const c = v.id < 0 ? list.find((c) => !this.rivals.some((other) => other.id === c.id)) : list.find((c) => c.id === v.id);
      if (!c) { v.g.gain.setTargetAtTime(0, t, 0.12); continue; }
      const distance = Math.hypot(c.x - x, c.y - y, c.z - z);
      const delta = distance - v.distance;
      const radial = v.id === c.id && dt < 0.12 && Math.abs(delta) < dt * 120 ? Math.max(-45, Math.min(45, delta / dt)) : 0;
      if (v.id !== c.id) { v.g.gain.cancelScheduledValues(t); v.g.gain.setValueAtTime(0, t); }
      v.id = c.id;
      v.distance = distance;
      if (v.p.positionX) {
        v.p.positionX.setTargetAtTime(c.x, t, 0.02); v.p.positionY.setTargetAtTime(c.y, t, 0.02); v.p.positionZ.setTargetAtTime(c.z, t, 0.02);
      } else v.p.setPosition(c.x, c.y, c.z);
      const d = Math.max(6, distance);
      v.o.frequency.setTargetAtTime((52 + c.speed * 2.4 + c.throttle * 46) * 343 / (343 + radial), t, 0.06);
      v.f.frequency.setTargetAtTime(420 + c.throttle * 2100 + c.speed * 7, t, 0.08);
      v.g.gain.setTargetAtTime(0.085 * Math.min(1, 16 / d) * (0.35 + 0.65 * c.throttle), t, 0.09);
    }
  }

  update(rpm: number, throttle: number, speed: number, slip: number, crowd: number, brake: number, wetness: number) {
    if (this.closed || this.ctx.state !== "running" || !mayPlay()) return;
    const t = this.ctx.currentTime;
    if (t - this.lastCtl < 1 / 60) return;
    this.lastCtl = t;
    const f = (rpm / 60) * 3; // 6 cylinders, 3 firings per revolution
    this.o1.frequency.setTargetAtTime(f / 2, t, 0.02);
    this.o2.frequency.setTargetAtTime(f / 2, t, 0.02);
    this.o3.frequency.setTargetAtTime(f / 4, t, 0.02);
    this.o4.frequency.setTargetAtTime(f, t, 0.02);
    // open the filter further up the revs than before: the old 4 kHz ceiling at full throttle
    // filed the top off the note and made it sound muffled through a phone speaker
    this.lp.frequency.setTargetAtTime(620 + throttle * 3200 + rpm * 0.12, t, 0.04);
    // the rasp sits an octave and a half above the firing frequency and climbs with the revs
    this.rasp.frequency.setTargetAtTime(380 + f * 1.7, t, 0.05);
    // a gear change owns the gain for a moment, so the cut is heard instead of being
    // overwritten by the next frame's target and smeared into a wobble
    // the exhaust is the sound of the game: idle is clearly audible and full throttle is loud
    if (t >= this.cutUntil) this.eng.gain.setTargetAtTime(0.2 + throttle * 0.34, t, 0.05);
    this.windF.frequency.setTargetAtTime(180 + Math.min(90, speed) * 4.5, t, 0.1);
    this.wind.gain.setTargetAtTime(Math.min(0.045, (speed / 95) ** 2 * 0.045), t, 0.18);
    this.hiss.gain.setTargetAtTime(0, t, 0.3);
    // tyre scrub: a band that rises with the slide, so a lock-up is a squeal and a small slip is a hiss
    // a wide, soft band: a narrow high-Q peak here squealed like an electrical hiss when the
    // tyres slid a little on every corner
    // a lower, wider band and a gentler level: the old narrow 1.2–2.7 kHz peak was the sharp
    // "쉬익" that appeared on every small slide, not just a real lock-up
    this.scrubF.frequency.setTargetAtTime(600 + Math.min(1, slip) * 750, t, 0.1);
    this.scrub.gain.setTargetAtTime(Math.min(0.065, Math.max(0, slip - 0.16) ** 2 * 0.10), t, 0.08);
    // only a genuinely hard stop squeals, and it is quieter than it was
    const hardBrake = Math.max(0, brake - 0.75) * Math.min(1, Math.max(0, speed - 18) / 40);
    this.squealFilter.frequency.setTargetAtTime(1400 + 900 * hardBrake, t, 0.06);
    this.squeal.gain.setTargetAtTime(hardBrake * (0.08 + 0.05 * wetness), t, 0.08);
    this.crowd.gain.setTargetAtTime(crowd * 0.14, t, 0.3);
    // turbo: spools in above ~7000 rpm and only sings while the throttle is down
    const spool = Math.max(0, Math.min(1, (rpm - 7000) / 5500));
    this.turbo.frequency.setTargetAtTime(1100 + spool * 2100, t, 0.12);
    this.turboF.frequency.setTargetAtTime(1100 + spool * 2100, t, 0.12);
    this.turboG.gain.setTargetAtTime(spool * throttle * 0.018, t, 0.1);
  }

  // Ignition: the starter turns the engine over, then it catches with a short rev before the
  // idle settles. Played once when the sound is first unlocked, so the grid is not silent.
  startup() {
    const ctx = this.ctx, t = ctx.currentTime;
    // starter motor: a low, dry grind
    const grind = ctx.createOscillator();
    grind.type = "sawtooth";
    const grindF = ctx.createBiquadFilter(); grindF.type = "lowpass"; grindF.frequency.value = 900;
    const grindG = ctx.createGain();
    grind.frequency.setValueAtTime(48, t);
    grind.frequency.linearRampToValueAtTime(80, t + 0.35);
    grindG.gain.setValueAtTime(0.0001, t);
    grindG.gain.linearRampToValueAtTime(0.22, t + 0.08);
    grindG.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    grind.connect(grindF).connect(grindG).connect(this.master);
    grind.start(t); grind.stop(t + 0.6);
    // it catches: a short blip of revs, then it drops to idle under the normal engine tone
    const rev = ctx.createOscillator();
    rev.type = "sawtooth";
    const revF = ctx.createBiquadFilter(); revF.type = "lowpass"; revF.frequency.value = 1800;
    const revG = ctx.createGain();
    rev.frequency.setValueAtTime(180, t + 0.4);
    rev.frequency.exponentialRampToValueAtTime(560, t + 0.62);
    rev.frequency.exponentialRampToValueAtTime(320, t + 1.25);
    revG.gain.setValueAtTime(0.0001, t + 0.4);
    revG.gain.linearRampToValueAtTime(0.3, t + 0.52);
    revG.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    rev.connect(revF).connect(revG).connect(this.master);
    rev.start(t + 0.4); rev.stop(t + 1.35);
    setTimeout(() => { try { grind.disconnect(); grindF.disconnect(); grindG.disconnect(); rev.disconnect(); revF.disconnect(); revG.disconnect(); } catch { /* gone */ } }, 2200);
  }

  // A gear change is marked by a short, soft ignition blip and nothing else. The exhaust gain is
  // left running: ducking it for 0.11 s made the engine sound stop and start on every upshift.
  shift() {
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
    o.type = "square";
    o.frequency.setValueAtTime(104, t);
    o.frequency.exponentialRampToValueAtTime(54, t + 0.07);
    f.type = "lowpass"; f.frequency.value = 850;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    o.connect(f).connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.12);
    o.onended = () => { o.disconnect(); f.disconnect(); g.disconnect(); };
    this.cutUntil = 0;
  }

  // the recorded "박스 박스" radio call. It belongs to the driver's own voice command only
  boxBox() {
    if (this.muted) return;
    playBoxBox(false);
  }

  // the engineer's radio sting that plays with a weather alert
  weatherRadio() {
    if (this.muted) return;
    playWeatherRadio();
  }

  thud(power: number) {
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = "triangle"; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.25);
    g.gain.setValueAtTime(Math.min(0.6, power), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.32);
    // every impact has a scrape of bodywork on tarmac under the thump
    if (power > 0.25) this.hit(power);
  }

  beep(high: boolean) {
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = "sine"; o.frequency.value = high ? 1320 : 660;
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + (high ? 0.5 : 0.18));
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.55);
  }

  radioCue() {
    if (this.ctx.state !== "running" || this.muted) return;
    const t = this.ctx.currentTime;
    const tone = this.ctx.createOscillator(), gain = this.ctx.createGain();
    tone.type = "sine";
    tone.frequency.setValueAtTime(890, t);
    tone.frequency.setValueAtTime(1170, t + 0.08);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.32, t + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    tone.connect(gain).connect(this.master);
    tone.start(t);
    tone.stop(t + 0.19);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
  }

  setRain(level: number) {
    const t = this.ctx.currentTime, k = Math.max(0, Math.min(1, level));
    this.rainG.gain.setTargetAtTime(k * 0.075, t, 0.5);
    this.rainLow.gain.setTargetAtTime(k * 0.05, t, 0.6);
    this.rainPatter.gain.setTargetAtTime(k * 0.016, t, 0.5);
    // no movement at all when it is dry, or the LFO alone would leave a faint patter playing
    this.rainLfoGain.gain.setTargetAtTime(k * 0.008, t, 0.5);
  }

  // Distant thunder: a few low rolls offset from the flash, with the closest strike adding a
  // sharp crack on top. Everything is built from the shared noise buffer and torn down again.
  thunder(power = 0.7, delay = 0.9) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    // A close strike gets a sharp crack and a sub-bass boom on top of the rolling noise, so the
    // thunder that follows the flash has a hit at the front instead of only a distant rumble.
    if (power > 0.7) {
      const crack = ctx.createBiquadFilter();
      crack.type = "highpass"; crack.frequency.value = 850;
      const cg = ctx.createGain();
      this.noise.connect(crack).connect(cg).connect(this.master);
      cg.gain.setValueAtTime(0, t0);
      cg.gain.linearRampToValueAtTime(0.26 * power, t0 + 0.012);
      cg.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.36);
      const sub = ctx.createOscillator(); sub.type = "sine";
      sub.frequency.setValueAtTime(62, t0);
      sub.frequency.exponentialRampToValueAtTime(28, t0 + 1.1);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.0001, t0);
      sg.gain.linearRampToValueAtTime(0.20 * power, t0 + 0.07);
      sg.gain.exponentialRampToValueAtTime(0.0008, t0 + 1.3);
      sub.connect(sg).connect(this.master);
      sub.start(t0); sub.stop(t0 + 1.35);
      setTimeout(() => {
        try { cg.disconnect(); crack.disconnect(); sg.disconnect(); sub.disconnect(); } catch { /* already gone */ }
      }, 4200);
    }
    const rolls = 2 + Math.floor(Math.random() * 3);
    for (let k = 0; k < rolls; k++) {
      const t = t0 + k * (0.16 + Math.random() * 0.3);
      const f = ctx.createBiquadFilter();
      f.type = "lowpass"; f.frequency.value = 180 + Math.random() * 220; f.Q.value = 0.7;
      const g = ctx.createGain();
      const peak = (0.16 + Math.random() * 0.12) * Math.min(1, power);
      this.noise.connect(f).connect(g).connect(this.master);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.06);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 1.4 + Math.random() * 1.6);
      setTimeout(() => { try { g.disconnect(); f.disconnect(); } catch { /* already gone */ } }, 4200);
    }
  }

  mute(m: boolean) { this.muted = m; this.level(); }

  // quieter while the engineer talks, so the voice stays clear
  duck(on: boolean) { this.ducked = on; this.level(); }

  // bodywork grinding along the road after a hit
  private hit(power: number) {
    const ctx = this.ctx, t = ctx.currentTime;
    const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = 320; f.Q.value = 0.9;
    const g = ctx.createGain();
    this.noise.connect(f).connect(g).connect(this.master);
    g.gain.setValueAtTime(0.12 * Math.min(1, power), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    setTimeout(() => { try { g.disconnect(); f.disconnect(); } catch { /* already gone */ } }, 600);
  }

  private pauseForBackground() {
    if (this.closed || this.ctx.state === "closed") return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.value = 0; // The OS may suspend before another audio quantum applies automation.
    this.master.gain.setValueAtTime(0, t);
    void this.ctx.suspend().catch(() => {});
  }

  private level() {
    if (this.closed) return;
    if (!audioForeground()) { this.pauseForBackground(); return; }
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.ducked ? 0.3 : 0.85, this.ctx.currentTime, this.ducked ? 0.08 : 0.25);
  }

  close() {
    if (this.closed) return;
    this.pauseForBackground();
    this.closed = true;
    engines.delete(this);
    for (const src of [this.o1,this.o2,this.o3,this.o4,this.turbo,this.rainLfo,this.noise,...this.rivals.map(r => r.o)]) {
      try { src.stop(); src.disconnect(); } catch { /* already stopped */ }
    }
    this.master.disconnect(); this.onClose?.();
    this.ctx.onstatechange = null;
    void this.ctx.close().catch(() => {});
    stopRadioAudio();
    clearMediaSession();
  }
}

// ---------- recorded clips (public/audio): the intro theme and the radio calls
// Decoded and played through Web Audio, never as <audio> elements. On iPhone/iPad every playing
// media element registers the page as a "Now Playing" track: the lock screen and Control Centre
// showed the site as a frozen 0:01 track with a seek bar and skip buttons. Web Audio does not
// register there, and it is also the only way iOS honours a volume fade (element volume is
// read-only on iOS).
const BASE = `${import.meta.env.BASE_URL}audio/`;
let clipCtx: AudioContext | null = null;
function clipContext() {
  if (!clipCtx) {
    if (!mayPlay()) return null;
    try { clipCtx = new AudioContext({ latencyHint: "playback" }); watchContext(clipCtx); } catch { return null; }
  }
  return clipCtx;
}
const clipBuffers = new Map<string, Promise<AudioBuffer | null>>();
const files = new Map<string, Promise<ArrayBuffer | null>>();
function preload(name: string) {
  let bytes = files.get(name);
  if (!bytes) {
    bytes = fetch(BASE + name).then(r => { if (!r.ok) throw Error(); return r.arrayBuffer(); }).catch(() => { if (files.get(name) === bytes) files.delete(name); return null; });
    files.set(name, bytes);
  }
  return bytes;
}
function loadClip(name: string) {
  const ctx = clipContext();
  if (!ctx) return Promise.resolve(null);
  let p = clipBuffers.get(name);
  if (!p) {
    p = preload(name)
      // callback form: older WebKit has no promise-returning decodeAudioData
      .then((data) => { if (!data) throw Error(); return new Promise<AudioBuffer>((res, rej) => ctx.decodeAudioData(data.slice(0), res, rej)); })
      .catch(() => { if (clipBuffers.get(name) === p) clipBuffers.delete(name); return null; });
    clipBuffers.set(name, p);
  }
  return p;
}
function wakeClips() {
  if (!mayStartOutput()) return null;
  const ctx = clipContext();
  if (!ctx || !audioForeground()) return null;
  if (!micOpen) setSessionType("ambient");
  if (ctx.state !== "running") void ctx.resume().then(() => {
    if (!audioForeground()) void ctx.suspend().catch(() => {});
  }).catch(() => {});
  return ctx;
}

let musicGain: GainNode | null = null;
let musicSrc: AudioBufferSourceNode | null = null;
let musicWanted = false;
// the level the theme is being faded to: the race at Silverstone keeps it under the engine
let musicLevel = 0.8;
let musicFile = "f1-intro.mp3";
let disarm: (() => void) | undefined;
// bumped every time the theme is started or faded, so an older fade stops touching the volume
let musicEpoch = 0;
// v2: a stale "off" from an earlier visit kept the theme silent for good, which is exactly what
// "there is no sound when the game starts" looks like. The key moved so everyone hears it again.
const MUSIC_PREF = "airgrid.music2";
const GESTURES = ["pointerdown", "touchstart", "keydown"];

// the home screen's speaker button: remembered on this device
export function musicOn() {
  if (paused) return false;
  try { return localStorage.getItem(MUSIC_PREF) !== "off"; } catch { return true; }
}

export function setMusicOn(on: boolean) {
  try { localStorage.setItem(MUSIC_PREF, on ? "on" : "off"); } catch { /* private mode */ }
  if (on) { setSoundPaused(false); startMusic(); }
  else { stopMusic(0); releaseIdleClips(); }
}

function musicSounding() {
  return Boolean(musicSrc && clipCtx?.state === "running");
}

export function startMusic(level = 0.8, file = "f1-intro.mp3") {
  if (musicFile !== file) { ++musicEpoch; killMusic(); musicFile = file; }
  musicLevel = Math.max(0, Math.min(0.8, level));
  musicWanted = true;
  if (!musicOn() || !mayPlay()) return;
  musicEpoch++;
  playMusic();
  // Browsers only allow sound after a tap or a key. Keep listening until the theme is actually
  // playing: the first gesture often lands while the clip is still downloading.
  if (!disarm && !musicSounding()) {
    const unlock = (e: Event) => {
      if (!e.isTrusted || !mayPlay()) return;
      playMusic();
      if (musicSounding() || !musicWanted) {
        disarm?.();
      }
    };
    for (const ev of GESTURES) window.addEventListener(ev, unlock, { passive: true });
    disarm = () => { for (const ev of GESTURES) window.removeEventListener(ev, unlock); disarm = undefined; };
  }
}

function rampMusic(ctx: AudioContext, g: GainNode, to: number, seconds: number) {
  const t = ctx.currentTime;
  g.gain.cancelScheduledValues(t);
  g.gain.setValueAtTime(g.gain.value, t);
  g.gain.linearRampToValueAtTime(to, t + seconds);
}

function playMusic() {
  if (!musicWanted || !audioForeground()) return;
  const ctx = wakeClips();
  if (!ctx) return;
  const epoch = musicEpoch;
  void loadClip(musicFile).then((buf) => {
    if (!buf || epoch !== musicEpoch || !musicWanted || !mayPlay() || ctx !== clipCtx) return;
    if (!musicGain) {
      musicGain = ctx.createGain();
      musicGain.gain.value = 0;
      musicGain.connect(ctx.destination);
    }
    if (!musicSrc) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(musicGain);
      src.start();
      musicSrc = src;
    }
    // ease in over a second instead of a blast, from wherever the level is now
    rampMusic(ctx, musicGain, musicLevel, 1.2);
    if (ctx.state === "running") disarm?.();
  });
}

function killMusic() {
  const src = musicSrc;
  musicSrc = null;
  if (src) try { src.stop(); src.disconnect(); } catch { /* already stopped */ }
  if (musicGain && clipCtx) { musicGain.gain.cancelScheduledValues(clipCtx.currentTime); musicGain.gain.value = 0; }
}

// the race screen has appeared: the theme eases away under the engine noise and stays off.
// A long, smooth fade (2.6 s, eased at both ends) so it never cuts out mid-phrase.
export function stopMusic(fadeMs = 2600) {
  disarm?.();
  // The credits track is several minutes long; don't retain its decoded buffer after leaving.
  if (musicFile === "dragon-fish.mp3") { clipBuffers.delete(musicFile); files.delete(musicFile); }
  const ctx = clipCtx, g = musicGain, src = musicSrc;
  // a second call while the fade runs keeps the first one going
  if (!musicWanted && src && fadeMs > 0) return;
  musicWanted = false;
  const epoch = ++musicEpoch;
  if (!ctx || !g || !src) { releaseIdleClips(); return; }
  if (!audioForeground() || fadeMs <= 0 || ctx.state !== "running") { killMusic(); releaseIdleClips(); return; }
  const t = ctx.currentTime, v0 = g.gain.value, n = 48, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i / (n - 1); curve[i] = v0 * (1 - x * x * (3 - 2 * x)); }
  g.gain.cancelScheduledValues(t);
  try { g.gain.setValueCurveAtTime(curve, t, fadeMs / 1000); }
  catch { g.gain.setValueAtTime(v0, t); g.gain.linearRampToValueAtTime(0, t + fadeMs / 1000); }
  setTimeout(() => { if (epoch === musicEpoch && musicSrc === src) { killMusic(); releaseIdleClips(); } }, fadeMs + 60);
}

// The radio calls get their own compressed mix: louder and clearer than the engine.
let radioIn: AudioNode | null = null;
const radioPlaying = new Set<AudioBufferSourceNode>();
function radioBus(ctx: AudioContext) {
  if (!radioIn) {
    const eq = ctx.createBiquadFilter();
    eq.type = "peaking"; eq.frequency.value = 1800; eq.Q.value = 0.85; eq.gain.value = 2.5;
    const gain = ctx.createGain();
    gain.gain.value = 2.0;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8; limiter.knee.value = 6; limiter.ratio.value = 12;
    limiter.attack.value = 0.003; limiter.release.value = 0.14;
    eq.connect(gain).connect(limiter).connect(ctx.destination);
    radioIn = eq;
  }
  return radioIn;
}

// Called directly on the start button: unlocks the clip context and decodes the calls ahead.
export function prepareRadioAudio() {
  if (!mayPlay()) return;
  void preload("box-box.mp3"); void preload("weather-radio.mp3");
}
let radioEpoch = 0;
let pendingRadio = 0;
function releaseIdleClips() {
  if (musicSrc || (musicWanted && musicOn()) || pendingRadio || radioPlaying.size) return;
  releaseClips();
  if (!engines.size) { clearMediaSession(); ownsControls = false; }
}
export function stopRadioAudio() {
  radioEpoch++;
  for (const src of radioPlaying) try { src.stop(); src.disconnect(); } catch { /* already stopped */ }
  radioPlaying.clear();
}
function playRadioClip(name: string) {
  const ctx = wakeClips();
  if (!ctx) return;
  const epoch = radioEpoch;
  ++pendingRadio;
  void loadClip(name).then((buf) => {
    if (!buf || !mayPlay() || epoch !== radioEpoch || ctx !== clipCtx) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(radioBus(ctx));
    src.onended = () => { radioPlaying.delete(src); try { src.disconnect(); } catch { /* gone */ } if (ctx === clipCtx) releaseIdleClips(); };
    radioPlaying.add(src);
    src.start();
  }).finally(() => { --pendingRadio; if (ctx === clipCtx) releaseIdleClips(); });
}
export function playBoxBox(muted: boolean) {
  if (muted) return;
  playRadioClip("box-box.mp3");
}
export function playWeatherRadio() {
  playRadioClip("weather-radio.mp3");
}

// Pagehide covers navigation and the iOS back-forward cache; visibilitychange covers lock/app switch.
// Never depend on a requestAnimationFrame fade to silence a hidden document.
let lastForeground = audioForeground();
function releaseClips() {
  disarm?.(); ++musicEpoch; killMusic(); stopRadioAudio();
  musicGain?.disconnect(); musicGain = null;
  radioIn?.disconnect(); radioIn = null;
  const ctx = clipCtx; clipCtx = null;
  if (ctx) { ctx.onstatechange = null; void ctx.close().catch(() => {}); }
}
export function exitRaceAudio() {
  musicWanted = false;
  // Normal navigation/finish is resource cleanup, not a user mute preference.
  releaseOutput();
}
export function restoreWantedTheme() { if (musicWanted && musicOn()) startMusic(musicLevel); }
function syncAudioLifecycle() {
  const active = audioForeground();
  if (!active) {
    if (clipCtx || engines.size || musicWanted) setSoundPaused(true, false);
    else releaseOutput();
    audioSession("ambient");
  }
  if (active === lastForeground) return;
  lastForeground = active;
  for (const listener of audioLifecycle) listener(active);
}
clearMediaSession(); setSessionType("ambient");
if (appleMobile) {
  const holdOutput = () => {
    if (!paused && (engines.size || clipCtx) && !micSwitching()) setSoundPaused(true, false);
  };
  navigator.mediaDevices?.addEventListener?.("devicechange", holdOutput);
  const session = (navigator as Navigator & {audioSession?: EventTarget & {state?: string}}).audioSession;
  session?.addEventListener?.("statechange", () => {
    if (session.state === "interrupted") holdOutput();
    else if (micSwitching() && mayPlay()) scheduleMicRecovery();
  });
}
document.addEventListener("visibilitychange", syncAudioLifecycle);
window.addEventListener("pagehide", () => { pageActive = false; syncAudioLifecycle(); });
window.addEventListener("pageshow", () => { pageActive = true; syncAudioLifecycle(); });
document.addEventListener("freeze", () => { pageActive = false; syncAudioLifecycle(); });
document.addEventListener("resume", () => { pageActive = true; syncAudioLifecycle(); });
