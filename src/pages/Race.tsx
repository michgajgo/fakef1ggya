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
    else { radio.keepOpen = true; radio.reset(); }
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
    const live = hud?.phase === "lights" || hud?.phase === "racing";
    if (radioOn && radioMode === "always" && live) radio.start();
    else if (!radioOn || (radioMode === "push" && live && hud?.phase === "lights")) radio.stop();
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
        // the hands only steer and ask for DRS: an open palm is not a brake any more, so the
        // car coasts (or the assist keeps braking for the corner) while the wing is requested
        if (v.source === "none" && v.lostFor > 700) { auto = false; throttle = 0; brake = Math.max(brake, 0.25); }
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
    else r.startLights();
    if (radioOn && radioMode === "always") radioRef.current?.start();
    else radioRef.current?.stop();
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

  function toggleReady() {
    const next = !myReady;
    if (next) {
      raceRef.current?.enableAudio(); // this click is the one that unlocks race sound
      if (control === "camera" && cam !== "on") void startCamera();
    }
    setMyReady(next);
    roomRef.current?.setReady(next);
  }

  useEffect(() => {
    if (!allReady || loading || check || raceRef.current?.phase !== "grid") return;
    beginRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allReady, loading, check]);
  const talkRef = useRef(talk);
  talkRef.current = talk;
  const phase = hud?.phase ?? "grid";
  // The lights go out: take the hands exactly as they are held now as straight ahead and drop
  // whatever steering was left over from the start checks, so the wheel answers from the first metre.
  useEffect(() => {
    if (phase !== "racing") return;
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

      {/* tyre + pit */}
      {phase !== "grid" && hud && (
        <div className="absolute right-2 top-[7.5rem] flex flex-col items-end gap-1.5">
          <div className={`lg-chip pointer-events-none flex max-w-[15rem] items-center gap-2 px-2.5 py-1.5 text-[11px] ${hud.drs.on ? "lg-chip-on" : ""}`}>
            <span className={`font-display text-[12px] font-bold ${hud.drs.on ? "text-[#2bd46b]" : hud.drs.available ? "text-[#f5c518]" : "text-[#8a93a6]"}`}>DRS</span>
            <span className="text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
              {hud.drs.on ? "열림 · 최고 속도" : hud.drs.available ? "사용 가능 · 손바닥을 펴세요" : hud.drs.reason}
            </span>
          </div>
          <div className="lg-chip pointer-events-none flex items-center gap-2 px-2.5 py-1.5">
            <TireIcon c={hud.tire} />
            <div>
              <div className="text-[11px] leading-none text-[#aab2c3]">{TIRES[hud.tire].name}</div>
              <div className="mt-1 h-1.5 w-16 overflow-hidden rounded bg-white/15">
                <div className={`h-full ${hud.wear > 1 ? "bg-[#ff3b30]" : hud.wear > 0.7 ? "bg-[#f5c518]" : "bg-[#2bd46b]"}`} style={{ width: `${Math.max(0, 100 - Math.min(1, hud.wear) * 100)}%` }} />
              </div>
            </div>
            <span className="w-9 text-right font-display text-sm tabular-nums">{Math.max(0, Math.round(100 - hud.wear * 100))}%</span>
          </div>
          <DamagePanel d={hud.damage} />
          {phase === "racing" && pit?.state === "none" && (
            <div className="lg-chip flex items-center gap-1 p-1">
              {pit.requested && COMPOUNDS.map((c) => (
                <button key={c} type="button" onClick={() => raceRef.current?.setPitTire(c)} aria-pressed={pit.next === c} aria-label={`${TIRES[c].name}로 교체`}
                  className={`grid h-9 w-9 place-items-center rounded ${pit.next === c ? "bg-white/25" : "hover:bg-white/10"}`}><TireIcon c={c} /></button>
              ))}
              <button type="button" onClick={pitButton} aria-pressed={pit.requested}
                className={`lg-btn h-9 px-3 text-sm font-semibold ${pit.requested ? "lg-on-yellow" : ""}`}>
                {pit.requested ? "피트 인 취소" : pit.repair.length ? "피트 인 · 수리" : "피트 인"}
              </button>
            </div>
          )}
          {radioOn && (radioMode === "push" ? (
            <button type="button" onClick={talk} aria-pressed={listening || radioStatus === "starting"}
              className={`lg-chip flex max-w-[230px] items-center gap-2 px-3 py-2 text-left text-xs ${listening ? "lg-chip-on" : ""}`}>
              <MicIcon on={listening} />
              <span className="text-[#e6e9ef]" style={{ wordBreak: "keep-all" }} aria-live="polite">
                {heard ? `“${heard.text}”` : listening ? "말하세요 · 박스 박스 / 취소" : radioStatus === "starting" ? "마이크 켜는 중" : radioStatus === "denied" || radioStatus === "error" ? RADIO_TEXT[radioStatus] : <>무전 <span className="text-[#8a93a6] max-md:hidden">(V)</span></>}
              </span>
            </button>
          ) : (
            <div className="lg-chip pointer-events-none flex max-w-[220px] items-center gap-2 px-2.5 py-1.5 text-xs" aria-live="polite">
              <MicIcon on={listening} />
              <span className={listening ? "text-[#c8cfdc]" : radioStatus === "denied" || radioStatus === "error" ? "text-[#aab2c3]" : "text-[#ff8a80]"} style={{ wordBreak: "keep-all" }}>
                {heard ? `“${heard.text}”` : radioStatus === "denied" || radioStatus === "error" ? "무전 꺼짐" : RADIO_TEXT[radioStatus]}
              </span>
            </div>
          ))}
          {inRoom && (
            <div className="lg-chip hidden w-[196px] px-2.5 py-1.5 text-xs sm:block">
              <div className="flex items-center justify-between">
                <span className="text-[#aab2c3]">게스트 방</span>
                <span className={roomStatus === "online" ? "text-[#2bd46b]" : "text-[#f5c518]"}>
                  {roomStatus === "online" ? `${readyCount}/${roomSize} 준비` : roomStatus === "offline" ? "다시 연결 중" : "연결 중"}
                </span>
              </div>
              <button type="button" onClick={copyRoom} aria-label={`초대 코드 ${roomCode} 복사`} className="lg-btn mt-1 flex w-full items-center justify-between px-2 py-1">
                <span className="font-display text-sm font-bold tracking-[0.3em]">{roomCode}</span>
                <span className="text-[10px] text-[#8a93a6]">{copied ? "복사됨" : "복사"}</span>
              </button>
              {roomPlayers.length === 0 ? (
                <div className="mt-1 text-[11px] leading-snug text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>친구에게 코드를 보내면 같이 달려요</div>
              ) : roomPlayers.map((p) => (
                <div key={p.id} className="mt-1 flex items-center gap-1.5 text-[11px]">
                  <span className="h-2.5 w-1 rounded-sm" style={{ background: TEAMS[p.team]?.primary ?? "#888" }} />
                  <span className="min-w-0 flex-1 truncate">{p.name}{p.host ? " · 방장" : ""}</span>
                  <span className={p.ready ? "text-[#2bd46b]" : "text-[#aab2c3]"}>{p.ready ? "✓" : ""}</span>
                  <span className="font-display tabular-nums text-[#aab2c3]">{p.lap > 0 ? `${p.lap}랩` : "출발 전"}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {pit && pit.state !== "none" && (
        <div className="pointer-events-none absolute left-1/2 top-[38%] -translate-x-1/2 text-center">
          {pit.state === "box" ? (
            <div className="lg px-6 py-3">
              <PitScene repair={pit.repair.length > 0} />
              <div className="text-sm text-[#aab2c3]">{pit.repair.length ? `타이어 · ${pit.repair.map((k) => PART_NAMES[k]).join(" · ")} 교체 중` : "타이어 교체 중"}</div>
              <div className="font-display text-4xl font-bold tabular-nums">{pit.timer.toFixed(1)}<span className="text-lg text-[#aab2c3]">초</span></div>
              <div className="mx-auto mt-2 h-1 w-40 overflow-hidden rounded bg-white/15"><div className="h-full bg-[#2bd46b]" style={{ width: `${Math.min(100, (pit.timer / Math.max(0.1, pit.stop)) * 100)}%` }} /></div>
            </div>
          ) : pit.limiter ? (
            <div className="rounded bg-[#1f6feb] px-4 py-1.5 font-display text-lg font-bold">피트 리미터 80</div>
          ) : null}
        </div>
      )}

      {/* camera feed */}
      {camReady && visionRef.current && (
        <div className="absolute right-2 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] w-[136px] max-sm:bottom-auto max-sm:top-[3.75rem] md:w-[216px] [@media(max-height:640px)]:w-[152px]">
          <CameraView vision={visionRef.current} />
          <div className="mt-1 lg-chip flex items-center justify-between gap-1 px-2 py-1 text-[10px] md:text-xs">
            <span className={vis.hands === 2 ? "text-[#2bd46b]" : vis.source === "none" ? "text-[#ff6b6b]" : "text-[#f5c518]"}>
              {vis.source === "hands" ? "두 손 인식" : vis.source === "body" ? "몸으로 인식" : vis.source === "one-hand" ? "한 손 인식" : "손이 안 보여요"}
            </span>
            <span className={vis.gesture === "drs" ? "text-[#c99bff]" : "text-[#aab2c3]"}>{GESTURE_TEXT[vis.gesture]}</span>
            <span className="tabular-nums text-[#8a93a6]">인식 {vis.fps}</span>
          </div>
        </div>
      )}

      {/* messages, lights */}
      {hud?.message && phase !== "grid" && (
        <div className="lg-chip pointer-events-none absolute left-1/2 top-24 max-w-[90vw] -translate-x-1/2 px-4 py-2 text-center text-lg font-semibold max-sm:top-48 max-sm:text-base">{hud.message}</div>
      )}
      {camReady && phase === "racing" && vis.source === "none" && vis.lostFor > 700 && (
        <div className="pointer-events-none absolute left-1/2 top-1/3 -translate-x-1/2 rounded bg-[#e10600] px-5 py-3 text-lg font-semibold">두 손을 카메라 앞으로 들어 주세요</div>
      )}
      {phase === "lights" && (
        <div className="lg-chip pointer-events-none absolute left-1/2 top-24 flex -translate-x-1/2 gap-2 p-3 max-sm:top-[34%] sm:gap-3 sm:p-4 [@media(max-height:640px)]:top-16 [@media(max-height:640px)]:p-2.5">
          {[0, 1, 2, 3, 4].map((k) => (
            <div key={k} className="flex flex-col gap-2">
              {[0, 1].map((r) => <div key={r} className={`h-8 w-8 rounded-full md:h-11 md:w-11 [@media(max-height:640px)]:h-7 [@media(max-height:640px)]:w-7 ${k < (hud?.lights ?? 0) ? "bg-[#ff1a1a] shadow-[0_0_24px_#ff1a1a]" : "bg-[#2a0b0b]"}`} />)}
            </div>
          ))}
        </div>
      )}
      {phase === "lights" && camReady && (
        <div className="lg-chip pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 px-4 py-2 text-center text-sm font-semibold sm:text-base max-sm:top-[52%]" style={{ wordBreak: "keep-all" }} aria-live="polite">
          {vis.hands === 2 ? <span className="text-[#2bd46b]">핸들을 잡았어요 · 지금 자세가 가운데예요</span> : "두 주먹을 가슴 앞에 똑바로 들고 기다려요"}
        </div>
      )}

      {/* pre-race setup */}
      {phase === "grid" && !loading && check && (
        <CheckPanel
          step={check} voiceOn={voiceCheck} vision={visionRef.current} vis={vis} progress={poseProgress}
          engineer={engineer} test={voiceTest} radioStatus={radioStatus} radioMode={radioMode}
          onSkipPose={afterPose} onStart={startNow} onMic={micToggle}
          onBack={() => { setCheck(null); radioRef.current?.stop(); }}
        />
      )}

      {phase === "grid" && !loading && !check && (
        <div className="surface-light absolute inset-0 z-20 flex overflow-y-auto bg-black/55 p-3 sm:p-4">
          <div className="lg m-auto w-full max-w-5xl p-4 sm:p-5 md:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h1 className="font-display text-2xl font-bold sm:text-3xl">{meta.name} <span className="text-base font-normal text-[#8a93a6] sm:text-lg">{meta.country}</span></h1>
              <div className="text-sm text-[#aab2c3]">{meta.km.toFixed(3)} km · {meta.turns}개 코너 · {practice ? <>혼자 연습 · 내 기록 {pb ? fmtTime(pb) : "없음"}</> : inRoom ? <>{laps}랩 · 게스트 경기</> : <>{laps}랩 · {grid + 1}번 그리드</>}</div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-1.5 rounded-sm" style={{ background: myTeam.primary }} />
                <b className="font-display tabular-nums">{me.num}</b> {me.name} <span className="text-[#8a93a6]">{myTeam.name} {myTeam.car}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-[#8a93a6]">현지 시각</span>
                <b className="font-display tabular-nums">{fmtClock(startHour)}</b>
                <span className="text-[#aab2c3]">{partOfDay(startHour)}</span>
                <button type="button" onClick={rerollTime} className="lg-btn px-2 py-1 text-xs">다른 시간</button>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-[#8a93a6]">날씨</span>
                <b className={weather === "rain" ? "text-[#7cc4ff]" : ""}><span aria-hidden>{WEATHER[weather].icon} </span>{WEATHER[weather].name}</b>
                <span className="text-[#aab2c3]">{WEATHER[weather].note}</span>
                <button type="button" onClick={rerollWeather} className="lg-btn px-2 py-1 text-xs">다른 날씨</button>
              </span>
            </div>
            {inRoom && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[#7b3fe4]/50 bg-[#7b3fe4]/10 px-3 py-2 text-sm">
                <span className="font-semibold">게스트 방</span>
                <button type="button" onClick={copyRoom} className="lg-btn px-2 py-0.5 font-display text-base font-bold tracking-[0.35em]" aria-label={`초대 코드 ${roomCode} 복사`}>{roomCode}</button>
                <span className="text-[#aab2c3]">{copied ? "복사했어요" : "눌러서 복사"}</span>
                <span className={roomStatus === "online" ? "text-[#2bd46b]" : "text-[#f5c518]"}>{roomStatus === "online" ? `친구 ${roomPlayers.length}명 접속` : roomStatus === "offline" ? "다시 연결하는 중" : "방에 연결하는 중"}</span>
                <span className="w-full text-xs text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
                  이 방에는 컴퓨터 차가 없어요. 친구들 차만 같은 트랙에 보여요.
                </span>
                {roomPlayers.length > 0 && (
                  <ul className="flex w-full flex-wrap gap-x-3 gap-y-1 text-xs">
                    {roomPlayers.map((p) => (
                      <li key={p.id} className={`flex items-center gap-1 ${p.ready ? "text-[#2bd46b]" : "text-[#aab2c3]"}`}>
                        <span className="h-2.5 w-1 rounded-sm" style={{ background: TEAMS[p.team]?.primary ?? "#888" }} />
                        {p.name}{p.ready ? " 준비 ✓" : " 준비 중"}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="mt-4 grid gap-5 md:grid-cols-[1.15fr_1fr]">
              {/* left: camera check or keyboard help */}
              <div>
                <div className="mb-2 flex overflow-hidden rounded border border-white/10 text-sm">
                  {(["camera", "keyboard"] as const).map((c) => (
                    <button key={c} type="button" onClick={() => setControl(c)} aria-pressed={control === c}
                      className={`flex-1 px-3 py-2 ${control === c ? "bg-white font-semibold text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
                      {c === "camera" ? "카메라 (손·몸)" : "키보드 · 터치"}
                    </button>
                  ))}
                </div>
                {control === "keyboard" ? (
                  <div className="rounded bg-black/40 p-4 text-sm leading-[1.8] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
                    <div><b className="text-white">← →</b> 조향 · <b className="text-white">↑</b> 가속 · <b className="text-white">↓ / 스페이스</b> 브레이크 (멈춘 뒤 계속 누르면 후진)</div>
                    <div><b className="text-white">P</b> 피트 인 · <b className="text-white">V</b> 무전 · <b className="text-white">D</b> DRS · <b className="text-white">C</b> 시점 · <b className="text-white">R</b> 트랙 복귀 · <b className="text-white">M</b> 소리</div>
                    <div className="mt-2 text-[#8a93a6]">휴대폰에서는 화면 아래 버튼으로 조종해요. 주행 보조를 켜면 가속은 알아서 해요.</div>
                  </div>
                ) : cam === "on" && visionRef.current ? (
                  <div>
                    <CameraView vision={visionRef.current} large />
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-live="polite">
                      <span className={vis.hands === 2 ? "text-[#2bd46b]" : vis.source === "none" ? "text-[#ff6b6b]" : "text-[#f5c518]"}>
                        {vis.hands === 2 ? "두 손을 잡았어요" : vis.source === "one-hand" ? "한 손만 보여요" : vis.source === "body" ? "몸으로 조종해요" : "두 주먹을 가슴 앞으로 들어 주세요"}
                      </span>
                      {setupTip(vis.quality) && <span className="text-[#f5c518]" style={{ wordBreak: "keep-all" }}>{setupTip(vis.quality)}</span>}
                      <span className="ml-auto tabular-nums text-[#8a93a6]">인식 {vis.fps}/초</span>
                    </div>
                    <div className="mt-2 flex items-center gap-2 text-sm">
                      <span className="text-[#8a93a6]">핸들 민감도</span>
                      <div className="flex overflow-hidden rounded border border-white/10">
                        {(["low", "normal", "high"] as const).map((x) => (
                          <button key={x} type="button" aria-pressed={sens === x} onClick={() => { setSens(x); visionRef.current?.setSensitivity(x); }}
                            className={`px-3 py-1.5 ${sens === x ? "bg-white font-semibold text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
                            {x === "low" ? "둔하게" : x === "normal" ? "보통" : "민감하게"}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid aspect-[16/9] place-items-center rounded bg-black/50 p-6 text-center">
                    <div>
                      <div className="text-sm leading-relaxed text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
                        {cam === "loading" ? camMsg || "준비하고 있어요" : cam === "error" ? camMsg : `버튼을 누르면 카메라가 켜지고 핸들 잡은 자세를 한 번 확인해요.${voiceCheck ? " 이어서 “박스 박스”라고 말해 팀 라디오를 시험하고" : " 바로"} 출발 신호가 들어와요.`}
                      </div>
                      {cam === "error" && (
                        <div className="mt-4 flex justify-center gap-2">
                          <button onClick={startCamera} className="rounded bg-white px-4 py-2 font-semibold text-[#0d0f14] hover:bg-[#e8e8e8]">다시 시도</button>
                          <button onClick={() => setControl("keyboard")} className="lg-btn px-4 py-2">키보드로 달리기</button>
                        </div>
                      )}
                      {cam === "loading" && <div className="mx-auto mt-4 h-1 w-32 overflow-hidden rounded bg-white/10"><div className="h-full w-1/3 animate-[load_1.2s_ease-in-out_infinite] bg-[#e10600]" /></div>}
                    </div>
                  </div>
                )}
                {control === "camera" && (
                  <details className="mt-3 rounded bg-black/30 px-3 py-2 text-sm text-[#c8cfdc]" open={cam !== "on"}>
                    <summary className="cursor-pointer font-semibold text-white">카메라로 조종하는 방법</summary>
                    <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-[1.7]" style={{ wordBreak: "keep-all" }}>
                      <li>두 주먹을 <b className="text-white">가슴 앞, 어깨 너비</b>로 들고 진짜 핸들처럼 <b className="text-white">돌려요</b>. 손을 앞뒤로 움직여도 돌린 각도만 읽어요.</li>
                      <li><b className="text-white">손바닥을 펴고 손가락을 위로</b> 하면 DRS가 열려요. 어느 위치든 상관없고, 두 손 중 한 손만 펴도 돼요. 다시 주먹을 쥐면 닫혀요.</li>
                      <li>DRS는 직선 구간(DRS 존)에서 앞차와 1초 안쪽일 때만 열리고, 첫 랩·비 오는 날은 막혀요. 손을 쓰는 브레이크는 없어졌어요 — 브레이크·후진은 키보드(↓)와 주행 보조가 맡아요.</li>
                      <li>한 손이 화면 밖으로 나가도 남은 손으로 계속 조종돼요. 두 손이 다 사라지면 차가 천천히 멈춰요.</li>
                      <li>멀리 앉아도 손 주변을 확대해서 찾아요. 얼굴과 손이 밝게 보이도록 조명을 마주 보세요.</li>
                    </ul>
                  </details>
                )}
              </div>

              {/* right: difficulty, tyres, assists */}
              <div className="flex flex-col gap-4 text-sm">
                <fieldset>
                  <legend className="mb-2 text-[#8a93a6]">난이도</legend>
                  <div className="grid grid-cols-4 overflow-hidden rounded border border-white/10">
                    {LEVELS.map((l, k) => (
                      <button key={l.name} type="button" onClick={() => setDiff(k as Level)} aria-pressed={diff === k}
                        className={`px-2 py-2 ${diff === k ? "bg-[#e10600] font-semibold text-white" : "text-[#c8cfdc] hover:bg-white/5"}`}>{l.name}</button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{practice ? "연습에선 상대가 없어요. 난이도는 핸들 도움, 벽에 닿을 때 잃는 속도, 타이어 마모만 바꿔요." : LEVELS[diff].note}</p>
                </fieldset>
                <fieldset>
                  <legend className="mb-2 text-[#8a93a6]">출발 타이어</legend>
                  <div className="grid grid-cols-3 gap-2">
                    {COMPOUNDS.map((c) => (
                      <button key={c} type="button" onClick={() => setTire(c)} aria-pressed={tire === c}
                        className={`rounded border p-2.5 text-left transition-colors ${tire === c ? "border-white bg-white/10" : "border-white/10 hover:border-white/30"}`}>
                        <div className="flex items-center gap-2">
                          <TireIcon c={c} />
                          <span className="font-semibold">{TIRES[c].name}</span>
                        </div>
                        <div className="mt-1 text-[11px] leading-snug text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{TIRES[c].note}</div>
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>타이어는 달릴수록 닳아 코너에서 미끄러져요. 레이스 중 피트 인(P 키, 화면 버튼, “박스 박스”)으로 바꿀 수 있어요. 부서진 윙도 그때 갈아요.</p>
                </fieldset>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={assist} onChange={(e) => setAssist(e.target.checked)} className="mt-1 h-4 w-4 accent-[#e10600]" />
                  <span style={{ wordBreak: "keep-all" }}>주행 보조: 자동 가속·감속, 코너에서 핸들 일부를 대신 돌려 줘요</span>
                </label>
                <div>
                  <label className={`flex items-start gap-2 ${radioStatus === "unsupported" ? "opacity-60" : ""}`}>
                    <input type="checkbox" checked={radioOn} disabled={radioStatus === "unsupported"} onChange={(e) => setRadioOn(e.target.checked)} className="mt-1 h-4 w-4 accent-[#e10600]" />
                    <span style={{ wordBreak: "keep-all" }}>
                      팀 라디오: <b>“박스 박스”</b>라고 말하면 피트 인, <b>“취소”</b>라고 하면 그대로 달려요. 엔지니어의 답은 목소리 없이 화면 글자로 나와요.
                      {radioStatus === "unsupported" && <span className="block text-xs text-[#f5c518]">이 브라우저는 음성 인식을 지원하지 않아요. 크롬이나 엣지에서 쓸 수 있어요.</span>}
                      {radioStatus === "denied" && <span className="block text-xs text-[#f5c518]">마이크 권한이 막혀 있어요. 주소창에서 마이크를 허용해 주세요.</span>}
                    </span>
                  </label>
                  <div className="pl-6">
                    {radioOn && radioStatus !== "unsupported" && (
                      <div className="mt-1.5 flex overflow-hidden rounded border border-white/10 text-xs">
                        {(["push", "always"] as const).map((m) => (
                          <button key={m} type="button" onClick={() => setRadioMode(m)} aria-pressed={radioMode === m}
                            className={`flex-1 px-2 py-1.5 ${radioMode === m ? "bg-white font-semibold text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
                            {m === "push" ? "무전 버튼 누를 때만 듣기" : "계속 듣기"}
                          </button>
                        ))}
                      </div>
                    )}
                    {radioOn && radioStatus !== "unsupported" && (
                      <p className="mt-1 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
                        {radioMode === "push" ? "레이스 중엔 무전 버튼(V 키)을 누른 뒤 5초 동안만 들어요. 마이크가 꺼져 있는 동안 소리가 깨끗해요." : "마이크가 계속 켜져 있어요. 휴대폰·블루투스 이어폰은 통화 모드로 바뀌어 소리가 거칠어질 수 있어요."}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-auto flex flex-col items-stretch gap-2 pt-2">
                  {inRoom ? (
                    <>
                      <button onClick={toggleReady} disabled={allReady}
                        className={`lg-btn px-6 py-3 font-display text-lg font-bold ${myReady ? "" : "lg-cta"}`}>
                        {allReady ? "출발!" : myReady ? "준비 취소" : "준비"}
                      </button>
                      <p className="text-center text-xs leading-relaxed text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>
                        방에 있는 사람이 모두 준비를 누르면 출발 신호가 함께 들어가요. <span className="tabular-nums text-white">{readyCount}/{roomSize} 준비</span>
                      </p>
                    </>
                  ) : (
                    <button onClick={go} disabled={control === "camera" && cam === "loading"} className="lg-btn lg-cta px-6 py-3 font-display text-lg font-bold disabled:cursor-wait">
                      {control === "camera" ? (cam === "loading" ? "카메라 준비 중…" : cam === "on" ? "자세 확인하고 출발" : "카메라 켜고 자세 확인") : voiceCheck ? "무전 시험하고 출발" : practice ? "연습 시작" : "출발 신호 받기"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* results */}
      {hud?.results && practice && (
        <PracticeResults log={hud.lapLog} pb={pb} name={meta.name} onHome={() => nav("/")} onAgain={restart} />
      )}
      {hud?.results && !practice && (
        <div className="surface-light lg-veil absolute inset-0 z-20 flex items-center justify-center p-4">
          <div className="lg-strong flex max-h-full w-full max-w-xl flex-col p-5">
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-3xl font-bold">P{(player ?? 0) + 1} 완주</h2>
              <div className="text-sm text-[#aab2c3]">{meta.name} · {laps}랩</div>
            </div>
            <div className="mt-4 min-h-0 flex-1 overflow-auto text-sm">
              {hud.results.map((r) => (
                <div key={r.pos} className={`flex items-center gap-3 border-b border-white/5 px-2 py-1.5 ${r.player ? "bg-white text-[#0d0f14]" : ""}`}>
                  <span className="w-6 text-right font-display font-bold tabular-nums">{r.pos}</span>
                  <span className="h-4 w-1 rounded-sm" style={{ background: `linear-gradient(${r.color} 55%, ${r.color2} 55%)` }} />
                  <span className="w-10 font-display font-semibold">{r.code}</span>
                  <span className="min-w-0 flex-1 truncate">{r.name} <span className={`hidden sm:inline ${r.player ? "text-[#4a5060]" : "text-[#8a93a6]"}`}>· {r.team}</span></span>
                  <span className="ml-auto w-24 text-right font-display tabular-nums">{r.time}</span>
                  <span className={`w-20 text-right font-display tabular-nums ${r.player ? "" : "text-[#8a93a6]"}`}>{r.best}</span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-3">
              <button onClick={() => nav("/")} className="lg-btn px-4 py-2">다른 서킷</button>
              <button onClick={restart} className="lg-btn lg-cta px-5 py-2 font-semibold">다시 달리기</button>
            </div>
          </div>
        </div>
      )}

      {/* touch controls */}
      {phase === "racing" && !camReady && (
        <div className="absolute inset-x-0 bottom-32 hidden justify-between px-3 max-md:flex pointer-coarse:flex [@media(max-height:640px)]:bottom-6 [@media(max-height:640px)]:px-6">
          {[[["ArrowLeft", "◀", "왼쪽"], ["ArrowRight", "▶", "오른쪽"]], [["ArrowDown", "브레이크", "브레이크 (멈춘 뒤 계속 누르면 후진)"]]].map((group, g) => (
            <div key={g} className="flex gap-3">
              {group.map(([code, label, aria]) => (
                <button key={code} aria-label={aria} className="h-16 min-w-16 select-none rounded-full bg-white/15 px-4 text-lg font-bold backdrop-blur active:bg-white/30"
                  onTouchStart={(e) => { e.preventDefault(); keys.current[code] = true; }} onTouchEnd={() => { keys.current[code] = false; }} onTouchCancel={() => { keys.current[code] = false; }}>
                  {label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      </div>
    </div>
  );
}

function CheckPanel({ step, voiceOn, vision, vis, progress, engineer, test, radioStatus, radioMode, onSkipPose, onStart, onMic, onBack }: {
  step: "pose" | "voice"; voiceOn: boolean; vision: Vision | null; vis: Pick<VisionState, "hands" | "source" | "gesture" | "quality">;
  progress: number; engineer: string; test: VoiceTest; radioStatus: VoiceStatus; radioMode: RadioMode;
  onSkipPose: () => void; onStart: () => void; onMic: () => void; onBack: () => void;
}) {
  const steps = [["pose", "자세"], ...(voiceOn ? [["voice", "음성"]] : []), ["go", "출발"]] as [string, string][];
  const at = steps.findIndex(([k]) => k === step);
  const voiceProblem = radioStatus === "denied" ? "마이크 권한이 막혀 있어요. 주소창의 마이크 아이콘에서 허용하거나 건너뛰고 출발하세요." : radioStatus === "error" || radioStatus === "unsupported" ? "이 브라우저에서는 음성 인식이 멈췄어요. 건너뛰고 출발해도 피트 인은 P 키나 화면 버튼으로 할 수 있어요." : "";
  return (
    <div className="surface-light lg-veil absolute inset-0 z-20 flex items-start justify-center overflow-y-auto p-3 sm:items-center sm:p-4">
      <div className="lg w-full max-w-3xl p-4 md:p-6" role="dialog" aria-label="출발 전 확인">
        <ol className="flex items-center gap-2 text-sm">
          {steps.map(([k, label], i) => (
            <li key={k} className="flex items-center gap-2">
              {i > 0 && <span className="h-px w-6 bg-white/20 sm:w-10" />}
              <span className={`grid h-6 w-6 place-items-center rounded-full font-display text-xs font-bold ${i < at ? "bg-[#2bd46b] text-[#0d0f14]" : i === at ? "bg-[#e10600]" : "bg-white/10 text-[#8a93a6]"}`}>{i < at ? "✓" : i + 1}</span>
              <span className={i === at ? "font-semibold" : "text-[#8a93a6]"}>{label}</span>
            </li>
          ))}
        </ol>

        {step === "pose" ? (
          <div className="mt-4">
            <h2 className="font-display text-xl font-bold sm:text-2xl">핸들 잡은 자세를 확인할게요</h2>
            <p className="mt-1 text-sm leading-[1.7] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>두 주먹을 가슴 앞, 어깨 너비로 들고 핸들을 똑바로 잡아 주세요. 잠깐 그대로 있으면 그 자세가 핸들 가운데가 돼요.</p>
            <div className="mt-3">{vision ? <CameraView vision={vision} large /> : <div className="aspect-video rounded bg-black/50" />}</div>
            <div className="mt-3 h-2 overflow-hidden rounded bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="자세 확인">
              <div className={`h-full transition-[width] duration-100 ${progress >= 1 ? "bg-[#2bd46b]" : "bg-[#e10600]"}`} style={{ width: `${progress * 100}%` }} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-live="polite">
              <span className={progress >= 1 || vis.hands === 2 ? "text-[#2bd46b]" : vis.source === "none" ? "text-[#ff6b6b]" : "text-[#f5c518]"} style={{ wordBreak: "keep-all" }}>
                {progress >= 1 ? "자세 확인 완료 · 지금 자세가 가운데예요" : vis.hands === 2 && vis.gesture !== "drive" ? "손을 주먹으로 쥐어 주세요" : vis.hands === 2 ? "좋아요, 그대로 잠깐만요" : vis.hands === 1 ? "한 손만 보여요. 두 손을 다 보여 주세요" : "두 주먹을 카메라 앞으로 들어 주세요"}
              </span>
              {setupTip(vis.quality) && <span className="text-[#f5c518]" style={{ wordBreak: "keep-all" }}>{setupTip(vis.quality)}</span>}
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={onBack} className="lg-btn px-4 py-2 text-sm">설정으로</button>
              <button type="button" onClick={onSkipPose} className="lg-btn px-4 py-2 text-sm">건너뛰기</button>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <h2 className="font-display text-xl font-bold sm:text-2xl">팀 라디오를 시험해 볼게요</h2>
            <p className="mt-1 text-sm leading-[1.7] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
              엔지니어가 부르면 <b className="text-white">“박스 박스”</b>라고 말해 보세요. 알아들으면 바로 출발해요. 달리는 중에도 똑같이 말하면 피트로 들어오고, “취소”라고 하면 그대로 달려요.
              {radioMode === "push" && " 달리는 중엔 무전 버튼(V)을 누르고 말해요."}
              {" 엔지니어의 답은 목소리 없이 화면 글자로 나와요."}
            </p>
            <div className="mt-4 flex items-start gap-3 rounded bg-black/40 p-4">
              <span className={`mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-full ${test.state === "ok" ? "bg-[#2bd46b]/25" : radioStatus === "listening" ? "bg-[#2bd46b]/20" : "bg-white/10"}`}><MicIcon on={radioStatus === "listening" || test.state === "ok"} /></span>
              <div className="min-w-0 text-[15px] leading-[1.7]" aria-live="polite" style={{ wordBreak: "keep-all" }}>
                <div><span className="text-[#8a93a6]">엔지니어 </span>{engineer}</div>
                {test.heard
                  ? <div className={`mt-1 ${test.state === "ok" ? "text-[#2bd46b]" : test.state === "miss" ? "text-[#f5c518]" : "text-white"}`}>나 “{test.heard}”{test.state === "ok" && " ✓"}</div>
                  : <div className="mt-1 text-sm text-[#aab2c3]">{voiceProblem || (test.quiet ? "아직 아무 말도 안 들려요. 마이크가 켜져 있는지, 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요." : RADIO_TEXT[radioStatus])}</div>}
              </div>
            </div>
            <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="시험 결과">
              <TestItem done={!!test.heard} label="마이크가 내 목소리를 들어요" />
              <TestItem done={test.state === "ok"} label="“박스 박스”를 알아들어요" />
            </ul>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={onMic} aria-pressed={radioStatus === "listening" || radioStatus === "starting"}
                className={`lg-btn flex items-center gap-2 px-4 py-2 text-sm font-semibold ${radioStatus === "listening" || radioStatus === "starting" ? "lg-chip-on" : ""}`}>
                <MicIcon on={radioStatus === "listening" || radioStatus === "starting"} />
                {radioStatus === "listening" || radioStatus === "starting" ? "마이크 끄기" : "마이크 켜기"}
              </button>
              <span className="text-xs text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>마이크가 저절로 안 켜지면 이 버튼으로 직접 켜고 꺼요.</span>
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={onBack} className="lg-btn px-4 py-2 text-sm">설정으로</button>
              <button type="button" onClick={onStart} className="lg-btn lg-cta px-5 py-2 text-sm font-semibold">{test.state === "ok" ? "바로 출발" : test.misses >= 3 ? "이대로 출발" : "건너뛰고 출발"}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TestItem({ done, label }: { done: boolean; label: string }) {
  return (
    <li className={`flex items-center gap-1.5 ${done ? "text-[#2bd46b]" : "text-[#8a93a6]"}`}>
      <span aria-hidden className={`grid h-4 w-4 place-items-center rounded-full text-[10px] font-bold ${done ? "bg-[#2bd46b] text-[#0d0f14]" : "border border-white/25"}`}>{done ? "✓" : ""}</span>
      {label}<span className="sr-only">{done ? " 완료" : " 아직"}</span>
    </li>
  );
}

// 22 cars do not fit a short window above the minimap: keep the top three and the cars around the player
const LAP_NOTE: Record<LapEntry["note"], string> = { "": "", out: "출발 랩", off: "트랙 이탈", pit: "피트" };

// "1분 36초 1": the engineer reads the time the way people say it
function speakTime(t: number) {
  const m = Math.floor(t / 60), sec = t - m * 60;
  const whole = Math.floor(sec), tenth = Math.floor((sec - whole) * 10);
  return `${m ? `${m}분 ` : ""}${whole}초 ${tenth}`;
}

const cleanBest = (log: LapEntry[]) => log.reduce((b, e) => (e.note === "" && (!b || e.t < b) ? e.t : b), 0);

function fmtDelta(d: number) {
  return `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(3)}`;
}

function LapList({ log, pb, clean, running, lapTime, name }: { log: LapEntry[]; pb: number; clean: boolean; running: boolean; lapTime: number; name: string }) {
  const best = cleanBest(log);
  const rows = log.slice(-8).reverse();
  return (
    <div className="lg-chip pointer-events-none absolute left-3 top-16 hidden w-56 overflow-hidden text-[13px] md:block [@media(max-height:640px)]:hidden" aria-label="랩 기록">
      <div className="flex items-center justify-between bg-[#e10600] px-2 py-1 text-xs font-semibold">
        <span>{name}</span><span>연습</span>
      </div>
      <div className="flex items-center justify-between border-b border-white/10 px-2 py-1.5 text-xs text-[#aab2c3]">
        <span>내 기록</span><span className="font-display text-sm font-semibold tabular-nums text-[#c99bff]">{pb ? fmtTime(pb) : "아직 없어요"}</span>
      </div>
      {running && (
        <div className="flex items-center gap-2 px-2 py-[3px] text-[#e6e9ef]">
          <span className="w-5 text-right font-display font-semibold tabular-nums">{log.length + 1}</span>
          <span className={`font-display tabular-nums ${clean ? "" : "text-[#8a93a6] line-through decoration-[#e10600]"}`}>{fmtTime(lapTime)}</span>
          <span className="ml-auto text-[11px] text-[#8a93a6]">{clean ? (log.length ? "주행 중" : "출발 랩") : "무효"}</span>
        </div>
      )}
      {rows.map((e) => (
        <div key={e.n} className={`flex items-center gap-2 px-2 py-[3px] ${e.note ? "text-[#8a93a6]" : ""}`}>
          <span className="w-5 text-right font-display font-semibold tabular-nums">{e.n}</span>
          <span className={`font-display tabular-nums ${e.note === "" && e.t === best ? "text-[#c99bff]" : ""}`}>{fmtTime(e.t)}</span>
          <span className="ml-auto text-[11px] tabular-nums">{e.note ? LAP_NOTE[e.note] : best && e.t !== best ? fmtDelta(e.t - best) : "최고"}</span>
        </div>
      ))}
      {!log.length && !running && <div className="px-2 py-2 text-xs text-[#8a93a6]">아직 달린 랩이 없어요</div>}
    </div>
  );
}

function PracticeResults({ log, pb, name, onHome, onAgain }: { log: LapEntry[]; pb: number; name: string; onHome: () => void; onAgain: () => void }) {
  const best = cleanBest(log);
  const clean = log.filter((e) => e.note === "");
  const avg = clean.length ? clean.reduce((a, e) => a + e.t, 0) / clean.length : 0;
  const bestSec = [0, 1, 2].map((k) => clean.reduce((b, e) => (e.sectors[k] && (!b || e.sectors[k] < b) ? e.sectors[k] : b), 0));
  const ideal = bestSec.every((x) => x > 0) ? bestSec[0] + bestSec[1] + bestSec[2] : 0;
  return (
    <div className="surface-light lg-veil absolute inset-0 z-20 flex items-center justify-center p-4">
      <div className="lg-strong flex max-h-full w-full max-w-xl flex-col p-5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-3xl font-bold">연습 끝</h2>
          <div className="text-sm text-[#aab2c3]">{name} · {log.length}랩</div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([["이번 최고", best], ["내 기록", pb], ["평균", avg], ["구간 최고 합", ideal]] as const).map(([label, t]) => (
            <div key={label} className="rounded bg-white/5 px-3 py-2">
              <div className="text-xs text-[#8a93a6]">{label}</div>
              <div className={`font-display text-lg font-semibold tabular-nums ${label === "내 기록" && pb && best === pb ? "text-[#c99bff]" : ""}`}>{fmtTime(t)}</div>
            </div>
          ))}
        </div>
        {best > 0 && best === pb && <p className="mt-2 text-sm text-[#c99bff]">이번에 내 기록을 새로 세웠어요.</p>}
        <div className="mt-4 min-h-0 flex-1 overflow-auto text-sm">
          {log.length === 0 && <p className="py-6 text-center text-[#8a93a6]">한 바퀴를 다 돌기 전에 끝냈어요.</p>}
          {log.map((e) => (
            <div key={e.n} className={`flex items-center gap-3 border-b border-white/5 px-2 py-1.5 ${e.note === "" && e.t === best ? "bg-[#7b3fe4]/20" : ""}`}>
              <span className="w-8 text-right font-display font-bold tabular-nums">{e.n}랩</span>
              <span className={`w-24 font-display tabular-nums ${e.note ? "text-[#8a93a6]" : ""}`}>{fmtTime(e.t)}</span>
              <span className="hidden flex-1 gap-3 font-display text-xs tabular-nums text-[#8a93a6] sm:flex">
                {e.sectors.map((x, k) => <span key={k} className={x && x === bestSec[k] && e.note === "" ? "text-[#c99bff]" : ""}>{x ? x.toFixed(3) : "-"}</span>)}
              </span>
              <span className="ml-auto text-right text-xs text-[#8a93a6]">{e.note ? LAP_NOTE[e.note] : e.t === best ? "최고" : fmtDelta(e.t - best)}</span>
            </div>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-3">
          <button onClick={onHome} className="lg-btn px-4 py-2">다른 서킷</button>
          <button onClick={onAgain} className="lg-btn lg-cta px-5 py-2 font-semibold">다시 연습</button>
        </div>
      </div>
    </div>
  );
}

function towerRows<T>(tower: T[], player: number) {
  // rows are ~25 px tall (12 px text, one and a half pixels of padding each side); the list starts
  // 60 px down and must clear the bottom-left minimap, so the window is sized from the viewport height
  const fit = typeof window === "undefined" ? tower.length : Math.max(6, Math.floor((window.innerHeight - 60 - 168 - 16) / 25));
  const all = tower.map((t, k) => ({ t, k, gap: false }));
  if (fit >= tower.length) return all;
  const win = fit - 3;
  let from = Math.max(3, Math.min(tower.length - win, (player < 0 ? 0 : player) - Math.floor(win / 2)));
  if (from <= 3) from = 3;
  return [...all.slice(0, 3), ...all.slice(from, from + win).map((r, i) => ({ ...r, gap: i === 0 && from > 3 }))];
}

const gearLabel = (g: number) => (g === -1 ? "R" : g ? String(g) : "N");

const GESTURE_TEXT: Record<VisionState["gesture"], string> = { drive: "주행", drs: "DRS", none: "—" };

const RADIO_TEXT: Record<VoiceStatus, string> = {
  unsupported: "음성 인식 미지원",
  off: "팀 라디오 대기",
  starting: "마이크 켜는 중",
  listening: "듣고 있어요",
  denied: "마이크 권한이 막혔어요",
  error: "음성 인식이 멈췄어요",
};

function setupTip(q: VisionState["quality"]) {
  if (q.light === "dark") return "조금 더 밝은 곳이 좋아요";
  if (q.light === "backlit") return "창문이나 조명을 등지지 마세요";
  if (q.distance === "near") return "조금 뒤로 앉아 주세요";
  if (q.distance === "far") return "멀어서 손 주변을 확대해서 찾고 있어요";
  return "";
}

// The stop seen from above: four wheel gunners, two jack men and the lollipop, all on one loop
// that matches the timer under it. Decoration only, so screen readers skip it.
function PitScene({ repair }: { repair: boolean }) {
  const dot = "pit-mech pointer-events-none absolute h-[10px] w-[10px] rounded-full bg-[#e10600] ring-2 ring-white/85";
  const at = (x: number, y: number) => ({ left: `calc(50% + ${x}px)`, top: `calc(50% + ${y}px)`, margin: "-5px 0 0 -5px" });
  return (
    <div className="relative mx-auto mb-1.5 h-[84px] w-[176px]" aria-hidden="true">
      <div className="absolute inset-x-2 inset-y-0 rounded border border-dashed border-white/20" />
      {/* car, nose up */}
      <div className="absolute left-1/2 top-1/2 h-[56px] w-[18px] -translate-x-1/2 -translate-y-1/2 rounded-[4px] bg-white/80" />
      <div className="absolute left-1/2 top-[9px] h-[5px] w-[32px] -translate-x-1/2 rounded-sm bg-white/80" />
      <div className="absolute bottom-[9px] left-1/2 h-[4px] w-[26px] -translate-x-1/2 rounded-sm bg-white/60" />
      {[[-13, -18], [13, -18], [-13, 18], [13, 18]].map(([x, y]) => (
        <span key={`${x}/${y}`} className="absolute h-[9px] w-[5px] rounded-[2px] bg-black/80" style={{ ...at(x, y), margin: "-4.5px 0 0 -2.5px" }} />
      ))}
      {([["pit-a", -15, -20], ["pit-b", 15, -20], ["pit-c", -15, 20], ["pit-d", 15, 20]] as const).map(([cls, x, y]) => (
        <span key={cls} className={`${dot} ${cls}`} style={at(x, y)} />
      ))}
      <span className={`${dot} pit-jf`} style={at(0, 33)} />
      <span className={`${dot} pit-jr`} style={at(0, -33)} />
      {repair && <span className={`${dot} pit-w`} style={at(-27, -30)} />}
      {/* the lollipop in front of the nose: up to go, lowered across the car during the stop */}
      <span className="absolute h-[26px] w-[2px] origin-bottom bg-white/70" style={{ left: `calc(50% - 31px)`, top: `calc(50% - 36px)` }}>
        <span className="pit-lolli absolute inset-x-0 bottom-0 block h-full w-full origin-bottom">
          <span className="absolute -left-[6px] -top-[6px] h-[14px] w-[14px] rounded-full bg-[#2bd46b]" />
        </span>
      </span>
    </div>
  );
}

function MicIcon({ on }: { on: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className={on ? "text-[#2bd46b]" : "text-[#ff8a80]"}>
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" />
      {!on && <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}

// Top view of the car: each wing coloured by how damaged it is.
function DamagePanel({ d }: { d: Damage }) {
  const col = (v: number) => (v >= 1 ? "#ff3b30" : v > 0.35 ? "#ff9f0a" : v > 0.05 ? "#f5c518" : "#2bd46b");
  const worst = (Object.keys(d) as Part[]).reduce((a, k) => (d[k] > d[a] ? k : a), "fl" as Part);
  const label = d[worst] >= 1 ? `${PART_NAMES[worst]} 없음` : d[worst] > 0.05 ? `${PART_NAMES[worst]} ${Math.round(d[worst] * 100)}%` : "차체 이상 없음";
  return (
    <div className="lg-chip pointer-events-none flex items-center gap-2 px-2.5 py-1.5" aria-label={`손상: ${label}`}>
      <svg width="26" height="40" viewBox="0 0 26 40" aria-hidden="true">
        <rect x="1" y="2" width="11" height="4" rx="1" fill={col(d.fl)} opacity={d.fl >= 1 ? 0.35 : 1} />
        <rect x="14" y="2" width="11" height="4" rx="1" fill={col(d.fr)} opacity={d.fr >= 1 ? 0.35 : 1} />
        <path d="M11 6h4l2 10 3 4v10l-3 4h-8l-3-4V20l3-4z" fill="#5a6070" />
        <rect x="3" y="9" width="4" height="7" rx="1.5" fill="#2a2d35" />
        <rect x="19" y="9" width="4" height="7" rx="1.5" fill="#2a2d35" />
        <rect x="2" y="26" width="5" height="8" rx="1.5" fill="#2a2d35" />
        <rect x="19" y="26" width="5" height="8" rx="1.5" fill="#2a2d35" />
        <rect x="6" y="35" width="14" height="4" rx="1" fill={col(d.rw)} opacity={d.rw >= 1 ? 0.35 : 1} />
      </svg>
      <span className={`text-[11px] leading-tight ${d[worst] > 0.35 ? "text-[#ff9f0a]" : "text-[#aab2c3]"}`} style={{ wordBreak: "keep-all" }}>{label}</span>
    </div>
  );
}

function TireIcon({ c }: { c: Compound }) {
  return (
    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#111] text-[10px] font-bold" style={{ boxShadow: `inset 0 0 0 3px ${TIRES[c].color}`, color: TIRES[c].color }} aria-hidden="true">
      {TIRES[c].short}
    </span>
  );
}
