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
function clearMediaSession() {
  try { if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = "none";
    navigator.mediaSession.metadata = null;
  } } catch { /* optional browser API */ }
}
// iPhone/iPad: Web Audio follows the ring/silent switch (and the iPad's silent mode) unless the
// page's audio session is "playback". The theme and the radio clips are media elements and still
// played, so the race looked like "the music works but the car makes no sound". Ask for playback
// while the car runs; the radio switches to play-and-record only while the microphone is open.
let micOpen = false;
const routeListeners = new Set<() => void>();
function setSessionType(type: "play-and-record" | "playback") {
  const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (s && s.type !== type) try { s.type = type; } catch { /* not allowed here */ }
}
// called by the team radio when the microphone opens and closes
export function audioSession(type: "play-and-record" | "playback") {
  micOpen = type === "play-and-record";
  setSessionType(type);
  if (!micOpen) for (const fn of routeListeners) fn();
}
function hasAudioSessionApi() {
  return Boolean((navigator as unknown as { audioSession?: unknown }).audioSession);
}
// Older WebKit without navigator.audioSession: a silent, looping media element puts the page in
// the playback category, which is what lets Web Audio ignore the silent switch. Started only from
// a real gesture, paused whenever the page is hidden (see syncAudioLifecycle).
let keepAlive: HTMLAudioElement | null = null;
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function silentWav() {
  const rate = 8000, samples = rate / 2, buf = new ArrayBuffer(44 + samples * 2), v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, samples * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
function startKeepAlive() {
  if (!IOS || hasAudioSessionApi() || !audioForeground()) return;
  try {
    if (!keepAlive) {
      keepAlive = new Audio(silentWav());
      keepAlive.loop = true;
      keepAlive.setAttribute("playsinline", "");
      keepAlive.volume = 0.01;
    }
    if (keepAlive.paused) void keepAlive.play().catch(() => {});
  } catch { /* unavailable */ }
}
function stopKeepAlive() {
  try { keepAlive?.pause(); } catch { /* unavailable */ }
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
  private wantRun = false;
  private closed = false;
  private removeLifecycle: (() => void) | null = null;
  private unlockAudio = () => {
    if (!this.wantRun || !audioForeground()) return;
    startKeepAlive();
    if (this.ctx.state !== "running") this.resume();
  };
  // the microphone closing (or the route changing back to the speaker) can leave the context
  // interrupted on iPadOS; pick it up as soon as playback is asked for again
  private onRoute = () => { if (this.wantRun && audioForeground()) this.resume(); };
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

  constructor() {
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
    this.removeLifecycle = onAudioForeground(active => {
      if (this.closed) return;
      if (active && this.wantRun) this.resume();
      else if (!active) this.pauseForBackground();
    });
    for (const ev of GESTURES) window.addEventListener(ev, this.unlockAudio, { passive: true });
    routeListeners.add(this.onRoute);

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
    if (this.closed) return;
    this.wantRun = true;
    if (!audioForeground()) { this.pauseForBackground(); return; }
    if (!micOpen) setSessionType("playback");
    startKeepAlive();
    this.level();
    if (this.ctx.state !== "running") void this.ctx.resume().then(() => {
      if (!this.closed && !audioForeground()) this.pauseForBackground();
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
    this.wantRun = false;
    this.pauseForBackground();
    this.closed = true;
    this.removeLifecycle?.();
    routeListeners.delete(this.onRoute);
    stopKeepAlive();
    for (const ev of GESTURES) window.removeEventListener(ev, this.unlockAudio);
    this.ctx.onstatechange = null;
    void this.ctx.close().catch(() => {});
    stopRadioAudio();
    clearMediaSession();
  }
}

// ---------- recorded clips (public/audio): the intro theme and the "box box" radio call
// They are plain audio elements rather than WebAudio nodes so they can start before the race
// (and before the engine sound exists) without building an audio graph for two files.
const BASE = `${import.meta.env.BASE_URL}audio/`;
let music: HTMLAudioElement | null = null;
let musicWanted = false;
// the level the theme is being faded to: the race at Silverstone keeps it under the engine
let musicLevel = 0.8;
let gestureArmed = false;
// bumped every time the theme is started or faded, so an older fade/ramp stops touching the volume
let musicEpoch = 0;
// v2: a stale "off" from an earlier visit kept the theme silent for good, which is exactly what
// "there is no sound when the game starts" looks like. The key moved so everyone hears it again.
const MUSIC_PREF = "airgrid.music2";
const GESTURES = ["pointerdown", "touchstart", "keydown"];

// the home screen's speaker button: remembered on this device
export function musicOn() {
  try { return localStorage.getItem(MUSIC_PREF) !== "off"; } catch { return true; }
}

export function setMusicOn(on: boolean) {
  try { localStorage.setItem(MUSIC_PREF, on ? "on" : "off"); } catch { /* private mode */ }
  if (on) startMusic();
  else stopMusic(500);
}

export function startMusic(level = 0.8) {
  if (!musicOn()) return;
  musicLevel = Math.max(0, Math.min(0.8, level));
  if (!music) {
    music = new Audio(`${BASE}f1-intro.mp3`);
    music.loop = true;
    music.preload = "auto";
    music.volume = 0;
    // some tablet browsers only start a clip whose element is actually on the page
    music.style.display = "none";
    document.body.appendChild(music);
    // a clip that finished downloading while the page was still loading starts at once
    music.addEventListener("canplay", () => { if (musicWanted && music?.paused) playMusic(); });
  }
  musicWanted = true;
  musicEpoch++;
  playMusic();
  // Browsers only allow sound after a tap or a key. Keep listening until the theme is actually
  // playing: the first gesture often lands while the clip is still downloading, and the old
  // one-shot listener was then gone for good, which left the site silent for that visit.
  if (!gestureArmed) {
    gestureArmed = true;
    const unlock = () => {
      playMusic();
      if (music && !music.paused) for (const ev of GESTURES) window.removeEventListener(ev, unlock);
    };
    for (const ev of GESTURES) window.addEventListener(ev, unlock, { passive: true });
    // coming back to the tab is a chance to start a clip that a policy blocked earlier
    // The shared lifecycle below owns page visibility and restore.
  }
}

function playMusic() {
  const a = music;
  if (!a || !musicWanted || !audioForeground()) return;
  const epoch = musicEpoch;
  // Already sounding (back from a race, or after a fade that never finished): wind it back up
  // instead of leaving it at the volume the fade stopped at, which used to mean silence.
  if (!a.paused) { fadeIn(a, epoch); return; }
  a.play().then(() => {
    if (!audioForeground() || !musicWanted) { a.pause(); return; }
    if (epoch === musicEpoch) fadeIn(a, epoch);
  }).catch(() => { /* still waiting for a tap */ });
}

function fadeIn(a: HTMLAudioElement, epoch: number) {
  // ease in over a second instead of a blast, from wherever the volume is now
  const t0 = performance.now(), v0 = a.volume;
  const up = () => {
    if (!a || !musicWanted || epoch !== musicEpoch || !audioForeground()) return;
    const k = Math.min(1, (performance.now() - t0) / 1200);
    a.volume = v0 + (musicLevel - v0) * k;
    if (k < 1) requestAnimationFrame(up);
  };
  up();
}

// the race screen has appeared: the theme eases away under the engine noise and stays off.
// A long, smooth fade (2.6 s, eased at both ends) so it never cuts out mid-phrase.
export function stopMusic(fadeMs = 2600) {
  const a = music;
  if (!a || a.paused) { musicWanted = false; musicEpoch++; return; }
  if (!audioForeground() || fadeMs <= 0) { musicWanted = false; musicEpoch++; a.pause(); a.currentTime = 0; return; }
  // a second call while the fade runs keeps the first one going
  if (!musicWanted) return;
  musicWanted = false;
  const epoch = ++musicEpoch;
  const v0 = a.volume, t0 = performance.now();
  const down = () => {
    if (!a || a.paused || epoch !== musicEpoch) return;
    const x = Math.min(1, (performance.now() - t0) / fadeMs);
    const k = 1 - x * x * (3 - 2 * x); // smoothstep: no click at either end
    a.volume = v0 * k;
    if (k > 0) requestAnimationFrame(down);
    else { a.pause(); a.currentTime = 0; }
  };
  down();
}

let boxClip: HTMLAudioElement | null = null;
let weatherClip: HTMLAudioElement | null = null;
let radioContext: AudioContext | null = null;
const radioConnected = new WeakSet<HTMLAudioElement>();

function radioElement(name: string) {
  const a = new Audio(BASE + name);
  a.preload = "auto";
  a.volume = 1;
  return a;
}

// Called directly on the start button to unlock the independent, compressed radio mix.
export function prepareRadioAudio() {
  if (!audioForeground()) return;
  boxClip ??= radioElement("box-box.mp3");
  weatherClip ??= radioElement("weather-radio.mp3");
  try {
    radioContext ??= new AudioContext({ latencyHint: "playback" });
    const ctx = radioContext;
    for (const clip of [boxClip, weatherClip]) {
      if (radioConnected.has(clip)) continue;
      const gain = ctx.createGain();
      gain.gain.value = 2.0;
      const eq = ctx.createBiquadFilter();
      eq.type = "peaking"; eq.frequency.value = 1800; eq.Q.value = 0.85; eq.gain.value = 2.5;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -8; limiter.knee.value = 6; limiter.ratio.value = 12;
      limiter.attack.value = 0.003; limiter.release.value = 0.14;
      ctx.createMediaElementSource(clip).connect(eq).connect(gain).connect(limiter).connect(ctx.destination);
      radioConnected.add(clip);
    }
    void ctx.resume().then(() => { if (!audioForeground()) stopRadioAudio(); }).catch(() => {});
  } catch { /* plain elements remain available if WebAudio is unsupported */ }
}
let radioEpoch = 0;
export function stopRadioAudio() {
  radioEpoch++;
  for (const clip of [boxClip, weatherClip]) if (clip) {
    try { clip.pause(); clip.currentTime = 0; } catch { /* unavailable */ }
  }
  if (radioContext && radioContext.state !== "closed") void radioContext.suspend().catch(() => {});
}
function playRadioClip(clip: HTMLAudioElement) {
  if (!audioForeground()) return;
  const epoch = radioEpoch;
  if (radioContext?.state === "suspended") void radioContext.resume().then(() => {
    if (!audioForeground() || epoch !== radioEpoch) stopRadioAudio();
  }).catch(() => {});
  try {
    clip.currentTime = 0;
    void clip.play().then(() => {
      if (!audioForeground() || epoch !== radioEpoch) clip.pause();
    }).catch(() => {});
  } catch { /* unavailable */ }
}
export function playBoxBox(muted: boolean) {
  if (muted) return;
  boxClip ??= radioElement("box-box.mp3");
  playRadioClip(boxClip);
}
export function playWeatherRadio() {
  weatherClip ??= radioElement("weather-radio.mp3");
  playRadioClip(weatherClip);
}

// Pagehide covers navigation and the iOS back-forward cache; visibilitychange covers lock/app switch.
// Never depend on a requestAnimationFrame fade to silence a hidden document.
let lastForeground = audioForeground();
function syncAudioLifecycle() {
  const active = audioForeground();
  if (!active) {
    musicEpoch++;
    if (music) { music.pause(); if (!musicWanted) music.currentTime = 0; }
    stopRadioAudio();
    stopKeepAlive();
    clearMediaSession();
  }
  if (active === lastForeground) return;
  lastForeground = active;
  for (const listener of audioLifecycle) listener(active);
  if (active) playMusic();
}
document.addEventListener("visibilitychange", syncAudioLifecycle);
window.addEventListener("pagehide", () => { pageActive = false; syncAudioLifecycle(); });
window.addEventListener("pageshow", () => { pageActive = true; syncAudioLifecycle(); });
document.addEventListener("freeze", () => { pageActive = false; syncAudioLifecycle(); });
document.addEventListener("resume", () => { pageActive = true; syncAudioLifecycle(); });
