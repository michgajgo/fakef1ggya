import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Braces, Clapperboard } from "lucide-react";
import { findDriver, CIRCUITS, DRIVERS, GRID_SIZE, TEAMS, type Team } from "../game/circuits";
import { outlinePath } from "../game/outline";
import { LEVELS, RACE_LAP_OPTIONS } from "../game/settings";
import { COMPOUNDS, TIRES, type Compound } from "../game/tires";
import { randomStartHour, randomWeather } from "../game/sky";
import { Room, makeRoomCode, normalizeCode, validCode, type RoomPlayer, type RoomSettings, type RoomStatus } from "../lib/multiplayer";
import { getMasterVolume, musicOn, setMasterVolume, setMusicOn, startMusic, stopMusic, observeSound, releaseTemporaryAudioHold } from "../game/audio";

// "1:36.123", without pulling the race engine into the home screen
const fmtLap = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(3).padStart(6, "0")}`;
const personalBest = (id: string) => Number(localStorage.getItem(`airgrid.pb.${id}`)) || 0;

const SCENERY_LABEL = { city: "시가지", park: "공원", grass: "평지", forest: "숲", desert: "사막" } as const;

function Seg<T extends string | number>({ label, value, options, onChange, wrap = false }: { label: string; wrap?: boolean; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  // the columns follow the number of choices: a three-way choice used to sit in a four-column
  // grid and left an empty slot beside 타임 트라이얼
  const cols = Math.min(4, options.length);
  return (
    <fieldset>
      <legend className="mb-2 text-sm text-[#8a93a6]">{label}</legend>
      <div className={wrap ? "lg-soft grid overflow-hidden" : "lg-soft flex overflow-hidden"}
        style={wrap ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined}>
        {options.map(([v, t]) => (
          <button key={String(v)} type="button" onClick={() => onChange(v)} aria-pressed={value === v}
            className={`lg-chip flex-1 px-3 py-2 text-sm transition-colors ${value === v ? "font-semibold text-white" : "text-[#c8cfdc] hover:bg-white/10 hover:text-white"}`}>
            {t}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const season = CIRCUITS.filter((c) => c.round > 0).sort((a, b) => a.round - b.round);
const others = CIRCUITS.filter((c) => c.round === 0);

export default function Home() {
  const nav = useNavigate();
  const [sel, setSel] = useState(() => {
    const saved = localStorage.getItem("airgrid.circuit");
    return CIRCUITS.some((c) => c.id === saved) ? saved! : "suzuka";
  });
  const [driver, setDriver] = useState(() => {
    const saved = localStorage.getItem("airgrid.driver");
    return findDriver(saved).code;
  });
  const [mode, setMode] = useState<"race" | "practice" | "tt">(() => {
    const saved = localStorage.getItem("airgrid.mode");
    return saved === "practice" || saved === "tt" ? saved : "race";
  });
  // "120 fps 우선" keeps the picture a little smaller so the frame rate holds on a weaker GPU
  const [perf, setPerf] = useState(() => localStorage.getItem("airgrid.perf") === "1");
  const [laps, setLaps] = useState(3);
  const [grid, setGrid] = useState(11);
  const [diff, setDiff] = useState(2);
  const [tire, setTire] = useState<Compound>("medium");
  const [control, setControl] = useState<"camera" | "keyboard" | "phone">("camera");
  // driving sound is enabled by default; volume and pause/accessibility controls stay in settings
  const [sound, setSound] = useState(() => musicOn());
  const [volume, setVolume] = useState(() => getMasterVolume());
  useEffect(() => {
    // the home screen always brings the F1 theme back: a race exit or a lock-screen hold is
    // temporary, only the user's own pause/mute choice keeps it quiet
    const off = observeSound(() => { setSound(musicOn()); setVolume(getMasterVolume()); });
    releaseTemporaryAudioHold();
    if (musicOn()) startMusic();
    setSound(musicOn());
    return off;
  }, []);
  // guest rooms: a nickname and a 6-character invite code, no account
  const [guest, setGuest] = useState(() => localStorage.getItem("airgrid.guest") ?? "");
  const [joinCode, setJoinCode] = useState("");
  const [lobby, setLobby] = useState<{ code: string; name: string; status: RoomStatus; players: RoomPlayer[] } | null>(null);
  const lobbyRoom = useRef<Room | null>(null);
  useEffect(() => () => { lobbyRoom.current?.close(); }, []);
  const c = CIRCUITS.find((x) => x.id === sel) ?? CIRCUITS[0];
  const o = useMemo(() => outlinePath(c.id), [c.id]);
  useEffect(() => {
    const timer = window.setTimeout(() => { void import("../game/track").then(m => m.loadTrack(c.id)).catch(() => {}); }, 180);
    return () => window.clearTimeout(timer);
  }, [c.id]);
  const me = findDriver(driver);
  const myTeam = TEAMS.find((t) => t.id === me.team) ?? TEAMS[0];
  // the 2026 grid, and the film's car, which only the player can drive
  const lineup = TEAMS.filter((t) => t.id !== "apex");
  const movie = TEAMS.filter((t) => t.id === "apex");
  const rivalCount = DRIVERS.filter((d) => d.team !== "apex" && d.code !== me.code).length;
  const teamCard = (t: Team) => (
    <div key={t.id} className="lg-soft flex items-stretch overflow-hidden">
      <div className="w-1.5 shrink-0" style={{ background: `linear-gradient(${t.primary} 60%, ${t.secondary} 60%)` }} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-baseline justify-between gap-2 px-2.5 pt-1.5">
          <span className="truncate text-xs font-semibold">{t.name}</span>
          <span className="shrink-0 text-[11px] text-[#6f7789]">{t.car}</span>
        </div>
        <div className="grid grid-cols-2 gap-1 p-1">
          {DRIVERS.filter((d) => d.team === t.id).map((d) => (
            <button key={d.code} type="button" onClick={() => setDriver(d.code)} aria-pressed={driver === d.code}
              className={`flex min-w-0 items-center gap-1.5 rounded px-1.5 py-1.5 text-left text-[13px] transition-colors ${driver === d.code ? "bg-white text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
              <span className="w-6 shrink-0 text-right font-display font-bold tabular-nums">{d.num}</span>
              <span className="truncate">{d.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
  const pb = useMemo(() => personalBest(c.id), [c.id]);

  // the nickname is the only identity a guest room has: keep it on this device
  function guestName() {
    const name = guest.trim().slice(0, 12) || `게스트${Math.floor(Math.random() * 90 + 10)}`;
    localStorage.setItem("airgrid.guest", name);
    setGuest(name);
    return name;
  }

  function createRoom() {
    const name = guestName();
    const code = makeRoomCode();
    const qs = new URLSearchParams({
      diff: String(diff), tire, control, driver: me.code,
      room: code, name, host: "1",
      tod: String(Math.round((c.preset?.tod ?? randomStartHour()) * 100) / 100),
      weather: c.preset?.weather ?? randomWeather(c.scenery === "desert"),
    });
    if (mode === "practice") qs.set("mode", "practice");
    else { qs.set("laps", String(laps)); qs.set("grid", String(grid)); }
    nav(`/race/${c.id}?${qs.toString()}`);
  }

  function joinRoom() {
    const code = normalizeCode(joinCode);
    if (!validCode(code)) return;
    const name = guestName();
    lobbyRoom.current?.close();
    const room = new Room(code, { name, team: Math.max(0, TEAMS.findIndex((t) => t.id === me.team)), num: me.num, host: false, ready: false, settings: null });
    lobbyRoom.current = room;
    setLobby({ code, name, status: room.status, players: [] });
    room.onStatus = (status) => setLobby((cur) => (cur && cur.code === code ? { ...cur, status } : cur));
    room.onPlayers = (players) => setLobby((cur) => (cur && cur.code === code ? { ...cur, players } : cur));
  }

  function closeLobby() {
    lobbyRoom.current?.close();
    lobbyRoom.current = null;
    setLobby(null);
  }

  // the host's race settings decide the circuit, laps, time of day and weather for the room
  function enterRoom(settings: RoomSettings) {
    if (!lobby) return;
    const qs = new URLSearchParams({
      diff: String(diff), tire, control, driver: me.code,
      room: lobby.code, name: lobby.name,
      tod: String(Math.round(settings.tod * 100) / 100), weather: settings.weather,
    });
    if (settings.practice) qs.set("mode", "practice");
    else { qs.set("laps", String(settings.laps)); qs.set("grid", String(rivalCount + 1)); }
    lobbyRoom.current?.close();
    lobbyRoom.current = null;
    setLobby(null);
    nav(`/race/${settings.circuit}?${qs.toString()}`);
  }

  const host = lobby ? lobby.players.find((p) => p.host && p.settings) ?? lobby.players.find((p) => p.settings) : undefined;
  const circuitName = (id: string) => CIRCUITS.find((x) => x.id === id)?.name ?? id;

  function start() {
    localStorage.setItem("airgrid.circuit", c.id);
    localStorage.setItem("airgrid.driver", me.code);
    localStorage.setItem("airgrid.mode", mode);
    localStorage.setItem("airgrid.perf", perf ? "1" : "0");
    const q = `&diff=${diff}&tire=${tire}&control=${control}&driver=${me.code}${perf ? "&q=perf" : ""}`;
    const preset = c.preset ? `&tod=${c.preset.tod}&weather=${c.preset.weather}` : "";
    if (mode === "race") nav(`/race/${c.id}?laps=${laps}&grid=${grid}${q}${preset}`);
    else nav(`/race/${c.id}?mode=${mode}${q}${preset}`);
  }

  const circuitButton = (x: (typeof CIRCUITS)[number]) => (
    <button key={x.id} type="button" onClick={() => setSel(x.id)} aria-pressed={sel === x.id}
      className={`lg-soft flex items-center gap-2.5 px-2.5 py-2 text-left ${sel === x.id ? "lg-sel" : ""}`}>
      <span className={`w-6 shrink-0 text-center font-display text-sm font-semibold tabular-nums ${sel === x.id ? "text-[#ff4a3d]" : "text-[#6f7789]"}`}>{x.round || "–"}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] text-[#8a93a6]">{x.country}</span>
        <span className="block truncate text-sm font-semibold">{x.name}</span>
      </span>
      <svg viewBox="0 0 400 400" className="h-8 w-8 shrink-0" aria-hidden="true">
        <path d={outlinePath(x.id).d} fill="none" stroke={sel === x.id ? "#e10600" : "#6f7789"} strokeWidth="22" strokeLinejoin="round" />
      </svg>
    </button>
  );

  return (
    <main className="surface-light min-h-screen text-white">
      {/* 기본 배경화면: APXGP 사진 */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#0b0d10]/40">
        <img src={`${import.meta.env.BASE_URL}wallpaper-apxgp.webp`} alt="" className="wallpaper-image absolute inset-0 h-full w-full object-cover object-center opacity-55" />
        <div className="wallpaper-shade absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(11,13,16,0.12) 0%, rgba(11,13,16,0.20) 45%, rgba(11,13,16,0.32) 100%)" }} />
      </div>
      <div className="relative z-10 mx-auto grid max-w-7xl gap-10 px-5 py-8 md:px-8 lg:grid-cols-[1.1fr_1fr] lg:py-12">
        <section className="lg:sticky lg:top-8 lg:self-start">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <img src={`${import.meta.env.BASE_URL}profile.png`} alt="게임 프로필" className="h-11 w-11 shrink-0 rounded-lg border border-white/10 object-cover" />
            <div className="whitespace-nowrap font-display text-2xl font-bold tracking-tight md:text-4xl">에쁘 <span className="text-[#e10600]">1</span> 시뮬 ㅠㅠㅠ</div>
            <div className="text-sm text-[#8a93a6]">카메라 핸들 F1</div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5 self-center">
              <Link to="/source" className="lg-btn inline-flex h-9 items-center gap-1.5 px-3 text-sm font-semibold">
                <Braces className="h-4 w-4" aria-hidden="true" /> 소스코드
              </Link>
              <Link to="/credits" onClick={() => { stopMusic(0); startMusic(0.8, "dragon-fish.mp3"); }} className="lg-btn inline-flex h-9 items-center gap-1.5 px-3 text-sm font-semibold">
                <Clapperboard className="h-4 w-4" aria-hidden="true" /> 제작과정
              </Link>
            </div>
          </div>
          <div className="mt-1 text-xs text-[#8a93a6]">
            제작자: 성주현 · 인스타:{" "}
            <a href="https://www.instagram.com/innjuulmeee?lqvp=MWkyczdicXdteWlm&utm_source=qr" target="_blank" rel="noreferrer"
              className="text-[#c99bff] underline decoration-[#c99bff]/40 underline-offset-2 hover:text-[#dfc3ff]">innjuulmeee</a>
          </div>
          <p className="mt-4 max-w-lg text-[17px] leading-[1.75] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
            빈손으로 핸들을 잡고 돌리세요. 카메라가 두 손을 읽어서 돌린 만큼 차가 꺾여요. 2026 시즌 서킷에서 실제 드라이버 {GRID_SIZE}명과 그리드에 서요.
          </p>

          <div className="relative mt-6 aspect-square w-full max-w-[540px]">
            <svg viewBox="0 0 400 400" className="circuit-map h-full w-full" role="img" aria-label={`${c.name} 서킷 모양`}>
              <path d={o.d} fill="none" stroke="#000" strokeOpacity="0.6" strokeWidth="14" strokeLinejoin="round" />
              <path d={o.d} fill="none" stroke="#2a2e38" strokeWidth="10" strokeLinejoin="round" />
              <path d={o.d} fill="none" stroke="#f4f5f7" strokeWidth="2.2" strokeLinejoin="round" />
              <rect x={o.start.x - 5} y={o.start.y - 5} width="10" height="10" fill="#e10600" />
              <circle r="6" fill={myTeam.primary} stroke="#fff" strokeWidth="2">
                <animateMotion key={c.id} dur={`${Math.round(c.km * 2.4)}s`} repeatCount="indefinite" path={o.d} />
              </circle>
            </svg>
            <div className="absolute left-0 top-0 max-w-[60%]">
              <div className="text-xs text-[#8a93a6]">{c.special ?? (c.round ? `2026 시즌 ${c.round}라운드` : "2026 시즌 일정 밖")} · {c.country}</div>
              <div className="font-display text-2xl font-bold leading-tight">{c.name}</div>
              <div className="text-xs text-[#6f7789]">{c.fullName}</div>
            </div>
            <div className="absolute bottom-2 left-0 font-display">
              <div className="text-6xl font-bold leading-none tabular-nums md:text-7xl">{c.km.toFixed(3)}<span className="ml-1 text-2xl text-[#8a93a6]">km</span></div>
              <div className="mt-2 text-sm text-[#aab2c3]">{c.turns}개 코너 · {c.direction} · {c.street ? "시가지 서킷" : `${SCENERY_LABEL[c.scenery]} 서킷`} · {c.since}</div>
              {pb > 0 && <div className="mt-1 text-sm text-[#c99bff]">내 기록 <span className="tabular-nums">{fmtLap(pb)}</span></div>}
            </div>
          </div>
          <p className="mt-3 max-w-lg text-sm leading-[1.7] text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{c.blurb}</p>
        </section>

        <section className="flex flex-col gap-6 lg:pt-2">
          <div>
            <h2 className="mb-2 text-sm text-[#8a93a6]">서킷 · 2026 시즌 순서</h2>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {season.map(circuitButton)}
            </div>
            <h3 className="mb-2 mt-3 text-xs text-[#6f7789]">그 밖의 서킷</h3>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">{others.map(circuitButton)}</div>
          </div>

          <div>
            <h2 className="mb-2 text-sm text-[#8a93a6]">내가 탈 차 · 2026 드라이버</h2>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {lineup.map(teamCard)}
            </div>
            <h3 className="mb-2 mt-4 text-sm text-[#c9a227]">F1 더 무비 · 에이펙스 GP</h3>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {movie.map(teamCard)}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
              {me.name}({me.country}) · {myTeam.name} {myTeam.car}, {myTeam.engine} 엔진. {mode !== "race" ? "연습에선 혼자 달려요." : <>나머지 {rivalCount}명은 상대 차로 달려요. 상대는 에이펙스 GP를 타지 않아요.{me.team === "apex" ? " 에이펙스는 직선이 조금 더 빨라요." : ""}</>}
            </p>
          </div>

          <div>
            <Seg label="모드" value={mode} options={[["race", `레이스 · ${rivalCount + 1}대`], ["practice", "혼자 연습"], ["tt", "타임 트라이얼"]]} onChange={setMode} wrap />
            {(mode === "practice" || mode === "tt") && (
              <p className="mt-1.5 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
                {mode === "tt"
                  ? "기록만 남기는 모드예요. 내 최고 랩과의 차이를 실시간으로 보여줘요(+는 느림, -는 빠름). 트랙을 벗어난 랩은 빼고 이 기기에 저장해요."
                  : "상대 없이 원하는 만큼 돌아요. 랩마다 기록이 남고, 트랙을 벗어난 랩은 빼고 내 최고 기록을 이 기기에 저장해요."}
              </p>
            )}
          </div>
          {mode === "race" && (
            <>
              <Seg label="랩 수" value={laps} options={RACE_LAP_OPTIONS.map((count) => [count, count + "랩"])} onChange={setLaps} wrap />
              <Seg label="출발 위치" value={grid} options={[[1, "폴 포지션"], [11, "11번"], [rivalCount + 1, "맨 뒤"]]} onChange={setGrid} />
            </>
          )}
          <div>
            <Seg label={mode === "race" ? "난이도" : "핸들 도움"} value={diff} options={LEVELS.map((l, k) => [k, l.name] as [number, string])} onChange={setDiff} />
            <p className="mt-1.5 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>{mode === "race" ? LEVELS[diff].note : "핸들 도움, 벽에 닿을 때 잃는 속도, 타이어 마모가 달라져요."}</p>
          </div>
          <div>
            <Seg label="출발 타이어" value={tire} options={COMPOUNDS.map((c) => [c, TIRES[c].name] as [Compound, string])} onChange={setTire} />
            <p className="mt-1.5 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>{TIRES[tire].note}. 레이스 중 피트에서 바꿀 수 있어요.</p>
          </div>
          <Seg label="조작" value={control} options={[["camera", "카메라 (손)"], ["keyboard", "키보드 · 터치"], ["phone", "스마트폰 핸들"]]} onChange={setControl} />
          <Link to="/controller" onClick={() => stopMusic(0)} className="lg-btn block px-3 py-2 text-center text-sm">이 기기를 스마트폰 핸들로 사용</Link>
          <div>
            <Seg label="화질 · 프레임" value={perf ? "perf" : "auto"} options={[["auto", "고화질 (자동)"], ["perf", "프레임 우선"]]} onChange={(v) => setPerf(v === "perf")} />
            <p className="mt-1.5 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
              두 설정 모두 화면 주사율(60·120·144·240Hz, 최소 60fps)에 맞춰 그려요. <b>고화질</b>은 화면 해상도에 맞춰 선명하게 그리되, 태블릿에서는 60fps를 먼저 지키도록 픽셀 밀도를 한 단계 낮춰 시작하고 여유가 생기면 다시 올려요. <b>프레임 우선</b>은 시작 해상도를 더 낮춰 무거운 장면에서도 프레임을 지키는 쪽이에요.
            </p>
          </div>
          <p className="-mt-3 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
            게임패드(USB·블루투스)를 연결하면 그대로 달릴 수 있어요. 왼쪽 스틱 조향, RT·A 가속, LT·B 브레이크, Y DRS, LB 피트, X 시점.
          </p>
          <p className="-mt-3 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>출발 시각은 매번 아침부터 밤 사이에서 무작위로 정해지고, 레이스 동안 시간이 흘러 해가 지거나 떠요.</p>
          <details className="lg-soft px-3 py-2 text-xs text-[#c8cfdc]">
            <summary className="cursor-pointer select-none font-semibold text-white">오디오 설정</summary>
            <div className="mt-2.5 flex flex-wrap items-center gap-3">
              <label className="flex min-w-[180px] flex-1 items-center gap-2">
                <span className="shrink-0 text-[#aab2c3]">음량 {Math.round(volume * 100)}%</span>
                <input type="range" min={0} max={100} value={Math.round(volume * 100)} aria-label="전체 음량"
                  onChange={(e) => setMasterVolume(Number(e.target.value) / 100)}
                  className="w-full accent-[#e10600]" />
              </label>
              <button type="button" onClick={() => { const on = !sound; setSound(on); setMusicOn(on); }}
                aria-pressed={sound} aria-label={sound ? "배경 음악 끄기" : "배경 음악 켜기"}
                className="lg-btn px-3 py-1.5 text-xs font-semibold">
                {sound ? "오디오 일시정지" : "오디오 다시 켜기"}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
              주행음은 출발 버튼을 누를 때 기본으로 켜져요. 기기 무음·음량 설정을 따르며, 여기서 음량 조절과 일시정지를 할 수 있어요.
            </p>
          </details>

          <button type="button" onClick={start}
            className="lg-btn lg-cta mt-1 px-6 py-4 font-display text-xl font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
            {mode === "tt" ? `${c.name} 타임 트라이얼 시작` : mode === "practice" ? `${c.name}에서 혼자 연습` : `${c.name}에서 ${me.name}로 출발`}
          </button>
          <div className="lg mt-1 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-display text-lg font-bold">멀티플레이 · 게스트 방</h2>
              <span className="text-[11px] text-[#8a93a6]">계정 없이 초대 코드로</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
              방을 만들면 지금 고른 서킷·랩·조작으로 6자리 코드가 나와요. 같은 와이파이에 있는 친구가 그 코드를 넣으면 바로 이어지고, 같은 서킷·같은 현지 시각과 날씨로 함께 달려요. 친구 차는 내 화면에 고스트로 보여요.
            </p>
            <label className="mt-2 block text-xs text-[#8a93a6]">
              닉네임
              <input value={guest} onChange={(e) => setGuest(e.target.value.slice(0, 12))} placeholder="예: 성주" maxLength={12}
                className="lg-field mt-1 w-full px-2.5 py-2 text-sm text-white placeholder:text-[#5c6474]" />
            </label>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <button type="button" onClick={createRoom} className="lg-btn px-3 py-2.5 text-sm font-semibold">방 만들기 · 초대 코드 받기</button>
              <div className="flex gap-1.5">
                <input value={joinCode} onChange={(e) => setJoinCode(normalizeCode(e.target.value))} placeholder="초대 코드" aria-label="초대 코드" maxLength={6}
                  className="lg-field w-full min-w-0 px-2.5 py-2 font-display text-sm font-bold uppercase tracking-[0.25em] text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-[#5c6474]" />
                <button type="button" onClick={joinRoom} disabled={!validCode(normalizeCode(joinCode))}
                  className="lg-btn shrink-0 px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed">참가</button>
              </div>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-[#6f7789]" style={{ wordBreak: "keep-all" }}>
            서킷 모양은 지도 데이터(bacinger/f1-circuits, OpenStreetMap)를 따르고 길이·코너 수·방향은 위키백과 F1 서킷 목록, 일정과 드라이버는 위키백과 2026 시즌 문서를 참고했어요. 팀 로고는 쓰지 않고 색만 비슷하게 칠했어요.
          </p>
        </section>
      </div>
      {/* 자료 출처: 게임 첫 화면 맨 아래 */}
      {lobby && (
        <div className="surface-light lg-veil fixed inset-0 z-30 flex items-center justify-center p-4">
          <div className="lg-strong w-full max-w-md p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-display text-2xl font-bold">초대 코드</h2>
              <span className={`text-xs ${lobby.status === "online" ? "text-[#2bd46b]" : "text-[#f5c518]"}`}>
                {lobby.status === "online" ? "연결됨" : lobby.status === "offline" ? "다시 연결하는 중…" : "연결하는 중…"}
              </span>
            </div>
            <div className="mt-1 font-display text-4xl font-bold tracking-[0.4em] text-[#c99bff]">{lobby.code}</div>
            <p className="mt-2 text-sm leading-relaxed text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
              {host?.settings
                ? `${host.name} 방 · ${circuitName(host.settings.circuit)} · ${host.settings.practice ? "혼자 연습" : `${host.settings.laps}랩`}`
                : "방장을 기다리는 중이에요. 코드가 맞는지 확인해 주세요."}
            </p>
            {lobby.players.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {lobby.players.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    <span className="h-3 w-1 rounded-sm" style={{ background: TEAMS[p.team]?.primary ?? "#888" }} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {p.host && <span className="text-[11px] text-[#8a93a6]">방장</span>}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
              방에 들어가면 친구 차가 내 화면에 고스트로 나타나요. 서킷과 랩, 현지 시각과 날씨는 방장 설정을 따라가요.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={closeLobby} className="lg-btn px-4 py-2 text-sm">닫기</button>
              <button type="button" onClick={() => host?.settings && enterRoom(host.settings)} disabled={!host?.settings}
                className="lg-btn lg-cta px-5 py-2 text-sm font-semibold disabled:cursor-not-allowed">이 방으로 출발</button>
            </div>
          </div>
        </div>
      )}
      <footer className="surface-light relative z-10 mx-auto max-w-7xl border-t border-white/10 px-5 pb-10 pt-5 text-xs leading-relaxed text-[#9aa3b4] md:px-8" style={{ wordBreak: "keep-all" }}>
        <div className="mb-1 font-semibold text-[#c8cfdc]">자료 출처</div>
        <ul className="list-disc space-y-1 pl-4">
          <li>배경화면 사진·게임 프로필 그림: 제작자(성주현)가 직접 준비해 준 사진과 그림.</li>
          <li>서킷 모양: bacinger/f1-circuits(GitHub)의 서킷 도면과 OpenStreetMap 데이터(© OpenStreetMap 기여자, ODbL)를 바탕으로 그린 도면.</li>
          <li>서킷 길이·코너 수·방향·개최 연도·일정·드라이버: 위키백과 “List of Formula One circuits”, “2026 Formula One World Championship”.</li>
          <li>팀 이름·색·드라이버: 2026 시즌 공개 정보를 참고했고, 팀 로고는 쓰지 않고 색만 비슷하게 칠했어요.</li>
          <li>에이펙스 GP·소니 헤이스·조슈아 피어스: Apple Original Films 영화 “F1 The Movie”의 가상 팀·인물을 팬 게임으로 재현한 것이며 공식 제작물이 아니에요. 상표와 초상은 각 권리자에게 있어요. Formula 1 명칭과 관련 상표도 각 권리자에게 있어요.</li>
          <li>손·자세 인식: Google MediaPipe Tasks Vision (Apache License 2.0) — 손·몸 인식 AI 모델 포함.</li>
          <li>3D 화면: three.js (MIT License).</li>
          <li>화면·부품: React, React Router, Tailwind CSS (MIT License), Lucide 아이콘 (ISC License).</li>
          <li>소스코드 화면: highlight.js (BSD 3-Clause License), fflate (MIT License).</li>
          <li>실시간 멀티플레이 서버: Hono (MIT License).</li>
          <li>음악·효과음: 제작자가 준비해 준 f1-intro.mp3, box-box.mp3. 엔진·충돌음은 게임 안에서 직접 합성.</li>
          <li>글꼴: Pretendard(SIL Open Font License 1.1), Titillium Web(Google Fonts, SIL Open Font License 1.1).</li>
          <li>차량·트랙·관중석 3D 모델과 아스팔트·연석·하늘 텍스처: 이 프로젝트에서 코드로 직접 제작.</li>
        </ul>
        <div className="mt-3">제작자: 성주현 · 인스타:{" "}
          <a href="https://www.instagram.com/innjuulmeee?lqvp=MWkyczdicXdteWlm&utm_source=qr" target="_blank" rel="noreferrer"
            className="text-[#c99bff] underline decoration-[#c99bff]/40 underline-offset-2 hover:text-[#dfc3ff]">innjuulmeee</a>
        </div>
      </footer>
    </main>
  );
}
