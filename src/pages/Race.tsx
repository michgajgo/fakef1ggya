import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { GRID_SIZE, TEAMS, findCircuit, findDriver } from "../game/circuits";
import { loadTrack } from "../game/track";
import { WEATHER, fmtClock, parseHour, parseWeather, partOfDay, randomStartHour, randomWeather, type Weather } from "../game/sky";
import { CAM_NAMES, PART_NAMES, Race, fmtTime, type Damage, type Hud, type LapEntry, type Part, type SectorColor } from "../game/engine";
import { Vision, type Sensitivity, type VisionState } from "../game/vision";
import { TeamRadio, type RadioMode, type VoiceStatus } from "../game/voice";
import { playBoxBox, stopMusic } from "../game/audio";
import { COMPOUNDS, TIRES, type Compound } from "../game/tires";
import { LEVELS, parseLevel, type Level } from "../game/settings";
import SteeringWheel from "../components/SteeringWheel";
import CameraView from "../components/CameraView";
import { Room, normalizeCode, validCode, type RoomPlayer, type RoomStatus } from "../lib/multiplayer";

type CamStatus = "off" | "loading" | "on" | "error";
// the short check before the lights: grip once, then a radio check
type Check = null | "pose" | "voice";
// the "박스 박스" test: what the microphone heard last and whether it counted as the pit call
type VoiceTest = { heard: string; state: "wait" | "listening" | "miss" | "cancel" | "ok"; misses: number; quiet: boolean };
const VOICE_TEST0: VoiceTest = { heard: "", state: "wait", misses: 0, quiet: false };

const SECTOR_BG: Record<SectorColor, string> = { none: "bg-white/15", yellow: "bg-[#f5c518]", green: "bg-[#2bd46b]", purple: "bg-[#a64dff]" };

export default function RacePage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const meta = findCircuit(id);
  // practice: alone on track, as many laps as you like, every lap time listed
  const practice = sp.get("mode") === "practice";
  const laps = practice ? 9999 : Math.max(1, Math.min(10, Number(sp.get("laps") ?? 3) || 3));
  const grid = Math.max(0, Math.min(GRID_SIZE - 1, Number(sp.get("grid") ?? 11) - 1));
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
  const [check, setCheck] = useState<Check>(null);
  const [engineer, setEngineer] = useState("");
  const [diff, setDiff] = useState<Level>(parseLevel(sp.get("diff")));
  const [tire, setTireState] = useState<Compound>((COMPOUNDS as string[]).includes(sp.get("tire") ?? "") ? (sp.get("tire") as Compound) : "medium");
  const [control, setControl] = useState<"camera" | "keyboard">(sp.get("control") === "keyboard" ? "keyboard" : "camera");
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
  const visionRef = useRef<Vision | null>(null);
  const keys = useRef<Record<string, boolean>>({});
  // the wheel as the car sees it: one smoothed value, so it behaves the same at 30 fps as at 120
  const wheel = useRef({ s: 0 });
  const [hud, setHud] = useState<Hud | null>(null);
  const [cam, setCam] = useState<CamStatus>("off");
  const [camMsg, setCamMsg] = useState("");
  const [loading, setLoading] = useState(true);
  const [muted, setMuted] = useState(false);
  const [vis, setVis] = useState<Pick<VisionState, "hands" | "source" | "gesture" | "drs" | "fps" | "lostFor" | "quality">>({ hands: 0, source: "none", gesture: "none", drs: false, fps: 0, lostFor: 0, quality: { light: "ok", distance: null, twoHands: 0 } });
  const [runKey, setRunKey] = useState(0);
  const [assist, setAssist] = useState(true);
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
  const [radioMode, setRadioModeState] = useState<RadioMode>(() => (localStorage.getItem("airgrid.radioMode") === "push" ? "push" : "always"));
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
  const pbKey = `airgrid.pb.${meta.id}`;
  const [pb, setPb] = useState(() => Number(localStorage.getItem(pbKey)) || 0);
  const pbRef = useRef(pb);
  pbRef.current = pb;
  const [newPb, setNewPb] = useState(0);
  useEffect(() => {
    if (!newPb) return;
    const t = setTimeout(() => setNewPb(0), 4000);
    return () => clearTimeout(t);
  }, [newPb]);

  // engine lifecycle
  useEffect(() => {
    setLoading(true);
    let race: Race | null = null, gone = false;
    loadTrack(meta.id).then((raw) => {
      if (gone) return;
      race = new Race(canvasRef.current!, { circuit: meta.id, laps, gridSlot: grid, difficulty: diff, assist, tire, driver: me.code, startHour: startHourRef.current, weather: weatherRef.current, practice, solo: inRoom }, raw, miniRef.current!);
      race.onHud = setHud;
      race.onLap = (e) => {
        if (e.note !== "" || e.t < 20) return;
        const old = pbRef.current;
        if (old && e.t >= old) return;
        localStorage.setItem(pbKey, String(e.t));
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
    });
    return () => { gone = true; race?.dispose(); raceRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.id, laps, grid, diff, me.code, runKey, practice, inRoom]);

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
    return () => radio.stop();
  }, []);

  useEffect(() => {
    const radio = radioRef.current!;
    // 계속 듣기 opens the microphone once and keeps it open; 무전 버튼 opens it only from the
    // button. Turning on the lights no longer closes a microphone that was already on.
    if (!radioOn) radio.stop();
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
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    let revHold = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const r = raceRef.current;
      if (!r) return;
      const k = keys.current;
      const left = k.ArrowLeft || k.KeyA, right = k.ArrowRight || k.KeyD;
      const gas = k.ArrowUp || k.KeyW, brk = k.ArrowDown || k.KeyS || k.Space;
      const kt = (right ? 1 : 0) - (left ? 1 : 0);
      const keyStep = dt * (kt ? 4 : 6);
      kSteer += Math.max(-keyStep, Math.min(keyStep, kt - kSteer));
      const vision = visionRef.current, v = vision?.state;
      // while waiting on the grid and under the lights, whatever the hands hold is straight ahead
      if (vision) vision.centering = r.phase === "racing" || r.phase === "finished" ? "slow" : "fast";
      checkTick.current(dt);
      // holding the brake at a standstill selects reverse, like a road car's automatic
      revHold = brk && !gas && r.playerSpeed < 0.4 ? revHold + dt : brk && revHold > 0.45 ? revHold : 0;
      let steer = kSteer, throttle = gas ? 1 : 0, brake = brk ? 1 : 0, auto = assist && !gas, reverse = revHold > 0.45;
      // Blend the tracker samples into a smooth wheel movement. Clearly tracked
      // two-handed turns respond faster while small corrections keep the same damping.
      if (v?.ready && Number.isFinite(v.steer)) {
        const st = wheel.current;
        const want = Math.max(-1, Math.min(1, v.steer));
        const firmTurn = v.source === "hands" && Math.abs(want) > 0.15;
        const follow = 1 - Math.exp(-dt * (firmTurn ? 31 : 24));
        const next = st.s + (want - st.s) * follow;
        // a single glitched reading cannot swing the whole wheel in one frame
        const step = Math.max(0.03, dt * (firmTurn ? 7.5 : 5.5));
        st.s = want === 0 && Math.abs(next) < 0.004 ? 0 : Math.max(st.s - step, Math.min(st.s + step, next));
      }
      if (v?.ready && !left && !right) {
        steer = Math.max(-1, Math.min(1, wheel.current.s));
        // An open hand with the fingers down (the back of the hand toward the camera) is the
        // brake, and it stays on for as long as the hand is held like that.
        if (v.brake) { brake = 1; throttle = 0; auto = false; }
        else if (v.source === "none" && v.lostFor > 700) { auto = false; throttle = 0; brake = Math.max(brake, 0.25); }
      } else if (!v?.ready && control === "keyboard" && !assist) {
        auto = false;
      }
      if (reverse) auto = false;
      r.input.steer = steer;
      r.input.throttle = throttle;
      r.input.brake = brake;
      r.input.reverse = reverse;
      r.input.auto = auto;
      r.input.steerAssist = assist && !(v?.ready && v.source === "none" && v.lostFor > 700);
      // DRS is held while the open hand is up, and the engine decides whether it may open
      r.input.drs = !!(v?.ready && v.drs) || (control === "keyboard" && !!k.KeyD);
      // re-render the page only when one of the few values it shows actually changed, not ten
      // times a second: a full re-render of the HUD is what makes a fast frame look jerky
      if (v?.ready && now - visT > 180) {
        visT = now;
        const key = `${v.hands}|${v.source}|${v.gesture}|${v.drs}|${v.lostFor > 700}|${v.quality.light}|${v.quality.distance}|${Math.round(v.quality.twoHands * 4)}|${Math.round(v.fps / 5)}`;
        if (key !== visKey) {
          visKey = key;
          setVis({ hands: v.hands, source: v.source, gesture: v.gesture, drs: v.drs, fps: v.fps, lostFor: v.lostFor, quality: { ...v.quality } });
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assist, control]);

  useEffect(() => { raceRef.current?.audio?.mute(muted); }, [muted]);

  function setTire(c: Compound) {
    setTireState(c);
    raceRef.current?.setTire(c);
  }

  async function startCamera() {
    if (visionRef.current?.state.ready) return true;
    setCam("loading");
    try {
      const v = new Vision();
      visionRef.current = v;
      await v.start(setCamMsg);
      v.setSensitivity(sens);
      setCam("on");
      setCamMsg("");
      return true;
    } catch (e) {
      visionRef.current = null;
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
    stopMusic();
    r.enableAudio();
    r.audio?.mute(muted);
    if (practice) r.startPractice();
    // a guest room drops the lights on a fixed clock so every screen starts together
    else r.startLights(inRoom);
    // Once the microphone is on it stays on: closing it when the race started was what made the
    // pit call need a button press at 300 km/h. (무전 버튼 mode still opens only from the button.)
    if (!radioOn) radioRef.current?.stop();
    else if (radioMode === "always") radioRef.current?.start();
  }

  const voiceCheck = radioOn && radioStatus !== "unsupported";

  // one press: camera on -> hold the wheel once -> radio check -> lights
  async function go() {
    if (check || raceRef.current?.phase !== "grid") return;
    raceRef.current?.enableAudio(); // unlock sound while this still counts as a click
    // the intro theme keeps playing through the camera and radio checks; begin() fades it out
    // once the race screen is actually up
    if (control === "camera") {
      if (cam === "loading") return;
      if (cam !== "on" && !(await startCamera())) return;
      poseHold.current = 0;
      poseDone.current = false;
      setPoseProgress(0);
      setCheck("pose");
      return;
    }
    if (voiceCheck) { setCheck("voice"); return; }
    begin();
  }

  function afterPose() {
    if (radioOnRef.current && radioRef.current!.status !== "unsupported") setCheck("voice");
    else { setCheck(null); beginRef.current(); }
  }

  function startNow() {
    setCheck(null);
    radioRef.current!.onHeard = undefined;
    beginRef.current();
  }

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
    const v = visionRef.current?.state;
    const ok = !!v && v.hands === 2 && v.gesture === "drive";
    // the tracker drops a frame here and there, so the hold fills quickly and drains slowly: the
    // pose counts as soon as the hands have been seen long enough, without pressing anything
    poseHold.current = Math.max(0, poseHold.current + (ok ? dt * 1.25 : -dt * 0.7));
    const p = Math.min(1, poseHold.current / 1.2);
    setPoseProgress((old) => (Math.abs(old - p) > 0.04 || (p === 1) !== (old === 1) ? p : old));
    if (p >= 1) {
      // straight on to the radio check (or the lights): no "건너뛰기" press needed
      poseDone.current = true;
      visionRef.current?.calibrate();
      setTimeout(() => afterPoseRef.current(), 400);
    }
  };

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
        playBoxBox(mutedRef.current);
        setVoiceTest((v) => ({ ...v, heard: text, state: "ok", quiet: false }));
        // heard: close the microphone now so the reply already plays with clean sound
        radio.keepOpen = false;
        if (radioModeRef.current === "push") radio.stop();
        const reply = practice
          ? "박스 박스, 확인! 잘 들려요. 달리다가 이렇게 말하면 피트로 불러요. 나가도 좋아요."
          : "박스 박스, 확인! 잘 들려요. 레이스 중에 이렇게 말하면 피트로 불러요. 곧 신호 들어갑니다.";
        let gone = false;
        const go = () => { if (gone) return; gone = true; setCheck(null); beginRef.current(); };
        setEngineer(reply);
        radio.say(reply, mutedRef.current, () => { t = window.setTimeout(go, mutedRef.current ? 2600 : 350); });
        t2 = window.setTimeout(go, 9000); // in case the browser never reports the end of the speech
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
  // The lights go out: take the hands exactly as they are held now as straight ahead and drop
  // whatever steering was left over from the start checks, so the wheel answers from the first metre.
  useEffect(() => {
    if (phase !== "lights" && phase !== "racing") return;
    // The hands are read again the moment the start lights come on, and once more as they go out:
    // whatever the driver is holding under the lights becomes straight ahead, so the wheel is
    // level from the first metre instead of keeping the angle the pre-race check happened to see.
    wheel.current.s = 0;
    visionRef.current?.calibrate();
  }, [phase]);
  const pit = hud?.pit;
  const listening = radioOn && radioStatus === "listening";
  const player = hud?.tower.findIndex((t) => t.player) ?? -1;
  const camReady = cam === "on";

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

  return (
    <div className="race fixed inset-x-0 top-0 select-none overflow-hidden bg-[#0d0f14] text-white" style={{ height: vp.h ? `${vp.h}px` : "100dvh" }}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      <div className="absolute left-0 top-0" style={{ width: `calc(100% / ${uiScale})`, height: `calc(100% / ${uiScale})`, transform: `scale(${uiScale})`, transformOrigin: "top left" }}>

      {loading && (
        <div className="absolute inset-0 z-30 grid place-items-center bg-[#0d0f14]">
          <div className="text-center">
            <div className="font-display text-3xl font-bold">{meta.name}</div>
            <div className="mt-2 text-sm text-[#8a93a6]">서킷을 짓고 있어요 · 현지 시각 {fmtClock(startHour)} · {WEATHER[weather].name}</div>
            <div className="mt-1 text-xs text-[#6f7789]">제작자: 성주현</div>
          </div>
        </div>
      )}

      {/* top bar: position, lap, times */}
      <div className="pointer-events-none absolute left-0 right-0 top-0 flex items-start justify-between p-3 md:p-4">
        <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2">
          <Link to="/" className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm">← 서킷</Link>
          <button onClick={() => setMuted((m) => !m)} className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm" aria-pressed={muted}>{muted ? "소리 켜기" : "소리 끄기"}</button>
          {practice && phase === "racing" && (
            <button onClick={() => raceRef.current?.endPractice()} className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs font-semibold sm:px-3 sm:text-sm">연습 끝내기</button>
          )}
          <button onClick={() => raceRef.current?.toggleCamera()} aria-label="시점 바꾸기" className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm">{CAM_NAMES[hud?.camera ?? "chase"]} ↻</button>
        </div>
        {hud?.camera !== "tcam" && hud?.camera !== "cockpit" && (
          <div className="pointer-events-none absolute left-1/2 top-1 hidden -translate-x-1/2 text-[11px] tabular-nums text-white/45 md:block">{hud?.fps ?? 0} fps{hud ? ` · ${hud.res}p` : ""}</div>
        )}
        <div className="lg-chip flex items-stretch overflow-hidden">
          <div className="grid place-items-center bg-[#e10600] px-2.5 sm:px-3">
            {practice
              ? (
                <div className="py-1.5 text-center sm:py-0">
                  <div className="font-display text-xl font-bold leading-none max-sm:hidden">연습</div>
                  {/* phones: no room for the lap-time boxes, so the red box carries the times */}
                  <div className={`font-display text-base font-bold leading-none tabular-nums sm:hidden ${hud && !hud.lapClean && phase === "racing" ? "line-through decoration-white/70" : ""}`}>{fmtTime(hud?.lapTime ?? 0)}</div>
                  <div className="mt-1 text-[10px] leading-none tabular-nums text-white/85 sm:hidden">최고 {fmtTime(cleanBest(hud?.lapLog ?? []))}</div>
                </div>
              )
              : <div className="font-display text-xl sm:text-2xl font-bold leading-none tabular-nums">P{hud?.position ?? grid + 1}</div>}
          </div>
          <div className="hidden border-r border-white/10 px-2.5 py-1.5 sm:block">
            <div className="whitespace-nowrap text-[10px] text-[#aab2c3]">현지 시각 · <span aria-hidden>{WEATHER[weather].icon} </span>{WEATHER[weather].name}</div>
            <div className="font-display text-base font-semibold tabular-nums">{hud?.clock ?? fmtClock(startHour)}</div>
          </div>
          <div className={`px-2.5 py-1.5 sm:px-3 ${practice ? "max-sm:hidden" : ""}`}>
            <div className="text-[10px] text-[#aab2c3]">랩</div>
            <div className="font-display text-base font-semibold tabular-nums">{hud?.lap ?? 1}{!practice && <span className="text-[#8a93a6]">/{laps}</span>}</div>
          </div>
          <div className="hidden px-3 py-1.5 sm:block">
            <div className="text-[10px] text-[#aab2c3]">현재 랩</div>
            <div className={`font-display text-base font-semibold tabular-nums ${hud && !hud.lapClean && phase === "racing" ? "text-[#8a93a6] line-through decoration-[#e10600]" : ""}`}>{fmtTime(hud?.lapTime ?? 0)}</div>
            <div className="mt-1 flex gap-1">
              {(hud?.sectors ?? ["none", "none", "none"]).map((s, k) => <div key={k} className={`h-1 w-7 rounded-full ${SECTOR_BG[s]}`} />)}
            </div>
          </div>
          <div className="hidden px-3 py-1.5 md:block">
            <div className="text-[10px] text-[#aab2c3]">최고 랩</div>
            <div className="font-display text-base font-semibold tabular-nums text-[#c99bff]">{fmtTime(practice ? cleanBest(hud?.lapLog ?? []) : hud?.bestLap ?? 0)}</div>
            <div className="text-[10px] tabular-nums text-[#8a93a6]">{practice ? <>내 기록 {pb ? fmtTime(pb) : "없음"}</> : <>직전 {fmtTime(hud?.lastLap ?? 0)}</>}</div>
          </div>
        </div>
      </div>

      {/* practice: the lap list */}
      {practice && <LapList log={hud?.lapLog ?? []} pb={pb} clean={hud?.lapClean ?? true} running={phase === "racing"} lapTime={hud?.lapTime ?? 0} name={meta.name} />}

      {newPb > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-24 z-10 -translate-x-1/2 rounded bg-[#7b3fe4] px-4 py-2 text-center shadow-lg" role="status">
          <div className="text-xs font-semibold">개인 최고 기록</div>
          <div className="font-display text-2xl font-bold tabular-nums">{fmtTime(newPb)}</div>
        </div>
      )}

      {/* rear-view mirror: the 3D canvas draws the road behind into the same rectangle, this is
          only the housing around it. Both use 30% of the width at 1.2% from the top. */}
      {hud && (hud.camera === "tcam" || hud.camera === "cockpit") && (
        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2" style={{ top: "1.2%", width: "30%" }} aria-hidden="true">
          <div className="w-full rounded-[9px] border border-white/30 shadow-[0_8px_26px_rgba(0,0,0,0.6)] ring-1 ring-black/60" style={{ aspectRatio: "3.4 / 1" }} />
        </div>
      )}

      {/* timing tower: broadcast style, dark rows, red leader, white player row */}
      <div className={`pointer-events-none absolute left-0 top-[3.5rem] hidden max-h-[calc(100dvh-4.5rem)] w-[12rem] overflow-hidden text-xs shadow-[0_14px_34px_rgba(0,0,0,0.55)] ${practice || inRoom ? "" : "md:block"}`}>
        <div className="flex items-stretch justify-between bg-[#0b0c10]/95 px-2 py-1.5">
          <span className="font-display text-[13px] font-black italic leading-none tracking-tight">에쁘 <span className="text-[#e10600]">1</span></span>
          <span className="self-center text-[10px] font-semibold uppercase tracking-[0.16em] text-[#aab2c3]">
            {practice ? "연습" : <>LAP {hud?.lap ?? 1}/{laps}</>}
          </span>
        </div>
        {towerRows(hud?.tower ?? [], player).map(({ t, k, gap }) => (
          <div key={t.code + k} className={`flex items-center gap-1.5 border-b border-black/50 px-1.5 py-[1.5px] leading-[1.4] ${t.player ? "bg-white text-[#0d0f14]" : k === 0 ? "bg-[#e10600] text-white" : "bg-[#0e1014]/88 text-white"} ${gap ? "border-t border-dashed border-white/25" : ""}`}>
            <span className="w-5 text-center font-display text-[11px] font-bold tabular-nums">{k + 1}</span>
            <span className="h-3.5 w-[3px] rounded-sm" style={{ background: `linear-gradient(${t.color} 55%, ${t.color2} 55%)` }} />
            <span className="w-9 font-display font-bold">{t.code}</span>
            <span className={`ml-auto pr-0.5 font-display tabular-nums ${t.player ? "text-[#0d0f14]" : "text-white/80"}`}>{t.gap}</span>
          </div>
        ))}
      </div>

      {/* driver card, bottom left over the minimap: position, name, tyre, gap, sectors */}
      {hud && phase !== "grid" && (
        <div className="pointer-events-none absolute left-2 bottom-[calc(12.6rem+env(safe-area-inset-bottom))] hidden w-[13.5rem] overflow-hidden bg-[#0b0c10]/88 shadow-[0_10px_28px_rgba(0,0,0,0.5)] md:block [@media(max-height:640px)]:hidden">
          <div className="flex items-stretch border-b border-white/10">
            <div className="grid w-8 place-items-center bg-white/12 font-display text-base font-bold tabular-nums">{hud.position}</div>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1">
              <span className="h-3.5 w-[3px] shrink-0 rounded-sm" style={{ background: myTeam.primary }} />
              <span className="truncate font-display text-[13px] font-bold uppercase tracking-wide">{me.code}</span>
              <span className="ml-auto shrink-0 font-display text-[11px] font-bold" style={{ color: TIRES[hud.tire].color }}>{TIRES[hud.tire].short}</span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <span className="font-display text-lg font-bold leading-none tabular-nums">{hud.tower[player]?.gap || "—"}</span>
            <span className="flex gap-1">
              {(hud.sectors ?? ["none", "none", "none"]).map((s, k) => <span key={k} className={`h-1.5 w-5 rounded-sm ${SECTOR_BG[s]}`} />)}
            </span>
          </div>
        </div>
      )}

      {/* minimap */}
      <div className="pointer-events-none absolute left-2 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] lg-chip p-1 max-sm:bottom-auto max-sm:top-[3.75rem] [@media(max-height:640px)]:bottom-auto [@media(max-height:640px)]:top-[3.75rem]">
        <canvas ref={miniRef} width={220} height={180} className="h-[86px] w-[106px] md:h-[140px] md:w-[172px] [@media(max-height:640px)]:h-[96px] [@media(max-height:640px)]:w-[118px]" />
      </div>

      {/* speed / gear / wheel */}
      <div className="pointer-events-none absolute left-1/2 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] flex -translate-x-1/2 items-end gap-2 sm:gap-4">
        <div className="text-right">
          <div className="font-display text-4xl font-bold leading-none tabular-nums md:text-5xl">{hud?.speed ?? 0}</div>
          <div className="text-[11px] text-[#aab2c3]">km/h</div>
        </div>
        <div className="flex flex-col items-center">
          <SteeringWheel angle={((control === "camera" && visionRef.current?.state.ready ? hud?.hands : hud?.steer) ?? 0) * 80} rpm={hud?.rpm ?? 4000} gear={gearLabel(hud?.gear ?? 0)} className="w-[132px] sm:w-[168px] md:w-[196px] [@media(max-height:640px)]:w-[132px]" />
          <div className="mt-1 flex w-32 gap-1 sm:w-40">
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-white/15"><div className="h-full bg-[#2bd46b]" style={{ width: `${(hud?.throttle ?? 0) * 100}%` }} /></div>
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-white/15"><div className="h-full bg-[#e10600]" style={{ width: `${(hud?.brake ?? 0) * 100}%` }} /></div>
          </div>
        </div>
        <div>
          <div className={`font-display text-4xl font-bold leading-none md:text-5xl ${hud?.gear === -1 ? "text-[#4ea1ff]" : ""}`}>{gearLabel(hud?.gear ?? 0)}</div>
          <div className="text-[11px] text-[#aab2c3]">기어</div>
        </div>
      </div>
