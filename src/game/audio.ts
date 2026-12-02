// Synthesised V6 turbo-hybrid: two detuned saws through a waveshaper and a resonant low-pass,
// a noise bed for wind and tyre scrub, and a short click on gear changes.
// The shaper runs oversampled and is fed below full scale: a hard-clipped saw folds back as
// harsh inharmonic tones, worst when the microphone pulls the device to a lower sample rate.
export class EngineAudio {
  ctx: AudioContext;
  private o1: OscillatorNode;
  private o2: OscillatorNode;
  private o3: OscillatorNode;
  private lp: BiquadFilterNode;
  private eng: GainNode;
  private wind: GainNode;
  private windF: BiquadFilterNode;
  private scrub: GainNode;
  private master: GainNode;
  private crowd: GainNode;
  private rainG: GainNode;
  private muted = false;
  private ducked = false;
  private wantRun = false;

  constructor() {
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    // a gentle limiter: engine, crash, beeps and the engineer's voice together never clip
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -12; lim.knee.value = 8; lim.ratio.value = 8; lim.attack.value = 0.004; lim.release.value = 0.2;
    this.master.connect(lim).connect(ctx.destination);
    // the phone's audio can pause when the microphone opens or closes: pick it up again
    ctx.onstatechange = () => { if (this.wantRun && ctx.state !== "running" && ctx.state !== "closed") ctx.resume().catch(() => {}); };

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(x * 2.6); }
    shaper.curve = curve;
    shaper.oversample = "4x";
    const drive = ctx.createGain(); drive.gain.value = 0.4; // two saws and a square sum to 2.25: keep them inside the curve
    drive.connect(shaper);
    this.lp = ctx.createBiquadFilter();
    this.lp.type = "lowpass";
    this.lp.Q.value = 3.5;
    this.eng = ctx.createGain();
    this.eng.gain.value = 0;
    this.o1 = ctx.createOscillator(); this.o1.type = "sawtooth";
    this.o2 = ctx.createOscillator(); this.o2.type = "sawtooth"; this.o2.detune.value = 14;
    this.o3 = ctx.createOscillator(); this.o3.type = "square";
    const g3 = ctx.createGain(); g3.gain.value = 0.25;
    this.o1.connect(drive); this.o2.connect(drive); this.o3.connect(g3).connect(drive);
    shaper.connect(this.lp).connect(this.eng).connect(this.master);

    const noise = ctx.createBufferSource();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noise.buffer = buf; noise.loop = true;
    this.windF = ctx.createBiquadFilter(); this.windF.type = "bandpass"; this.windF.Q.value = 0.6;
    this.wind = ctx.createGain(); this.wind.gain.value = 0;
    noise.connect(this.windF).connect(this.wind).connect(this.master);
    const sf = ctx.createBiquadFilter(); sf.type = "bandpass"; sf.frequency.value = 2400; sf.Q.value = 3;
    this.scrub = ctx.createGain(); this.scrub.gain.value = 0;
    noise.connect(sf).connect(this.scrub).connect(this.master);
    const cf = ctx.createBiquadFilter(); cf.type = "lowpass"; cf.frequency.value = 700;
    this.crowd = ctx.createGain(); this.crowd.gain.value = 0;
    noise.connect(cf).connect(this.crowd).connect(this.master);
    // rain: a soft high hiss under everything
    const rh = ctx.createBiquadFilter(); rh.type = "highpass"; rh.frequency.value = 1500;
    const rl = ctx.createBiquadFilter(); rl.type = "lowpass"; rl.frequency.value = 6500;
    this.rainG = ctx.createGain(); this.rainG.gain.value = 0;
    noise.connect(rh).connect(rl).connect(this.rainG).connect(this.master);
    this.o1.start(); this.o2.start(); this.o3.start(); noise.start();
  }

  resume() { this.wantRun = true; if (this.ctx.state !== "running") this.ctx.resume().catch(() => {}); }

  update(rpm: number, throttle: number, speed: number, slip: number, crowd: number) {
    const t = this.ctx.currentTime;
    const f = (rpm / 60) * 3; // 6 cylinders, 3 firings per revolution
    this.o1.frequency.setTargetAtTime(f / 2, t, 0.02);
    this.o2.frequency.setTargetAtTime(f / 2, t, 0.02);
    this.o3.frequency.setTargetAtTime(f / 4, t, 0.02);
    this.lp.frequency.setTargetAtTime(500 + throttle * 2600 + rpm * 0.08, t, 0.04);
    this.eng.gain.setTargetAtTime(0.1 + throttle * 0.16, t, 0.05);
    this.windF.frequency.setTargetAtTime(300 + speed * 12, t, 0.1);
    this.wind.gain.setTargetAtTime(Math.min(0.22, (speed / 95) ** 2 * 0.22), t, 0.1);
    this.scrub.gain.setTargetAtTime(Math.min(0.18, slip * 0.25), t, 0.05);
    this.crowd.gain.setTargetAtTime(crowd * 0.12, t, 0.3);
  }

  shift() {
    const t = this.ctx.currentTime;
    this.eng.gain.cancelScheduledValues(t);
    this.eng.gain.setValueAtTime(0.04, t);
    this.eng.gain.linearRampToValueAtTime(0.22, t + 0.07);
  }

  thud(power: number) {
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = "triangle"; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.25);
    g.gain.setValueAtTime(Math.min(0.6, power), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.32);
  }

  beep(high: boolean) {
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = "sine"; o.frequency.value = high ? 1320 : 660;
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + (high ? 0.5 : 0.18));
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.55);
  }

  setRain(level: number) { this.rainG.gain.setTargetAtTime(level * 0.07, this.ctx.currentTime, 0.4); }

  mute(m: boolean) { this.muted = m; this.level(); }

  // quieter while the engineer talks, so the voice stays clear
  duck(on: boolean) { this.ducked = on; this.level(); }

  private level() { this.master.gain.setTargetAtTime(this.muted ? 0 : this.ducked ? 0.28 : 0.55, this.ctx.currentTime, this.ducked ? 0.08 : 0.25); }

  close() { this.wantRun = false; this.ctx.close(); }
}

// ---------- recorded clips (public/audio): the intro theme and the "box box" radio call
// They are plain audio elements rather than WebAudio nodes so they can start before the race
// (and before the engine sound exists) without building an audio graph for two files.
const BASE = `${import.meta.env.BASE_URL}audio/`;
let music: HTMLAudioElement | null = null;
let musicWanted = false;
let gestureArmed = false;
// bumped every time the theme is started or faded, so an older fade/ramp stops touching the volume
let musicEpoch = 0;
const MUSIC_PREF = "airgrid.music";

// the home screen's speaker button: remembered on this device
export function musicOn() {
  try { return localStorage.getItem(MUSIC_PREF) !== "off"; } catch { return true; }
}

export function setMusicOn(on: boolean) {
  try { localStorage.setItem(MUSIC_PREF, on ? "on" : "off"); } catch { /* private mode */ }
  if (on) startMusic();
  else stopMusic(500);
}

export function startMusic() {
  if (!musicOn()) return;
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
  // browsers only allow sound after a tap or a key: the first one anywhere starts it
  if (!gestureArmed) {
    gestureArmed = true;
    const once = () => playMusic();
    for (const ev of ["pointerdown", "touchstart", "keydown"]) window.addEventListener(ev, once, { passive: true });
    // coming back to the tab is a chance to start a clip that a policy blocked earlier
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") playMusic(); });
    window.addEventListener("pageshow", () => playMusic());
  }
}

function playMusic() {
  const a = music;
  if (!a || !musicWanted) return;
  const epoch = musicEpoch;
  // Already sounding (back from a race, or after a fade that never finished): wind it back up
  // instead of leaving it at the volume the fade stopped at, which used to mean silence.
  if (!a.paused) { fadeIn(a, epoch); return; }
  a.play().then(() => fadeIn(a, epoch)).catch(() => { /* still waiting for a tap */ });
}

function fadeIn(a: HTMLAudioElement, epoch: number) {
  // ease in over a second instead of a blast, from wherever the volume is now
  const t0 = performance.now(), v0 = a.volume;
  const up = () => {
    if (!a || !musicWanted || epoch !== musicEpoch) return;
    const k = Math.min(1, (performance.now() - t0) / 1200);
    a.volume = v0 + (0.55 - v0) * k;
    if (k < 1) requestAnimationFrame(up);
  };
  up();
}

// the race screen has appeared: the theme eases away under the engine noise and stays off.
// A long, smooth fade (2.6 s, eased at both ends) so it never cuts out mid-phrase.
export function stopMusic(fadeMs = 2600) {
  const a = music;
  if (!a || a.paused) { musicWanted = false; return; }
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

// the driver said "박스 박스": play the real radio call once
export function playBoxBox(muted: boolean) {
  if (muted) return;
  if (!boxClip) { boxClip = new Audio(`${BASE}box-box.mp3`); boxClip.preload = "auto"; boxClip.volume = 0.9; }
  try { boxClip.currentTime = 0; void boxClip.play().catch(() => { /* not ready yet */ }); } catch { /* ignore */ }
}

