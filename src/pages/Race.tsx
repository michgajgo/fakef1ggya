import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { GRID_SIZE, TEAMS, findCircuit, findDriver } from "../game/circuits";
import { loadTrack } from "../game/track";
import { readLapTrace } from "../game/lapTrace";
import { WEATHER, fmtClock, parseHour, parseWeather, partOfDay, randomStartHour, randomWeather, type Weather } from "../game/sky";
import { Race, type Hud } from "../game/engine";
import { Vision, type Sensitivity, type VisionState } from "../game/vision";
import { TeamRadio, type RadioMode, type VoiceStatus } from "../game/voice";
import { playBoxBox, prepareRadioAudio, startMusic, stopMusic, stopRadioAudio, audioForeground, onAudioForeground, observeSound, soundPaused, setSoundPaused, releaseTemporaryAudioHold, restoreWantedTheme } from "../game/audio";
import { COMPOUNDS, type Compound } from "../game/tires";
import { LEVELS, parseLevel, parseRaceLaps, type Level } from "../game/settings";
import { Room, normalizeCode, validCode, type RoomPlayer, type RoomStatus } from "../lib/multiplayer";
import { VOICE_TEST0, speakTime, type VoiceTest } from "./raceHud";
import { RaceCtx } from "./raceCtx";
import { RaceView } from "./raceView";
import { PhoneWheel, makeWheelCode, wheelLink, type WheelStatus } from "../lib/phoneWheel";

type CamStatus = "off" | "loading" | "on" | "error";
// the short check before the lights: radio first, then grip calibration
type Check = null | "pose" | "voice";


export default function RacePage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const meta = findCircuit(id);
  // practice: alone on track, as many laps as you like, every lap time listed.
  // time trial (mode=tt) is practice with the live gap to your own best lap on screen.
  const tt = sp.get("mode") === "tt";
  const practice = tt || sp.get("mode") === "practice";
  // q=perf: "120 fps first", a lower resolution ceiling for weaker GPUs
  const perf = sp.get("q") === "perf";
  const laps = practice ? 9999 : parseRaceLaps(sp.get("laps"));
  const requestedGrid = Number(sp.get("grid") ?? 11);
  const grid = Math.max(0, Math.min(GRID_SIZE - 1, (Number.isFinite(requestedGrid) ? Math.trunc(requestedGrid) : 11) - 1));
  const me = findDriver(sp.get("driver"));
  const myTeam = TEAMS.find((t) => t.id === me.team) ?? TEAMS[0];
  const [startHour, setStartHour] = useState(() => parseHour(sp.get("tod")) ?? randomStartHour());
  const startHourRef = useRef(startHour);
  startHourRef.current = startHour;
  // weather is drawn like the start time; desert circuits rarely get rain
  const desert = meta.scenery === "desert";
  const [weather, setWeatherState] = useState<Weather>(() => parseWeather(sp.get("weather")) ?? randomWeather(desert));
  const weatherRef = useRef(weather);
  weatherRef.current = weather;
  // fog thickness while it rains: picked on the start screen, 0 none .. 1.35 a wall of grey
  const [mist, setMistState] = useState(0.8);
  const mistRef = useRef(mist);
  mistRef.current = mist;
  const [check, setCheck] = useState<Check>(null);
  const [engineer, setEngineer] = useState("");
  const [diff, setDiff] = useState<Level>(parseLevel(sp.get("diff")));
  const [tire, setTireState] = useState<Compound>((COMPOUNDS as string[]).includes(sp.get("tire") ?? "") ? (sp.get("tire") as Compound) : "medium");
  const [control, setControl] = useState<"camera" | "keyboard" | "phone">(sp.get("control") === "phone" ? "phone" : sp.get("control") === "keyboard" ? "keyboard" : "camera");
  const [wheelCode, setWheelCode] = useState("");
  const [phoneStatus, setPhoneStatus] = useState<WheelStatus>("offline");
  const [phoneReady, setPhoneReady] = useState(false);
  const [phoneVerify, setPhoneVerify] = useState("");
  const phoneRef = useRef<PhoneWheel | null>(null);
  const [phoneVersion, setPhoneVersion] = useState(0);
  const [phoneCopied, setPhoneCopied] = useState(false);
  useEffect(() => {
    setPhoneReady(false); setPhoneVerify("");
    if (control !== "phone") { setPhoneStatus("offline"); setWheelCode(""); return; }
    const code = makeWheelCode();
    const peer = new PhoneWheel(code, true);
    phoneRef.current = peer; setWheelCode(code); setPhoneStatus(peer.status); setPhoneCopied(false);
    peer.onStatus = setPhoneStatus;
    peer.onVerify = setPhoneVerify;
    let shown=false;
    const setLive=(live:boolean)=>{if(live!==shown){shown=live;setPhoneReady(live);}};
    peer.onInput=()=>setLive(true);
    const health = window.setInterval(() => setLive(peer.recentInput()), 100);
    return () => { clearInterval(health); peer.close(); if (phoneRef.current === peer) phoneRef.current = null; };
  }, [control, phoneVersion]);
  function approvePhone() { phoneRef.current?.approve(); setPhoneVerify(""); }
  function reconnectPhone() { setPhoneVersion(v => v + 1); }
  async function copyPhoneLink() { try { await navigator.clipboard.writeText(wheelLink(wheelCode)); setPhoneCopied(true); } catch { setPhoneCopied(false); } }
  const [sens, setSens] = useState<Sensitivity>("normal");
  // guest room: ?room=ABC123 puts everyone with that code on this track
  const roomCode = normalizeCode(sp.get("room"));
  const guestName = (sp.get("name") ?? "").trim().slice(0, 12);
  const inRoom = validCode(roomCode) && guestName !== "";
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayer[]>([]);
  const [roomStatus, setRoomStatus] = useState<RoomStatus>("connecting");
  const [myReady, setMyReady] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const [copied, setCopied] = useState(false);
  const roomPlayersRef = useRef<RoomPlayer[]>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const miniRef = useRef<HTMLCanvasElement>(null);
  const raceRef = useRef<Race | null>(null);
  const [loadIssue, setLoadIssue] = useState<"load" | "graphics" | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [trialHasGhost, setTrialHasGhost] = useState(false);
  const [trialGhostOn, setTrialGhostOn] = useState(true);
  const [trialGuideOn, setTrialGuideOn] = useState(true);
  const trialKey = `airgrid.trial.trace.v1.${meta.id}`;
  const visionRef = useRef<Vision | null>(null);
  const pendingCameraCheck = useRef<Race | null>(null);
  const keys = useRef<Record<string, boolean>>({});
  // the wheel as the car sees it: one smoothed value, so it behaves the same at 30 fps as at 120
  const wheel = useRef({ s: 0 });
  // A coarse pointer starts with touch controls; only the camera mode manages speed for you.
  const touchDrive = useRef(typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);
  const [hud, setHud] = useState<Hud | null>(null);
  const [cam, setCam] = useState<CamStatus>("off");
  const [camMsg, setCamMsg] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (control !== "phone") return;
    visionRef.current?.stop(); visionRef.current = null;
    setCam("off"); setCamMsg("");
  }, [control]);
  const muted = useSyncExternalStore(observeSound, soundPaused);
  function setMuted(update: boolean | ((previous: boolean) => boolean)) {
    const next = typeof update === "boolean" ? update : update(soundPaused()); setSoundPaused(next);
    if (!next) { raceRef.current?.enableAudio(); restoreWantedTheme(); }
  }
  const [vis, setVis] = useState<Pick<VisionState, "hands" | "source" | "gesture" | "drs" | "fps" | "lostFor" | "turn" | "quality">>({ hands: 0, source: "none", gesture: "none", drs: false, fps: 0, lostFor: 0, turn: 0, quality: { light: "ok", distance: null, twoHands: 0 } });
  const [runKey, setRunKey] = useState(0);
  // team radio: say "박스 박스" to pit, "취소" to stay out; the engineer answers out loud
  const radioRef = useRef<TeamRadio | null>(null);
  if (!radioRef.current) radioRef.current = new TeamRadio();
  const [radioOn, setRadioOn] = useState(radioRef.current.status !== "unsupported" && sp.get("radio") !== "0");
  const [radioStatus, setRadioStatus] = useState<VoiceStatus>(radioRef.current.status);
  const [heard, setHeard] = useState<{ text: string; t: number } | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const radioOnRef = useRef(radioOn);
  radioOnRef.current = radioOn;
  // push: the microphone opens only after the radio button (sound stays clean); always: it keeps listening
  const [radioMode, setRadioModeState] = useState<RadioMode>(() => (localStorage.getItem("airgrid.radioMode") === "always" ? "always" : "push"));
  const radioModeRef = useRef(radioMode);
  radioModeRef.current = radioMode;
  radioRef.current.mode = radioMode;
  function setRadioMode(m: RadioMode) { setRadioModeState(m); localStorage.setItem("airgrid.radioMode", m); }
  function talk() { if (radioOnRef.current) radioRef.current?.listen(5000); }
  // the radio check opens the microphone by itself; this button turns it on or off by hand
  // when the browser has dropped it (permission dialog, another app holding the mic)
  function micToggle() {
    const radio = radioRef.current!;
    if (radio.status === "listening" || radio.status === "starting") radio.stop();
    // switching the microphone on by hand means "stay on": the rest of the race keeps listening
    else { radio.keepOpen = true; setRadioMode("always"); radio.reset(); }
  }

  // personal best on this circuit, kept in this browser; any clean lap counts, race or practice
  // Keep old opt-in practice records addressable; every race now already uses the same 500 Hz clock.
  const legacyPracticeRecord = practice && !tt && !inRoom && sp.get("physics") === "500";
  const pbKey = legacyPracticeRecord ? `airgrid.pb.500hz.${meta.id}` : `airgrid.pb.${meta.id}`;
  function readBestTime() {
    try {
      const t = Number(localStorage.getItem(pbKey));
      return Number.isFinite(t) && t > 0 ? t : 0;
    } catch { return 0; }
  }
  const [pb, setPb] = useState(readBestTime);
  const pbRef = useRef(pb);
  pbRef.current = pb;
  const [newPb, setNewPb] = useState(0);
  useEffect(() => {
    setPb(readBestTime());
    setNewPb(0);
  }, [pbKey]);
  useEffect(() => {
    if (!newPb) return;
    const t = setTimeout(() => setNewPb(0), 4000);
    return () => clearTimeout(t);
  }, [newPb]);

  // engine lifecycle
  useEffect(() => {
    setLoading(true);
    setLoadIssue(null);
    setContextLost(false);
    setHud(null);
    setTrialHasGhost(false);
    let race: Race | null = null, gone = false;
    let issue: "load" | "graphics" = "load";
    loadTrack(meta.id).then((raw) => {
      if (gone) return;
      issue = "graphics";
      race = new Race(canvasRef.current!, { circuit: meta.id, laps, gridSlot: grid, difficulty: diff, tire, driver: me.code, startHour: startHourRef.current, weather: weatherRef.current, mist: mistRef.current, practice, tt, perf, solo: inRoom }, raw, miniRef.current!);
      race.onGraphicsLost = setContextLost;
      race.trialGuideEnabled = trialGuideOn;
      race.trialGhostEnabled = trialGhostOn;
      if (tt && !inRoom) {
        try {
          const trace = readLapTrace(localStorage, trialKey, race.track.length);
          race.setTrialBest(trace);
          setTrialHasGhost(trace !== null);
        } catch { /* private browser: the current session can still record a ghost */ }
        race.onTrialBest = (trace) => {
          try { localStorage.setItem(trialKey, JSON.stringify(trace)); } catch { /* keep the current session's ghost */ }
          setTrialHasGhost(true);
        };
      }
      // the race opens on the broadcast T-cam: airbox height behind the halo, nose and both front
      // tyres in frame, with the rear-view mirror at the top. C still cycles the other views.
      race.cameraMode = "tcam";
      race.onHud = setHud;
      race.onLap = (e) => {
        if (e.note !== "" || e.t < 20) return;
        const old = pbRef.current;
        if (old && e.t >= old) return;
        try { localStorage.setItem(pbKey, String(e.t)); } catch { /* timing still works in this session */ }
        pbRef.current = e.t;
        setPb(e.t);
        setNewPb(e.t);
        if (radioOnRef.current && old) radioRef.current?.say(`개인 최고 기록이에요! ${speakTime(e.t)}`, mutedRef.current);
      };
      race.onRadio = (text) => {
        if (!radioOnRef.current) return;
        // the engineer asks for a "box box": open the microphone for the answer
        const ask = radioModeRef.current === "push" && text.includes("박스 박스라고");
        radioRef.current?.say(text, mutedRef.current, ask ? () => radioRef.current?.listen(6000) : undefined);
      };
      raceRef.current = race;
      setLoading(false);
    }).catch((err) => {
      if (gone) return;
      console.warn("Race preparation failed", err);
      setLoadIssue(issue);
      setLoading(false);
    });
    return () => { gone = true; race?.dispose(); raceRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.id, laps, grid, diff, me.code, runKey, practice, tt, inRoom, pbKey]);

  useEffect(() => {
    if (raceRef.current) {
      raceRef.current.trialGuideEnabled = trialGuideOn;
      raceRef.current.trialGhostEnabled = trialGhostOn;
    }
  }, [trialGuideOn, trialGhostOn]);

  // guest room: a socket ticket from /api/multiplayer/ticket, then presence carries our car
  useEffect(() => {
    if (!inRoom) return;
    const room = new Room(roomCode, {
      name: guestName,
      team: Math.max(0, TEAMS.findIndex((t) => t.id === me.team)),
      num: me.num,
      host: sp.get("host") === "1",
      ready: false,
      settings: { circuit: meta.id, laps, practice, tod: startHourRef.current, weather: weatherRef.current },
    });
    roomRef.current = room;
    room.onStatus = setRoomStatus;
    room.onPlayers = (list) => { roomPlayersRef.current = list; setRoomPlayers(list); };
    // one timer for the room: our position out, the others' positions into the ghost cars
    const timer = window.setInterval(() => {
      const now = raceRef.current?.netState();
      if (now) room.send(now);
      room.setIdentity({ settings: { circuit: meta.id, laps, practice, tod: startHourRef.current, weather: weatherRef.current } });
      raceRef.current?.setRemoteCars(roomPlayersRef.current.map((p) => ({ id: p.id, name: p.name, team: p.team, num: p.num, s: p.s, d: p.d, lap: p.lap })));
    }, 150);
    return () => {
      window.clearInterval(timer);
      room.close();
      roomRef.current = null;
      roomPlayersRef.current = [];
      setRoomPlayers([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inRoom, roomCode, guestName, meta.id]);

  useEffect(() => () => visionRef.current?.stop(), []);

  useEffect(() => {
    const radio = radioRef.current!;
    radio.onStatus = setRadioStatus;
    radio.onSpeaking = (on) => raceRef.current?.audio?.duck(on);
    radio.onCommand = (cmd, text) => {
      if (checkRef.current === "voice") return; // the radio check before the start handles it
      setHeard({ text: text || (cmd === "box" ? "박스 박스" : "취소"), t: performance.now() });
      if (cmd === "box") playBoxBox(mutedRef.current);
      const reply = raceRef.current?.requestPit(cmd === "box") ?? "";
      if (reply) radio.say(reply, mutedRef.current);
    };
    const unsubscribe = onAudioForeground(active => {
      if (!active) {
        radio.stop();
        keys.current = {};
      }
    });
    return () => { unsubscribe(); radio.stop(); stopRadioAudio(); };
  }, []);

  useEffect(() => {
    const radio = radioRef.current!;
    // 계속 듣기 opens the microphone once and keeps it open; 무전 버튼 opens it only from the
    // button. Turning on the lights no longer closes a microphone that was already on.
    if (!radioOn || hud?.phase === "finished") radio.stop();
    else if (radioMode === "always") radio.start();
  }, [radioOn, radioMode, hud?.phase]);

  // what the microphone heard fades after a few seconds
  useEffect(() => {
    if (!heard) return;
    const t = setTimeout(() => setHeard(null), 3500);
    return () => clearTimeout(t);
  }, [heard]);

  // input: keyboard + camera, every frame
  useEffect(() => {
    let raf = 0, last = performance.now(), kSteer = 0, visT = 0, visKey = "";
    const down = (e: KeyboardEvent) => {
      if (!audioForeground()) return;
      keys.current[e.code] = true;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
      if (e.code === "KeyC") raceRef.current?.toggleCamera();
      if (e.code === "KeyR") raceRef.current?.resetCar();
      if (e.code === "KeyM") setMuted((m) => !m);
      if (e.code === "KeyP") { const reply = raceRef.current?.requestPit(); if (reply && radioOnRef.current) radioRef.current?.say(reply, mutedRef.current); }
      if (e.code === "Enter") goRef.current();
      if (e.code === "KeyV" && !e.repeat) talkRef.current();
    };
    const up = (e: KeyboardEvent) => { keys.current[e.code] = false; };
    const clearKeys = () => {
      keys.current = {};
      kSteer = 0;
      revHold = 0;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clearKeys);
    let revHold = 0;
    let remotePeer: PhoneWheel | null = null;
    let remotePit = 0, remoteCamera = 0, remoteReset = 0;
    let phoneRumble = -Infinity, lastImpact = 0;
    // A plugged-in or paired gamepad drives the same inputs as the keyboard: left stick steers,
    // RT / A accelerates, LT / B brakes, Y opens DRS, LB asks for the pits, X changes the view.
    const padPrev = { pit: false, camera: false, reset: false };
    let padRumble = 0;
    type Rumble = { playEffect?: (type: string, effect: Record<string, number>) => Promise<unknown>; reset?: () => Promise<unknown> };
    let vibrating: { id: number; actuator: Rumble } | null = null;
    const stopRumble = () => {
      const actuator = vibrating?.actuator;
      vibrating = null;
      if (actuator?.reset) void actuator.reset().catch(() => {});
      else if (actuator?.playEffect) void actuator.playEffect("dual-rumble", { duration: 0, startDelay: 0, weakMagnitude: 0, strongMagnitude: 0 }).catch(() => {});
    };
    const padDisconnected = (e: GamepadEvent) => { if (e.gamepad.index === vibrating?.id) stopRumble(); };
    window.addEventListener("gamepaddisconnected", padDisconnected);
    const stopOnHide = onAudioForeground((active) => {
      if (active) return;
      stopRumble();
      kSteer = revHold = 0;
      const input = raceRef.current?.input;
      if (input) { input.steer = input.throttle = input.brake = 0; input.drs = input.reverse = input.auto = false; }
    });
    const strength = new URLSearchParams(location.search).get("rumble");
    const intensity = strength === "off" ? 0 : strength === "low" ? 0.45 : 1;
    const padRead = () => {
      let pads: (Gamepad | null)[] = [];
      try { pads = navigator.getGamepads ? navigator.getGamepads() : []; } catch { return null; }
      let gp: Gamepad | null = null;
      for (const p of pads) if (p && p.connected && p.mapping === "standard") { gp = p; break; }
      if (!gp) for (const p of pads) if (p && p.connected) { gp = p; break; }
      if (!gp) return null;
      const value = (i: number) => gp!.buttons[i]?.value ?? 0;
      const held = (i: number) => (gp!.buttons[i]?.pressed ?? false) || value(i) > 0.5;
      const dead = 0.14;
      const raw = gp.axes[0] ?? 0;
      const moved = Math.abs(raw) < dead ? 0 : (Math.abs(raw) - dead) / (1 - dead);
      const steer = Math.sign(raw) * Math.pow(moved, 1.5);
      return {
        steer,
        throttle: Math.max(value(7), held(0) ? 1 : 0),
        brake: Math.max(value(6), held(1) ? 1 : 0),
        drs: held(3),
        pit: held(4),
        camera: held(2),
        reset: held(8),
        gp,
      };
    };
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const r = raceRef.current;
      if (!r || !audioForeground()) return;
      r.input.fastSteer = control === "phone";
      r.input.adaptiveAuto = control === "keyboard";
      if (control === "phone") {
        const peer = phoneRef.current;
        if (peer !== remotePeer) { remotePeer = peer; remotePit = remoteCamera = remoteReset = 0; revHold = 0; phoneRumble = -Infinity; lastImpact = 0; }
        const p = peer?.read();
        if (!p) {
          r.input.steer = 0; r.input.throttle = 0; r.input.brake = 0.55;
          r.input.auto = r.input.reverse = r.input.drs = false; revHold = 0;
          return;
        }
        r.input.steer = p.steer;
        r.input.throttle = p.brake > 0 ? 0 : p.throttle;
        r.input.brake = p.brake;
        r.input.auto = p.brake < 0.05 && p.throttle < 0.05;
        revHold = p.brake > 0.5 && p.throttle < 0.05 && (r.playerSpeed < 0.4 || revHold > 0.45) ? revHold + dt : 0;
        r.input.reverse = revHold > 0.45;
        if (r.input.reverse) r.input.auto = false;
        const impact = r.haptic;
        if (r.phase === "racing" && intensity > 0) {
          if (impact > 0.16 && (impact > lastImpact + 0.06 || lastImpact <= 0.16) && now - phoneRumble >= 65) {
            peer?.haptic(impact * intensity, true); phoneRumble = now;
          } else if (impact <= 0.16 && r.hapticSurface > 0.065 && now - phoneRumble >= 140) {
            peer?.haptic(r.hapticSurface * intensity, false); phoneRumble = now;
          }
        }
        lastImpact = impact;
        r.input.drs = p.drs && p.brake === 0;
        if (p.pit > remotePit) { const reply = r.requestPit(); if (reply && radioOnRef.current) radioRef.current?.say(reply, mutedRef.current); }
        if (p.camera > remoteCamera) r.toggleCamera();
        if (p.reset > remoteReset) r.resetCar();
        remotePit = p.pit; remoteCamera = p.camera; remoteReset = p.reset;
        return;
      }
      const k = keys.current;
      const left = k.ArrowLeft || k.KeyA, right = k.ArrowRight;
      const gas = k.ArrowUp || k.KeyW, brk = k.ArrowDown || k.KeyS || k.Space;
      const kt = (right ? 1 : 0) - (left ? 1 : 0);
      const keyStep = dt * (kt ? 4 : 6);
      kSteer += Math.max(-keyStep, Math.min(keyStep, kt - kSteer));
      const vision = visionRef.current, v = vision?.state;
      if (vision) vision.centering = inRoom && (r.phase === "grid" || r.phase === "lights") ? "fast" : "slow";
      checkTick.current(dt);
      // holding the brake at a standstill selects reverse, like a road car's automatic
      revHold = brk && !gas && r.playerSpeed < 0.4 ? revHold + dt : brk && revHold > 0.45 ? revHold : 0;
      const manual = control === "keyboard";
      let steer = kSteer, throttle = gas ? 1 : 0, brake = brk ? 1 : 0, auto = !gas && !manual && v?.ready === true, reverse = revHold > 0.45;
      // Blend the tracker samples into a smooth wheel movement. Clearly tracked
      // two-handed turns respond faster while small corrections keep the same damping.
      if (v?.ready && Number.isFinite(v.steer)) {
        const st = wheel.current;
        const want = v.source === "none" && v.lostFor > 700 ? 0 : Math.max(-1, Math.min(1, v.steer));
        const firmTurn = v.source === "hands" && Math.abs(want) > 0.15;
        // the hands turn the wheel at the speed they turn: fast enough that the on-screen wheel
        // and the car answer the same movement in the same frame, still damped against jitter
        // A clearly tracked, deliberate turn is followed almost instantly (a time constant of
        // about 14 ms), so the wheel on screen and the front tyres answer the same hand movement
        // in the same frame; small corrections keep a little more damping against tracker noise.
        const follow = 1 - Math.exp(-dt * (firmTurn ? 72 : 54));
        const next = st.s + (want - st.s) * follow;
        // a single glitched reading cannot swing the whole wheel in one frame
        const step = Math.max(0.06, dt * (firmTurn ? 28 : 18));
        st.s = want === 0 && Math.abs(next) < 0.004 ? 0 : Math.max(st.s - step, Math.min(st.s + step, next));
      }
      // the pad only takes over when it is actually being used, so a resting controller never
      // fights the hands or the keys
      const pad = padRead();
      if (vibrating && pad?.gp.index !== vibrating.id) stopRumble();
      const padLive = !!pad && (Math.abs(pad.steer) > 0.02 || pad.throttle > 0.02 || pad.brake > 0.02);
      if (v?.ready && !left && !right) {
        steer = Math.max(-1, Math.min(1, wheel.current.s));
        // An open hand with the fingers down (the back of the hand toward the camera) is the
        // brake, and it stays on for as long as the hand is held like that.
        // the brake hand only cuts the drive of a car that is already rolling: a standing car is
        // never stranded by a gesture the tracker misread, the same rule as lost hands below
        if (v.brake && r.playerSpeed > 2.5) { brake = 1; throttle = 0; auto = false; }
        else if (v.source === "none" && v.lostFor > 700) {
          // The hands were out of view. This used to cut the throttle and add a quarter of brake
          // at ANY speed, so with the camera on but no hands recognised the car could not pull
          // away from the grid at all - not even with the accelerator held down. A car that is
          // already rolling still coasts down; a car that is standing still may always go, and
          // the driver's own pedal (keys, touch or pad) is never overruled.
          if (r.playerSpeed > 2.5 && !gas && !padLive) { auto = false; throttle = 0; brake = Math.max(brake, 0.25); }
        }

      }
      if (reverse) auto = false;
      if (pad) {
        if (pad.pit && !padPrev.pit) { const reply = r.requestPit(); if (reply && radioOnRef.current) radioRef.current?.say(reply, mutedRef.current); }
        if (pad.camera && !padPrev.camera) r.toggleCamera();
        if (pad.reset && !padPrev.reset) r.resetCar();
        padPrev.pit = pad.pit; padPrev.camera = pad.camera; padPrev.reset = pad.reset;
      }
      if (pad) {
        // Standard pad vibration, not steering-wheel torque. Prioritise impacts; never queue overlapping pulses.
        const vib = (pad.gp as unknown as { vibrationActuator?: Rumble }).vibrationActuator;
        if (vib?.playEffect && intensity > 0) {
          const impact = r.haptic > 0.18;
          const rough = Math.min(1, Math.max(impact ? r.haptic : 0, r.hapticSurface)) * intensity;
          if (rough > 0.045 && now - padRumble >= 96) {
            padRumble = now;
            vibrating = { id: pad.gp.index, actuator: vib };
            void vib.playEffect("dual-rumble", { duration: impact ? 85 : 65, startDelay: 0,
              weakMagnitude: rough * (impact ? 0.66 : 1), strongMagnitude: rough * (impact ? 1 : 0.46) }).catch(() => {});
          }
        }
        if (padLive) {
          steer = pad.steer;
          throttle = pad.throttle;
          brake = pad.brake;
          auto = false;
        }
        // holding the brake at a standstill reverses, exactly like the keyboard
        if (padLive && pad.brake > 0.5 && pad.throttle < 0.05 && r.playerSpeed < 0.4) {
          revHold += dt;
          reverse = revHold > 0.45;
        } else if (padLive) {
          revHold = 0;
          reverse = false;
        }
      }
      // Keyboard/touch: weather-aware speed assistance only; steering remains manual.
      // Manual braking and reverse always override the assist, and it never launches on the grid.
      if (manual && !padLive) {
        auto = !reverse && brake === 0 && r.phase === "racing";
        if (brake > 0 || reverse || auto) throttle = 0;
      }
      r.input.steer = steer;
      r.input.throttle = throttle;
      r.input.brake = brake;
      r.input.reverse = reverse;
      r.input.auto = auto;
      // DRS is held while the open hand is up, and the engine decides whether it may open.
      // The touch button writes its own flag, so a tap never steers the car (K is steering too).
      r.input.drs = !!(v?.ready && v.drs) || !!k.DRS || !!k.KeyD || !!pad?.drs;
      // re-render the page only when one of the few values it shows actually changed, not ten
      // times a second: a full re-render of the HUD is what makes a fast frame look jerky
      if (v?.ready && now - visT > 180) {
        visT = now;
        const key = `${v.hands}|${v.source}|${v.gesture}|${v.drs}|${v.lostFor > 700}|${v.quality.light}|${v.quality.distance}|${Math.round(v.quality.twoHands * 4)}|${Math.round(v.fps / 5)}|${Math.round(v.turn)}`;
        if (key !== visKey) {
          visKey = key;
          setVis({ hands: v.hands, source: v.source, gesture: v.gesture, drs: v.drs, fps: v.fps, lostFor: v.lostFor, turn: v.turn, quality: { ...v.quality } });
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf); stopOnHide(); stopRumble();
      window.removeEventListener("gamepaddisconnected", padDisconnected);
      window.removeEventListener("keydown", down); window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clearKeys);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [control]);


  function setTire(c: Compound) {
    setTireState(c);
    raceRef.current?.setTire(c);
  }

  async function startCamera() {
    if (visionRef.current) return visionRef.current.state.ready;
    setCam("loading");
    const v = new Vision();
    try {
      visionRef.current = v;
      await v.start((message) => { if (visionRef.current === v) setCamMsg(message); });
      if (visionRef.current !== v) { v.stop(); return false; }
      v.setSensitivity(sens);
      setCam("on");
      setCamMsg("");
      return true;
    } catch (e) {
      v.stop();
      if (visionRef.current !== v) return false;
      visionRef.current = null;
      if ((e as DOMException)?.name === "AbortError") return false;
      setCam("error");
      const err = e as DOMException;
      setCamMsg(
        err?.name === "NotAllowedError"
          ? "카메라 권한이 막혀 있어요. 주소창의 카메라 아이콘에서 허용한 뒤 다시 눌러 주세요."
          : err?.name === "NotFoundError"
            ? "연결된 카메라를 찾지 못했어요. 카메라를 연결하거나 키보드로 달려 주세요."
            : "카메라를 켜지 못했어요. 이 화면을 새 창으로 열어 다시 시도해 주세요.",
      );
      return false;
    }
  }

  function begin() {
    const r = raceRef.current;
    if (!r || r.phase !== "grid") return;
    releaseTemporaryAudioHold();
    // Silverstone keeps the F1 theme playing under the race, softer than on the home screen;
    // everywhere else the theme fades away as before.
    const silverstone = meta.id === "silverstone";
    if (silverstone) startMusic(0.32);
    else stopMusic();
    r.enableAudio();
    r.audio?.mute(soundPaused());
    if (practice && inRoom) r.startPractice();
    // a guest room drops the lights on a fixed clock so every screen starts together
    else r.startLights(inRoom);
    // Once the microphone is on it stays on: closing it when the race started was what made the
    // pit call need a button press at 300 km/h. (무전 버튼 mode still opens only from the button.)
    if (!radioOn) radioRef.current?.stop();
    else if (radioMode === "always") radioRef.current?.start();
  }

  const voiceCheck = radioOn && radioStatus !== "unsupported";

  // Microphone -> camera -> calibrated grip -> start. Keyboard bypasses camera only.
  async function go() {
    if (check || raceRef.current?.phase !== "grid" || (control === "phone" && !phoneRef.current?.read())) return;
    releaseTemporaryAudioHold();
    raceRef.current?.enableAudio();
    prepareRadioAudio();
    if (voiceCheck) { setCheck("voice"); return; }
    await afterVoice();
  }

  async function afterVoice() {
    const race = raceRef.current;
    if (!race || race.phase !== "grid" || pendingCameraCheck.current) return;
    const radio = radioRef.current!;
    radio.onHeard = undefined;
    radio.keepOpen = false;
    radio.stop();
    if (control === "camera") {
      if (cam === "loading") return;
      pendingCameraCheck.current = race;
      const ready = await startCamera();
      if (pendingCameraCheck.current !== race) return;
      pendingCameraCheck.current = null;
      if (!ready || raceRef.current !== race) { setCheck(null); return; }
      poseHold.current = 0;
      poseDone.current = false;
      setPoseProgress(0);
      setCheck("pose");
      return;
    }
    setCheck(null);
    beginRef.current();
  }

  function afterPose() { setCheck(null); beginRef.current(); }

  function cancelStart() {
    pendingCameraCheck.current = null;
    const vision = visionRef.current;
    visionRef.current = null;
    vision?.stop();
    wheel.current.s = 0;
    radioRef.current?.stop();
    setCam("off");
    setCamMsg("");
    setCheck(null);
  }

  function startNow() { void afterVoice(); }
  const afterVoiceRef = useRef(afterVoice);
  afterVoiceRef.current = afterVoice;

  // grip check: both fists seen for a moment = that is straight ahead
  const poseHold = useRef(0);
  const poseDone = useRef(false);
  const [poseProgress, setPoseProgress] = useState(0);
  const checkRef = useRef<Check>(null);
  checkRef.current = check;
  const afterPoseRef = useRef(afterPose);
  afterPoseRef.current = afterPose;
  const checkTick = useRef((_dt: number) => {});
  checkTick.current = (dt) => {
    if (checkRef.current !== "pose" || poseDone.current) return;
    const vision = visionRef.current;
    const ok = vision?.hasWheelGrip();
    // the tracker drops a frame here and there, so the hold fills quickly and drains slowly: the
    // pose counts as soon as the hands have been seen long enough, without pressing anything
    poseHold.current = Math.max(0, poseHold.current + (ok ? dt * 1.25 : -dt * 0.7));
    const p = Math.min(1, poseHold.current / 1.2);
    setPoseProgress((old) => (Math.abs(old - p) > 0.04 || (p === 1) !== (old === 1) ? p : old));
    if (p >= 1) {
      poseDone.current = true;
      vision?.calibrate();
    }
  };

  useEffect(() => {
    if (check !== "pose" || poseProgress < 1) return;
    const timer = window.setTimeout(() => afterPoseRef.current(), 150);
    return () => window.clearTimeout(timer);
  }, [check, poseProgress]);

  // radio check: the engineer calls, the driver answers "박스 박스" - the same words that call
  // the car in during the race, so the test proves the pit call itself works on this device
  const [voiceTest, setVoiceTest] = useState<VoiceTest>(VOICE_TEST0);
  useEffect(() => {
    if (check !== "voice") return;
    const radio = radioRef.current!;
    let done = false, misses = 0, t = 0, t2 = 0;
    const intro = "라디오 체크. 잘 들리면 박스 박스라고 말해 보세요.";
    setEngineer(intro);
    setVoiceTest(VOICE_TEST0);
    radio.keepOpen = true;
    radio.start();
    radio.say(intro, mutedRef.current);
    // the engineer no longer speaks out loud, so nothing has to be muted before listening
    radio.hush();
    const quiet = window.setTimeout(() => setVoiceTest((v) => (v.heard ? v : { ...v, quiet: true })), 12000);
    const answer = (line: string, spoken = line) => { setEngineer(line); radio.say(spoken, mutedRef.current); };
    radio.onHeard = (text, final, cmd) => {
      if (done) return;
      if (cmd === "box") {
        done = true;
        setVoiceTest((v) => ({ ...v, heard: text, state: "ok", quiet: false }));
        // heard: close the microphone now so the reply already plays with clean sound
        radio.keepOpen = false;
        radio.stop();
        playBoxBox(mutedRef.current);
        const reply = "박스 박스, 확인! 마이크 테스트 완료. 다음 단계로 진행합니다.";
        let gone = false;
        const go = () => { if (gone) return; gone = true; void afterVoiceRef.current(); };
        setEngineer(reply);
        radio.say(reply, mutedRef.current);
        t = window.setTimeout(go, 650);
        t2 = window.setTimeout(go, 2000); // in case the browser never reports the end of the speech
        return;
      }
      if (cmd === "cancel") {
        setVoiceTest((v) => ({ ...v, heard: text, state: "cancel", quiet: false }));
        answer("취소도 잘 알아들었어요. 이번엔 박스 박스라고 해 보세요.");
        return;
      }
      setVoiceTest((v) => ({ ...v, heard: text, state: final ? "miss" : "listening", quiet: false, misses: final ? misses + 1 : misses }));
      if (!final) return;
      misses++;
      if (misses >= 3) answer("마이크는 잘 들려요. 박스 박스가 잘 안 되면 달리는 중에 P 키나 피트 버튼을 써도 돼요.");
      else answer(`“${text.trim()}”(으)로 들렸어요. 박스 박스, 또박또박 한 번 더요.`, "잘 못 알아들었어요. 박스 박스, 한 번 더요.");
    };
    return () => { radio.onHeard = undefined; radio.keepOpen = false; clearTimeout(t); clearTimeout(t2); clearTimeout(quiet); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [check]);

  function rerollWeather() {
    const w = randomWeather(desert, weather);
    setWeatherState(w);
    raceRef.current?.setWeather(w);
  }

  // rain intensity: none (dry, grey sky), light rain, or a full wet race
  function setRainLevel(v: number) {
    const w: Weather = v === 0 ? "overcast" : v <= 0.5 ? "drizzle" : "rain";
    setWeatherState(w);
    raceRef.current?.setWeather(w);
  }

  // fog bank thickness while it rains
  function setMistLevel(m: number) {
    setMistState(m);
    raceRef.current?.setMist(m);
  }

  function rerollTime() {
    const h = randomStartHour();
    setStartHour(h);
    raceRef.current?.setStartHour(h);
  }

  function pitButton() {
    const reply = raceRef.current?.requestPit();
    if (reply && radioOn) radioRef.current?.say(reply, muted);
  }

  function restart() {
    setHud(null);
    cancelStart();
    keys.current = {};
    // a room starts together: after a race everybody presses 준비 again
    setMyReady(false);
    roomRef.current?.setReady(false);
    setRunKey((k) => k + 1);
  }

  async function copyRoom() {
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* the code is on screen to type out anyway */ }
  }

  const goRef = useRef(go);
  goRef.current = go;
  const beginRef = useRef(begin);
  beginRef.current = begin;

  // guest room: everybody on the grid presses 준비, and the start lights come on for everyone
  const roomSize = roomPlayers.length + 1;
  const readyCount = roomPlayers.filter((p) => p.ready).length + (myReady ? 1 : 0);
  const allReady = inRoom && myReady && roomPlayers.every((p) => p.ready);
  const [countdown, setCountdown] = useState(0);

  function toggleReady() {
    const next = !myReady;
    if (next && control === "phone" && !phoneRef.current?.read()) return;
    if (next) {
      raceRef.current?.enableAudio(); // this click is the one that unlocks race sound
      if (control === "camera" && cam !== "on") void startCamera();
    }
    setMyReady(next);
    roomRef.current?.setReady(next);
  }

  // A guest room starts together: every browser sees the last 준비 within one presence round
  // (about 150 ms), so one shared 4.5-second countdown starts the field at the same moment, and
  // the lights themselves run on a fixed clock (startLights(true)) instead of a random beat.
  useEffect(() => {
    if (!allReady || loading || check || raceRef.current?.phase !== "grid") {
      setCountdown(0);
      return;
    }
    let left = 4.5;
    setCountdown(left);
    const timer = window.setInterval(() => {
      left = Math.max(0, left - 0.1);
      setCountdown(left);
      if (left > 0) return;
      window.clearInterval(timer);
      beginRef.current();
    }, 100);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allReady, loading, check]);
  const talkRef = useRef(talk);
  talkRef.current = talk;
  const phase = hud?.phase ?? "grid";
  useEffect(() => {
    if (phase !== "lights" && phase !== "racing") return;
    wheel.current.s = 0;
    if (inRoom && visionRef.current?.hasWheelGrip()) visionRef.current.calibrate();
  }, [phase, inRoom]);
  const pit = hud?.pit;
  const listening = radioOn && radioStatus === "listening";
  const player = hud?.tower.findIndex((t) => t.player) ?? -1;
  const camReady = control !== "phone" && cam === "on";

  // The HUD is drawn for a big desktop window. On a shorter or smaller browser window it covered
  // the track and the bottom row (map, wheel, camera) fell past the edge, so it is scaled to the
  // real visible box: full size on a 1700×1000 window and down to 72% on a small one.
  const [vp, setVp] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const read = () => {
      const v = window.visualViewport;
      setVp({ w: Math.round(v?.width ?? window.innerWidth), h: Math.round(v?.height ?? window.innerHeight) });
    };
    read();
    window.addEventListener("resize", read);
    window.addEventListener("orientationchange", read);
    window.visualViewport?.addEventListener("resize", read);
    return () => {
      window.removeEventListener("resize", read);
      window.removeEventListener("orientationchange", read);
      window.visualViewport?.removeEventListener("resize", read);
    };
  }, []);
  const uiScale = vp.w ? Math.max(0.72, Math.min(1, vp.w / 1700, vp.h / 1000)) : 1;

  const view = { wheelCode, phoneStatus, phoneReady, phoneVerify, approvePhone, reconnectPhone, copyPhoneLink, phoneCopied, COMPOUNDS, LEVELS, WEATHER, allReady, cam, camMsg, camReady, canvasRef, check, control, copied, copyRoom, countdown, diff, engineer, fmtClock, go, grid, heard, hud, inRoom, keys, laps, listening, loading, me, meta, micToggle, miniRef, muted, myReady, myTeam, nav, newPb, partOfDay, pb, perf, phase, pit, pitButton, player, poseProgress, practice, tt, raceRef, radioMode, radioOn, radioRef, radioStatus, readyCount, rerollTime, rerollWeather, restart, roomCode, roomPlayers, roomSize, roomStatus, sens, setCheck, setControl, setDiff, setMuted, setRadioMode, setRadioOn, setSens, setTire, startCamera, startHour, startNow, talk, tire, touchDrive, toggleReady, uiScale, mist, setMistLevel, setRainLevel, vis, visionRef, voiceCheck, voiceTest, vp, weather };
  return (
    <RaceCtx.Provider value={{ ...view, cancelStart, trialHasGhost, trialGhostOn, trialGuideOn, setTrialGhostOn, setTrialGuideOn }}>
      <RaceView runKey={runKey} loadIssue={loadIssue} contextLost={contextLost} />
    </RaceCtx.Provider>
  );
}
