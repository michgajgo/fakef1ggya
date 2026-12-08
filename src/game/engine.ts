import * as THREE from "three";
import { SkyEnv } from "./env";
import { DRIVERS, TEAMS, findCircuit, findDriver, seatOf, teamIndex, type CircuitMeta } from "./circuits";
import { GRAVITY, RIVAL_TOP, RIVAL_TOP_DRS, TOP_SPEED, TOP_SPEED_DRS, Track, accelLimit, brakeLimit, latLimit, verticalLoad, type RawTrack } from "./track";
import { CLOCK_SPEED, WEATHER, applyWeather, fmtClock, makeSky, randomMist, skyAt, type Weather } from "./sky";
import { buildCar, drawDisplay, type CarRig } from "./carModel";
import { buildWorld, type World } from "./world";
import { EngineAudio, audioForeground, soundPaused, exitRaceAudio } from "./audio";
import { TIRES, tireGrip, tireTempGrip, wetBalance, type Compound } from "./tires";
import { Visor } from "./visor";
import { LEVELS, type Level } from "./settings";
import { Crew, Debris, Rain, Smoke, Spray, Sparks, Splash } from "./fx";
import { setCarReflections, setTailLights, setWetReflectionBudget } from "./wetshader";
import { Ghosts, type RemoteCar } from "./ghosts";
import { LapRecorder, traceTimeAt, type LapTrace } from "./lapTrace";
import { TimeTrialGhost } from "./timeTrialGhost";
import { PostFX } from "./postfx";
import { installVolumetricFog } from "./fog";
import { RaceMetrics } from "./raceMetrics";
import { pitService } from "./pitService";
import { adaptiveSpeedPedals } from "./adaptiveSpeed.mjs";

export type RaceOptions = {
  circuit: CircuitMeta["id"];
  laps: number;
  gridSlot: number; // 0 = pole
  difficulty: Level;
  tire: Compound;
  driver: string; // the player's seat: a driver code from DRIVERS
  startHour: number; // local time at the lights, 0..24
  weather?: Weather; // conditions at the start
  mist?: number; // fog thickness while it rains: 0 none .. 1.35 a bank you cannot see through
  practice?: boolean; // alone on track, no lap limit, every lap time kept
  tt?: boolean; // time trial: practice plus the live gap to your own best lap
  solo?: boolean; // a guest room: only the real players are on track, no computer cars
  perf?: boolean; // native refresh first: a lower resolution ceiling and a lighter rain field
};

// one lap in practice: "out" is the first lap from the grid, "off" a lap with all four wheels off
// the track somewhere, "pit" a lap through the pit lane; only clean laps count as a best
export type LapEntry = { n: number; t: number; note: "" | "out" | "off" | "pit"; sectors: number[]; colors: SectorColor[] };

export type SectorColor = "none" | "yellow" | "green" | "purple";
// Mounts adapted to this model's 3.6 m wheelbase. Reference: LibreCorsa camera-modes and chase-camera.
const chaseMounts = {
  // mounted like the console racers: further back and higher than a bumper cam, so the whole car
  // sits in the lower third of the frame with the road ahead clear above it
  chase: [4.4, 1.34, -4, 62, 8],
  far: [6.4, 1.95, -6, 58, 8],
} as const;
const onboardMounts = {
  // local left, height, forward, aim height, aim distance, vertical FOV
  tcam: [0, 1.42, -0.50, 0.40, 6.8, 66],
  // Driver eye behind and above the wheel, not a close-up of the LCD. Keep the road and halo visible.
  dash: [0, 0.98, -0.065, 0.33, 6.5, 61],
} as const;
export type CamMode = keyof typeof chaseMounts | keyof typeof onboardMounts;
export const CAM_NAMES: Record<CamMode, string> = {
  tcam: "T캠 시점", dash: "대시보드", chase: "추격 시점", far: "원거리 추격",
};
const CAM_ORDER = Object.keys(CAM_NAMES) as CamMode[];
export type Part = "fl" | "fr" | "rw";
export const PART_NAMES: Record<Part, string> = { fl: "프론트 윙 왼쪽", fr: "프론트 윙 오른쪽", rw: "리어 윙" };
export type Damage = Record<Part, number>;
// seconds added to the stop for each part changed
type Car = {
  idx: number;
  code: string;
  name: string;
  team: number;
  player: boolean;
  s: number;
  d: number;
  v: number;
  psi: number;
  steer: number;
  throttle: number;
  brake: number;
  drs: boolean;
  drsArm: number; // AI: absolute distance of the next authorized DRS zone start
  pace: Float32Array;
  style: "attack" | "defend" | "balanced";
  moveUntil: number;
  nextDefense: number;
  seat: number; // 1 = the team's second driver (accent livery)
  laneOff: number;
  targetV: number; // smoothed speed the driver is aiming at, so lane traffic never flaps the pedals
  latV: number; // smoothed sideways speed, so the body turns instead of twitching
  react: number;
  lapStart: number;
  lastLap: number;
  bestLap: number;
  laps: number;
  sectorStart: number;
  sector: number;
  sectors: SectorColor[];
  bestSectors: number[];
  sectorTimes: number[];
  finished: number; // race time at the flag, 0 = still running
  rig: CarRig;
  wheelRot: number;
  dPrev: number;
  bump: number;
  started: boolean;
  compound: Compound;
  wear: number;
  temp: number; // tyre temperature, °C: cold rubber is greasy, too hot rubber lets go
  pit: "none" | "in" | "box" | "out";
  pitT: number;
  pitBox: number;
  // where the box call came in: the merge into the pit lane eases from this point, so the car
  // does not swing the wheel from lock to lock on the way in
  pitS0: number; pitD0: number;
  pitNext: Compound;
  pitWant: boolean;
  // seconds left where the car has just left the pit lane and must not be shunted by traffic
  outGrace: number;
  stops: number;
  vd: number; // sideways shove from contact, m/s
  kYaw: number; // filtered path curvature: what the car is actually doing, not what was asked
  yawKick: number; // extra heading from contact, rad (visual for rivals)
  pitch: number; pitchV: number; roll: number; rollV: number;
  vPrev: number;
  aLong: number;
  dmg: Damage; // 0 intact .. 1 broken off
  broken: Record<Part, boolean>;
  repair: Part[]; // parts changed at this stop
  stopTime: number;
  pitFault: number; // seconds lost in this stop to a bound wheel gun or a wing that would not sit
  dmgSaid: Record<Part, number>; // how bad it was when the engineer last spoke
  knockT: Record<Part, number>; // one impact spans many physics steps: count it once
  knockA: Record<Part, number>;
  // the last physics state, so the picture can sit between two steps instead of on the latest one
  prevS: number; prevD: number; prevPsi: number;
  // body heave on its suspension spring: it settles after a kerb or a hit instead of snapping
  heave: number; heaveV: number;
  // 0 on tarmac .. 1 fully on grass or gravel; roughPh runs the jolts at a rate the eye can read
  rough: number; roughPh: number;
};

// smooth 1D value noise in -1..1 for the grass ride: lumps of uneven size, never periodic
function lumpHash(n: number) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; }
export function groundLump(x: number) {
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  const a = lumpHash(i), b = lumpHash(i + 1);
  const i2 = Math.floor(x * 2.3), f2 = x * 2.3 - i2, u2 = f2 * f2 * (3 - 2 * f2);
  return (a + (b - a) * u) * 0.72 + (lumpHash(i2 + 57) + (lumpHash(i2 + 58) - lumpHash(i2 + 57)) * u2) * 0.28;
}

export type PitHud = { state: Car["pit"]; requested: boolean; next: Compound; timer: number; stop: number; repair: Part[]; limiter: boolean };

// color2: the team's accent, set for the second driver so teammates read apart in the lists too
export type TowerRow = { code: string; color: string; color2: string; gap: string; player: boolean; finished: boolean };
export type ResultRow = { pos: number; code: string; name: string; team: string; color: string; color2: string; time: string; best: string; player: boolean };

export type Hud = {
  phase: "grid" | "lights" | "racing" | "finished";
  practice: boolean;
  // time trial only: the live gap to the player's own best lap, in seconds (+ behind, - ahead)
  tt: boolean;
  delta: number | null;
  trialSectorDelta: (number | null)[];
  lapLog: LapEntry[];
  lapClean: boolean; // the lap under way has stayed on the track
  lights: number;
  position: number;
  lap: number;
  laps: number;
  lapTime: number;
  lastLap: number;
  bestLap: number;
  speed: number;
  gear: number; // -1 = reverse
  rpm: number;
  throttle: number;
  brake: number;
  steer: number;
  // what the player's hands or keys ask for, before the assists add theirs
  hands: number;
  offTrack: boolean;
  sectors: SectorColor[];
  sectorTimes: number[];
  tower: TowerRow[];
  results: ResultRow[] | null;
  camera: CamMode;
  fps: number;
  res: number; // height of the drawing buffer in lines
  damage: Damage;
  // DRS: available in the zone with a car within a second at the detection point, opened by the
  // driver's hand signal (or nothing on a keyboard: D), closed by the brakes or leaving the zone
  drs: { on: boolean; available: boolean; inZone: boolean; gap: number; reason: string };
  tire: Compound;
  wear: number;
  tireTemp: number; // °C
  surfaceTemp: number; // °C
  airTemp: number; // °C
  gpu: string; // "webgpu" when the visor layer runs on a WebGPU device, else "2d"
  pit: PitHud;
  quality: number;
  message: string;
  clock: string; // local time, HH:MM
  weather: Weather;
  damp: boolean;
  recommendation: Compound;
  radio: string;
  dark: number; // 0 day .. 1 night
};

const GEAR_TOP = [0, 23, 34, 45, 56, 67, 78, 88, 99];

export function fmtTime(t: number) {
  if (!isFinite(t) || t <= 0) return "--:--.---";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, "0")}`;
}

const STEER_BITE = 1.80;
const MAX_STEER_CURVATURE = 0.185; // about a 5.4 m radius at low speed

function playerLateralLimit(speed: number) {
  // Give the player more front-end grip through the corners: the biggest gain in the slow ones
  // (hairpins, chicanes) and a smaller one in the medium-speed bends, tapering back as speed
  // rises so small corrections still feel controlled on fast straights.
  const slow = 1 - Math.max(0, Math.min(1, (speed - 18) / 32));
  const highSpeed = Math.max(0, Math.min(1, (speed - 55) / 35));
  return latLimit(speed) * (1.12 + 0.06 * slow - 0.03 * highSpeed);
}
const SPRAY_C = new THREE.Color(), SPRAY_W = new THREE.Color(0.9, 0.92, 0.95);
// Apex GP (F1 The Movie) puts a little more straight-line speed on the car than the rest of the grid
const teamBoost = (team: number) => (TEAMS[team]?.id === "apex" ? 1.035 : 1);
// the ceiling a car's speed may reach: Apex 345 km/h, 360 with the wing open, rivals 335 / 350
const speedCap = (team: number, drs: boolean) =>
  TEAMS[team]?.id === "apex" ? (drs ? TOP_SPEED_DRS : TOP_SPEED) : drs ? RIVAL_TOP_DRS : RIVAL_TOP;
export class Race {
  track: Track;
  input = { steer: 0, throttle: 0, brake: 0, reverse: false, auto: false, adaptiveAuto: false, drs: false, fastSteer: false };
  phase: Hud["phase"] = "grid";
  onHud?: (h: Hud) => void;
  onLap?: (lap: LapEntry) => void;
  onTrialBest?: (trace: LapTrace) => void;
  onGraphicsLost?: (lost: boolean) => void;
  readonly practice: boolean;
  // a guest room has no computer cars: the friends in the room are the whole field
  readonly solo: boolean;
  private lapLog: LapEntry[] = [];
  private lapNote: LapEntry["note"] = "out";
  private lapSectors: number[] = [];
  // what the race engineer says over the radio (spoken when team radio is on)
  onRadio?: (text: string) => void;
  // the game opens on the broadcast T-cam: mounted on the airbox, nose and front tyres in frame.
  // C cycles to the chase, near chase and cockpit views from there.
  cameraMode: CamMode = "tcam";
  audio: EngineAudio | null = null;

  private renderer: THREE.WebGLRenderer;
  // bloom and the grade shader (sharpen, contrast, saturation): this is what makes the picture
  // look like a broadcast feed instead of a flat render, so it is not switched off for the race
  // reflections that follow the sky: the paint, the kerbs and the wet road mirror the real time of day
  private env: SkyEnv | null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  // seconds spent under the frame budget with the post chain on: past this it is switched off once
  private world: World;
  private cars: Car[] = [];
  private player: Car;
  private raceTime = 0;
  private lightsT = 0;
  private lightsOutAt = 0;
  private lightsOn = 0;
  private bestSector = [Infinity, Infinity, Infinity];
  private raf = 0;
  private last = 0;
  // leftover time the fixed physics step has not used yet (see frame)
  private acc = 0;
  private readonly stepSeconds: number;
  private readonly maxSteps: number;
  private physicsSteps = 0;
  private droppedPhysicsSeconds = 0;
  private clampedPhysicsSeconds = 0;
  private readonly metricsEnabled = new URLSearchParams(location.search).get("metrics") === "1";
  private metrics: RaceMetrics | null = null;
  private reflectionBudget = 1;
  private resetFrameClock = () => {
    if (document.hidden) return;
    const now = performance.now();
    this.last = this.previousRaf = this.fpsT = now;
    this.acc = this.renderAcc = this.fpsN = 0;
    this.metrics?.resetCadence();
    for (const car of this.cars) {
      car.prevS = car.s;
      car.prevD = car.d;
      car.prevPsi = car.psi;
    }
  };

  get simulationTiming() {
    return { stepHz: 1 / this.stepSeconds, steps: this.physicsSteps, simulatedSeconds: this.physicsSteps * this.stepSeconds,
      backlogSeconds: this.acc, droppedSeconds: this.droppedPhysicsSeconds + this.clampedPhysicsSeconds,
      clampedSeconds: this.clampedPhysicsSeconds };
  }
  get performanceTiming() {
    if (!this.metrics) return null;
    return { ...this.metrics.snapshot(), physics: this.simulationTiming, output: "SDR/sRGB", internal: this.postOn && this.post ? "half-float HDR" : "direct WebGL2", antialias: this.postOn && this.post ? this.post.antialias : "MSAA",
      width: this.canvas.width, height: this.canvas.height, reflectionBudget: this.reflectionBudget };
  }
  private previousRaf = 0;
  private refreshMs = 1000 / 60;
  private cadence: number[] = [];
  private stableSeconds = 0;
  // when the drawing buffer was last resized: a flash is only worth it for a clear, lasting dip
  private lastQualityDrop = 0;
  private lastQualityUp = 0;
  // seconds the frames have been over budget in a row: one slow quarter second is a corner
  private slowT = 0;
  private rivalLodPressure = false;
  private rivalLodStable = 0;
  private readonly touchDisplay = matchMedia("(pointer: coarse)").matches;
  private hudT = 0;
  private fpsN = 0;
  private fpsT = 0;
  private fps = 0;
  private gear = 1;
  private rpm = 4000;
  private shake = 0;
  // collision energy for controller force feedback: Race reads it each frame and pulses the pad
  haptic = 0;
  private slip = 0;
  private tow = 0;
  // seconds the player has been beached on the grass: a touch player has no keyboard reset
  private stuckT = 0;
  private message = "";
  private messageT = 0;
  private camInit = false;
  private mini: { ctx: CanvasRenderingContext2D; path: Path2D; backdrop: HTMLCanvasElement; scale: number; ox: number; oz: number; w: number; h: number } | null = null;
  private resizeObs: ResizeObserver;
  private tmp = { x: 0, y: 0, z: 0, hx: 0, hz: 0 };
  private disposed = false;
  private results: ResultRow[] | null = null;
  // test hooks: ?fastsim lets the simulation catch up on slow machines, ?orbit circles the player's car
  private maxDt = /fastsim/.test(location.search) ? 1 : 0.1;
  private timeScale = Number(/simx=(\d+)/.exec(location.search)?.[1] ?? 1);
  private orbit = /orbit/.test(location.search);
  private orbitA = 0;
  // ?autopilot steers the player along the racing line so scripted checks can judge the race itself
  private autopilot = /autopilot/.test(location.search);
  private apLog = /aplog/.test(location.search);
  private apStat = { walls: [] as number[], offT: 0 };
  // ?human drives like a camera player: aims at a point down the road, sees the car 0.3 s late
  // and steers in 12 Hz steps, so the assists can be judged against a laggy, eager driver
  private human = /human/.test(location.search);
  private humanBuf: { t: number; u: number }[] = [];
  private humanT = 0;
  private humanOut = 0;
  // ?hgain: how hard the pretend driver turns for a heading error, ?hlag: how late it sees the car
  private humanCfg = (() => { const q = new URLSearchParams(location.search); return { gain: Number(q.get("hgain") ?? 0.3), lag: Number(q.get("hlag") ?? 0.3) }; })();
  private level = LEVELS[2];
  private pitRequest = false;
  private pitNext: Compound = "medium";
  private sparks: Sparks;
  // when each pair of cars last touched: one contact must land one impulse, not one per step
  private contactPairT = new Float64Array(0);
  private camYaw = 0;
  private steerLook = 0;
  private onboardLoadPitch = 0;
  private onboardLoadRoll = 0;
  private tSec = 0;
  // picture quality: the scene is drawn at a fixed line count whatever the window size, so the
  // image stays sharp instead of being scaled down when frames run long
  private qLevel = 0;
  // the mini map does not need every frame
  private miniT = -Infinity;
  // height of the drawing buffer in lines; it gives up a notch if the machine cannot keep up
  private lines = 1000;
  private linesSet = false;
  // the sharpest the picture may go: the screen's own pixels, capped so a huge monitor does not
  // ask for a buffer no graphics chip can draw at a playable frame rate
  private lineCap = 1400;
  // smoothed milliseconds of work per frame (physics + render), which is what the picture quality
  // is chosen from: it does not care whether the screen runs at 30 or 144 Hz
  private workMs = 8;
  // the orbit test camera's options are read once, not rebuilt from the query every frame
  private orbitNear = /orbit=near/.test(location.search);
  private orbitAng = new URLSearchParams(location.search).get("ang");

  private crew: Crew;
  // the four rear lights nearest the player, handed to the wet-road shader each frame
  private tailCars: (Car | null)[] = [null, null, null, null];
  private tailDist = [Infinity, Infinity, Infinity, Infinity];
  private tailPts = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private carRefl = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, z: 0, fx: 0, fz: 1, color: new THREE.Color() }));
  private carReflN: typeof this.carRefl = [];
  private ghosts: Ghosts;
  private debris: Debris;
  private smoke: Smoke;
  private rain: Rain;
  private spray: Spray;
  private splash: Splash;
  private weather: Weather = "clear";
  // how thick the fog is while it rains: set from the grid, or rolled per race (and again when
  // a new shower starts) when the driver leaves it on auto
  private mist = randomMist();
  private mistSet: number | null = null;
  private rainRate = 0;
  private startRain = 0;
  // 이 레이스에서 날씨가 바뀌는지, 바뀐다면 언제인지. 판마다 다르게 뽑되 서킷과 출발
  // 시각으로 정해 두어 같은 방의 사람들은 같은 날씨를 본다.
  private weatherChanges = true;
  private weatherAt = 0;
  private weatherSpell = 180;
  // fresh touches counted for the regression checks (player-involved vs rival-only)
  readonly contactStats = { player: 0, rivals: 0 };
  private surfaceWater = 0;
  // real-time track temperature: it follows the sun through the race and cools when it rains
  surfaceTemp = 30;
  airTemp = 24;
  // the water on the helmet visor, drawn over the cockpit view (WebGPU, 2D canvas fallback)
  private visor: Visor;
  private weatherStage = 0;
  private startsWet = false;
  private radioMessage = "";
  private radioUntil = 0;
  private rainSaid = false;
  private displayT = 0;
  // the player's garage bay, found once: its shutter rolls up while the car is in the box
  private pitBay = -1;
  private radioT = -99;
  private wearSaid = false;
  // the whole car is nearly written off: the engineer's "box box" call has been made once
  private dmgBoxSaid = false;
  private reversing = false;
  private latBuf: number[] = [];
  private lastRender = 0;
  private renderAcc = 0;
  // camera maths reuses these instead of allocating a few vectors every frame: at 144 fps the
  // garbage a frame makes is one more small pause in the middle of the picture
  private tmpFwd = new THREE.Vector3();
  private tmpLook = new THREE.Vector3();
  private tmpListenerUp = new THREE.Vector3();
  private tmpJitter = new THREE.Vector3();
  private tmpEye = new THREE.Vector3();
  // the final picture: HDR bloom and the colour grade. Built after the first resize has measured
  // the screen; `?nopost` or a machine that cannot hold the frame rate falls back to a direct draw
  private post: PostFX | null = null;
  // Mobile drivers may present a black frame from HDR/MSAA composer targets.
  // Keep the main scene on the default framebuffer for touch devices; retain desktop HDR when supported.
  private postOn = !this.touchDisplay && !/nopost/.test(location.search);
  private contextLost = false;
  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.postOn = false;
    this.metrics?.dispose();
    this.metrics = null;
    this.audio?.mute(true);
    this.onGraphicsLost?.(true);
  };
  private onContextRestored = () => {
    this.contextLost = false;
    if (this.metricsEnabled) this.metrics = new RaceMetrics(this.renderer);
    this.resetFrameClock();
    this.resize();
    this.audio?.mute(soundPaused());
    this.onGraphicsLost?.(false);
  };
  private postDrops = 0;
  // brake-disc temperature for the player's car: rises under braking, cools on the straight
  private brakeHeat = 0;
  // three nearest rivals, reused every frame: the audio placement used to allocate an array, 21
  // small objects and a sort on every rendered frame, and that garbage is a hitch the eye sees
  private nearBuf: { id: number; x: number; y: number; z: number; speed: number; throttle: number; d: number }[] = [
    { id: -1, x: 0, y: 0, z: 0, speed: 0, throttle: 0, d: Infinity },
    { id: -1, x: 0, y: 0, z: 0, speed: 0, throttle: 0, d: Infinity },
    { id: -1, x: 0, y: 0, z: 0, speed: 0, throttle: 0, d: Infinity },
  ];
  private nearOut: typeof this.nearBuf = [];
  private lastAudioSpatial = -Infinity;
  private projectedFov = NaN;
  private projectedNear = NaN;
  // the last few frames' CPU time. The quality decision reads the median, not the mean, so one
  // long frame (a texture upload, a shader compile, a garbage collection) cannot be mistaken for
  // a machine that is really too slow, and the picture does not step down and up around it.
  private workHist: number[] = [];
  // 1 at the lights, 0 once the car is away: the starting view looks a little further up
  // DRS state for the player
  private drsOn = false;
  private drsOk = false;
  private drsInZone = false;
  private drsArmed = -1; // start distance of the zone that was armed at its detection point
  private drsGap = 99; // seconds to the car ahead
  private drsReason = "DRS 존에서만 사용";

  private tt = false;
  trialGuideEnabled = true;
  trialGhostEnabled = true;
  private trialGhost: TimeTrialGhost | null = null;
  private trialRecorder: LapRecorder | null = null;
  private trialBest: LapTrace | null = null;
  private trialReference: LapTrace | null = null;
  setTrialBest(trace: LapTrace | null) { this.trialBest = this.trialReference = trace; }
  getTrialBest() { return this.trialBest; }
  private hour = 12;
  private sky = makeSky();
  private skyT = -1;
  private skyHeading = 0;

  constructor(private canvas: HTMLCanvasElement, private opts: RaceOptions, raw: RawTrack, miniCanvas?: HTMLCanvasElement) {
    const meta = findCircuit(opts.circuit);
    this.practice = !!opts.practice;
    this.tt = !!opts.tt && this.practice;
    this.solo = !!opts.solo;
    // Physics runs at 500 Hz in every mode: the driver's inputs, the tyres and the contacts are
    // all stepped five hundred times a second, and the picture is interpolated between steps at
    // the display rate (placeCars). The old 120 Hz step showed up as a coarse, jittery car in
    // the camera view; four extra steps a frame cost a fraction of a millisecond.
    this.stepSeconds = 1 / 500;
    // at most 80 ms of catch-up: enough to swallow one slow frame without a visible jump
    this.maxSteps = 40;
    this.track = new Track(meta, raw);
    if (this.tt && !this.solo) {
      this.trialRecorder = new LapRecorder();
      this.trialGhost = new TimeTrialGhost(this.scene, this.track);
    }
    this.hour = opts.startHour;
    // MSAA up to a 2x screen: a tablet used to get neither the extra pixels nor the smoothing,
    // which is what made the picture look soft and stepped at the same time
    // A tablet pays for multisampling across the whole 2-3 megapixel frame. At the slightly
    // reduced pixel density touch screens now use, the browser's own downscale keeps edges clean
    // and the fill saved is spent on holding 60 fps instead.
    // MSAA on touch too: the phone now renders at up to 2x, and antialiasing the edges is what
    // removes the staircase around kerbs, wings and the halo on a handset screen.
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" }));
    if (this.metricsEnabled) this.metrics = new RaceMetrics(r);
    this.reflectionBudget = this.touchDisplay || opts.perf ? 0.5 : 1;
    this.level = LEVELS[opts.difficulty] ?? LEVELS[2];
    this.pitNext = opts.tire === "medium" ? "hard" : "medium";
    r.toneMapping = THREE.AgXToneMapping;
    r.outputColorSpace = THREE.SRGBColorSpace;
    // Performance-first: no dynamic shadow passes, in every camera.
    r.shadowMap.enabled = false;
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = false;
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.3, 9000);
    const supportsHdr = r.extensions.has("EXT_color_buffer_float") || r.extensions.has("EXT_color_buffer_half_float");
    this.env = supportsHdr ? new SkyEnv(r, this.scene) : null;
    // Bloom plus the colour grade. A touch screen already runs at two device pixels per point,
    // so it gets the grade and a cheaper bloom buffer instead of extra multisamples.
    // the fog chunk must be replaced before the first material compiles
    installVolumetricFog();
    this.world = buildWorld(this.scene, this.track, r);
    // PostFX: bloom and grade. Enable without HDR for better visual quality, even if bloom is reduced.
    // In software rendering mode, we'll use simplified effects to maintain performance.
    this.postOn = this.postOn && supportsHdr;
    if (this.postOn) {
      try {
        this.post = new PostFX(r, this.scene, this.camera, 0);
        // If no HDR support, reduce bloom intensity to prevent artifacts
        if (!supportsHdr) {
          this.postDrops = 1; // Start with reduced bloom
        }
      }
      catch (error) {
        this.postOn = false;
        console.warn("PostFX unavailable; using direct rendering", error);
      }
    }
    this.weather = opts.weather ?? "clear";
    this.startRain = WEATHER[this.weather].rain;
    this.rainRate = this.surfaceWater = this.startRain;
    this.startsWet = this.startRain > 0.05;
    // 날씨는 판마다 다르다: 절반 남짓은 시작한 날씨 그대로 끝나고, 나머지는 한 번 바뀐다.
    {
      let diceSeed = 17;
      for (const ch of meta.id) diceSeed = (diceSeed * 31 + ch.charCodeAt(0)) | 0;
      diceSeed = (diceSeed + Math.round(opts.startHour * 60) * 13) | 0;
      const dice = (k: number) => {
        const x = Math.sin(diceSeed * 0.017 + k * 91.7) * 43758.5453;
        return x - Math.floor(x);
      };
      this.weatherChanges = dice(1) < 0.55;
      // a turn of the weather is a proper spell, not a flicker: the first change comes 1.5 to
      // 4 minutes in, and a shower lasts 2.5 to 4 minutes before it clears
      this.weatherAt = 90 + dice(2) * 150;
      this.weatherSpell = 150 + dice(3) * 90;
    }
    this.mistSet = opts.mist ?? null;
    if (this.mistSet !== null) this.mist = this.mistSet;
    this.rain = new Rain(this.scene, opts.perf ? 3000 : this.touchDisplay ? 3600 : 6200);
    this.spray = new Spray(this.scene);
    this.splash = new Splash(this.scene);
    let hsh = 0; for (const ch of meta.id) hsh = (hsh * 31 + ch.charCodeAt(0)) | 0;
    this.skyHeading = (hsh % 628) / 100;
    this.updateSky();
    this.player = this.spawnCars();
    if (this.autopilot || this.apLog || this.metricsEnabled) (window as unknown as { __race: Race }).__race = this;
    this.sparks = new Sparks(this.scene);
    // the crew stands at the player's own box, not the first one on the lane
    this.crew = new Crew(this.scene, this.track, TEAMS[this.player.team].primary, this.player.pitBox);
    // other players in a guest room, drawn as ghost cars: scenery, never physics
    this.ghosts = new Ghosts(this.scene, this.track);
    this.debris = new Debris(this.scene);
    this.smoke = new Smoke(this.scene);
    if (miniCanvas) this.setupMini(miniCanvas);
    // the visor layer is built before the first resize, which sizes it
    this.visor = new Visor(canvas.parentElement ?? document.body);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(canvas);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    this.resize();
    // Build every shader program while the loading card is still up. Without this the first
    // corner, the first rain shower or the first damaged wing compiles a new program mid-race and
    // shows up as a single long frame.
    this.precompile();
    this.resetFrameClock();
    document.addEventListener("visibilitychange", this.resetFrameClock);
    this.raf = requestAnimationFrame(this.frame);
  }

  private spawnCars() {
    const diff = this.level.ai;
    const me = findDriver(this.opts.driver);
    // rivals line up roughly by last year's team order, with a little shuffle
    // Apex GP is the player's own car from the film: no rival ever drives one
    const solo = this.practice || this.solo;
    const rivals = solo ? [] : DRIVERS.filter((d) => d !== me && d.team !== "apex").map((d, k) => ({ d, r: k + Math.random() * 3 })).sort((a, b) => a.r - b.r).map((x) => x.d);
    // the field spreads about 6% from the fastest rival to the slowest, closer than before so
    // there is always someone to race
    const skills = rivals.map((_, k) => diff - k * 0.002 - Math.random() * 0.006);
    let ai = 0;
    let player!: Car;
    const slots = rivals.length + 1;
    this.contactPairT = new Float64Array(slots * slots).fill(-9);
    const gridSlot = solo ? 0 : Math.max(0, Math.min(slots - 1, this.opts.gridSlot));
    for (let slot = 0; slot < slots; slot++) {
      const isPlayer = slot === gridSlot;
      const drv = isPlayer ? me : rivals[ai];
      const team = teamIndex(drv.team);
      const rig = buildCar(TEAMS[team], drv.num, isPlayer, seatOf(drv));
      this.scene.add(rig.root);
      // the car keeps its grid slot as its lane offset: at the lights it pulls away straight
      // ahead and only then drifts onto the racing line, instead of swerving across the road
      const s0 = -12 - slot * 10, d0 = slot % 2 ? -3.0 : 3.0;
      const c: Car = {
        idx: slot, code: drv.code, name: drv.name, team, seat: seatOf(drv), player: isPlayer,
        s: s0, d: d0, v: 0, psi: 0, steer: 0, throttle: 0, brake: 0, drs: false, drsArm: -Infinity,
        prevS: s0, prevD: d0, prevPsi: 0, heave: 0, heaveV: 0, rough: 0, roughPh: 0,
        style: (["attack", "defend", "balanced"] as const)[drv.num % 3], moveUntil: 0, nextDefense: 0,
        pace: isPlayer ? this.track.vProfile : this.track.paceProfile(skills[ai]), laneOff: Math.max(-3.5, Math.min(3.5, d0 - this.track.sample(this.track.raceD, s0))), targetV: 0, latV: 0, react: 0.15 + Math.random() * 0.35,
        lapStart: 0, lastLap: 0, bestLap: Infinity, laps: 0, sectorStart: 0, sector: 0, sectors: ["none", "none", "none"], bestSectors: [Infinity, Infinity, Infinity], sectorTimes: [0, 0, 0],
        finished: 0, rig, wheelRot: 0, dPrev: 0, bump: 0, started: false,
        compound: isPlayer ? this.opts.tire : this.aiStartTire(), wear: 0, temp: 68, pit: "none", pitT: 0, pitBox: this.track.pit.boxes[team], pitS0: 0, pitD0: 0, pitNext: "medium", pitWant: false, outGrace: 0, stops: 0,
        vd: 0, kYaw: 0, yawKick: 0, pitch: 0, pitchV: 0, roll: 0, rollV: 0, vPrev: 0, aLong: 0,
        dmg: { fl: 0, fr: 0, rw: 0 }, broken: { fl: false, fr: false, rw: false }, repair: [], stopTime: 0, pitFault: 0, dmgSaid: { fl: 0, fr: 0, rw: 0 },
        knockT: { fl: -9, fr: -9, rw: -9 }, knockA: { fl: 0, fr: 0, rw: 0 },
      };
      c.dPrev = c.d;
      rig.band.color.set(TIRES[c.compound].color);
      if (!isPlayer) ai++;
      if (isPlayer) player = c;
      this.cars.push(c);
    }
    return player;
  }

  private aiStartTire(): Compound {
    const r = Math.random();
    if (this.wetness > 0.68) return r < 0.85 ? "wet" : "intermediate";
    if (this.wetness > 0.22) return "intermediate";
    const dist = this.opts.laps * this.track.length * this.level.wear;
    if (dist < TIRES.soft.life * 0.9) return r < 0.7 ? "soft" : "medium";
    if (dist < TIRES.medium.life * 0.95) return r < 0.25 ? "soft" : r < 0.8 ? "medium" : "hard";
    return r < 0.35 ? "soft" : r < 0.7 ? "medium" : "hard";
  }

  private tireFor(remain: number): Compound {
    if (this.wetness > 0.68) return "wet";
    if (this.wetness > 0.22) return "intermediate";
    const d = remain * this.level.wear;
    return d < TIRES.soft.life * 0.9 ? "soft" : d < TIRES.medium.life * 0.9 ? "medium" : "hard";
  }

  // grid setup: change the starting tyre before the lights
  setTire(c: Compound) {
    if (this.phase !== "grid") return;
    this.player.compound = c;
    this.player.rig.band.color.set(TIRES[c].color);
    if (this.pitNext === c) this.pitNext = c === "medium" ? "hard" : "medium";
  }

  // Returns what the engineer answers, or "" when nothing changed.
  requestPit(on?: boolean) {
    const p = this.player;
    if (p.pit !== "none" || p.finished || this.phase !== "racing") return "";
    const want = on ?? !this.pitRequest;
    if (want === this.pitRequest) return want ? "확인했어요. 이번 랩에 들어와요." : "";
    this.pitRequest = want;
    const recommended = this.tireFor(this.opts.laps * this.track.length - p.s);
    if (want && (this.wetness > 0.22 || p.compound === "wet" || p.compound === "intermediate")) this.pitNext = recommended;
    let reply: string;
    if (want) {
      const fix = this.needsRepair(p);
      reply = `박스 박스, 확인. 이번 랩에 들어와요. ${TIRES[this.pitNext].name} 준비했어요${fix.length ? `. ${fix.map((k) => PART_NAMES[k]).join(", ")}도 바꿔요` : ""}.`;
      this.say(`피트 인 요청 · 다음 피트 입구에서 ${TIRES[this.pitNext].name}${fix.length ? " + 수리" : ""}`);
    } else {
      reply = "스테이 아웃, 확인했어요.";
      this.say("피트 인 취소");
    }
    this.radio(this.message, 0);
    return reply;
  }

  get playerSpeed() { return this.player.v; }
  get hapticSurface() {
    if (this.phase !== "racing" || this.player.pit === "box" || Math.abs(this.player.v) < 4) return 0;
    const p = this.player, speed = Math.abs(p.v);
    return Math.min(0.5, (p.bump ? 0.21 : this.offTrackNow ? 0.16 + p.rough * 0.08 : 0)
      + (p.bump || this.offTrackNow ? Math.min(0.18, speed / 350) : 0)
      + Math.min(0.12, this.slip * 0.36) + (p.brake > 0.82 ? 0.04 : 0));
  }

  // guest rooms: where this car is on the road, for the other browsers in the room
  netState() {
    const p = this.player;
    return { s: p.s, d: p.d, lap: p.laps };
  }

  setRemoteCars(list: RemoteCar[]) {
    this.ghosts.set(list);
  }

  private needsRepair(c: Car): Part[] {
    return (["fl", "fr", "rw"] as Part[]).filter((k) => c.dmg[k] > 0.15);
  }

  private radio(text: string, minGap = 4) {
    if (this.raceTime - this.radioT < minGap) return;
    this.radioT = this.raceTime;
    this.radioMessage = text;
    this.radioUntil = performance.now() + 4300;
    this.audio?.radioCue();
    this.onRadio?.(text);
  }

  setPitTire(c: Compound) { this.pitNext = c; }

  private setupMini(cv: HTMLCanvasElement) {
    const ctx = cv.getContext("2d")!;
    const w = cv.width, h = cv.height, tr = this.track;
    const pad = 12;
    const scale = Math.min((w - pad * 2) / (tr.maxX - tr.minX), (h - pad * 2) / (tr.maxZ - tr.minZ));
    const ox = (w - (tr.maxX - tr.minX) * scale) / 2, oz = (h - (tr.maxZ - tr.minZ) * scale) / 2;
    const path = new Path2D();
    for (let i = 0; i <= tr.n; i++) {
      const k = i % tr.n;
      const x = ox + (tr.px[k] - tr.minX) * scale, y = oz + (tr.pz[k] - tr.minZ) * scale;
      if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
    }
    // Cache all static circuit lines once; only vehicle positions redraw at 20Hz.
    const backdrop=document.createElement("canvas");backdrop.width=w;backdrop.height=h;
    const bg=backdrop.getContext("2d")!;
    bg.lineJoin="round";bg.lineCap="round";
    bg.strokeStyle="rgba(9,13,17,0.88)";bg.lineWidth=9;bg.stroke(path);
    bg.strokeStyle="rgba(243,247,250,0.94)";bg.lineWidth=4.2;bg.stroke(path);
    const p={x:0,y:0,z:0,hx:0,hz:0};
    bg.strokeStyle="rgba(87,224,165,0.94)";bg.lineWidth=4.2;
    for(const zone of tr.drsZones){
      bg.beginPath();const n=Math.max(2,Math.round(zone.len/25));
      for(let i=0;i<=n;i++){
        tr.pos(zone.a+zone.len*i/n,0,p);
        const x=ox+(p.x-tr.minX)*scale,y=oz+(p.z-tr.minZ)*scale;
        if(i===0)bg.moveTo(x,y);else bg.lineTo(x,y);
      }
      bg.stroke();
    }
    tr.pos(0,0,p);
    const sx=ox+(p.x-tr.minX)*scale,sy=oz+(p.z-tr.minZ)*scale;
    bg.save();bg.translate(sx,sy);bg.rotate(Math.atan2(p.hz,p.hx)); 
    for(let i=0;i<2;i++)for(let j=0;j<4;j++){
      bg.fillStyle=(i+j)%2===0?"#fff":"#161a20";bg.fillRect(i*2-2,j*2-4,2,2);
    }
    bg.restore();
    this.mini = { ctx, path, backdrop, scale, ox, oz, w, h };
  }

  enableAudio() {
    if (this.disposed || this.phase === "finished" || !audioForeground() || soundPaused()) return;
    if (!this.audio) {
      try { this.audio = new EngineAudio(() => { this.audio = null; }); }
      catch (error) { console.warn("Game audio unavailable", error); return; }
      this.audio.setRain(this.rainRate);
      // the grid used to be silent until the lights: start the car as soon as sound is unlocked
      this.audio.startup();
    }
    // Browsers may leave the context suspended until a real user gesture. Resume here so a race
    // that opens while the context is locked still wakes up instead of staying silent.
    this.audio.resume();
  }

  startLights(fixed = false) {
    if (this.phase !== "grid") return;
    this.phase = "lights";
    this.lightsT = 0;
    // A guest room needs every screen to drop the lights at the same instant, so the short
    // random beat after the fifth light is only used when racing alone.
    this.lightsOutAt = fixed ? 5 : 5 + 0.4 + Math.random() * 1.4;
  }

  // Guest practice has already counted down in the lobby.
  startPractice() {
    if (this.phase !== "grid") return;
    this.phase = "racing"; this.raceTime = 0; this.audio?.beep(true);
  }

  // end a practice run: the car rolls on by itself and the lap list stays on screen
  endPractice() {
    if (!this.practice || this.phase !== "racing") return;
    this.player.finished = this.raceTime || 0.01;
    this.phase = "finished";
    exitRaceAudio();
  }

  setCamera(mode: CamMode) {
    if (!CAM_ORDER.includes(mode)) return;
    this.camInit = false;
    this.cameraMode = mode;
    this.emitHud();
  }

  toggleCamera() {
    this.setCamera(CAM_ORDER[(CAM_ORDER.indexOf(this.cameraMode) + 1) % CAM_ORDER.length]);
  }

  resetCar() {
    const p = this.player;
    if (this.phase === "racing") {
      if (p.started && this.lapNote === "") this.lapNote = "off";
      this.trialRecorder?.invalidate();
    }
    p.psi = 0;
    p.v = Math.max(0, Math.min(p.v, 8));
    p.d = Math.max(-this.track.hw + 1.5, Math.min(this.track.hw - 1.5, p.d));
    this.stuckT = 0;
    this.say("차를 트랙으로 옮겼어요");
  }

  private tmpSize = new THREE.Vector2();
  private resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    // The scene is drawn at `lines` scanlines and the browser stretches it to the window. The
    // ceiling is the screen's own resolution, so a high-density panel is drawn at close to one
    // device pixel per pixel instead of being blown up from 900 lines (which looked soft).
    // Allow dense desktop and ultrawide panels while retaining the existing UHD pixel cap.
    // Phones are kept a step below the desktop cap, but 2x is what stops a modern handset from
    // stretching a ~800-line buffer across a 2-3x panel (the soft, broken-looking picture).
    const dpr = Math.min(window.devicePixelRatio || 1, this.touchDisplay ? 2 : 2.5);
    // "프레임 우선" trades the top of the resolution range for headroom: the picture is still
    // sharp, but a weaker GPU cannot be pushed to the lines it will never hold.
    // The ceiling is the panel's own pixels: on an iPad Air that is 1640-2048 lines, so the
    // picture is drawn one device pixel per pixel. Starting at 960-1080 lines and stretching that
    // over a retina screen is what made the road look grainy, like sand.
    this.lineCap = this.opts.perf
      ? Math.max(1000, Math.min(1800, Math.round(h * dpr)))
      : this.touchDisplay
        ? Math.max(1200, Math.min(2600, Math.round(h * dpr)))
        : Math.max(1600, Math.min(3200, Math.round(h * dpr)));
    if (!this.linesSet) {
      this.linesSet = true;
      // open sharp at the screen's own resolution; the frame-rate guard below gives lines back in
      // one step if the machine really cannot hold it. A tablet opens one small step below its
      // ceiling so the first corner is not the place the buffer has to drop.
      this.lines = this.opts.perf
        ? Math.min(this.lineCap, 1000)
        : this.touchDisplay
          ? Math.min(this.lineCap, Math.round(h * Math.min(dpr, 1.5)))
          : this.lineCap;
    }
    this.lines = Math.min(this.lines, this.lineCap);
    // Respect GPU texture limits and UHD pixel budget while preserving adaptive native refresh.
    const maxTexture = this.renderer.capabilities.maxTextureSize;
    // A phone's 2x frame is about 1.3-2.4 MP; the old 1.92 MP budget capped the sharpest screens
    // below their own density. Tablets still stay inside the raised budget.
    const maxPixels = this.touchDisplay ? 2_560_000 : 8_294_400;
    const ratio = Math.min(dpr, this.lines / h, maxTexture / w, maxTexture / h, Math.sqrt(maxPixels / (w * h)));
    const size = this.renderer.getSize(this.tmpSize);
    if (size.x !== w || size.y !== h || this.renderer.getPixelRatio() !== ratio) {
      this.renderer.setDrawingBufferSize(w, h, ratio);
    }
    // the composer's buffers follow the drawing buffer, not the CSS size: one pixel per drawn
    // pixel, so bloom never softens the picture it is added to
    if (this.postOn && this.post) {
      try { this.post.setSize(w, h, this.renderer.getPixelRatio()); }
      catch (error) { this.postOn = false; console.warn("PostFX resize failed", error); }
    }
    this.visor.resize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.projectedFov = this.camera.fov;
    this.projectedNear = this.camera.near;
  }

  // Compile the programs the scene will need before the first frame. three compiles lazily the
  // first time a material, a shadow or a skin is drawn; doing it up front moves that work into the
  // loading card instead of the first corner.
  private precompile() {
    const r = this.renderer as THREE.WebGLRenderer & {
      compileAsync?: (scene: THREE.Object3D, camera: THREE.Camera) => Promise<unknown>;
    };
    try {
      if (typeof r.compileAsync === "function") void r.compileAsync(this.scene, this.camera).catch(() => {});
      else r.compile(this.scene, this.camera);
    } catch {
      // a driver that cannot precompile still draws normally, one program at a time
    }
  }

  private frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (!audioForeground()) { this.last = this.previousRaf = now; return; }
    if (this.contextLost || this.renderer.getContext().isContextLost() || !this.canvas.clientWidth || !this.canvas.clientHeight) { this.last = this.previousRaf = now; return; }
    const interval = now - this.previousRaf;
    this.previousRaf = now;
    if (interval >= 3 && interval < 40) {
      this.cadence.push(interval);
      if (this.cadence.length === 60) {
        this.cadence.sort((a, b) => a - b);
        this.refreshMs = this.cadence[9];
        this.cadence.length = 0;
      }
    }
    // Render every native animation frame, including 240 Hz displays. No deliberate frame skipping.
    const work0 = performance.now();
    let dt = Math.max(0, (now - this.last) / 1000);
    this.last = now;
    if (dt > this.maxDt) {
      this.clampedPhysicsSeconds += (dt - this.maxDt) * this.timeScale;
      dt = this.maxDt;
    }
    dt *= this.timeScale;
    // The picture quality is judged four times a second instead of once: a corner that costs a few
    // frames used to go on dropping frames for up to a second before the resolution answered it, and
    // the answer itself was a step the eye could see. Smaller, quicker steps settle the picture on
    // something smooth while the dip is still a dip, not after it has become a stutter.
    if (now - this.fpsT > 250) {
      const win = now - this.fpsT;
      const rate = (this.fpsN * 1000) / win;
      this.fpsN = 0;
      this.fpsT = now;
      // a smoothed reading for the readout, so the number does not flicker frame to frame
      this.fps = Math.round(this.fps ? this.fps * 0.4 + rate * 0.6 : rate);
      // Adapt to native refresh up to 240 Hz (4.17 ms budget) without synthesizing frames.
      const budget = Math.max(1000 / 240, Math.min(1000 / 60, this.refreshMs));
      const target = 1000 / budget;
      if (this.phase !== "grid") {
        // A dip has to last to count: one slow quarter second is a corner, a shader compile or a
        // texture upload, not a machine that cannot hold the frame rate. The reading is the
        // median CPU time of the last two dozen frames, so a lone spike cannot move it.
        let med = this.workMs;
        if (this.workHist.length > 4) {
          const sorted = this.workHist.slice().sort((a, b) => a - b);
          med = sorted[sorted.length >> 1];
        }
        const slowNow = med > budget * 0.92 || this.fps < target * 0.9;
        this.slowT = slowNow ? this.slowT + 0.25 : 0;
        // Hysteresis: never swap rival geometry back and forth as quality counters reset.
        if (slowNow) {
          this.rivalLodStable = 0;
          if (this.slowT >= 0.5) this.rivalLodPressure = true;
        } else if (this.rivalLodPressure && this.fps >= target * 0.97 && med < budget * 0.7) {
          if ((this.rivalLodStable += 0.25) >= 12) this.rivalLodPressure = false;
        } else this.rivalLodStable = 0;
        // A drop reallocates the whole drawing buffer, which is a visible flash. It is worth it
        // only for a machine that is clearly failing, so the dip must last five seconds and the
        // picture cannot climb back for a while after it.
        // Reduce quality only after sustained frame pressure.
        if (this.slowT >= (this.fps < target * 0.65 ? 0.75 : 1.5) && now - this.lastQualityDrop > 1500) {
          this.slowT = 0;
          this.stableSeconds = 0;
          this.lastQualityDrop = now;
          // a badly missed frame rate is corrected in bigger steps, so the picture settles on
          // something smooth within a couple of seconds instead of creeping down
          const step = this.fps < target * 0.6 ? 320 : this.fps < target * 0.8 ? 192 : 96;
          // The floor stays high enough that the picture never turns grainy: the frame rate is
          // bought with fewer lines, not by dropping to a blurry 540-line image.
          const floor = this.touchDisplay ? 840 : this.opts.perf ? 720 : 960;
          // Reduce only distant analytic rays first in wet scenes. Leave near reflections and the
          // environment fallback intact. Then reduce bloom before resizing the main framebuffer.
          if (this.wetness > 0.15 && this.reflectionBudget > 0.5) this.reflectionBudget = 0.5;
          else if (this.postOn && this.postDrops < 2) {
            this.postDrops++;
            this.post?.reduceBloomCost(this.postDrops === 2);
          } else if (this.lines > floor) { this.lines = Math.max(floor, this.lines - step); this.resize(); }
          else if (this.postOn && this.postDrops === 2) { this.postDrops++; this.post?.dropAntialias(); }
          else if (this.postOn && ++this.postDrops >= 4) { this.postOn = false; this.post?.setEnabled(false); }
        } else if (!slowNow && this.workMs < budget * 0.55 && this.fps >= target * 0.97) {
          // Sharpness comes back when the frames fit again, but only after a long calm spell and
          // at most once a minute: the old quick raise/lower cycle was itself a slow flicker.
          const reflectionCap = this.touchDisplay || this.opts.perf ? 0.62 : 1;
          if (++this.stableSeconds >= (this.touchDisplay ? 160 : 80) && (this.lines < this.lineCap || this.reflectionBudget < reflectionCap) && now - this.lastQualityDrop > 45000 && now - this.lastQualityUp > 60000) {
            this.stableSeconds = 0;
            this.lastQualityUp = now;
            if (this.lines < this.lineCap) { this.lines = Math.min(this.lineCap, this.lines + 48); this.resize(); }
            else this.reflectionBudget = reflectionCap;
          }
        } else this.stableSeconds = 0;
      }
    }
    this.tSec += dt;
    // local time keeps moving once the lights come on
    if (this.phase !== "grid") this.hour = (this.hour + (dt * CLOCK_SPEED) / 3600) % 24;
    if (Math.abs(this.hour - this.skyT) > 0.004) this.updateSky();
    const physicsStart = this.metrics?.begin("physics");
    this.advancePhysics(dt);
    this.metrics?.end("physics", physicsStart);
    this.haptic *= Math.exp(-dt * 5);
    // The page is redrawn ten times a second: every React pass is a few milliseconds of main
    // thread, and at 144 fps that alone is a visible hiccup ten times a second.
    if (now - this.hudT > 125) { this.hudT = now; this.emitHud(); }
    this.renderAcc += dt;
    if (this.phase === "grid" && now - this.lastRender < 66) return;
    this.lastRender = now;
    this.metrics?.startFrame();
    this.render(this.renderAcc);
    this.fpsN++; // Count rendered frames, not animation callbacks.
    const work = performance.now() - work0;
    this.metrics?.finishFrame(now, work);
    this.workMs += (work - this.workMs) * 0.08;
    this.workHist.push(work);
    if (this.workHist.length > 24) this.workHist.shift();
    this.renderAcc = 0;
  };

  private advancePhysics(dt: number) {
    const available = this.acc + dt;
    // Keep catch-up bounded, carrying short stalls into the next frame and tracking discarded time.
    const due = Math.floor((available + 1e-10) / this.stepSeconds);
    const steps = Math.min(this.maxSteps, due);
    const maxBacklog = this.maxSteps * this.stepSeconds;
    const remaining = Math.max(0, available - steps * this.stepSeconds);
    this.acc = Math.min(maxBacklog, remaining);
    this.droppedPhysicsSeconds += remaining - this.acc;
    this.physicsSteps += steps;
    for (let i = 0; i < steps; i++) this.step(this.stepSeconds);
  }

  private updateSky(refreshEnvironment = false) {
    this.skyT = this.hour;
    skyAt(this.hour, this.skyHeading, this.sky);
    applyWeather(this.sky, this.weather, this.rainRate, this.mist);
    // A late session in the rain used to go almost black: under floodlights the rain, the spray
    // and the grey tarmac all swallowed the light. Lift the ambient, the fog distance and the
    // exposure as it gets darker and wetter, so the braking points stay readable at night.
    if (this.sky.dark > 0.28 && (this.rainRate > 0.18 || this.wetness > 0.22)) {
      const lift = Math.min(1, this.sky.dark) * Math.min(1, 0.45 + this.wetness * 0.55);
      this.sky.hemiI *= 1 + 0.55 * lift;
      this.sky.sunI *= 1 + 0.22 * lift;
      this.sky.env *= 1 + 0.3 * lift;
      this.sky.fogFar *= 1 + 0.4 * lift;
      this.sky.fogNear *= 1 + 0.25 * lift;
      this.sky.exposure *= 1 + 0.16 * lift;
    }
    this.world.setSky(this.sky, this.wetness);
    this.env?.update(this.sky, performance.now(), refreshEnvironment);
    this.audio?.setRain(this.rainRate);
    const k = this.sky;
    this.rain.setLook(k.rain, k.fog, k.lamps, k.dark);
    // drops show a bright head when the camera looks towards a low sun
    this.rain.setSun(k.sunDir);
    this.spray.setColor(SPRAY_C.copy(k.fog).lerp(SPRAY_W, 0.35).multiplyScalar(0.8 + 0.2 * (1 - k.dark)));
  }

  // grid setup: different weather before the lights
  setWeather(w: Weather) {
    if (this.phase !== "grid") return;
    this.weather = w;
    this.startRain = WEATHER[w].rain;
    this.startsWet = this.startRain > 0.05;
    this.rainRate = this.surfaceWater = this.startRain;
    this.mist = this.mistSet ?? randomMist();
    this.pitNext = this.wetness > 0.22 ? this.tireFor(Infinity) : this.player.compound === "medium" ? "hard" : "medium";
    for (const car of this.cars) {
      if (car.player) continue;
      car.compound = this.aiStartTire();
      car.rig.band.color.set(TIRES[car.compound].color);
    }
    this.updateSky(true);
  }

  get offTrackNow() { const p = this.player; return Math.abs(p.d) > this.track.roadWidth(p.s, p.d) + 1.4; }
  private get wetGrip() { return 1 - this.surfaceWater * 0.16; }
  private get wetness() { return this.surfaceWater; }
  // Hot tarmac gives the rubber a little more bite and a cool night track a little less;
  // once it is wet the water, not the tarmac's heat, decides the grip. A couple of per cent.
  private get trackGrip() {
    const dry = 1 + Math.max(-0.008, Math.min(0.012, (this.surfaceTemp - 30) * 0.0005));
    return 1 + (dry - 1) * (1 - Math.min(1, this.surfaceWater * 1.5));
  }

  private updateWeather(dt: number) {
    // The same circuit and starting weather give guests the same sequence in race time.
    const initialRain = this.startsWet;
    // 어떤 레이스는 시작한 날씨 그대로 끝난다: 비가 오지도, 그치지도 않는다.
    if (!this.weatherChanges) return;
    const firstChange = Math.max(60, Math.min(300, this.weatherAt));
    const rainStops = initialRain ? firstChange : firstChange + this.weatherSpell;
    if (!initialRain && this.weatherStage === 0 && this.raceTime >= firstChange) {
      this.weatherStage = 1;
      this.weather = "rain";
      // each shower brings its own mist: sometimes none, sometimes a proper fog bank
      this.mist = this.mistSet ?? randomMist();
      this.radio("비가 오기 시작했어요. 노면이 젖으면 인터미디어트를 준비하세요.", 0);
      this.audio?.weatherRadio();
    }
    if (this.weatherStage < 2 && this.raceTime >= rainStops) {
      this.weatherStage = 2;
      this.weather = "overcast";
      this.radio("비가 그쳤어요. 노면이 마를 때까지 빗길 타이어를 유지하세요.", 0);
      this.audio?.weatherRadio();
    }
    const targetRain = this.weatherStage === 1 ? 1 : initialRain && this.weatherStage === 0 ? this.startRain : 0;
    this.rainRate += (targetRain - this.rainRate) * (1 - Math.exp(-dt / 14));
    this.surfaceWater += (this.rainRate - this.surfaceWater) * (1 - Math.exp(-dt / (targetRain ? 24 : 33)));
    // The tarmac's own temperature: the sun's height heats it through the race, rain cools it, and
    // it cools faster than it heats (a shower takes the heat out quickly). No extra draw call.
    const sun = Math.max(0, Math.sin(THREE.MathUtils.degToRad(this.sky.elevation)));
    this.airTemp = 14 + 16 * (1 - this.sky.dark) - this.rainRate * 3;
    const surfaceTarget = this.airTemp + sun * 22 - this.rainRate * 14;
    this.surfaceTemp += (surfaceTarget - this.surfaceTemp) * (1 - Math.exp(-dt / (surfaceTarget < this.surfaceTemp ? 12 : 30)));
    if (this.weatherStage === 2 && this.surfaceWater < 0.20) {
      this.weatherStage = 3;
      this.radio("노면이 말랐어요. 슬릭 타이어로 돌아갈 타이밍이에요.", 0);
      this.audio?.weatherRadio();
    }
  }

  // grid setup: fog thickness, picked on the start screen
  setMist(m: number) {
    if (this.phase !== "grid") return;
    this.mistSet = Math.max(0, m);
    this.mist = this.mistSet;
    this.updateSky();
  }

  // grid setup: a different start time before the lights
  setStartHour(h: number) {
    if (this.phase !== "grid") return;
    this.hour = h;
    this.updateSky(true);
  }

  private step(dt: number) {
    const tr = this.track, L = tr.length;
    if (this.phase === "lights") {
      this.lightsT += dt;
      const on = Math.min(5, Math.floor(this.lightsT));
      if (on !== this.lightsOn && this.lightsT < this.lightsOutAt) { this.lightsOn = on; this.audio?.beep(false); }
      if (this.lightsT >= this.lightsOutAt) {
        this.lightsOn = 0; this.phase = "racing"; this.raceTime = 0; this.audio?.beep(true);
        // 출발 신호가 켜지는 순간, 이전-calibration에 남아 있을 수 있는 조향 값을 0으로 맞춰
        // 달리기 시작하자마자 핸들이 한쪽으로 굳는 일을 예방한다.
        if (this.player) this.player.steer = 0;
      }
    }
    const racing = this.phase === "racing" || this.phase === "finished";
    if (racing) this.raceTime += dt;
    if (this.phase === "racing") this.updateWeather(dt);
    if (!this.rainSaid && this.phase === "racing" && this.raceTime > 3.5 && this.startsWet) {
      this.rainSaid = true;
      this.radio("비 때문에 노면이 미끄러워요. 평소보다 일찍 브레이크 밟아요.", 0);
      this.audio?.weatherRadio();
    }

    for (const c of this.cars) {
      // the picture is drawn between this step and the last one (placeCars), so both are kept
      c.prevS = c.s; c.prevD = c.d; c.prevPsi = c.psi;
      if (c.outGrace > 0) c.outGrace = Math.max(0, c.outGrace - dt);
      if (!racing) { c.v = 0; continue; }
      const vBefore = c.v;
      this.pitTriggers(c);
      if (c.pit !== "none") this.stepPit(c, dt);
      else if (c.player && !c.finished) this.stepPlayer(c, dt);
      else this.stepAI(c, dt);
      c.aLong += ((c.v - vBefore) / dt - c.aLong) * Math.min(1, dt * 10);
      if (c.pit === "none") c.wear += (Math.abs(c.v) * dt * this.level.wear * (c.player ? 1 + this.slip * 2.5 : 1)) / TIRES[c.compound].life;
      // Tyre temperature: work heats the rubber, the airflow and the rain cool it. It moves
      // toward what the car is asking of it, so a straight cools and a corner warms.
      if (c.pit === "none") {
        const asked = this.airTemp + 26 + Math.abs(c.aLong) * 1.1 + (c.player ? this.slip * 70 : 0) + Math.min(70, Math.abs(c.v)) * 0.28;
        const target = asked * (1 - 0.35 * this.wetness) - this.rainRate * 6;
        const tau = (c.player ? 5.5 : 8) + (Math.abs(c.v) > 30 ? 0 : 6);
        c.temp += (target - c.temp) * (1 - Math.exp(-dt / tau));
      } else c.temp += (this.airTemp + 6 - c.temp) * (1 - Math.exp(-dt / 6));
      // laps & sectors
      if (c.s < 0) continue;
      const laps = Math.floor(c.s / L);
      const sec = Math.min(2, Math.floor(((c.s - laps * L) / L) * 3));
      if (!c.started) {
        c.started = true; c.sectorStart = this.raceTime; c.lapStart = this.raceTime; c.sector = sec; c.laps = laps;
        continue;
      }
      if (c.player && laps === c.laps && this.lapNote === "" && this.phase === "racing") {
        this.trialRecorder?.capture(this.raceTime - c.lapStart, c.s - c.laps * L, c.d, c.psi);
      }
      // backing up over a line counts nothing; driving forward past it again resumes the lap
      if (laps < c.laps || (laps === c.laps && sec <= c.sector)) continue;
      const t = this.raceTime - c.sectorStart;
      const done = c.sector;
      let col: SectorColor = "yellow";
      const valid = c.pit === "none" && (!c.player || this.lapNote === "");
      if (valid) {
        if (t < this.bestSector[done]) { this.bestSector[done] = t; col = "purple"; }
        else if (t < c.bestSectors[done]) col = "green";
        c.bestSectors[done] = Math.min(c.bestSectors[done], t);
      }
      c.sectors[done] = col;
      c.sectorTimes[done] = t;
      if (c.player) this.lapSectors[done] = t;
      c.sectorStart = this.raceTime;
      c.sector = sec;
      if (laps > c.laps) {
        c.lastLap = this.raceTime - c.lapStart;
        // laps the car rolls on by itself after the flag or the end of practice are not the player's
        if (c.player && !c.finished && this.phase === "racing") {
          const e: LapEntry = { n: this.lapLog.length + 1, t: c.lastLap, note: this.lapNote, sectors: this.lapSectors.slice(0, 3), colors: c.sectors.slice() };
          this.lapLog.push(e);
          if (this.trialRecorder && e.note === "") {
            const trace = this.trialRecorder.finish(L, e.t, c.d, c.psi);
            if (trace && (!this.trialBest || e.t < this.trialBest.points.at(-1)![0])) {
              this.trialBest = trace;
              this.onTrialBest?.(trace);
            }
          }
          this.trialRecorder?.start(c.d, c.psi);
          this.trialReference = this.trialBest;
          this.lapNote = c.pit !== "none" ? "pit" : "";
          this.lapSectors = [];
          this.onLap?.(e);
        }
        c.bestLap = Math.min(c.bestLap, c.lastLap);
        c.lapStart = this.raceTime;
        c.laps = laps;
        if (laps >= this.opts.laps && !c.finished) {
          c.finished = this.raceTime;
          if (c.player) this.finish();
        }
      }
    }
    if (racing) this.resolveContacts(dt);
  }

  private pitTriggers(c: Car) {
    if (c.pit !== "none" || c.finished || this.phase !== "racing" || c.s < 50) return;
    const tr = this.track, P = tr.pit, rel = tr.rel(c.s);
    const remain = this.opts.laps * tr.length - c.s;
    if (!c.player && !c.pitWant && remain > tr.length * 0.7) {
      const recommended = this.tireFor(remain);
      const wetMismatch = c.compound !== recommended && wetBalance(recommended, this.wetness) * TIRES[recommended].grip >
        wetBalance(c.compound, this.wetness) * TIRES[c.compound].grip + 0.045 &&
        ([c.compound, recommended].some((tire) => tire === "wet" || tire === "intermediate"));
      if (c.wear > 0.9 || wetMismatch) c.pitWant = true;
    }
    // rivals with a broken or badly bent wing come in for a new one
    if (!c.player && !c.pitWant && remain > tr.length * 0.35 && (c.broken.fl || c.broken.fr || c.broken.rw || c.dmg.fl + c.dmg.fr > 0.9)) c.pitWant = true;
    const want = c.player ? this.pitRequest : c.pitWant;
    // the merge starts a little before the pit opening, so the car can ease over instead of
    // cutting across the wall when the driver asks at the last moment
    const inZone = rel >= P.sIn - 45 && rel < P.sIn + 12;
    const droveIn = c.player && rel >= P.sIn && rel < P.wallA && c.d * P.side > P.dWall + 1.9;
    // A call this late cannot put the car fully inside the lane before the wall starts. Refusing
    // it is better than letting the lane clamp snap the car through the wall end.
    const tooLate = c.pit === "none" && rel > P.wallA - 28;
    if (want && inZone && tooLate) {
      if (c.player) {
        this.pitRequest = false;
        this.say("피트 입구를 지나쳤어요 · 다음 랩에 들어갈게요");
      }
      return;
    }
    if (!((want && inZone) || droveIn)) return;
    c.pit = "in"; c.pitT = 0;
    c.drs = false; c.drsArm = -Infinity;
    c.pitS0 = rel; c.pitD0 = c.d;
    if (c.player) {
      this.lapNote = "pit";
      this.updateDrs(c);
      if (c.rig.drsFlap) c.rig.drsFlap.rotation.x = 0;
    }
    c.pitNext = c.player ? this.pitNext : this.tireFor(remain);
    c.repair = this.needsRepair(c);
    // 정지 시간 2~4초: 타이어 교체만 2.0초, 파손 수리는 손상도에 따라 2.4~4.0초.
    const hurt = Math.max(0, ...(["fl", "fr", "rw"] as Part[]).map((k) => (c.broken[k] ? 1 : Math.min(1, c.dmg[k]))));
    // A stop is a group of people under time pressure, so it is not always clean. Now and then a
    // wheel gun binds or a wing will not sit first time, and the car loses a second or two. The
    // crew's animation runs long with the timer, so the mistake is seen as well as heard.
    const fumble = Math.random() < (c.repair.length ? 0.2 : c.player ? 0.18 : 0.12)
      ? (c.repair.length ? 0.7 : 0.8) + Math.random() * (c.repair.length ? 0.9 : 1.2)
      : 0;
    c.pitFault = fumble;
    c.stopTime = (c.repair.length ? Math.min(4, 2.4 + 1.6 * hurt) : 2.0) + fumble;
    if (c.player) { this.pitRequest = false; this.say(`${TEAMS[c.team].name} · ${c.team + 1}번 박스로 진입`); }
  }

  // Where the pit-out merge finishes: 50 m after the pit exit line, but never so close that the
  // car has to slide several metres sideways at racing speed to get back on the road.
  private pitMergeEnd() {
    const P = this.track.pit;
    // Fixed length, not a function of the current speed: a merge distance that grew and shrank
    // with every step made the target wander and the car squirm on the way out.
    return Math.max(P.sOut, P.wallB + 170);
  }

  // Pit lane on rails: in, limiter, stop in the box, new tyres, out.
  private stepPit(c: Car, dt: number) {
    const tr = this.track, P = tr.pit, rel = tr.rel(c.s), hw = tr.hw;
    const LIM = 80 / 3.6;
    // A stop is a place where people are still standing beside the car. The car creeps out of
    // the box, holds the pit-lane limit for the whole wall, and only then accelerates to a
    // measured merge speed; it never leaves the box at racing speed.
    const OUT_LIM = 180 / 3.6;
    const sm = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
    let dGoal = P.dFast;
    // 피트 진입: 박스 콜이 들어온 지점의 차 위치에서 피트 레인까지 한 번에 부드럽게 넘어간다.
    // 예전에는 sIn에서 목표가 hw-2로 갑자기 뛰어서, 들어가고 나올 때 핸들이 좌우로 흔들렸다.
    if (rel < P.wallA) {
      const u = (rel - c.pitS0) / Math.max(14, P.wallA - c.pitS0);
      dGoal = c.pitD0 + (P.dFast - c.pitD0) * sm(u);
    } else if (rel > P.wallB) {
      // 피트 아웃 병합: 예전에는 벽이 끝나는 50m 안에 8m를 옮기느라 초당 14m로 옆으로
      // 날아가 차가 흔들렸다. 출구 선을 지나서까지 레일 위에서 부드럽게 합류하고, 남은
      // 거리에 맞춘 속도로만 움직인다.
      const mergeEnd = this.pitMergeEnd();
      // 합류 목표는 트랙 가장자리가 아니라 그 지점의 레이싱 라인이다. 예전에는 hw-2.5에서
      // 레일이 끝나, 다음 스텝에 차가 라인으로 다시 파고들며 좌우로 흔들렸다.
      const line = Math.max(-hw + 2.2, Math.min(hw - 2.2, tr.sample(tr.raceD, rel)));
      dGoal = P.dFast + (line - P.dFast) * sm((rel - P.wallB) / Math.max(1, mergeEnd - P.wallB));
    }
    const toBox = c.pitBox - rel;
    if ((c.pit === "in" || c.pit === "box") && toBox < 25 && toBox > -2) dGoal = P.dFast + (P.dBox - P.dFast) * sm((25 - toBox) / 18);
    if (c.pit === "out" && -toBox < 22 && -toBox > -1) dGoal = P.dBox + (P.dFast - P.dBox) * sm(-toBox / 20);
    // 피트 아웃 중 트랙 차와 겹치지 않게: 앞차가 있으면 속도를 맞추고, 차가 내 옆·병합
    // 자리에 있으면 잠시 레인에 머문다. 레일이 끝나는 순간 겹친 채로 충돌 판정이 들어와
    // 앞차를 받아 버리던 것을 막는다.
    let blockedOut = false;
    if (c.pit === "box") {
      c.v = 0;
      c.pitT += dt;
      if (c.pitT >= c.stopTime) {
        const wasRepair = c.repair.length > 0;
        const late = c.pitFault > 0.05 ? c.pitFault : 0;
        c.compound = c.pitNext; c.wear = 0; c.temp = 78; c.stops++; c.pitWant = false;
        c.rig.band.color.set(TIRES[c.compound].color);
        for (const k of c.repair) { c.dmg[k] = 0; c.broken[k] = false; c.dmgSaid[k] = 0; }
        if (c.player) {
          this.say(`${TIRES[c.compound].name}${wasRepair ? " · 수리" : ""} 완료${late ? ` · 실수 +${late.toFixed(1)}초` : ""} · 출발!`);
          this.radio(late
            ? `죄송해요, ${wasRepair ? "프론트 윙이" : "휠건이"} 걸려서 ${late.toFixed(1)}초 잃었어요. 가세요!`
            : wasRepair ? "새 윙 달았어요. 가, 가, 가!" : "타이어 끝, 가, 가!", 0);
          this.wearSaid = false;
          this.dmgBoxSaid = false;
        }
        c.repair = [];
        c.pitFault = 0;
        c.pit = "out"; c.pitT = 0;
      }
    } else {
      let vT: number;
      if (c.pit === "out") {
        const outOfBox = Math.max(0, -toBox);
        // First metres: 43 km/h at the box, easing to 80 over 12 m. Then the 80 limit holds until
        // the pit wall ends; only the clear part of the exit road opens up to 180.
        vT = outOfBox < 12 ? 12 + outOfBox * 2.2 : rel < P.wallB ? LIM : Math.min(OUT_LIM, LIM + (rel - P.wallB) * 1.35);
        vT = Math.min(vT, rel < P.wallB ? LIM : OUT_LIM);
      } else {
        vT = rel < P.wallA ? Math.sqrt(LIM * LIM + 2 * 16 * Math.max(0, P.wallA - rel)) : LIM;
      }
      if (c.pit === "in") vT = Math.min(vT, Math.sqrt(2 * 8 * Math.max(0, toBox)) + 0.3);
      // 같은 레인 앞차를 뒤에서 받지 않게: 앞차가 느리면 그 속도에 맞춘다. 16m 앞만 보던
      // 때는 220km/h로 나가는 차가 박스로 들어가며 서는 차를 피하지 못했다. 지금은 남은
      // 거리에서 8m/s²로 줄일 수 있는 속도까지만 달린다.
      for (const o of this.cars) {
        if (o === c || o.pit === "none") continue;
        const dsn = tr.rel(o.s - c.s);
        if (dsn <= 0 || Math.abs(o.d - c.d) > 2.6) continue;
        const gap = dsn - 6;
        const safe = Math.sqrt(Math.max(0, o.v * o.v + 16 * Math.max(0, gap)));
        if (safe < vT) vT = Math.max(0, safe);
      }
      if (c.v < vT) c.v = Math.min(vT, c.v + accelLimit(c.v) * dt);
      else c.v = Math.max(vT, c.v - brakeLimit(c.v) * 0.8 * dt);
      if (c.pit === "out") {
        // 병합 목표 자리나 지금 내 자리에 트랙 차가 있으면 기다린다.
        const mergeTo = P.side * dGoal;
        for (const o of this.cars) {
          if (o === c || o.pit !== "none") continue;
          const ds = tr.rel(o.s - c.s);
          if (ds < -8 || ds > 22) continue;
          if (Math.abs(o.d - c.d) > 3.4 && Math.abs(o.d - mergeTo) > 3.4) continue;
          blockedOut = true;
          // 앞차와 같은 속도로 붙어 가지 않고 조금씩 뒤로 물러나 빈틈을 만든다.
          if (ds > 0) c.v = Math.min(c.v, Math.max(0, o.v - 3));
        }
      }
      if (c.pit === "out" && rel >= this.pitMergeEnd() && !blockedOut) {
        // 피트 레인을 벗어나는 순간 차를 트랙 방향으로 바로 세운다. 레인에서 옆으로 붙이느라
        // 쌓인 각도(psi)를 그대로 물려주면 차가 20~30° 틀어진 채 트랙에 나와 좌우로 흔들리고
        // 벽을 스쳤다. 각도·조향·옆 속도를 모두 지우고, 보간이 한 프레임 튀지 않도록
        // 이전 상태도 같이 맞춘다.
        c.pit = "none";
        c.psi = 0;
        c.steer = 0;
        c.kYaw = 0;
        c.vd = 0;
        c.bump = 0; c.rough = 0;
        c.d = Math.max(-hw + 1.5, Math.min(hw - 1.5, c.d));
        c.laneOff = c.d - tr.sample(tr.raceD, c.s);
        c.prevS = c.s;
        c.prevD = c.d;
        c.prevPsi = 0;
        // 레인을 막 벗어난 몇 초는 트랙 차의 접촉을 받지 않는다(플레이어만): 합류 지점에서
        // 뒤에서 오던 차에 받혀 차가 돌고 계속 비틀비틀하던 문제를 막는다.
        if (c.player) c.outGrace = 2.6;
      }
      c.throttle = c.v < vT - 0.3 ? 1 : 0;
      c.brake = c.v > vT + 0.3 ? 1 : 0;
    }
    c.dPrev = c.d;
    // Sideways speed is whatever it takes to be fully in the pit lane by the time the pit wall
    // starts: a late "box box" still merges in front of the wall instead of through it.
    // 피트 인은 벽이 시작되기 전까지, 피트 아웃은 출구 병합이 끝날 때까지의 남은 거리로
    // 옆으로 필요한 속도를 구한다. 아웃에서는 상한을 낮춰 고속에서도 차가 옆으로 날아가지 않게.
    const mergeLeft = c.pit === "out"
      ? Math.max(4, this.pitMergeEnd() - rel)
      : Math.max(0.5, P.wallA - rel - 6);
    const need = Math.abs(P.side * dGoal - c.d) / Math.max(0.3, mergeLeft / Math.max(c.v, 6));
    const rate = Math.max(1.5 + c.v * 0.12, Math.min(c.pit === "out" ? 6 : 14, need));
    if (!blockedOut) c.d += Math.max(-rate * dt, Math.min(rate * dt, P.side * dGoal - c.d));
    // The car is 2 m wide and the pit wall is 0.5 m thick, so the centre must stay well clear
    // of the wall's inner face. Add the diagonal half-width at the small yaw the lane allows
    // (~0.4 m): a 1.0 m clamp used to put half a metre of bodywork inside the wall.
    const CAR_HALF = 1.08;
    const laneIn = P.dWall + 2.2;
    const laneOut = P.dOuter - CAR_HALF - 0.72;
    if (P.side > 0) c.d = Math.min(laneOut, Math.max(laneIn, c.d));
    else c.d = Math.max(-laneOut, Math.min(-laneIn, c.d));
    const travel = c.pit === "in" ? Math.min(c.v * dt, Math.max(0, toBox)) : c.v * dt;
    c.s += travel;
    if (c.pit === "in" && toBox <= travel + 1e-6) {
      c.v = 0;
      if (Math.abs(c.d - P.side * P.dBox) < 0.05) {
        c.d = P.side * P.dBox;
        c.pit = "box";
        c.pitT = 0;
        if (c.player) {
          this.say(`${TEAMS[c.team].name} 박스 · ${c.repair.length ? "파손 수리 중" : "타이어 교체 중"}`);
        }
      }
    }
    // 피트 레인 안에서는 옆으로 옮기는 속도를 차의 앞 속도로 나눠 각도를 만든다. 예전에는
    // 앞 속도를 2m/s로 잡아 두어서, 정지 직전에 각도가 ±1.4rad까지 튀고 그 값을 -2배로
    // 되먹인 조향이 핸들을 좌우로 흔들었다. 지금은 각도를 제한하고 조향 배율도 낮춘다.
    if (c.pit === "none") {
      // 이 스텝에서 막 레인을 벗어났다: 레인 각도 계산을 한 번 더 돌리면 방금 0으로 맞춘
      // 각도가 다시 살아나 차가 나오자마자 꿈틀거린다. 여기서 바로 직진 상태로 끝낸다.
      c.psi = 0;
      c.steer = 0;
      c.vd = 0;
      c.bump = 0; c.rough = 0;
    } else {
      const dDot = dt > 1e-6 ? (c.d - c.dPrev) / dt : 0;
      const wantPsi = Math.atan2(dDot, Math.max(c.v, 16));
      c.psi += (wantPsi - c.psi) * Math.min(1, dt * 6);
      // 레인 안에서는 각도를 작게 유지하고, 병합이 끝나갈수록 0으로 줄인다: 레일이 끝나는
      // 순간 각도가 남아 있으면 차가 꿈틀거리며 트랙으로 나온다.
      const taper = c.pit === "out" ? Math.min(1, Math.max(0, this.pitMergeEnd() - rel) / 40) : 1;
      c.psi = Math.max(-0.16, Math.min(0.16, c.psi)) * taper;
      c.steer = Math.max(-0.2, Math.min(0.2, -tr.sample(tr.raceK, c.s + 8) * 9 - c.psi * 1.05));
      c.vd = 0;
      c.bump = 0; c.rough = 0;
    }
  }

  // DRS (drag reduction system): the rear wing flap opens on a straight and the car pushes about
  // 10% less air, which is worth about 15 km/h at the end of the straight. F1's rules are applied
  // as they are in a race: only after the first lap, only in the marked zones, only when a car ahead was within a
  // second at the detection point before the zone, never in the wet, and it closes on the brakes.
  private updateDrs(c: Car) {
    const tr = this.track, L = tr.length;
    const relPos = ((c.s % L) + L) % L;
    const lap = Math.floor(Math.max(0, c.s) / L) + 1;
    const wet = this.rainRate > 0.13 || this.wetness > 0.23;
    const wasAvailable = this.drsOk;
    let gap = 99;
    for (const o of this.cars) {
      if (o === c || o.pit !== "none") continue;
      const ds = tr.rel(o.s - c.s);
      if (ds <= 0) continue;
      gap = Math.min(gap, ds / Math.max(20, c.v));
    }
    this.drsGap = gap;
    let zone = -1;
    for (let k = 0; k < tr.drsZones.length; k++) {
      const z = tr.drsZones[k];
      const d = ((relPos - z.a) % L + L) % L;
      if (d < z.len) zone = k;
      // the detection point sits about 150 m before the zone, as on a real circuit
      const det = ((relPos - (z.a - 150)) % L + L) % L;
      if (det < 110 && gap < 1) this.drsArmed = z.a;
    }
    this.drsInZone = zone >= 0;
    if (zone < 0 && this.drsArmed >= 0) {
      // the arm lasts for one zone only
      const z = tr.drsZones.find((q) => Math.abs(q.a - this.drsArmed) < 1);
      if (z) {
        const d = ((relPos - z.a) % L + L) % L;
        if (d > z.len + 40 && d < z.len + 500) this.drsArmed = -1;
      }
    }
    const armed = zone >= 0 && Math.abs(tr.drsZones[zone].a - this.drsArmed) < 1;
    const lapOk = lap >= 2;
    // in practice and qualifying F1 lets drivers open it anywhere in the zone, no car needed
    const free = this.practice;
    this.drsOk = this.phase === "racing" && c.pit === "none" && !c.broken.rw && !wet && zone >= 0 && (free || (lapOk && armed));
    this.drsReason = c.broken.rw ? "리어 윙 파손" : c.pit !== "none" ? "피트 레인" : wet ? "비 오는 날은 사용 금지" : zone < 0 ? "DRS 존에서만 사용" : !free && !lapOk ? "첫 랩은 사용 금지" : !free && !armed ? "앞차와 1초 안쪽이어야" : "";
    if (this.drsOk && !wasAvailable) this.audio?.radioCue();
    if (wet) this.drsArmed = -1;
    const braking = Math.max(this.input.brake, c.brake) > 0.05;
    this.drsOn = this.drsOk && this.input.drs && !braking && c.pit === "none";
  }

  private stepPlayer(c: Car, dt: number) {
    const tr = this.track;
    this.updateDrs(c);
    // the flap answers the switch: its trailing edge lifts while the wing is open and drops back
    // over a couple of tenths when it closes (brakes, leaving the zone, hand down)
    const flap = c.rig.drsFlap;
    if (flap) {
      // 열린 각도를 키우고 움직임을 조금 빠르게 해, T캠·추격 시점에서도 플랩이 들리고
      // 내려오는 것이 또렷하게 보이게 한다.
      flap.rotation.x += ((this.drsOn ? 0.88 : 0) - flap.rotation.x) * Math.min(1, dt * 13);
      flap.visible = !c.broken.rw;
    }
    // slipstream: right behind a car on a straight there is less air to push
    this.tow = 0;
    if (c.v > 30 && c.pit === "none") {
      for (const o of this.cars) {
        if (o === c || o.pit !== "none") continue;
        const ds = tr.rel(o.s - c.s);
        if (ds > 4 && ds < 40 && Math.abs(o.d - c.d) < 1.8) this.tow = Math.max(this.tow, 1 - ds / 40);
      }
    }
    if (!this.wearSaid && c.wear > 0.82 && !this.pitRequest) {
      this.wearSaid = true;
      this.radio("타이어 성능이 17% 남았어요. 박스 박스라고 하면 들어와요.", 0);
    }
    // the car is 90% damaged: the engineer calls the driver in, with the recorded radio call
    if (!this.dmgBoxSaid && c.dmg.fl + c.dmg.fr + c.dmg.rw >= 0.9 && c.pit === "none" && !c.finished) {
      this.dmgBoxSaid = true;
      this.radio("차가 거의 다 망가졌어요. 자동으로 박스로 들어갑니다.", 0);
      // a car this badly damaged is called in by the team: the stop is automatic, no voice needed
      this.pitRequest = true;
    }
    const kT = tr.sample(tr.kappa, c.s);
    const { i } = tr.idx(c.s);
    const grade = tr.slope[i] / Math.sqrt(1 + tr.slope[i] * tr.slope[i]);
    const load = verticalLoad(c.v, tr.vcurv[i]);
    let wallL = tr.wallL[i] - 1.0, wallR = tr.wallR[i] - 1.0;
    const P = tr.pit, rel = tr.rel(c.s);
    if (rel > P.wallA && rel < P.wallB) { if (P.side > 0) wallL = Math.min(wallL, P.dWall - 1); else wallR = Math.min(wallR, P.dWall - 1); }
    const edge = tr.roadWidth(c.s, c.d);
    const off = Math.abs(c.d) > edge + 1.4;
    // grass, gravel or dirt beside the road: no grip, no drive, and the car drags down hard
    const offRoad = off && !tr.meta.street;
    if (off && this.phase === "racing" && c.started && this.lapNote === "") this.lapNote = "off";
    // off the tarmac the car is slower, but only a little: running wide should cost time,
    // not stop the car
    const surface = tr.surfaceKind(c.s,c.d);
    const offDrag = offRoad ? (surface===5 ? 3.1 : surface===4 ? 2.0 : 1.7) + 0.05 * Math.max(0, c.v) : 0;
    // The painted kerb and the white line have less grip than the racing surface: enough to feel
    // a wheel on the rumble strip, not enough to spin the car. The grass and gravel keep their
    // much bigger penalty, and a street circuit has no grass at all.
    const edgeD = Math.abs(c.d) - edge;
    const onKerb = !off && edgeD > -0.12 && edgeD < 1.5;
    const surfaceGrip = offRoad ? (surface===5 ? 0.56 : surface===4 ? 0.68 : 0.74) : onKerb || surface===3 ? 0.955 : 1;
    const tg = tireGrip(c.compound, c.wear) * tireTempGrip(c.temp) * this.trackGrip;
    // wet tyres keep their grip as the road gets wet while a slick gives it away
    const tb = wetBalance(c.compound, this.wetness);
    const dg = this.dmgGrip(c);
    const wg = this.wetGrip;
    const gripMul = surfaceGrip * tg * tb * dg * wg;
    if (this.autopilot || this.apLog) { this.apStat.offT += off ? dt : 0; (window as any).__ap = { ...this.apStat, s: c.s, v: c.v, t: this.raceTime }; }
    let { steer, throttle, brake } = this.input;
    if (this.autopilot) {
      const look = 6 + c.v * 0.35;
      const dGoal = tr.sample(tr.raceD, c.s + look);
      const kWant = tr.sample(tr.raceK, c.s + look * 0.5) + ((dGoal - c.d) * 2) / (look * look) - (c.psi * 2) / look;
      const v2a = Math.max(c.v * c.v, 1);
      const kMaxA = Math.min(MAX_STEER_CURVATURE, (STEER_BITE * playerLateralLimit(c.v) * load) / v2a);
      steer = Math.max(-1, Math.min(1, -kWant / kMaxA));
    } else if (this.human && this.phase === "racing") steer = this.humanSteer(c, dt);
    if (this.input.auto && this.input.adaptiveAuto && this.phase === "racing" && !this.input.reverse) {
      const assist = adaptiveSpeedPedals(
        c.v, brake, this.wetness, this.rainRate, gripMul, grade,
        offRoad, this.drsOn, distance => tr.sample(tr.vProfile, c.s + distance),
        c.psi, Math.abs(c.d) / Math.max(1, edge),
      );
      throttle = assist.throttle;
      brake = assist.brake;
    } else if (this.input.auto) {
      // with the wing open the assist aims a little higher too, so DRS is worth a real gain even
      // when the driver lets the car do the throttle
      const target = tr.sample(tr.vProfile, c.s + 4 + c.v * 0.1) * 0.985 * (this.drsOn ? 1.03 : 1) * Math.sqrt(tg * tb * dg * wg) * teamBoost(c.team) * (offRoad ? 0.8 : 1);
      const over = c.v - target;
      if (brake < 0.5) {
        throttle = over < -0.5 ? 1 : over < 0.5 ? 0.3 : 0;
        brake = Math.max(brake, Math.min(1, over / 4));
      }
    }
    if (this.phase === "finished") { throttle = 0; brake = 0.3; }
    // reverse gear engages only from a standstill, up to about 20 km/h
    const reversing = this.input.reverse && !this.autopilot && this.phase === "racing" && c.v < 0.6;
    if (reversing) { throttle = 0; brake = 0; }
    // The pedals answer the keys over a few hundredths of a second instead of in one step. A
    // keyboard pedal is either 0 or 1; without this the car went from coasting to full ABS in a
    // single 1/120 s step, which is what made a quick tap of the brake look like a wall hit.
    c.throttle += (throttle - c.throttle) * (1 - Math.exp(-dt * 22));
    c.brake += (brake - c.brake) * (1 - Math.exp(-dt * (brake > c.brake ? 28 : 15)));
    if (c.throttle < 0.002) c.throttle = 0;
    if (c.brake < 0.002) c.brake = 0;
    if (reversing) c.v = Math.max(-5.5, Math.min(0, c.v) - 3.5 * dt);
    else if (c.v < 0) c.v = Math.min(0, c.v + (6 + c.brake * 6) * dt);
    else {
      // off the track the tyres cannot put the power down, and rolling drag pulls the car back
      // DRS: with the flap open the same power pushes the car through less air
      let a = c.throttle * accelLimit(c.v, this.drsOn ? 0.9 : 1) * teamBoost(c.team) * (offRoad ? 0.74 : 1) * (1 + this.tow * 0.06) + this.tow * 0.5 - c.brake * brakeLimit(c.v) * (1 - 0.14 * this.wetness) - offDrag;
      if (c.throttle < 0.05 && c.brake < 0.05) a -= 0.0012 * c.v * c.v + 0.6;
      // the hill itself: gravity along the road slows the car up a climb and runs it on downhill
      a -= GRAVITY * grade;
      c.v = Math.max(0, c.v + a * dt);
    }
    // 손상된 차체는 직선에서도 조금 느리다: 앞·뒤 윙이 상하면 최고 속도가 내려간다.
    const hurt = Math.min(1, (c.dmg.fl + c.dmg.fr + c.dmg.rw) / 2.5);
    c.v = Math.min(c.v, speedCap(c.team, this.drsOn) * (1 - 0.045 * hurt));
    this.reversing = c.v < -0.05 || reversing;
    // steering -> path curvature, limited by grip
    const v2 = Math.max(c.v * c.v, 1);
    // Full lock asks for a tighter arc and the tyres below allow more of it, so turning the
    // hands in a corner actually turns the car instead of running wide.
    const lateralLimit = playerLateralLimit(c.v) * load;
    const kMax = Math.min(MAX_STEER_CURVATURE, (STEER_BITE * lateralLimit) / v2);
    const turnIn = Math.min(1, Math.abs(steer) / 0.55);
    // The lane-keeping term that used to sit here fed the car's own yaw back into the steering.
    // With the hands still it added more lock the more the car turned, so the car span on its own
    // in a straight line. Nothing steers the car now but the driver.
    // The wheel answers the hands a little quicker, so a corner is caught with one clean input
    // instead of the car taking half a second to build its turn-in.
    c.steer += (steer - c.steer) * (1 - Math.exp(-dt * (this.input.fastSteer ? 105 : 21 + 9 * turnIn)));
    const kCmd = -c.steer * kMax;
    // tyres share their grip between braking and cornering: a hard stop mid-corner washes wide a
    // little. Only real braking pressure takes front grip away now, so a light trail of brake
    // through the apex keeps the nose planted instead of pushing the car wide.
    // Combined-slip approximation: the available longitudinal/lateral grip changes with tyre
    // temperature, wear and wetness. Retain the existing brake assist and bounded response.
    const brakeDemand = c.brake / Math.max(0.55, Math.min(1.35, gripMul));
    const driveDemand = c.throttle * (1 - Math.min(1, Math.max(0, c.v) / 90));
    const longUse = Math.min(0.92, Math.hypot(brakeDemand / 1.45, driveDemand * 0.22));
    // Tyre load sensitivity: the outside tyre carries more load than it can use, so the pair loses
    // a few per cent of total grip at the limit. It is what makes a corner feel like it has an
    // edge instead of a hard switch, and it is deliberately small enough not to change lap pace.
    const latUse = Math.min(1, Math.abs(c.kYaw) * v2 / Math.max(1, lateralLimit));
    const kGrip = (lateralLimit * gripMul * Math.max(0.78, Math.sqrt(1 - longUse * longUse)) * (1 - 0.035 * latUse)) / v2;
    let kAct = kCmd;
    this.slip = 0;
    if (Math.abs(kCmd) > kGrip && c.v > 0) {
      kAct = Math.sign(kCmd) * kGrip;
      this.slip = Math.min(1, (Math.abs(kCmd) - kGrip) / Math.max(1e-6, kGrip));
      // asking for more than the tyres have slides the car a little instead of scrubbing it to
      // a halt: the old 6 m/s² penalty made a slightly wide corner feel like hitting the brakes
      c.v -= this.slip * 3.2 * dt;
    }
    // Let the tyres take up the steering smoothly. Use the same tangent as the
    // rendered car so crossing a track sample cannot inject its own turn.
    c.kYaw += (kAct - c.kYaw) * (1 - Math.exp(-dt * (14 + 6 * turnIn)));
    const sDot = (c.v * Math.cos(c.psi)) / Math.max(0.2, 1 - kT * c.d);
    const nextS = c.s + sDot * dt;
    const trackTurn = tr.heading(nextS) - tr.heading(c.s);
    c.psi += c.kYaw * c.v * dt - Math.atan2(Math.sin(trackTurn), Math.cos(trackTurn));
    if (c.psi > Math.PI) c.psi -= Math.PI * 2;
    if (c.psi < -Math.PI) c.psi += Math.PI * 2;
    c.s = nextS;
    c.d += (c.v * Math.sin(c.psi) + c.vd) * dt;
    c.vd *= Math.exp(-dt * 3);
    if (c.d > wallL || c.d < -wallR) {
      const side = c.d > wallL ? 1 : -1;
      const into = Math.sin(c.psi) * side * (c.v < 0 ? -1 : 1) > 0;
      const hit = into ? Math.abs(Math.sin(c.psi)) : 0;
      c.d = Math.max(-wallR, Math.min(wallL, c.d));
      if (into && c.v < 0) {
        // backing into the barrier: the rear wing takes it
        const vn = Math.abs(c.v * Math.sin(c.psi));
        this.knock(c, "rw", (vn - 2.5) * 0.12);
        c.v *= 0.3;
        c.vd = -side * 0.8;
        this.shake = Math.max(this.shake, 0.3);
        if (vn > 1) this.audio?.thud(0.3);
      } else if (into) {
        // lose the speed going into the wall, then glance off it pointing slightly away
        const v0 = c.v;
        c.v *= Math.max(0.45, 1 - hit * 1.3 * this.level.wall);
        c.psi = -side * Math.min(0.08, Math.abs(c.psi) * 0.3 + 0.02);
        c.vd = -side * Math.min(2, hit * 6);
        c.rollV += side * Math.min(1.2, hit * 5);
        // the corner of the front wing touches first; a big hit bends the rear too
        const vn = v0 * hit;
        this.knock(c, side > 0 ? "fl" : "fr", (vn - 4) * 0.05);
        if (vn > 16) this.knock(c, "rw", (vn - 16) * 0.035);
        if (hit > 0.03) {
          const q = tr.pos(c.s + 1, c.d + side * 0.9);
          this.sparks.emit(q.x, q.y + 0.25, q.z, Math.min(40, 8 + Math.round(hit * 90)), q.hx, q.hz, v0 * 0.6);
        }
      } else if (c.v > 15 && Math.random() < dt * 20) {
        const q = tr.pos(c.s, c.d + side * 0.9);
        this.sparks.emit(q.x, q.y + 0.2, q.z, 2, q.hx, q.hz, c.v * 0.6);
      }
      this.shake = into ? Math.min(1, 0.3 + hit * 3) : Math.max(this.shake, 0.1);
      if (into) this.haptic = Math.max(this.haptic, Math.min(1, hit * 1.3 + c.v / 240));
      if (hit > 0.05 && c.v >= 0) { this.audio?.thud(0.2 + hit * 2); if (performance.now() - this.messageT > 2200 || this.message === "벽에 닿았어요") this.say("벽에 닿았어요"); if (this.autopilot || this.apLog) this.apStat.walls.push(Math.round(c.s % tr.length)); }
    }
    // kerb / white-line rumble: the wheels and the body feel the strip under them, and the camera
    // gets a small shake from it (see render)
    const rimEdge = Math.abs(c.d) - edge;
    c.bump = rimEdge > -0.15 && rimEdge < 1.5 ? 1 : 0;
    // grass and gravel: the wheels come off the kerb onto uneven ground. Eased in over the
    // first metre past the strip so a wheel dropping off reads as one jolt, not a switch.
    const roughT = tr.meta.street ? 0 : Math.max(0, Math.min(1, (rimEdge - 0.6) / 1.0));
    c.rough += (roughT - c.rough) * Math.min(1, dt * 12);
    // Beached in the run-off: a touch player has no R key and, in the rain, a damaged car can be
    // too slow to climb back through the grass. After a few seconds at a crawl off the tarmac the
    // car is put back on the road. A driver still moving, or reversing, keeps control.
    if (c.player && this.phase === "racing" && !this.autopilot && off && Math.abs(c.v) < 1.2 && !this.input.reverse) {
      this.stuckT += dt;
      if (this.stuckT > 3.5) this.resetCar();
    } else if (c.player) this.stuckT = 0;
  }

  private humanSteer(c: Car, dt: number) {
    const tr = this.track;
    const look = 12 + c.v * 0.55;
    const e = Math.atan2(tr.sample(tr.raceD, c.s + look) - c.d, look) - c.psi;
    const now = this.raceTime;
    const { gain, lag } = this.humanCfg;
    this.humanBuf.push({ t: now, u: Math.max(-1, Math.min(1, -e / gain)) });
    while (this.humanBuf.length > 2 && this.humanBuf[1].t < now - lag) this.humanBuf.shift();
    this.humanT += dt;
    if (this.humanT > 1 / 12) { this.humanT = 0; this.humanOut = this.humanBuf[0].u + (Math.random() - 0.5) * 0.08; }
    return this.humanOut;
  }

  private dSoon(c: Car, dt: number) {
    const lat = c.player && c.pit === "none" ? c.v * Math.sin(c.psi) + c.vd : (c.d - c.dPrev) / Math.max(dt, 1e-3);
    return c.d + lat * 0.4;
  }

  private stepAI(c: Car, dt: number) {
    const tr = this.track;
    if (this.raceTime < c.react) return;
    const traction = Math.sqrt(tireGrip(c.compound, c.wear) * tireTempGrip(c.temp) * this.trackGrip * wetBalance(c.compound, this.wetness) * this.dmgGrip(c) * this.wetGrip);
    const bend = Math.min(1, Math.abs(tr.sample(tr.raceK, c.s + 12)) * 120);
    const gripPace = 1 + (traction - 1) * (0.25 + 0.65 * bend);
    // the car looks further ahead the faster it goes, so it turns in and brakes like a driver
    // reading the road instead of following a fixed point six metres in front of the nose
    // Like the player, each rival must earn DRS in the detection window. Store the
    // absolute zone start, so an old permission cannot carry over to the next lap.
    let detection = -Infinity, zoneStart = -Infinity;
    const eligible = !c.finished && this.phase === "racing" && this.rainRate <= 0.13 && this.wetness <= 0.23 && !c.broken.rw;
    if (eligible) {
      for (const z of tr.drsZones) {
        const into = ((c.s - z.a) % tr.length + tr.length) % tr.length;
        if (into < z.len) zoneStart = c.s - into;
        const to = tr.length - into;
        if (to <= 150 && to > 40) detection = c.s + to;
      }
    } else c.drsArm = -Infinity;
    const inZone = zoneStart >= (this.practice ? -tr.length : tr.length - 1e-4);
    c.drs = inZone && (this.practice || Math.abs(c.drsArm - zoneStart) < 1e-4);
    // 0.8% faster corner target speed for rivals, matching the user-requested improvement.
    // The base 1.014 factor includes small corrections; we raise it to add the requested uplift.
    const cornerSpeedFactor = this.rainRate > 0.13 || this.wetness > 0.23 ? 1.014 : 1.022;
    let target = tr.sample(c.pace, c.s + 5 + c.v * 0.055) * gripPace * cornerSpeedFactor;
    // off the racing line the corner is tighter: a car going round another lifts a little
    target *= 1 - Math.min(0.045, Math.abs(c.laneOff) * Math.abs(tr.sample(tr.raceK, c.s + 10)) * 0.55);
    if (c.finished) target *= 0.6;
    // 비 강도에 비례한 속도 상한: 비/젖음 강할수록 최고 속도 기대치와 추격·추월 임계값이 보수적으로 내려간다.
    // 비/젖음이 강할수록 목표 페이스 자체도 낮아지고, 추월 임계도 더 보수적으로 내려간다.
    // 비가 약할 때는 거의 영향이 없고, 많은 비·깊게 고인 물일 때만 눈에 띄게 둔해진다.
    const rainStrong = Math.min(1, Math.max(0, this.rainRate));
    const surfaceStrong = Math.min(1, this.surfaceWater);
    const wetSlow = 1 - rainStrong * 0.03 - surfaceStrong * 0.04;
    // One ordered neighbour pass replaces three full-field scans per car per 2 ms step.
    // Keep the original first eligible tow, nearest gaps and side-clearance rules unchanged.
    let tow = 1;
    let ahead: Car | null = null, gap = Infinity;
    let behind: Car | null = null, rearGap = Infinity;
    let dLo = -tr.hw + 1.1, dHi = tr.hw - 1.1;
    let playerBehind = 0, playerD = 0;
    const ownSoon = this.dSoon(c, dt);
    for (const o of this.cars) {
      if (o === c || o.pit !== "none") continue;
      const ds = tr.rel(o.s - c.s);
      if (Number.isFinite(detection) && ds > 0 && ds < Math.max(20, c.v)) c.drsArm = detection;
      if (ds < -32 || ds > 40) continue;
      const dd = o.d - c.d, ad = Math.abs(dd);
      if (tow === 1 && c.v > 30 && ds > 4 && ds < 35 && ad < 1.8)
        tow = 1 + 0.012 * (1 - ds / 35);
      if (ds < -8 && ds > -32 && -ds < rearGap && o.v > c.v + 1 && ad < 3) {
        behind = o; rearGap = -ds;
      }
      // the player is followed with a wider net: a car sliding or swerving ahead could be in this
      // lane in a moment even while it is still beside it
      const pWide = o.player ? 0.4 + Math.min(1.5, Math.abs(o.psi) * 4) : 0;
      if (ds > 0 && ds <= (o.player ? 48 : 40) && ds < gap &&
          (ad < 2.3 + pWide || (ds < (o.player ? 28 : 15) && Math.abs(this.dSoon(o, dt) - ownSoon) < 2.1 + pWide))) {
        gap = ds; ahead = o;
      }
      if (o.player) {
        // The player is never a target to lean on: a wider box, judged on where the player
        // will be in 0.4 s as well as where they are, so a rival gives way before a touch.
        const pSoon = this.dSoon(o, dt);
        if (ds >= -9 && ds <= 10 && Math.min(ad, Math.abs(pSoon - c.d)) >= 1.5) {
          const near = Math.min(o.d, pSoon), far = Math.max(o.d, pSoon);
          if (dd > 0) dHi = Math.min(dHi, near - 3.1); else dLo = Math.max(dLo, far + 3.1);
        }
        if (ds > -14 && ds < 0 && o.v > c.v - 2) { playerBehind = Math.max(playerBehind, 1 - -ds / 14); playerD = o.d; }
      } else if (ds >= -5.5 && ds <= 6.5 && ad >= 1.7) {
        if (dd > 0) dHi = Math.min(dHi, o.d - 2.15); else dLo = Math.max(dLo, o.d + 2.15);
      }
    }
    target *= tow;
    target *= wetSlow;
    const raceD = tr.sample(tr.raceD, c.s);
    if (ahead) {
      const closing = c.v - ahead.v;
      const attack = c.style === "attack";
              if (gap < (attack ? 40 : c.style === "defend" ? 22 : 32) && closing > (attack ? -0.7 : 0.5)) {
        // 비가 강하면 나란히 붙은 상태에서의 차선 변경이 더 위험하므로,
        // 공격적인 기동 쪽 폭을 조금 덜 벌리고 보수적으로 움직인다.
        const wetShrink = 1 - rainStrong * 0.3;
        // pick the side with more room and try to go round
        const room = (side: number) => (side > 0 ? tr.hw - 1.3 - ahead!.d : ahead!.d + tr.hw - 1.3);
        const side = room(1) > room(-1) ? 1 : -1;
        if (room(side) > 2.8) {
          c.laneOff += (ahead.d + side * (attack ? (3.2 * wetShrink) : (2.9 * wetShrink)) - raceD - c.laneOff) * Math.min(1, dt * (attack ? (2.6 * (1 - rainStrong * 0.3)) : (1.85 * (1 - rainStrong * 0.3))));
          c.moveUntil = this.raceTime + 0.85;
        } else target = Math.min(target, ahead.v - 0.5);
      }
      const near = ahead.player ? 15 : 9;
      if (gap < near) target = Math.min(target, ahead.v - (near - gap) * (ahead.player ? 0.9 : 0.6));
      // never closer than it could still stop behind it, should the car ahead brake as hard as it can
      // behind the player the margin is bigger and assumes a harder stop: a player can lift,
      // brake or spin without warning, and a rival must never be the one that runs into them
      // a player who is sideways, off line or slow for this corner is a hazard: double the margin
      const hazard = ahead.player ? Math.min(1, Math.abs(ahead.psi) * 3 + Math.max(0, tr.sample(c.pace, ahead.s) * 0.8 - ahead.v) * 0.08) : 0;
      const room = gap - (ahead.player ? 11 + 10 * hazard : 7);
      const decel = ahead.player ? 0.6 - 0.15 * hazard : 0.75;
      const safe = Math.sqrt(Math.max(0, ahead.v * ahead.v + 2 * decel * brakeLimit(Math.max(ahead.v, 10)) * room)) + Math.min(0, room) * (ahead.player ? 1.6 : 0.8);
      target = Math.min(target, Math.max(0, safe));
    } else if (c.style === "defend" && behind && !behind.player && bend < 0.35 && this.raceTime >= c.nextDefense && c.started) {
      const inside = Math.sign(tr.sample(tr.raceK, c.s + 40));
      c.laneOff = (inside || Math.sign(behind.d - raceD) || 1) * 1.8;
      c.moveUntil = this.raceTime + 1.25;
      c.nextDefense = this.raceTime + 4;
    } else if (this.raceTime >= c.moveUntil) {
      c.laneOff *= 1 - Math.min(1, dt * 0.65);
    }
    c.laneOff = Math.max(-tr.hw, Math.min(tr.hw, c.laneOff));
    if (c.targetV <= 0.1) c.targetV = target;
    // Ease the speed the driver asks for instead of snapping it to every fresh gap reading. Without
    // this, a car drifting in and out of the lane next door flipped the throttle and brake on
    // alternate frames, and that flap is what made rivals judder while driving.
    // A rival lifting for a corner or braking for traffic must close the flap as well.
    if (target < c.v - 0.25 || c.targetV < c.v - 0.25) c.drs = false;
    if (c.drs) target *= 1.03;
    const ease = target < c.targetV ? 5 : 2.2;
    c.targetV += (target - c.targetV) * (1 - Math.exp(-dt * ease));
    const g = GRAVITY * this.track.sample(this.track.slope, c.s);
    if (c.v < c.targetV) c.v += Math.min(Math.max(0.3, accelLimit(c.v, c.drs ? 0.9 : 1) - g), (c.targetV - c.v) / dt) * dt;
    else c.v -= Math.min(Math.max(2, brakeLimit(c.v) + g), (c.v - c.targetV) / dt) * dt;
    c.v = Number.isFinite(c.v) ? Math.max(0, c.v) : 0;
    const hurtDmg = Math.min(1, (c.dmg.fl + c.dmg.fr + c.dmg.rw) / 2.5);
    c.v = Math.min(c.v, speedCap(c.team, c.drs) * (1 - 0.045 * hurtDmg));

    let goal = Math.max(-tr.hw + 1.1, Math.min(tr.hw - 1.1, raceD + c.laneOff));
    if (dLo < dHi) goal = Math.max(dLo, Math.min(dHi, goal));
    else goal = c.d;
    // with the player close behind, a rival keeps its line instead of drifting across their nose
    const towardPlayer = playerBehind > 0 && Math.sign(goal - c.d) === Math.sign(playerD - c.d);
    const rate = (2.5 + c.v * 0.05) * (towardPlayer ? 1 - 0.6 * playerBehind : 1);
    c.dPrev = c.d;
    // a deadband stops the car hunting either side of its target by millimetres
    const step = Math.max(-rate * dt, Math.min(rate * dt, goal - c.d));
    c.d += (Math.abs(goal - c.d) > 0.015 ? step : 0) + c.vd * dt;
    c.vd *= Math.exp(-dt * 3);
    // Heading follows the sideways drift, but filtered: the raw frame-to-frame difference carries
    // the contact shove and a little numerical noise, and feeding that straight into the body yaw
    // was the visible shake. A slow car sliding into its lane is still not spun sideways, because
    // dividing by a floor keeps the grid start pointing straight down the road.
    const latRaw = Math.max(-4, Math.min(4, (c.d - c.dPrev) / dt - c.vd));
    c.latV += (latRaw - c.latV) * (1 - Math.exp(-dt * 6));
    const psiT = Math.atan2(c.latV, Math.max(c.v, 12)) * 0.85;
    c.psi += (psiT - c.psi) * (1 - Math.exp(-dt * 6));
    c.s += c.v * dt;
    const steerT = Math.max(-1, Math.min(1, -tr.sample(tr.raceK, c.s) * 12 - c.psi * 2));
    c.steer += (steerT - c.steer) * (1 - Math.exp(-dt * 12));
    c.throttle = c.v < target ? 1 : 0;
    c.brake = c.v > target + 1 ? 1 : 0;
  }

  private resolveContacts(dt: number) {
    const cars = this.cars, tr = this.track;
    // sideways speed each car moved by itself this step, before any shove below
    const lat = this.latBuf;
    for (const c of cars) lat[c.idx] = c.player && c.pit === "none" ? c.v * Math.sin(c.psi) + c.vd : (c.d - c.dPrev) / dt;
    for (let a = 0; a < cars.length; a++) for (let b = a + 1; b < cars.length; b++) {
      const A = cars[a], B = cars[b];
      // cars in the pit lane only meet each other
      if ((A.pit !== "none") !== (B.pit !== "none")) continue;
      // and a car stopped in its box is untouchable: the crew is around it, and a shove there
      // would push it through the garage instead of onto the track
      if (A.pit === "box" || B.pit === "box") continue;
      // 합류를 막 마친 차는 잠깐 접촉 판정에서 빠진다: 레인을 벗어나는 순간 뒤에서 오던 차가
      // 그대로 받아 버려 차가 돌고 꿈틀거리던 문제. 벽·트랙 이탈 판정은 그대로다.
      if (A.outGrace > 0 || B.outGrace > 0) continue;
      // The inexpensive lateral rejection avoids a lap-wrap calculation for separated lanes.
      const dd = B.d - A.d;
      if (Math.abs(dd) > 1.95) continue;
      const ds = tr.rel(B.s - A.s);
      if (Math.abs(ds) > 5.4) continue;
      const penS = 5.4 - Math.abs(ds), penD = 1.95 - Math.abs(dd);
      const withPlayer = A.player || B.player;
      if (withPlayer) {
        // A rival never touches the player: the AI's avoidance keeps its distance, and when that
        // is not enough (the player cuts across, spins or stops dead) the rival alone gives way.
        // The player's car is not shoved, slowed, twisted or damaged by it.
        const pl = A.player ? A : B, ai = A.player ? B : A;
        const sDs = ai === B ? ds : -ds, sDd = ai === B ? dd : -dd;
        const pairKey = a * cars.length + b;
        if (this.raceTime - this.contactPairT[pairKey] > 0.35) { this.contactPairT[pairKey] = this.raceTime; this.contactStats.player++; }
        if (penD < penS * 0.5) {
          ai.d += Math.sign(sDd || 1) * penD;
          ai.vd = Math.sign(sDd || 1) * Math.max(Math.abs(ai.vd), 0.6);
        } else {
          ai.s += Math.sign(sDs || -1) * penS;
          if (sDs < 0) ai.v = Math.min(ai.v, pl.v * 0.97);
        }
        continue;
      }
      // rivals bump each other more than real drivers would; let those touches cost less
      const hurtK = withPlayer ? 1 : 0.3;
      const pairKey = a * cars.length + b;
      const fresh = this.raceTime - this.contactPairT[pairKey] > 0.35;
      if (fresh) { this.contactPairT[pairKey] = this.raceTime; if (withPlayer) this.contactStats.player++; else this.contactStats.rivals++; }
      let hard = 0;
      if (penD < penS * 0.5) {
        // side by side: shove apart sideways, twitch the heading, rock the bodies
        const dir = Math.sign(dd || 1);
        A.d -= dir * penD * 0.35; B.d += dir * penD * 0.35;
        // how fast the two are really closing on each other sideways, from each car's own motion
        // this step: a car leaning on another hard shoves more than one resting against it
        const closing = Math.max(0, (lat[A.idx] - lat[B.idx]) * dir);
        const J = 1.4 + Math.min(6, closing) * 0.65;
        // wheel against wheel: the car further back clips its wing on the other's tyre
        const back = ds > 0 ? A : B, other = back === A ? B : A;
        const squeeze = (lat[A.idx] - lat[B.idx]) * dir;
        if (Math.abs(ds) > 2.2) this.knock(back, other.d > back.d ? "fl" : "fr", Math.max(0, squeeze - 3.5) * 0.045 * hurtK);
        // The sideways shove above runs every step so the cars cannot overlap, but the impulses
        // may only land on a fresh touch. Adding the shove and the visual yaw on all 120 steps a
        // second made a rival alongside buzz and shake violently; one impulse per contact instead.
        // A contact near a nose turns that car away, a contact near a rear turns it into the
        // other car: the couple is what separates a real sideways brush from a soft wall.
        const couple = Math.max(-1, Math.min(1, ds / 5.4)) * dir;
        if (fresh) {
          A.vd -= dir * J * 0.5; B.vd += dir * J * 0.5;
          for (const [c, sg] of [[A, -dir], [B, dir]] as [Car, number][]) {
            const kick = sg * (0.025 + closing * 0.008) + (c === A ? couple : -couple) * 0.012;
            if (c.player) c.psi += Math.max(-0.06, Math.min(0.06, kick));
            else c.yawKick += Math.max(-0.12, Math.min(0.12, kick * 2));
            c.rollV += -sg * (0.8 + closing * 0.12);
          }
        }
        A.v *= 1 - (0.45 + closing * 0.05) * dt; B.v *= 1 - 0.45 * dt;
        hard = J;
      } else {
        const [back, front] = ds > 0 ? [A, B] : [B, A];
        back.s -= penS * 0.6; front.s += penS * 0.4;
        const hit = Math.max(0, back.v - front.v);
        // The nose rarely lands dead centre. The struck car is pushed off line and the car behind
        // loses a little of its steering, so a rear-end tap reads as contact instead of a bump
        // that only changes the speed numbers.
        if (fresh) {
          const off = Math.max(-1.3, Math.min(1.3, front.d - back.d));
          front.vd += off * Math.min(2.4, 0.6 + hit * 0.1);
          back.vd -= off * 0.35;
          if (front.player) front.psi += off * 0.006; else front.yawKick += off * 0.02;
        }
        // nose into a gearbox: the front wing of the car behind, the rear wing of the car ahead
        if (hit > 3) {
          const amt = (hit - 3) * 0.055 * hurtK, off = front.d - back.d;
          if (off > 0.5) this.knock(back, "fl", amt);
          else if (off < -0.5) this.knock(back, "fr", amt);
          else { this.knock(back, "fl", amt * 0.7); this.knock(back, "fr", amt * 0.7); }
          this.knock(front, "rw", (hit - 3.5) * 0.045 * hurtK);
        }
        const vAvg = (back.v + front.v) / 2;
        back.v = Math.max(0, Math.min(back.v, vAvg - 0.5));
        front.v = Math.max(front.v, vAvg);
        // the twist and the body rock belong to the moment of impact, not to every step of a
        // long nose-to-gearbox push, or the car ahead judders the whole time it is being pushed
        if (fresh) {
          const twist = (Math.random() - 0.5) * Math.min(0.12, 0.02 + hit * 0.02);
          if (front.player) front.psi += twist * 0.5; else front.yawKick += twist;
          front.pitchV -= Math.min(1, 0.2 + hit * 0.1);
          back.pitchV += Math.min(1.2, 0.3 + hit * 0.12);
        }
        hard = 1 + hit * 0.5;
      }
      if (fresh) {
        const q = tr.pos(A.s + tr.rel(B.s - A.s) / 2, (A.d + B.d) / 2, this.tmp);
        this.sparks.emit(q.x, q.y + 0.3, q.z, Math.min(36, Math.round(6 + hard * 10)), -q.hx, -q.hz, 4);
      }
      if (withPlayer && fresh) {
        this.shake = Math.max(this.shake, Math.min(1, 0.3 + hard * 0.25));
        this.haptic = Math.max(this.haptic, Math.min(1, 0.12 + hard * 0.9));
        this.audio?.thud(Math.min(1, 0.3 + hard * 0.2));
        this.say("접촉!");
      }
    }
  }

  // grip lost to bent or missing wings
  private dmgGrip(c: Car) {
    return 1 - 0.22 * Math.min(1, ((c.dmg.fl + c.dmg.fr) / 2) * 1.2) - 0.14 * c.dmg.rw;
  }

  // an impact: while the cars or the wall stay in contact only the hardest moment counts
  private knock(c: Car, part: Part, amount: number) {
    if (amount <= 0.004) return;
    if (this.raceTime - c.knockT[part] < 0.5) {
      const more = amount - c.knockA[part];
      if (more <= 0.004) return;
      c.knockA[part] = amount;
      this.hurt(c, part, more);
      return;
    }
    c.knockT[part] = this.raceTime;
    c.knockA[part] = amount;
    this.hurt(c, part, amount);
  }

  private hurt(c: Car, part: Part, amount: number) {
    if (amount <= 0.004 || c.pit === "box" || c.broken[part] || this.phase !== "racing") return;
    // carbon flexes before it breaks: a single knock tops out at 60% unless it is a real crash.
    // The cars are also tougher than they were: an impact does about 40% less damage.
    const a = amount * this.level.wall * 0.6;
    if (a > 0.09 && this.raceTime - c.knockT[part] < 0.025 && Math.abs(this.track.rel(c.s - this.player.s)) < 150) {
      const side = part === "fl" ? 1 : part === "fr" ? -1 : 0;
      const q = this.track.pos(c.s + (part === "rw" ? -2 : 2), c.d + side);
      this.smoke.emit(q.x, q.y + 0.3, q.z, q.hx * c.v * 0.1, q.hz * c.v * 0.1, 3);
      this.debris.chips(q, Math.min(6, 2 + Math.floor(a * 5)));
    }
    c.dmg[part] = Math.min(1, c.dmg[part] + (a < 0.9 ? Math.min(0.6, a) : a));
    if (c.dmg[part] >= 1) { c.broken[part] = true; this.detach(c, part); }
    if (!c.player) return;
    const d = c.dmg[part];
    if (c.broken[part] && c.dmgSaid[part] < 1) {
      c.dmgSaid[part] = 1;
      this.say(`${PART_NAMES[part]} 파손!`);
      this.radio(`${PART_NAMES[part]}이 떨어졌어요. 피트에서 수리할 수 있어요.`, 0);
    } else if (d > 0.35 && c.dmgSaid[part] < 0.35) {
      c.dmgSaid[part] = 0.35;
      this.say(`${PART_NAMES[part]} 손상 ${Math.round(d * 100)}%`);
    }
  }

  // the part flies off as debris and stays hidden on the car until it is changed
  private detach(c: Car, part: Part) {
    const g = part === "fl" ? c.rig.wingL : part === "fr" ? c.rig.wingR : c.rig.rearWing;
    c.rig.root.updateMatrixWorld(true);
    const piece = g.clone();
    piece.visible = true;
    g.getWorldPosition(piece.position);
    g.getWorldQuaternion(piece.quaternion);
    g.visible = false;
    const yaw = c.rig.root.rotation.y;
    const hx = Math.sin(yaw), hz = Math.cos(yaw);
    const lx = Math.cos(yaw), lz = -Math.sin(yaw);
    const sx = part === "fl" ? 1 : part === "fr" ? -1 : (Math.random() - 0.5) * 2;
    const fv = Math.max(0, c.v) * (part === "rw" ? 0.62 : 0.78), sv = sx * (1.5 + Math.min(5, Math.abs(c.v) * 0.065));
    const v = new THREE.Vector3(hx * fv + lx * sv, 0.8 + Math.min(3.5, Math.abs(c.v) * 0.045), hz * fv + lz * sv);
    this.debris.add(piece, v, c.rig.root.position.y);
    this.sparks.emit(piece.position.x, piece.position.y, piece.position.z, 28, hx, hz, Math.max(4, c.v * 0.5));
  }

  private finish() {
    this.phase = "finished";
    exitRaceAudio();
    this.say("체커기!");
  }

  private standings() {
    return this.cars.slice().sort((a, b) => {
      if (a.finished && b.finished) return a.finished - b.finished;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.s - a.s;
    });
  }

  private say(m: string) { this.message = m; this.messageT = performance.now(); }

  private placeCars(dt: number) {
    const tr = this.track, p = this.tmp;
    const sub = Math.max(1, Math.ceil(dt / 0.008)), h = dt / sub;
    const decay = Math.exp(-dt * 2.5);
    const wet = this.wetness > 0.13;
    const lodPressure = this.opts.perf || this.rivalLodPressure;
    // Lower geometry detail only on small projected rivals when under sustained pressure.
    // Preserve the player, all close rivals and the original high-quality path otherwise.
    const lodScale = lodPressure ? Math.max(0.55, Math.min(0.85, this.canvas.height / 2400)) : 1;
    // Render interpolation: the screen and the fixed physics loop have independent rates.
    // Drawing the latest state directly made the car step by a whole physics slice on some frames
    // and not at all on others. Placing it between the last two states gives every screen one
    // evenly spaced picture, with one physics step (2 ms) of interpolation latency.
    const alpha = Math.min(1, this.acc / this.stepSeconds);
    for (const c of this.cars) {
      let dp = c.psi - c.prevPsi;
      dp = Math.atan2(Math.sin(dp), Math.cos(dp));
      const sR = c.prevS + (c.s - c.prevS) * alpha;
      const dR = c.prevD + (c.d - c.prevD) * alpha;
      const psiR = c.prevPsi + dp * alpha;
      tr.pos(sR, dR, p);
      const r = c.rig.root;
      r.position.set(p.x, p.y, p.z);
      c.yawKick *= decay;
      const yaw = Math.atan2(p.hx, p.hz) + psiR + c.yawKick;
      r.rotation.order = "YXZ";
      r.rotation.y = yaw;
      r.rotation.x = -Math.atan(tr.sample(tr.slope, sR)) * Math.cos(psiR);
      r.rotation.z = 0;
      // Level of detail for the computer cars: the halo, helmet, T-cam, wheel deflectors and
      // the wheel's rim and sidewall band are a few pixels at 55 m, but a dozen draw calls on
      // every rival. The player's car always keeps its detail because the camera sits on it.
      const camDistance2 = c.player ? 0 : r.position.distanceToSquared(this.camera.position);
      if (!c.player) {
        const detailRadius = (c.rig.detail[0].visible ? 62 : 52) * lodScale;
        const near = camDistance2 < detailRadius ** 2;
        if (c.rig.detail[0].visible !== near) for (const o of c.rig.detail) o.visible = near;
        // past ~70 m the shell swaps to its light copy (once it has loaded)
        const lod = c.rig.lod;
        if (lod.far.children.length) {
          const farR = (lod.far.visible ? 64 : 72) * lodScale;
          const far = camDistance2 > farR * farR;
          if (lod.far.visible !== far) { lod.far.visible = far; lod.near.visible = !far; }
        }
      }
      // body on springs: dives under braking, squats on power, leans in corners, rocks after a hit
      const tRoll = c.steer * Math.min(1, c.v / 50) * 0.016;
      const tPitch = Math.max(-0.010, Math.min(0.013, -c.aLong * 0.00040));
      // the body heave follows the kerb rumble on the same substeps as the other springs: an
      // explicit spring integrated with a whole long frame would ring, not settle
      const rumble = c.bump ? Math.min(1, Math.abs(c.v) / 45) : 0;
      let tHeave = rumble ? Math.sin(this.tSec * 21 + c.idx * 1.7) * 0.008 : 0;
      // Grass: uneven ground under the tyres. The jolt rate rises with speed but stays below
      // ~14 Hz so it reads as a ride over lumps at 60 fps, not as a shimmer, and a lump every
      // so often kicks the body spring so it bounces and settles.
      const roughAmp = c.rough * Math.min(1, Math.abs(c.v) / 26);
      let roughY = 0, roughRoll = 0, roughPitch = 0;
      if (roughAmp > 0.01) {
        c.roughPh += dt * (3.5 + 9 * Math.min(1, Math.abs(c.v) / 60));
        const ph = c.roughPh + c.idx * 13.1;
        roughY = groundLump(ph) * 0.016 * roughAmp;
        roughRoll = groundLump(ph * 0.83 + 41.7) * 0.014 * roughAmp;
        roughPitch = groundLump(ph * 0.61 + 7.3) * 0.006 * roughAmp;
        tHeave += roughY * 0.6;
        const lump = groundLump(ph * 0.37 + 91.2);
        if (lump > 0.72) c.heaveV += (lump - 0.72) * 2.4 * roughAmp * dt * 60;
      }
      for (let k = 0; k < sub; k++) {
        c.rollV += (150 * (tRoll - c.roll) - 34 * c.rollV) * h; c.roll += c.rollV * h;
        c.pitchV += (190 * (tPitch - c.pitch) - 26 * c.pitchV) * h; c.pitch += c.pitchV * h;
        c.heaveV += (180 * (tHeave - c.heave) - 24 * c.heaveV) * h; c.heave += c.heaveV * h;
      }
      c.roll = Math.max(-0.08, Math.min(0.08, c.roll));
      c.pitch = Math.max(-0.06, Math.min(0.06, c.pitch));
      const b = c.rig.body;
      // the jacks lift the car off its wheels during a stop, and set it back down as it leaves
      const service = c.pit === "box" ? pitService(c.pitT, c.stopTime, c.pitFault) : null;
      const stopLift = (service?.lift ?? 0) * 0.10;
      // for the middle of the stop the wheels are off the hubs, exactly as the tyre men lift the
      // old set away and bring the new one in; the crew animation uses the same progress window
      const wheelsOff = service?.wheelsOff ?? false;
      b.rotation.x = c.pitch + roughPitch;
      b.rotation.z = c.roll + roughRoll;
      // kerb rumble: only while actually moving, and as a slow soft rock instead of the old
      // 52 rad/s buzz that made every car twitch even when it was standing still
      // Suspension: the sprung body rides on its own spring, so a kerb or a hit makes it heave
      // and settle instead of snapping to a new height.
      c.heave = Math.max(-0.035, Math.min(0.035, c.heave));
      b.position.y = c.heave + roughY + stopLift;
      c.wheelRot += (c.v * dt) / 0.36;
      for (const w of c.rig.wheels) { w.visible = !wheelsOff; w.rotation.x = c.wheelRot; }
      for (const s of c.rig.steer) s.rotation.y = -c.steer * 0.3;
      // bent wings droop toward the road; a broken one is gone
      const R = c.rig;
      R.wingL.visible = !c.broken.fl; R.wingR.visible = !c.broken.fr; R.rearWing.visible = !c.broken.rw;
      // Front wing is serviced as one assembly. The stand-in in the crew's hands is replaced
      // by the mounted mesh at the same instant; damage state commits only on service completion.
      const frontService = service && (c.repair.includes("fl") || c.repair.includes("fr")) ? service : null;
      if (frontService?.wingOff) {
        R.wingL.visible = frontService.wingInstalled && (!c.broken.fl || c.repair.includes("fl"));
        R.wingR.visible = frontService.wingInstalled && (!c.broken.fr || c.repair.includes("fr"));
      }
      const fl = frontService?.wingInstalled && c.repair.includes("fl") ? 0 : c.dmg.fl;
      const fr = frontService?.wingInstalled && c.repair.includes("fr") ? 0 : c.dmg.fr;
      const flutter = Math.sin(this.tSec * 26 + c.idx) * Math.min(1, Math.abs(c.v) / 55) * 0.045;
      const bend = 1 - Math.exp(-dt * 18);
      R.wingL.rotation.x = THREE.MathUtils.lerp(R.wingL.rotation.x, fl * 0.18 + flutter * fl ** 2, bend);
      R.wingL.rotation.z = THREE.MathUtils.lerp(R.wingL.rotation.z, -fl * 0.16, bend);
      R.wingR.rotation.x = THREE.MathUtils.lerp(R.wingR.rotation.x, fr * 0.18 - flutter * fr ** 2, bend);
      R.wingR.rotation.z = THREE.MathUtils.lerp(R.wingR.rotation.z, fr * 0.16, bend);
      R.rearWing.rotation.x = THREE.MathUtils.lerp(R.rearWing.rotation.x, -c.dmg.rw * 0.30 + flutter * c.dmg.rw ** 2, bend);
      R.rearWing.rotation.z = THREE.MathUtils.lerp(R.rearWing.rotation.z, c.dmg.rw * 0.10, bend);
      R.wheel.rotation.z = c.steer * 1.5;
      // The car's floor is low: off the racing line or over a kerb at speed the skid block and
      // the plank throw a short, dense shower of sparks from under the middle of the car.
      if (c.player && c.v > 22 && (this.offTrackNow || c.bump) && Math.random() < dt * 24) {
        const q = tr.pos(c.s - 0.7, c.d);
        this.sparks.emit(q.x, q.y + 0.05, q.z, 2 + (Math.random() < 0.35 ? 2 : 0), q.hx, q.hz, c.v * 0.5);
      }
      if (c.v > 18 && Math.random() < dt * 14) {
        // a drooping wing scrapes the tarmac
        for (const k of ["fl", "fr"] as const) {
          if (c.broken[k] || c.dmg[k] < 0.55) continue;
          const q = tr.pos(c.s + 3, c.d + (k === "fl" ? 0.9 : -0.9));
          this.sparks.emit(q.x, q.y + 0.05, q.z, 3, q.hx, q.hz, c.v * 0.6);
        }
      }
      // wet road: spray off the rear tyres (only near the camera); the rain light stays lit
      if (wet && c.v > 16 && Math.abs(tr.rel(c.s - this.player.s)) < 160) {
        // the player's own spray is lighter, or the chase view would see nothing but its own cloud
        const rate = Math.min(1, c.v / 75) * (c.player ? 9 : 30) * dt * this.wetness;
        for (const side of [0.72, -0.72]) {
          if (Math.random() > rate) continue;
          const q = tr.pos(c.s - 1.9, c.d + side);
          this.spray.emit(q.x, q.y + 0.35, q.z, q.hx * c.v, q.hz * c.v);
        }
      }
      const lm = c.rig.light.material as THREE.MeshStandardMaterial;
      // A steady lamp, not a 2 Hz strobe: the pulse read as the whole screen blinking, and a
      // brake light that never rests is easier to judge behind a car in the rain anyway.
      const warning = this.sky.dark > 0.5 || this.sky.rain > 0.001;
      lm.emissiveIntensity = warning ? 9 + this.sky.dark * 5 : 0;
      const glow = c.rig.lightGlow.material as THREE.MeshBasicMaterial;
      // The red rain light is the only thing that tells you where a car is on a dark, wet straight,
      // so give it a wider halo in the dark and a little more in the rain. The plane is the same
      // draw call as before; only its scale and opacity change.
      c.rig.lightGlow.scale.set(1.18 + this.sky.dark * 0.38, 1.38, 1);
      glow.opacity = warning ? 0.38 + 0.25 * this.sky.dark : 0;
      c.rig.lightGlow.visible = glow.opacity > 0.02;
    }
  }

  // The mirror is not a picture of the car: it is the road behind, drawn through a narrow lens
  // into the top centre of the canvas. Scissoring keeps it to that one rectangle and costs no
  // extra texture or read-back — the scene is simply drawn a second time, clipped.
  // The tail lights that could land in the road under the camera: the player and the three
  // nearest rivals. The wet-road shader mirrors them as red highlights, which is what makes a
  // night race look wet instead of merely dark.
  private updateTailLights() {
    const ref = this.player.rig.root.position;
    for (let i = 0; i < 4; i++) { this.tailDist[i] = Infinity; this.tailCars[i] = null; }
    for (const c of this.cars) {
      const d = c.rig.root.position.distanceToSquared(ref);
      for (let i = 0; i < 4; i++) {
        if (d >= this.tailDist[i]) continue;
        for (let j = 3; j > i; j--) {
          this.tailDist[j] = this.tailDist[j - 1];
          this.tailCars[j] = this.tailCars[j - 1];
        }
        this.tailDist[i] = d;
        this.tailCars[i] = c;
        break;
      }
    }
    for (let i = 0; i < 4; i++) {
      const c = this.tailCars[i];
      if (c) c.rig.lightGlow.getWorldPosition(this.tailPts[i]);
      else this.tailPts[i].set(0, -999, 0);
    }
    // Off on a dry day, full on a wet night; part-lit in the rain during the day.
    const on = Math.max(0, Math.min(1, this.sky.dark * 0.95 + this.wetness * 0.9));
    setTailLights(this.tailPts, on);
    // the same cars as reflected bodies in the water: paint colour dimmed by the light of the sky
    const lit = 0.07 + 0.38 * (1 - this.sky.dark);
    this.carReflN.length = 0;
    for (let i = 0; i < 4; i++) {
      const c = this.tailCars[i];
      if (!c || !c.rig.root.visible) continue;
      const q = this.carRefl[i], rp = c.rig.root.position, yaw = c.rig.root.rotation.y;
      q.fx = Math.sin(yaw); q.fz = Math.cos(yaw);
      q.x = rp.x + q.fx * 0.35; q.y = rp.y + 0.45; q.z = rp.z + q.fz * 0.35;
      const team = TEAMS[c.team];
      q.color.set((c.seat ? team?.accent : team?.primary) ?? "#888").multiplyScalar(lit);
      this.carReflN.push(q);
    }
    setCarReflections(this.carReflN, Math.min(1, this.wetness * 1.6));
  }

  private render(dt: number) {
    const tr = this.track, p = this.player;
    this.placeCars(dt);
    if (this.wetness > 0.001) this.updateTailLights();
    else { setTailLights(this.tailPts, 0); setCarReflections(this.carReflN, 0); }
    this.ghosts.update(dt);
    const trialPlayer = this.player;
    this.trialGhost?.update(this.trialGhostEnabled && this.phase === "racing" && trialPlayer.laps > 0 ? this.trialReference : null,
      this.raceTime - trialPlayer.lapStart, trialPlayer.s - trialPlayer.laps * this.track.length, trialPlayer.d);
    for (let k = 0; k < 5; k++) this.world.startLights[k].emissiveIntensity = this.phase === "lights" && k < this.lightsOn ? 6 : 0;
    const root = p.rig.root;
    // the chase camera follows a smoothed heading so contact twitches do not whip the view
    let dy = root.rotation.y - this.camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.camYaw += dy * (this.camInit ? 1 - Math.exp(-dt * 7) : 1);
    const yaw = this.camYaw;
    const fwd = this.tmpFwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    const cam = this.camera;
    this.shake *= Math.exp(-dt * 4);
    // the old constant speed term kept the whole view buzzing; it is now a fraction of that
    const roughCam = p.rough * Math.min(1, Math.abs(p.v) / 26);
    const sh = this.shake + (p.bump && Math.abs(p.v) > 2 ? 0.008 : 0) + roughCam * 0.05;
    // smooth shake (layered sines) instead of per-frame random jumps
    const t = this.tSec;
    const jitter = this.tmpJitter.set(
      (Math.sin(t * 37) + Math.sin(t * 61 + 1.7) * 0.6) * sh * 0.028,
      (Math.sin(t * 43 + 0.4) + Math.sin(t * 71 + 2.1) * 0.5) * sh * 0.028, 0);
    this.smoke.update(dt);
    this.sparks.update(dt);
    this.debris.update(dt);
    // The service clock is the same one that drives wheel and wing visibility on the car.
    const fix = this.player.repair;
    this.crew.update(
      dt,
      this.player.pit === "box" ? pitService(this.player.pitT, this.player.stopTime, this.player.pitFault) : null,
      fix.some((k) => k !== "rw"),
      this.player.pitFault,
    );
    const mode = this.cameraMode;
    // Small visual look into the steering direction, independent of vehicle physics.
    const activeLook = this.phase === "racing" && !this.orbit;
    const speedLook = Math.min(1, Math.abs(p.v) / 18);
    const lookWant = activeLook ? THREE.MathUtils.clamp(p.steer, -1, 1) * (0.025 + 0.047 * speedLook) : 0;
    this.steerLook += (lookWant - this.steerLook) * (1 - Math.exp(-dt * (activeLook ? 13 : 10)));
    // Visual load transfer only: do not feed camera motion back into steering or physics.
    const brakePitch = THREE.MathUtils.clamp(p.brake, 0, 1) * 0.017;
    const drivePitch = THREE.MathUtils.clamp(p.throttle, 0, 1) * 0.005;
    const pitchWant = activeLook ? (drivePitch - brakePitch) * speedLook : 0;
    const rollWant = activeLook ? THREE.MathUtils.clamp(p.steer, -1, 1) * speedLook * 0.007 : 0;
    const loadBlend = 1 - Math.exp(-dt * 10);
    this.onboardLoadPitch += (pitchWant - this.onboardLoadPitch) * loadBlend;
    this.onboardLoadRoll += (rollWant - this.onboardLoadRoll) * loadBlend;
    // The look follows a head turn within a couple of frames, at a fixed time constant that reads the
    // same at 30 fps and at 144 fps, and it eases back to the middle when the head is lost instead
    // of snapping there. The pitch is a little calmer than the yaw.
    const speedRatio = Math.min(1, Math.abs(p.v) / 90);
    // brake discs glow: they heat under a stop and fade over the next few seconds. Only the
    // player's car carries the four discs, so this is one material write for the whole field.
    if (p.rig.brakeMat) {
      const want = Math.min(1, p.brake) * Math.min(1, Math.abs(p.v) / 40);
      this.brakeHeat += (want - this.brakeHeat) * (1 - Math.exp(-dt * (want > this.brakeHeat ? 2.4 : 0.9)));
      p.rig.brakeMat.emissiveIntensity = this.brakeHeat * (0.25 + 3.2 * this.sky.dark);
    }
    const insideHead = mode === "dash";
    for (const part of p.rig.driver) part.visible = !insideHead || this.orbit;
    p.rig.halo.visible = !insideHead || this.orbit;
    p.rig.cockpitHalo.visible = insideHead && !this.orbit;
    p.rig.cockpitInterior.visible = insideHead && !this.orbit;
    for (const part of p.rig.shellInner) part.visible = !insideHead || this.orbit;
    p.rig.cockpitHands.visible = insideHead && !this.orbit;
    p.rig.updateHands(p.rig.wheel.rotation.z);
    p.rig.wheel.visible = true;
    if (this.orbit) {
      const qa = this.orbitAng;
      this.orbitA = qa !== null && Number.isFinite(Number(qa)) ? Number(qa) : this.orbitA + dt * 0.25;
      const r0 = this.orbitNear ? 5.5 : 8;
      cam.position.set(root.position.x + Math.cos(this.orbitA) * r0, root.position.y + 1.6, root.position.z + Math.sin(this.orbitA) * r0);
      cam.lookAt(root.position.x, root.position.y + 0.4, root.position.z);
      cam.fov = 40;
    } else if (mode in chaseMounts) {
      const [base, height, pitch, fov, speedFov] = chaseMounts[mode as keyof typeof chaseMounts];
      const distance = base + 1.8 + speedRatio * 0.4;
      cam.position.copy(root.position).addScaledVector(fwd, -distance);
      cam.position.y = Math.max(cam.position.y, tr.sample(tr.py, p.s - distance)) + height + 0.45;
      cam.position.add(jitter);
      const target = this.tmpLook.copy(cam.position).addScaledVector(fwd, 12);
      target.y += Math.tan(THREE.MathUtils.degToRad(pitch)) * 12;
      cam.lookAt(target);
      cam.near = 0.14;
      cam.fov = fov + speedRatio * speedFov;
      this.camInit = true;
    } else {
      const [x, y, z, aimHeight, ahead, fov] = onboardMounts[mode as keyof typeof onboardMounts];
      cam.position.copy(root.localToWorld(this.tmpEye.set(x, y, z)));
      cam.lookAt(root.localToWorld(this.tmpLook.set(x, aimHeight, ahead)));
      // onboard cameras ride on the chassis, not the sprung body, so the grass lumps are
      // passed to them directly: a small vertical jolt and a nod, never a sideways whip
      if (roughCam > 0.01) {
        const ph = p.roughPh + p.idx * 13.1;
        cam.position.y += groundLump(ph) * 0.022 * roughCam;
        cam.rotateX(groundLump(ph * 0.61 + 7.3) * 0.006 * roughCam);
        cam.rotateZ(groundLump(ph * 0.83 + 41.7) * 0.005 * roughCam);
      }
      // Low-amplitude continuous cockpit vibration: visual approximation, not measured F1 telemetry.
      // Smooth road texture and engine/load cues are deliberately subtle; kerbs add a brief nod.
      // Continuous distance/time phases avoid random frame-to-frame shake or steering changes.
      if (this.phase === "racing") {
        const v=Math.abs(p.v), smooth=(x:number)=>{const u=Math.max(0,Math.min(1,x));return u*u*(3-2*u);};
        const moving=smooth(v/12), aero=smooth((v-30)/65), rev=smooth((this.rpm-4000)/8000);
        const road=0.00035+0.0009*aero, engine=0.00025+0.0003*rev;
        const phase=p.s*0.82, kerb=p.bump*smooth(v/35), factor=insideHead?1:0.65;
        const heave=moving*(Math.sin(phase)*road+Math.sin(t*31)*engine+Math.sin(p.s*1.7)*0.0015*kerb);
        cam.position.y += factor*heave + jitter.y*Math.min(1,this.shake)*0.24;
        cam.rotateX(factor*moving*(Math.sin(phase*0.71)*0.00065+Math.sin(t*27)*0.00035*rev+Math.sin(p.s*1.1)*0.0009*kerb));
        cam.rotateZ(factor*moving*Math.sin(t*19+0.8)*0.00045*aero);
      }
      // Small, bounded camera nod and lean on top of existing road vibration.
      const loadFactor = insideHead ? 1 : 0.55;
      cam.rotateX(this.onboardLoadPitch * loadFactor);
      cam.rotateZ(this.onboardLoadRoll * loadFactor);
      cam.near = 0.025;
      // Preserve horizontal cockpit framing on narrow screens without affecting T-cam.
      const dashFov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * Math.max(1, 1.35 / Math.max(0.1, cam.aspect))));
      cam.fov = insideHead ? Math.min(85, dashFov) : fov + speedRatio * 4;
      this.camInit = false;
      if (p.rig.display && performance.now() - this.displayT > 66) {
        this.displayT = performance.now();
        const gear = this.reversing ? "R" : this.phase === "racing" || this.phase === "finished" ? String(this.gear) : "N";
        drawDisplay(p.rig.display, gear, Math.round(Math.abs(p.v) * 3.6), Math.max(0, Math.min(1, (this.rpm - 6000) / 6000)), p.dmg.fl + p.dmg.fr + p.dmg.rw > 0.3, p.laps + 1, p.lastLap, p.bestLap, p.wear);
      }
    }
    if (!this.orbit) cam.rotateY(-this.steerLook * (insideHead ? 1 : 0.65));
    if (Math.abs(cam.fov - this.projectedFov) >= 0.03 || cam.near !== this.projectedNear || !Number.isFinite(this.projectedFov)) {
      cam.updateProjectionMatrix(); this.projectedFov = cam.fov; this.projectedNear = cam.near;
    }
    this.rain.update(dt, root.position, cam, fwd.x * p.v, fwd.z * p.v);
    this.spray.update(dt, this.canvas.height / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)));
    // rain landing on the tarmac around the car
    this.splash.update(dt, root.position.x, root.position.y, root.position.z, this.sky.rain);
    this.world.update(root.position, dt, p.rig.root.position);
    // 피트 박스 셔터: 내 박스에 서 있는 동안 차고 문이 열린다
    if (this.pitBay < 0) {
      const boxes = this.track.pit.boxes;
      let best = 0, bestD = Infinity;
      for (let i = 0; i < boxes.length; i++) {
        const d = Math.abs(boxes[i] - p.pitBox);
        if (d < bestD) { bestD = d; best = i; }
      }
      this.pitBay = best;
    }
    // 모든 차고 문은 열린 채로 두고, 각 팀 정비사가 문 앞에 서 있다.
    this.world.setPitDoor(this.pitBay, 1);
    // the yellow racing line on the tarmac belongs to the time trial: one visibility flag, no cost
    this.world.guide.visible = this.tt && this.trialGuideEnabled;
    this.renderer.toneMappingExposure = this.sky.exposure;
    // Count scheduled renders rather than raw RAF callbacks (which may be skipped at 144 Hz).
    // Spend the frame budget on the primary view first; cached auxiliary passes do not lower
    // main-view resolution, remove lighting, or change simulation/input timing.
    const shadowNow = performance.now();
    // Start every frame from a known, primary-render-ready canvas state. Post passes
    // borrow the viewport/scissor/render-target during the frame; if the previous frame ended with
    // a borrowed state still in place the next primary draw can paint only a small rectangle or a
    // blank field, which is what makes the picture go black and flicker once the car is moving.
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    // Surface work: make sure every frame begins from the same canvas state the primary draw
    // expects. The flicker/black field reported on the road is addressed by resetting the
    // render-target, scissor test and viewport here before the post or scene pass.
    this.renderer.setRenderTarget(null);
    this.renderer.setScissorTest(false);
    this.renderer.setScissor(0, 0, W, H);
    this.renderer.setViewport(0, 0, W, H);
    this.renderer.autoClear = true;
    setWetReflectionBudget(this.reflectionBudget);
    // Bloom + grade. The night gain follows the sky's darkness, so the floodlights and the wet
    // road bleed a little after dark and white paint stays crisp in daylight instead of haloed.
    if (this.post && this.postOn) {
      try {
        this.post.setNight(this.sky.dark);
        // lens layer: speed trail, sun flare and a hint of edge split, measured from the camera
        this.post.setCinematic(cam, speedRatio, this.sky.sunDir, this.sky.dark, this.sky.rain, this.postDrops === 0 && !this.opts.perf);
        this.post.render(this.scene, cam, this.metrics);
      } catch (error) {
        this.postOn = false;
        console.warn("PostFX failed; using direct rendering", error);
      } finally {
        this.renderer.setRenderTarget(null);
        this.renderer.setScissorTest(false);
        this.renderer.setScissor(0, 0, W, H);
        this.renderer.setViewport(0, 0, W, H);
        this.renderer.autoClear = true;
      }
    }
    if (!this.post || !this.postOn) {
      const pass = "scene";
      const start = this.metrics?.begin(pass);
      try { this.renderer.render(this.scene, cam); }
      finally { this.metrics?.end(pass, start); }
    }
    // The visor is ahead of the lens: it is drawn over the finished frame, never into the scene.
    const visorStart = this.metrics?.begin("visorSubmit");
    this.visor.draw(mode === "dash", dt, this.rainRate, Math.abs(this.player.v));
    this.metrics?.end("visorSubmit", visorStart);
    if (this.audio && shadowNow - this.lastAudioSpatial >= 1000 / 60 - 0.5) {
      this.lastAudioSpatial = shadowNow;
      cam.getWorldDirection(this.tmpLook);
      const up = this.tmpListenerUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
      // The three nearest rivals, selected in place: no filter/map/sort allocation per frame.
      const buf = this.nearBuf;
      let n = 0;
      for (const c of this.cars) {
        if (c === this.player || c.pit !== "none") continue;
        const o = c.rig.root.position;
        const dx = o.x - cam.position.x, dy = o.y - cam.position.y, dz = o.z - cam.position.z;
        const d = dx * dx + dy * dy + dz * dz;
        let slot: (typeof buf)[number];
        if (n < 3) slot = buf[n++];
        else {
          let worst = 0;
          if (buf[1].d > buf[worst].d) worst = 1;
          if (buf[2].d > buf[worst].d) worst = 2;
          if (d >= buf[worst].d) continue;
          slot = buf[worst];
        }
        slot.id = c.idx; slot.x = o.x; slot.y = o.y; slot.z = o.z;
        slot.speed = Math.abs(c.v); slot.throttle = c.throttle; slot.d = d;
      }
      this.nearOut.length = n;
      for (let k = 0; k < n; k++) this.nearOut[k] = buf[k];
      this.audio.placeRivals(this.nearOut, cam.position.x, cam.position.y, cam.position.z,
        this.tmpLook.x, this.tmpLook.y, this.tmpLook.z, up.x, up.y, up.z);
    }
    // night: the floodlights, the boards and the wet road bloom harder, which is what makes a
    // dark race read as floodlit instead of flat grey
    // the mini map does not change fast enough to need every frame
    if (shadowNow - this.miniT >= 50) { this.miniT = shadowNow; this.drawMini(); }
    // engine
    const v = Math.abs(p.v);
    let g = 1;
    while (g < 8 && v > GEAR_TOP[g] * 0.97) g++;
    if (g !== this.gear) { if (g > this.gear) this.audio?.shift(); this.gear = g; }
    const lo = GEAR_TOP[g - 1] * 0.72, hi = GEAR_TOP[g];
    const target = 4200 + Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * 7800;
    this.rpm += (target - this.rpm) * Math.min(1, dt * 12);
    if (this.phase !== "racing" && this.phase !== "finished") this.rpm = 4200 + this.input.throttle * 6000;
    if (this.reversing) this.rpm = 4200 + (v / 5.5) * 4000;
    const crowd = Math.max(0, 1 - Math.abs(((p.s % tr.length) + tr.length) % tr.length - tr.length) / 400);
    this.audio?.update(this.rpm, this.phase === "racing" ? p.throttle : this.input.throttle * 0.6, v, this.slip + (p.bump ? 0.15 : 0) + p.rough * Math.min(1, Math.abs(p.v) / 30) * 0.22, crowd, p.brake, this.wetness);
  }

  private drawMini() {
    const m = this.mini;
    if (!m) return;
    const { ctx, w, h } = m;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(m.backdrop,0,0);
    const tr=this.track,p=this.tmp;
    for(const c of this.cars){
      if(c.player) continue;
      tr.pos(c.s,c.d,p);
      ctx.beginPath();
      ctx.arc(m.ox+(p.x-tr.minX)*m.scale,m.oz+(p.z-tr.minZ)*m.scale,3.6,0,Math.PI*2);
      ctx.fillStyle="#dce3e9";
      ctx.strokeStyle="#14191d";ctx.lineWidth=1.7;ctx.stroke();ctx.fill();
    }
    tr.pos(this.player.s,this.player.d,p);
    const x=m.ox+(p.x-tr.minX)*m.scale,y=m.oz+(p.z-tr.minZ)*m.scale;
    // Compact directional player marker, using the track's current tangent.
    ctx.save();ctx.translate(x,y);ctx.rotate(Math.atan2(p.hz,p.hx));
    ctx.beginPath();ctx.moveTo(9,0);ctx.lineTo(-5,5);ctx.lineTo(-3,0);ctx.lineTo(-5,-5);ctx.closePath();
    ctx.lineJoin="round";ctx.lineWidth=2.4;ctx.strokeStyle="#10191b";ctx.stroke();
    ctx.fillStyle="#d9ff25";ctx.fill();ctx.restore();
  }

  private emitHud() {
    if (!this.onHud) return;
    const p = this.player, L = this.track.length;
    const st = this.standings();
    const leader = st[0];
    const tower: TowerRow[] = st.map((c, k) => {
      let gap = "";
      if (k === 0) gap = this.phase === "racing" || this.phase === "finished" ? "선두" : "";
      else if (c.finished && leader.finished) gap = `+${(c.finished - leader.finished).toFixed(3)}`;
      else {
        const ds = leader.s - c.s;
        if (ds > L) gap = `+${Math.floor(ds / L)}랩`;
        else gap = this.phase === "racing" || this.phase === "finished" ? `+${(ds / Math.max(25, (c.v + leader.v) / 2)).toFixed(1)}` : "";
      }
      return { code: c.code, color: TEAMS[c.team].primary, color2: c.seat ? TEAMS[c.team].accent : TEAMS[c.team].primary, gap, player: c.player, finished: !!c.finished };
    });
    if (this.phase === "finished" && !this.results) {
      this.results = [];
    }
    if (this.results) {
      this.results = st.map((c, k) => {
        let time = "";
        if (c.finished) time = k === 0 ? fmtTime(c.finished) : `+${(c.finished - leader.finished).toFixed(3)}초`;
        else {
          const remain = this.opts.laps * L - c.s;
          time = remain > L ? `+${Math.ceil(remain / L - 0.001)}랩` : "주행 중";
        }
        return { pos: k + 1, code: c.code, name: c.name, team: TEAMS[c.team].name, color: TEAMS[c.team].primary, color2: c.seat ? TEAMS[c.team].accent : TEAMS[c.team].primary, time, best: fmtTime(c.bestLap), player: c.player };
      });
    }
    const lapTime = this.phase === "racing" && p.s >= 0 ? this.raceTime - p.lapStart : 0;
    // Compare the time at the same point on the previous clean lap, not a uniform-speed estimate.
    let delta: number | null = null;
    const trialSectorDelta: (number | null)[] = [];
    if (this.trialReference && this.phase === "racing" && p.laps > 0 && this.lapNote === "") {
      delta = this.raceTime - p.lapStart - traceTimeAt(this.trialReference, p.s - p.laps * this.track.length);
      for (let sector = 0; sector < p.sector && sector < 2; sector++) {
        if (!this.lapSectors[sector]) break;
        const start = traceTimeAt(this.trialReference, this.track.length * sector / 3);
        const end = traceTimeAt(this.trialReference, this.track.length * (sector + 1) / 3);
        trialSectorDelta.push(this.lapSectors[sector] - (end - start));
      }
    }
    this.onHud({
      phase: this.phase,
      practice: this.practice,
      tt: this.tt,
      delta,
      trialSectorDelta,
      lapLog: this.lapLog,
      lapClean: this.lapNote !== "off",
      lights: this.lightsOn,
      position: st.indexOf(p) + 1,
      lap: Math.min(this.opts.laps, Math.max(1, p.laps + 1)),
      laps: this.opts.laps,
      lapTime,
      lastLap: p.lastLap,
      bestLap: p.bestLap,
      speed: Math.round(Math.abs(p.v) * 3.6),
      gear: this.reversing ? -1 : this.phase === "racing" || this.phase === "finished" ? this.gear : 0,
      rpm: this.rpm,
      throttle: p.throttle,
      brake: p.brake,
      steer: p.steer,
      hands: this.input.steer,
      offTrack: Math.abs(p.d) > this.track.roadWidth(p.s, p.d) + 1.4,
      sectors: p.sectors.slice(),
      sectorTimes: p.sectorTimes.slice(),
      tower,
      results: this.results,
      camera: this.cameraMode,
      fps: this.fps,
      res: this.lines,
      damage: { ...p.dmg },
      drs: { on: this.drsOn, available: this.drsOk, inZone: this.drsInZone, gap: this.drsGap, reason: this.drsReason },
      message: performance.now() - this.messageT < 2200 ? this.message : "",
      tire: p.compound,
      wear: p.wear,
      pit: { state: p.pit, requested: this.pitRequest, next: this.pitNext, timer: p.pit === "box" ? p.pitT : 0, stop: p.stopTime, repair: p.pit !== "none" ? p.repair.slice() : this.needsRepair(p), limiter: p.pit === "in" || p.pit === "box" },
      quality: this.qLevel,
      clock: fmtClock(this.hour),
      weather: this.weather,
      damp: this.wetness > 0.22,
      recommendation: this.tireFor(this.opts.laps * this.track.length - p.s),
      radio: performance.now() < this.radioUntil ? this.radioMessage : "",
      dark: this.sky.dark,
      tireTemp: Math.round(p.temp),
      surfaceTemp: Math.round(this.surfaceTemp * 10) / 10,
      airTemp: Math.round(this.airTemp * 10) / 10,
      gpu: this.visor.mode,
    });
  }

  dispose() {
    this.disposed = true;
    const debug = window as unknown as { __race?: Race };
    if (debug.__race === this) delete debug.__race;
    this.metrics?.dispose();
    this.metrics = null;
    cancelAnimationFrame(this.raf);
    document.removeEventListener("visibilitychange", this.resetFrameClock);
    this.resizeObs.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.visor.dispose();
    this.post?.dispose();
    this.post = null;
    this.world.dispose();
    this.smoke.dispose();
    this.sparks.dispose();
    this.crew.dispose();
    this.ghosts.dispose();
    this.trialGhost?.dispose();
    this.debris.dispose();
    this.rain.dispose();
    this.spray.dispose();
    this.splash.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        mats.forEach((x) => x.dispose());
      }
    });
    this.env?.dispose();
    this.renderer.dispose();
    exitRaceAudio();
  }
}
