// Team radio: listens for "박스 박스" / "box box" (pit in) and "취소" / "stay out",
// and lets the race engineer answer out loud. Uses the browser's own speech recognition.
// An open microphone puts phones and Bluetooth headsets into call mode, which makes all sound
// thinner and grainier, so by default it only listens for a few seconds after the radio button.

import { audioForeground } from "./audio";

export type VoiceCommand = "box" | "cancel";
export type VoiceStatus = "unsupported" | "off" | "starting" | "listening" | "denied" | "error";
export type RadioMode = "push" | "always";

// Safari 17+: ask for plain playback again once the microphone is closed
function audioSession(type: "play-and-record" | "playback") {
  const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (s) try { s.type = type; } catch { /* not allowed here */ }
}

type Rec = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
};

const BOX = /(박|빡|복|뽁|벅|밖|팍)\s?(스|쓰|수)|box|boks|pit\s?in|피트\s?인|핏\s?인/i;
const CANCEL = /취소|캔슬|cancel|stay\s?out|스테이\s?아웃|안\s?들어가/i;

export function voiceSupported() {
  const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export class TeamRadio {
  status: VoiceStatus = voiceSupported() ? "off" : "unsupported";
  heard = "";
  onCommand?: (c: VoiceCommand, text: string) => void;
  onStatus?: (s: VoiceStatus) => void;
  // anything the microphone understood, with the command it matched (the radio check before the start)
  onHeard?: (text: string, final: boolean, cmd: VoiceCommand | null) => void;
  // the engineer starts or stops talking (the engine sound steps back meanwhile)
  onSpeaking?: (on: boolean) => void;
  mode: RadioMode = "push";
  // the radio check keeps the microphone open after a command, so a wrong word can be tried again
  keepOpen = false;
  private rec: Rec | null = null;
  private want = false;
  private done = new Set<number>();
  private lastCmd = 0;
  private quietUntil = 0;
  private restartT = 0;
  private fails = 0;
  private stopT = 0;
  // which radio call currently owns the engine ducking, so an older reply cannot lift it
  private speakT = 0;

  start() {
    clearTimeout(this.stopT);
    if (!audioForeground() || this.status === "unsupported" || this.want) return;
    this.want = true;
    this.fails = 0;
    audioSession("play-and-record");
    this.open();
  }

  // push to talk: the microphone stays open for a few seconds, then closes by itself
  listen(ms = 5000) {
    if (!audioForeground() || this.status === "unsupported" || this.status === "denied") return;
    this.start();
    clearTimeout(this.stopT);
    this.stopT = window.setTimeout(() => this.stop(), ms);
  }

  // The microphone is opened by hand from the radio check: a start the browser dropped, or a
  // permission dialog dismissed by accident, can be tried again without leaving the screen.
  reset() {
    this.want = false;
    clearTimeout(this.restartT);
    try { this.rec?.abort(); } catch { /* already stopped */ }
    this.rec = null;
    this.fails = 0;
    if (this.status === "denied" || this.status === "error") this.set("off");
    this.start();
  }

  // Nothing is read out loud any more, so the microphone need not be muted for a reply.
  hush() { this.quietUntil = 0; }

  stop() {
    const was = this.want || this.rec;
    this.want = false;
    clearTimeout(this.restartT);
    clearTimeout(this.stopT);
    try { this.rec?.abort(); } catch { /* already stopped */ }
    this.rec = null;
    if (this.status !== "denied" && this.status !== "error") this.set("off");
    if (was) audioSession("playback");
  }

  private set(s: VoiceStatus) { if (this.status !== s) { this.status = s; this.onStatus?.(s); } }

  private open() {
    if (!this.want || !audioForeground()) return;
    const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = "ko-KR";
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 3;
    this.done.clear();
    r.onstart = () => { if (this.rec !== r || !audioForeground()) { try { r.abort(); } catch {} return; } this.fails = 0; this.set("listening"); };
    r.onresult = (e) => {
      if (this.rec !== r || !audioForeground()) return;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const texts: string[] = [];
        for (let k = 0; k < res.length; k++) texts.push(res[k].transcript);
        this.heard = texts[0] ?? "";
        if (this.done.has(i) || performance.now() < this.quietUntil) continue;
        const all = texts.join(" | ");
        // interim results are enough: the pit call should not wait for the sentence to end
        const cmd: VoiceCommand | null = CANCEL.test(all) ? "cancel" : BOX.test(all) ? "box" : null;
        if (this.heard.trim()) this.onHeard?.(this.heard, res.isFinal, cmd);
        if (!cmd) continue;
        this.done.add(i);
        const now = performance.now();
        if (now - this.lastCmd < 1500) continue;
        this.lastCmd = now;
        this.onCommand?.(cmd, this.heard);
        // heard what we needed: close the microphone again so the sound comes back clean
        if (this.mode === "push" && !this.keepOpen) { clearTimeout(this.stopT); this.stopT = window.setTimeout(() => this.stop(), 300); }
      }
    };
    r.onerror = (e) => {
      if (this.rec !== r) return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { this.want = false; this.set("denied"); }
      else if (e.error !== "no-speech" && e.error !== "aborted") { this.fails++; if (this.fails > 3) { this.want = false; this.set("error"); } }
    };
    // the browser ends a listening session every so often: start again while the race runs
    r.onend = () => {
      if (this.rec !== r) return;
      this.rec = null;
      if (!this.want || !audioForeground()) return;
      this.restartT = window.setTimeout(() => { if (this.want) this.open(); }, 250);
    };
    this.rec = r;
    this.set("starting");
    try { r.start(); } catch { this.set("error"); this.want = false; }
  }

  // The engineer answers on screen only. The browser's speech synthesis used to read these
  // replies out in its own (female) synthetic voice, which the user asked to remove, so nothing
  // is spoken any more: the radio text, the microphone pause and the callbacks stay as they were.
  // The microphone still ignores the reply meanwhile, so it cannot trigger a command by itself.
  say(text: string, muted: boolean, onDone?: () => void) {
    void muted;
    const readMs = Math.min(2600, 500 + text.length * 60);
    this.quietUntil = performance.now() + readMs;
    // a call is going out: the engine steps back so the radio is heard over it
    const id = ++this.speakT;
    this.onSpeaking?.(true);
    window.setTimeout(() => { if (id === this.speakT) this.onSpeaking?.(false); }, readMs);
    if (onDone) window.setTimeout(() => { if (id === this.speakT && audioForeground()) onDone(); }, readMs);
  }
}
