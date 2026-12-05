import type { HandLandmarker, PoseLandmarker } from "@mediapipe/tasks-vision";

export type Quality = {
  light: "ok" | "dark" | "backlit";
  distance: "ok" | "far" | "near" | null;
  twoHands: number; // share of the last ~2 s with both hands found, 0..1
};

// fists = drive, an open hand with the fingers up = DRS, an open hand with the fingers pointing
// down and the back of the hand toward the camera = brake. The brake is held, not tapped: the car
// keeps braking while the hand stays like that.
export type Gesture = "drive" | "drs" | "brake" | "none";

type Pt = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };

export type VisionState = {
  ready: boolean;
  hands: number; // 0..2 hands found
  source: "hands" | "one-hand" | "body" | "none";
  steer: number; // -1 (left) .. 1 (right), filtered
  jitter?: number; // frame-to-frame shake of the reading, degrees (camdebug)
  rawAngle: number; // degrees, wheel rotation as seen by the camera
  angle: number; // degrees after centring and filtering
  center: number; // degrees the tracker treats as straight ahead
  lean: number; // body lean, degrees (+ = right)
  grip: number; // 0 open palms .. 1 fists
  gesture: Gesture;
  drs: boolean; // an open hand with the fingers up is asking for DRS
  brake: boolean; // an open hand with the fingers down (back of the hand showing) is braking
  fps: number;
  latency: number; // ms the tracker needs per frame
  lostFor: number; // ms since hands were last seen
  points: Pt[][]; // mirrored 0..1, for the overlay
  shoulders: Pt[] | null;
  wheel: { x: number; y: number; r: number } | null; // mirrored 0..1 (r in height units)
  zoom: Rect | null; // mirrored 0..1: the part of the picture searched for hands when the player sits far away
  quality: Quality;
  // degrees the hands turn in a corner, learned while driving: what the driver really uses
  turn: number;
  mode: "worker" | "main";
};

type Frame = { hands: number[][][]; pose: number[][] | null; head?: number[][] | null; t: number; ms: number };

// One-euro filter: low lag on fast turns, low jitter when held still.
class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private t = 0;
  constructor(public minCut = 1.4, public beta = 0.7, private dCut = 1.2) {}
  private alpha(cut: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cut);
    return 1 / (1 + tau / dt);
  }
  filter(v: number, tMs: number) {
    if (this.x === null) { this.x = v; this.t = tMs; return v; }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000);
    this.t = tMs;
    const d = (v - this.x) / dt;
    this.dx += this.alpha(this.dCut, dt) * (d - this.dx);
    const cut = this.minCut + this.beta * Math.abs(this.dx);
    this.x += this.alpha(cut, dt) * (v - this.x);
    return this.x;
  }
  get speed() { return Math.abs(this.dx); }
  reset() { this.x = null; this.dx = 0; }
}

const BASE = `${import.meta.env.BASE_URL}mediapipe`;
// The tracker's model files are large (about 28 MB). When they are not served next to the game
// (a static host that will not take files that big), the same official MediaPipe copies are used
// from a CDN instead, so the camera works on either deploy.
export const MODEL_CDN = {
  wasm: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm",
  hand: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  pose: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
};
const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };
const wrapDeg = (a: number) => { while (a > 180) a -= 360; while (a < -180) a += 360; return a; };
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const deg = (dy: number, dx: number) => (Math.atan2(dy, dx) * 180) / Math.PI;
// A head angle turned into a look: a dead zone, then a smooth ramp out of it (no jump at its
// edge), then a camber that saturates softly instead of hitting a wall at the end.
const squash = (v: number, d: number) => {
  const a = Math.abs(v) - d;
  if (a <= 0) return 0;
  const t = Math.min(1, a / 0.04);
  return (Math.sign(v) * a * t * t * (3 - 2 * t)) / (0.19 + a * 0.55);
};

// degrees of hand turn for full lock: a racing wheel does not need a quarter turn
// (the camera reads a smaller twist more reliably than a big one)
export const SENSITIVITY = { low: 67, normal: 52, high: 38 } as const;
export type Sensitivity = keyof typeof SENSITIVITY;

export class Vision {
  state: VisionState = {
    ready: false, hands: 0, source: "none", steer: 0, rawAngle: 0, angle: 0, center: 0, lean: 0, grip: 1, gesture: "none", drs: false, brake: false,
    fps: 0, latency: 0, lostFor: 0, points: [], shoulders: null, wheel: null, zoom: null, mode: "worker", turn: 0,
    quality: { light: "ok", distance: null, twoHands: 0 },
  };
  video: HTMLVideoElement;
  maxAngle: number = SENSITIVITY.normal; // degrees of wheel rotation for full lock
  center = 0;
  // shoulder tilt when the wheel was calibrated, so posture alone never steers the car
  private leanBase = 0;
  // "fast" while the start lights count down: whatever the hands hold then is straight ahead
  centering: "slow" | "fast" = "slow";
  private worker?: Worker;
  private hand?: HandLandmarker;
  private pose?: PoseLandmarker;
  private stream?: MediaStream;
  private running = false;
  private busy = false;
  // GPU is the default; ?cpuvision forces the CPU path (slow or missing graphics drivers)
  prefer: "GPU" | "CPU" = /cpuvision/.test(location.search) ? "CPU" : "GPU";
  delegate = "";
  sent = 0;
  got = 0;
  private sentAt = 0;
  pumps = 0;
  private frame = 0;
  private lastPoseRequest = -Infinity;
  private headActive = false;
  private headEnabledAt = Infinity;
  get headEnabled() { return this.headActive; }
  set headEnabled(enabled: boolean) {
    if (enabled === this.headActive) return;
    this.headActive = enabled;
    this.headEnabledAt = enabled ? performance.now() : Infinity;
    this.headAt = -Infinity;
    this.headBase = this.headRaw = null;
    this.headYawF.reset();
    this.headPitchF.reset();
    this.headLook.yaw = this.headLook.pitch = 0;
  }
  private headRaw: { yaw: number; pitch: number } | null = null;
  private headBase: { yaw: number; pitch: number } | null = null;
  private headAt = -Infinity;
  private readonly neutralHead = { yaw: 0, pitch: 0 };
  private readonly headLook = { yaw: 0, pitch: 0 };
  // One fast one-euro filter per axis: a real head turn reaches the view within a frame or two
  // while the tremble of a head held still is taken out, and the same curve is followed at 30 fps
  // and at 144 fps. The pitch is a touch calmer than the yaw.
  private headYawF = new OneEuro(5.5, 1.7, 1.2);
  private headPitchF = new OneEuro(4.5, 1.3, 1.1);

  recenterHead() {
    if (!this.headEnabled) return;
    this.headBase = this.headRaw && performance.now() - this.headAt < 450 ? { ...this.headRaw } : null;
    this.headYawF.reset();
    this.headPitchF.reset();
    this.headLook.yaw = this.headLook.pitch = 0;
  }

  getHeadLook(now: number) {
    return this.running && this.headEnabled && now - this.headAt < 450 ? this.headLook : this.neutralHead;
  }

  private updateHead(points: number[][] | null, now: number, dt: number) {
    if (!points || points.length !== 5 || points.some(p => p[2] < 0.45 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) { this.headAt = -Infinity; return; }
    const [nose, eyeA, eyeB, earA, earB] = points;
    const ar = (this.video.videoWidth || 1280) / (this.video.videoHeight || 720);
    const width = Math.hypot((earA[0] - earB[0]) * ar, earA[1] - earB[1]);
    if (width < 0.025) { this.headAt = -Infinity; return; }
    // Relative facial geometry is insensitive to moving sideways or changing camera distance.
    const raw = { yaw: (nose[0] - (earA[0] + earB[0]) * 0.5) * ar / width, pitch: (nose[1] - (eyeA[1] + eyeB[1]) * 0.5) / width };
    this.headRaw = raw;
    this.headBase ??= { ...raw };
    this.headAt = now;
    const yaw = this.headYawF.filter(raw.yaw, now) - this.headBase.yaw;
    const pitch = this.headPitchF.filter(raw.pitch, now) - this.headBase.pitch;
    // The driver's own resting posture becomes straight ahead, slowly and only while the head is
    // nearly still, so a crooked seat or a camera beside the screen never looks like a turn, and the
    // view drifts back to the middle when the driver faces forward again.
    if (Math.abs(yaw) < 0.05 && Math.abs(pitch) < 0.05 && this.headYawF.speed < 60) {
      const k = 1 - Math.exp(-dt * 0.6);
      this.headBase.yaw = clamp(this.headBase.yaw + yaw * k, raw.yaw - 0.12, raw.yaw + 0.12);
      this.headBase.pitch = clamp(this.headBase.pitch + pitch * k, raw.pitch - 0.08, raw.pitch + 0.08);
    }
    // About one degree of dead zone: a head held still leaves the view exactly still. Past it the
    // view eases away at close to the head's own angle and saturates at about 35 degrees, like a
    // steering wheel that needs a small turn near the middle and more of one at full lock.
    this.headLook.yaw = 0.62 * squash(yaw, 0.012);
    this.headLook.pitch = -0.22 * squash(pitch, 0.008);
  }
  private lastVideoTime = -1;
  // a fast filter: a real turn reaches the car within a frame or two, while the
  // frame-to-frame tremble of a still hand is still taken out
      private angleF = new OneEuro(6.5, 0.55, 1.9);
  // last raw angles: a median of three drops single-frame tracking spikes
  private rawHist: number[] = [];
  // when the angle source changes (two hands <-> one hand) the new estimate is blended in, not jumped to
  private srcPrev: VisionState["source"] = "none";
  private srcOff = 0;
  // steering held until the hand has really moved: hides the tracker's tremble when held still
  private held = 0;
  private wheelCentered = true;
  // how much the reading shakes frame to frame with the hands still (degrees); a shaky tracker
  // (dim room, low frame rate) gets a wider backlash so a still wheel reads still
  private jit = 0;
  private af1: number | null = null;
  private af2: number | null = null;
  private boostCv?: HTMLCanvasElement;
  private gripF = [new OneEuro(3, 0, 1), new OneEuro(3, 0, 1)];
  private open = [false, false];
  private lastSeen = 0;
  private lastT = 0;
  private fpsT = 0;
  private fpsN = 0;
  private body: { l: Pt; r: Pt } | null = null;
  private poseT = 0;
  // where the wheel sits relative to the shoulders, learned while both hands are seen
  private wheelRel: { x: number; y: number; r: number; n: number } = { x: 0, y: 0.9, r: 0.55, n: 0 };
  private lastTwo: { c: Pt; r: number; t: number } | null = null;
  // when the last frame with both hands was seen, so a single dropped hand does not move the wheel
  private lastBothT = 0;
  private lastPalm: (Pt | null)[] = [null, null];
  // each fist's own tilt minus the wheel angle, so one hand alone still gives the angle
  private rollOff = [{ v: 0, n: 0 }, { v: 0, n: 0 }];
  private prevRaw: number | null = null;
  private prevRawT = 0;
  private gesture: Gesture = "none";
  private candidate: Gesture = "none";
  private candSince = 0;
  private history: number[] = [];
  private lumCanvas = document.createElement("canvas");
  private lumT = 0;
  private lum = 128;
  private roi: Rect = { ...FULL };
  private roiGoal: Rect = { ...FULL };
  private zoomed = false;
  private cropCv?: HTMLCanvasElement;

  constructor() {
    this.video = document.createElement("video");
    this.video.playsInline = true;
    this.video.muted = true;
    this.lumCanvas.width = 32;
    this.lumCanvas.height = 24;
    if (new URLSearchParams(location.search).has("camdebug")) (window as unknown as { __vision?: Vision }).__vision = this; // scripted checks read the tracker
  }

  setSensitivity(s: Sensitivity) { this.maxAngle = SENSITIVITY[s]; }

  async start(onStatus: (msg: string) => void) {
    onStatus("카메라 권한을 요청하고 있어요");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        // more pixels let the zoomed search find hands from further away, and a wide aspect keeps
        // the whole reach of the arms in frame when the camera sits on the edge of a desk
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, aspectRatio: { ideal: 16 / 9 }, frameRate: { ideal: 60 }, facingMode: "user" },
        audio: false,
      });
    } catch (e) {
      // a camera that cannot meet the wishes above still works with its own defaults
      if ((e as DOMException)?.name !== "OverconstrainedError") throw e;
      this.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    this.video.srcObject = this.stream;
    await this.video.play();
    onStatus("손 인식 모델을 불러오고 있어요");
    const ok = await this.startWorker().catch(() => false);
    if (!ok) {
      onStatus("손 인식 모델을 불러오고 있어요 (호환 모드)");
      await this.startMain();
    }
    this.state.ready = true;
    this.running = true;
    this.pump();
  }

  private startWorker() {
    if (typeof Worker === "undefined" || typeof createImageBitmap === "undefined") return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const w = new Worker(`${BASE}/vision-worker.js`);
      // the first load may have to pull the models from the CDN
      const timer = setTimeout(() => { w.terminate(); resolve(false); }, 90000);
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === "ready") { clearTimeout(timer); if (this.worker && this.worker !== w) this.busy = false; this.worker = w; this.delegate = m.delegate; this.state.mode = "worker"; resolve(true); }
        else if (m.type === "error") { clearTimeout(timer); w.terminate(); resolve(false); }
        else if (m.type === "result") {
          // Ignore late results after a timeout, delegate switch or stopped camera. Never let an
          // old inference clear the busy flag of the newer frame or steer the car backwards in time.
          if (!this.running || w !== this.worker || m.t !== this.sentAt) return;
          this.busy = false;
          this.got++;
          if (m.error) console.warn("vision:", m.error); else this.process(m as Frame);
          this.checkSpeed();
        }
      };
      w.onerror = () => { clearTimeout(timer); w.terminate(); resolve(false); };
      w.postMessage({ type: "init", base: new URL(BASE, location.href).href, cdn: MODEL_CDN, prefer: this.prefer });
    });
  }

  private async startMain() {
    const { FilesetResolver, HandLandmarker, PoseLandmarker } = await import("@mediapipe/tasks-vision");
    const load = async (src: { wasm: string; hand: string; pose: string }) => {
      const files = await FilesetResolver.forVisionTasks(src.wasm);
      const make = async (delegate: "GPU" | "CPU") => {
        this.hand = await HandLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: src.hand, delegate },
          // a little looser than the defaults: the wheel is read from two small hands at arm's
          // length, and a missed hand costs far more than an occasional loose landmark
          runningMode: "VIDEO", numHands: 2, minHandDetectionConfidence: 0.12, minHandPresenceConfidence: 0.12, minTrackingConfidence: 0.12,
        });
        this.pose = await PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: src.pose, delegate },
          runningMode: "VIDEO", numPoses: 1, minPoseDetectionConfidence: 0.4, minTrackingConfidence: 0.4,
        });
      };
      try { await make("GPU"); } catch { await make("CPU"); }
    };
    try {
      await load({ wasm: `${BASE}/wasm`, hand: `${BASE}/hand_landmarker.task`, pose: `${BASE}/pose_landmarker_lite.task` });
    } catch {
      // no local model files on this host: use the official CDN copies
      await load(MODEL_CDN);
    }
    this.state.mode = "main";
  }

  // one frame in flight at a time: the tracker always sees the newest picture
  private pump = () => {
    if (!this.running) return;
    this.pumps++;
    const v = this.video;
    const now = performance.now();
    if (this.busy && now - this.sentAt > 1500) this.busy = false; // a lost frame must not stall tracking
    if (v.readyState >= 2 && v.currentTime !== this.lastVideoTime && !this.busy) {
      this.lastVideoTime = v.currentTime;
      this.frame++;
      // Hands drive steering; body pose only needs to keep the shoulder reference current.
      // Keep the faster recovery cadence when tracking is lost or only one hand is visible.
      const poseInterval = this.state.hands < 2 ? 60 : this.headEnabled && this.state.latency < 25 ? 100 : this.zoomed ? 120 : 180;
      const wantPose = now - this.lastPoseRequest >= poseInterval;
      const wantHead = wantPose && this.headEnabled;
      if (wantPose) this.lastPoseRequest = now;
      if (now - this.lumT > 500) { this.lumT = now; this.measureLight(); }
      // zoomed in but the hands are gone: every other frame looks at the whole picture again
      const lost = this.state.hands === 0 && now - this.lastSeen > 500;
      const roi = this.zoomed && !(lost && this.frame % 2 === 0) ? { ...this.roi } : FULL;
      if (this.worker) {
        this.busy = true;
        this.sent++;
        this.sentAt = now;
        const worker = this.worker;
        const src = this.boosted(v);
        // Keep the full 720p capture for small/lost hands and difficult lighting. For already
        // stable, sufficiently large hands, reduce transfer/inference pixels only under load.
        const reduce = this.state.hands === 2 && this.state.quality.light === "ok" &&
          this.state.quality.distance === "near" && !this.zoomed && this.state.latency > 25 && v.videoWidth > 960;
        const bitmapPromise = reduce
          ? createImageBitmap(src, { resizeWidth: 960, resizeHeight: Math.max(1, Math.round(v.videoHeight * 960 / v.videoWidth)), resizeQuality: "low" }).catch(() => createImageBitmap(src))
          : createImageBitmap(src);
        void bitmapPromise.then((bitmap) => {
          if (!this.running || this.worker !== worker || this.sentAt !== now) { bitmap.close(); return; }
          try { worker.postMessage({ type: "frame", bitmap, t: now, pose: wantPose, head: wantHead && this.headEnabled && now >= this.headEnabledAt, roi }, [bitmap]); }
          catch { bitmap.close(); if (this.sentAt === now && this.worker === worker) this.busy = false; }
        }, () => { if (this.sentAt === now && this.worker === worker) this.busy = false; });
      } else if (this.hand) {
        const t0 = performance.now();
        let src: HTMLVideoElement | HTMLCanvasElement = this.boosted(v);
        if (roi.w < 0.999) {
          const W = v.videoWidth, H = v.videoHeight;
          const cv = (this.cropCv ??= document.createElement("canvas"));
          const sw = Math.round(roi.w * W), sh = Math.round(roi.h * H);
          if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
          cv.getContext("2d")!.drawImage(src, Math.round(roi.x * W), Math.round(roi.y * H), sw, sh, 0, 0, sw, sh);
          src = cv;
        }
        const hr = this.hand.detectForVideo(src, now);

        let pose: number[][] | null = null;
        let head: number[][] | null | undefined;
        if (wantPose && this.pose) {
          const L = this.pose.detectForVideo(v, now).landmarks[0];
          if (L) pose = [11, 12, 13, 14, 15, 16].map((i) => [L[i].x, L[i].y, L[i].visibility ?? 0]);
          if (wantHead) head = L ? [0, 2, 5, 7, 8].map(i => [L[i].x, L[i].y, L[i].visibility ?? 0]) : null;
        }
        const hands = (hr.landmarks ?? []).map((l) => l.map((q) => [roi.x + q.x * roi.w, roi.y + q.y * roi.h]));
        this.process({ hands, pose, head, t: now, ms: performance.now() - t0 });
      }
    }
    // the video is not on the page, where frame callbacks come rarely: poll on animation frames
    requestAnimationFrame(this.pump);
  };

  // a dim room or a window behind the player: brighten the picture before the tracker sees it
  private boosted(v: HTMLVideoElement): HTMLVideoElement | HTMLCanvasElement {
    const light = this.state.quality.light;
    if (!v.videoWidth) return v;
    // hands lost: the next frame has to find them again, so make them stand out more until
    // they are back. A stronger lift still looks normal to the tracker, and in a lit room it
    // only kicks in while the hands are actually missing.
    const lost = this.state.hands === 0 && this.state.lostFor > 250;
    if (light === "ok" && !lost) return v;
    const cv = (this.boostCv ??= document.createElement("canvas"));
    if (cv.width !== v.videoWidth || cv.height !== v.videoHeight) { cv.width = v.videoWidth; cv.height = v.videoHeight; }
    const g = cv.getContext("2d")!;
    if (light === "dark") {
      // a window behind the player leaves the hands in shadow: lift the mid-tones hard there
      g.filter = `brightness(${(this.lum < 30 ? 2.15 : 1.65) * (lost ? 1.28 : 1)}) contrast(${lost ? 1.22 : 1.14})`;
    } else {
      g.filter = lost ? `brightness(${light === "backlit" ? 1.75 : 1.15}) contrast(1.1)` : "brightness(1.55) contrast(1.02)";
    }
    g.drawImage(v, 0, 0);
    return cv;
  }

  // a weak or emulated graphics chip can be far slower than the CPU path: switch once if so
  private switching = false;
  private checkSpeed() {
    if (this.switching || this.delegate !== "GPU" || this.got !== 25 || this.state.latency < 70) return;
    this.switching = true;
    const old = this.worker!;
    this.prefer = "CPU";
    this.startWorker().then((ok) => {
      if (ok) old.terminate();
      else this.worker = old;
    });
  }

  private measureLight() {
    const ctx = this.lumCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(this.video, 0, 0, 32, 24);
    const d = ctx.getImageData(0, 0, 32, 24).data;
    let all = 0, mid = 0, nMid = 0;
    for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
      const k = (y * 32 + x) * 4;
      const l = 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
      all += l;
      if (x > 8 && x < 24 && y > 6 && y < 20) { mid += l; nMid++; }
    }
    all /= 32 * 24; mid /= nMid;
    this.lum = all;
    this.state.quality.light = all < 55 ? "dark" : mid < all * 0.62 && all > 120 ? "backlit" : "ok";
  }

  // Far from the camera the hands are only a few pixels wide and the detector misses them:
  // then it searches a square around the upper body instead, which is the same as zooming in.
  // The square is kept wide on purpose: a driver whose hands drift out to the edges of the box
  // is exactly the case that used to lose tracking, so it only tightens when the player is really
  // far away, and always keeps a generous margin around every hand and wrist.
  private updateZoom(pose: number[][] | null, hands: number[][][], now: number) {
    const W = this.video.videoWidth || 1280, H = this.video.videoHeight || 720;
    if (pose && pose[0][2] > 0.5 && pose[1][2] > 0.5) {
      const [a, b] = pose;
      const sw = Math.hypot((a[0] - b[0]) * W, (a[1] - b[1]) * H);
      const z = Math.max((3.6 * sw) / W, (2.9 * sw) / H);
      this.zoomed = this.zoomed ? z < 0.86 : z < 0.72;
      if (this.zoomed) {
        let zz = clamp(z, 0.52, 1);
        const cx = (a[0] + b[0]) / 2, cy = ((a[1] + b[1]) / 2) * H + 0.45 * sw;
        let x0 = cx - zz / 2, y0 = cy / H - zz / 2, x1 = x0 + zz, y1 = y0 + zz;
        // keep every hand (and both wrists) inside, with a margin
        const pts: number[][] = hands.flat();
        for (const k of [4, 5]) if (pose[k][2] > 0.5) pts.push(pose[k]);
        for (const p of pts) { x0 = Math.min(x0, p[0] - 0.15); x1 = Math.max(x1, p[0] + 0.15); y0 = Math.min(y0, p[1] - 0.2); y1 = Math.max(y1, p[1] + 0.2); }
        zz = clamp(Math.max(x1 - x0, y1 - y0), 0.52, 1);
        const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
        this.roiGoal = { x: clamp(mx - zz / 2, 0, 1 - zz), y: clamp(my - zz / 2, 0, 1 - zz), w: zz, h: zz };
        if (zz > 0.95) this.zoomed = false;
      }
      this.poseT = now;
    } else if (now - this.poseT > 1500) this.zoomed = false;
    if (!this.zoomed) { this.roi = { ...FULL }; this.state.zoom = null; return; }
    // move the search square slowly so frame-to-frame hand tracking is not thrown off
    const r = this.roi, g = this.roiGoal;
    const far = Math.max(Math.abs(r.x - g.x), Math.abs(r.y - g.y), Math.abs(r.w - g.w));
    if (far > 0.02 || r.w > 0.999) {
      const k = r.w > 0.999 ? 1 : 0.3;
      r.x += (g.x - r.x) * k; r.y += (g.y - r.y) * k; r.w += (g.w - r.w) * k; r.h = r.w;
    }
    this.state.zoom = { x: 1 - r.x - r.w, y: r.y, w: r.w, h: r.h };
  }

  private process(f: Frame) {
    const s = this.state, now = performance.now();
    const dt = clamp((now - (this.lastT || now)) / 1000, 0.001, 0.2);
    this.lastT = now;
    if (this.headEnabled && f.t >= this.headEnabledAt && f.head !== undefined) this.updateHead(f.head, now, dt);
    this.fpsN++;
    if (now - this.fpsT > 1000) { s.fps = Math.round((this.fpsN * 1000) / (now - this.fpsT)); this.fpsN = 0; this.fpsT = now; }
    s.latency = s.latency * 0.8 + f.ms * 0.2;
    const W = this.video.videoWidth || 1280, H = this.video.videoHeight || 720;
    const ar = W / H;
    // mirrored, aspect-correct coordinates: x in [0, ar], y in [0, 1]
    const P = (q: number[]): Pt => ({ x: (1 - q[0]) * ar, y: q[1] });

    let shMid: Pt | null = null, shW = 0;
    if (f.pose) {
      const [lsh, rsh, , , lw, rw] = f.pose;
      if (lsh[2] > 0.5 && rsh[2] > 0.5) {
        const a = P(lsh), b = P(rsh);
        const [ls, rs] = a.x < b.x ? [a, b] : [b, a];
        s.lean = deg(rs.y - ls.y, rs.x - ls.x);
        s.shoulders = [{ x: ls.x / ar, y: ls.y }, { x: rs.x / ar, y: rs.y }];
        shMid = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
        shW = Math.hypot(rs.x - ls.x, rs.y - ls.y);
        if (lw[2] > 0.55 && rw[2] > 0.55) {
          const p = P(lw), q = P(rw);
          const [l, r] = p.x < q.x ? [p, q] : [q, p];
          this.body = { l, r };
        } else this.body = null;
      } else { s.shoulders = null; this.body = null; }
    }

    // drop a duplicate detection of the same hand, then order left to right as the player sees it
    let hands = f.hands;
    if (hands.length === 2) {
      const a = palm(hands[0], P), b = palm(hands[1], P);
      if (Math.hypot(a.x - b.x, a.y - b.y) < handSize(hands[0], P) * 0.8) hands = [hands[0]];
      else if (a.x > b.x) hands = [hands[1], hands[0]];
    }
    // Both hands on the wheel is the reading with the least lag and the least shake. When one of
    // them blinks out for a frame or two (a fist turned away, a hand at the edge of the picture)
    // the wheel is held exactly where it was instead of hopping to the one-hand estimate and back.
    if (hands.length === 2) this.lastBothT = now;
    const briefDrop = hands.length === 1 && this.prevRaw !== null && now - this.lastBothT < 340;
    this.updateZoom(f.pose, hands, now);
    s.hands = hands.length;
    s.points = hands.map((l) => l.map((q) => ({ x: 1 - q[0], y: q[1] })));
    this.history.push(hands.length === 2 ? 1 : 0);
    if (this.history.length > 50) this.history.shift();
    s.quality.twoHands = this.history.reduce((x, y) => x + y, 0) / this.history.length;
    const size = hands.length ? hands.reduce((x, l) => x + handSize(l, P), 0) / hands.length : 0;
    s.quality.distance = hands.length ? (size < 0.06 ? "far" : size > 0.26 ? "near" : "ok") : null;

    // which side each visible hand is: both seen = by position; one seen = the nearer of the last two palms
    const sides: number[] = [];
    if (hands.length === 2) { sides.push(0, 1); }
    else if (hands.length === 1) {
      const h = palm(hands[0], P);
      const dl = this.lastPalm[0] ? Math.hypot(h.x - this.lastPalm[0].x, h.y - this.lastPalm[0].y) : Infinity;
      const dr = this.lastPalm[1] ? Math.hypot(h.x - this.lastPalm[1].x, h.y - this.lastPalm[1].y) : Infinity;
      const mid = shMid?.x ?? this.lastTwo?.c.x ?? ar / 2;
      sides.push(isFinite(dl) || isFinite(dr) ? (dl <= dr ? 0 : 1) : h.x < mid ? 0 : 1);
    }
    hands.forEach((l, k) => { this.lastPalm[sides[k]] = palm(l, P); });

    let angle: number | null = null;
    if (hands.length === 2) {
      const l = palm(hands[0], P), r = palm(hands[1], P);
      // right hand lower than left = wheel turned clockwise = steer right. The hand line is
      // measured against the shoulders, not the camera: a camera on a crooked stand, or a driver
      // sitting at a slight angle, no longer reads as a permanent turn of the wheel.
      angle = deg(r.y - l.y, r.x - l.x) - (s.shoulders ? s.lean : 0);
      // both hands level on the wheel is straight ahead: a couple of degrees of tilt is just how
      // the two fists sit, and must not steer the car at all
      // Apply the neutral zone after subtracting the calibrated centre.
      const c = { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };
      const rad = Math.hypot(r.x - l.x, r.y - l.y) / 2;
      this.lastTwo = { c, r: rad, t: now };
      s.wheel = { x: c.x / ar, y: c.y, r: rad };
      s.source = "hands";
      angle = this.unwrap(angle, now);
      // learn the wheel's place relative to the shoulders, and each fist's tilt on the rim
      if (shMid && shW > 0.02) {
        const n = Math.min(40, ++this.wheelRel.n), k = 1 / n;
        this.wheelRel.x += ((c.x - shMid.x) / shW - this.wheelRel.x) * k;
        this.wheelRel.y += ((c.y - shMid.y) / shW - this.wheelRel.y) * k;
        this.wheelRel.r += (rad / shW - this.wheelRel.r) * k;
      }
      hands.forEach((l, k) => {
        const o = this.rollOff[k], n = Math.min(30, ++o.n);
        o.v += (wrapDeg(roll(l, P) - angle!) - o.v) / n;
      });
    } else if (hands.length === 1 && briefDrop) {
      angle = this.prevRaw!;
      s.source = "hands";
    } else if (hands.length === 1) {
      const h = palm(hands[0], P), side = sides[0];
      // the wheel centre follows the body when the player leans in or sits back
      let c: Pt | null = null, rad = 0;
      if (shMid && shW > 0.02 && this.wheelRel.n > 8) { c = { x: shMid.x + this.wheelRel.x * shW, y: shMid.y + this.wheelRel.y * shW }; rad = this.wheelRel.r * shW; }
      else if (this.lastTwo && now - this.lastTwo.t < 2500) { c = this.lastTwo.c; rad = this.lastTwo.r; }
      const est: number[] = [];
      if (c) {
        const d = deg(h.y - c.y, h.x - c.x) - (s.shoulders ? s.lean : 0);
        est.push(side === 0 ? wrapDeg(d - 180) : d);
        s.wheel = { x: c.x / ar, y: c.y, r: rad };
      } else s.wheel = null;
      const o = this.rollOff[side];
      if (o.n > 15) est.push(wrapDeg(roll(hands[0], P) - o.v));
      if (est.length) {
        angle = this.unwrap(clamp(est.reduce((a, b) => a + b, 0) / est.length, -110, 110), now);
        s.source = "one-hand";
      } else s.source = "none";
    } else if (this.body) {
      angle = this.unwrap(deg(this.body.r.y - this.body.l.y, this.body.r.x - this.body.l.x), now);
      s.wheel = null;
      s.source = "body";
    } else {
      s.wheel = null;
      s.source = "none";
    }

    // a momentarily missing hand must not flip the brake or reverse on either
    if (!briefDrop) this.gestures(hands, sides, size, P, now);

    if (angle !== null) {
      // switching between two hands and one hand: carry the difference and fade it out
      if (s.source !== this.srcPrev) {
        if (this.prevRaw !== null && now - this.prevRawT < 400 && this.srcPrev !== "none" && s.source !== "none") this.srcOff += this.prevRaw - (angle + this.srcOff);
        this.srcPrev = s.source;
      }
      this.srcOff *= Math.exp(-dt * 4);
      angle += this.srcOff;
      // a tracking glitch can jump tens of degrees in one frame; real hands cannot turn that fast
      if (this.prevRaw !== null && now - this.prevRawT < 400) angle = this.prevRaw + clamp(angle - this.prevRaw, -700 * dt, 700 * dt); // keep fast carried input on a drop
      this.prevRaw = angle;
      this.prevRawT = now;
      this.lastSeen = now;
      s.lostFor = 0;
      s.rawAngle = angle;
      this.rawHist.push(angle);
      if (this.rawHist.length > 3) this.rawHist.shift();
      // the median only steps in for a lone spike; a real turn passes through without a frame of delay
      let med = this.rawHist.length === 3 ? [...this.rawHist].sort((a, b) => a - b)[1] : angle;
      if (Math.abs(angle - med) < 10) med = angle;
      const af = this.angleF.filter(med, now);
      // backlash: the output only follows once the hands move more than about a degree,
      // so a wheel held still reads still; up to 3.5 degrees when the tracker is shaky
      // auto-centre: a steady, nearly level grip is straight ahead
      if (s.source === "hands") {
        const dev = wrapDeg(af - this.center);
        const lim = this.centering === "fast" ? 22 : 6;
        if (Math.abs(dev) < lim && this.angleF.speed < 30) this.center = clamp(this.center + dev * Math.min(1, dt * (this.centering === "fast" ? 3.0 : 0.18)), -15, 15);
      }
      s.center = this.center;
      let a = wrapDeg(af - this.center);
      s.angle = a;
      // learn the posture the driver holds while the wheel is straight: sitting at a slight angle
      // is not a turn, but a lean away from that posture is. Slowly, and only while the wheel is
      // near the middle, so a long corner never teaches the car to lean as "straight ahead".
      if (s.source === "hands" && Math.abs(a) < 12 && this.angleF.speed < 25) {
        const dl = wrapDeg(s.lean - this.leanBase);
        if (Math.abs(dl) < 30) this.leanBase = wrapDeg(this.leanBase + dl * Math.min(1, dt * 1.2));
      }
      // Lean into the corner: the body angle is learned continuously (see below), and past a small
      // dead zone a lean turns the wheel further than the hands alone would — about a quarter of
      // full lock at 16° of lean, so leaning is a real, extra input and not just a nudge.
      if (s.source === "one-hand") {
        const ld = wrapDeg(s.lean - this.leanBase);
        const leanK = Math.sign(ld) * Math.max(0, Math.min(1, (Math.abs(ld) - 2) / 14));
        a += leanK * this.maxAngle * 0.12;
      }
      if (this.af1 !== null && this.af2 !== null) {
        const wob = Math.abs(af - 2 * this.af1 + this.af2);
        this.jit += (Math.min(12, wob) - this.jit) * Math.min(1, dt * 1.5);
      }
      this.af2 = this.af1; this.af1 = af;
      s.jitter = this.jit;
      const PLAY = clamp(this.jit * 1.1, 1.2, 3.5);
      if (a > this.held + PLAY) this.held = a - PLAY; else if (a < this.held - PLAY) this.held = a + PLAY;
      a = this.held;
      const dead = clamp(1.8 + this.jit * 0.6, 1.8, 4.0);
      // A slightly wider exit threshold keeps noisy hands from alternating between
      // straight ahead and tiny turns at the edge of the neutral zone.
      this.wheelCentered = Math.abs(a) <= dead + (this.wheelCentered ? 0.8 : 0);
      a = this.wheelCentered ? 0 : Math.sign(a) * Math.max(0, Math.abs(a) - dead);
      s.turn = Math.abs(s.angle);
      const turn = clamp(Math.abs(a) / (this.maxAngle - dead - PLAY), 0, 1);
      // Fine corrections near centre, with the same calibrated range throughout the race.
      s.steer = Math.sign(a) * turn * (0.48 + 0.52 * turn + 0.08 * turn * (1 - turn));
    } else {
      s.lostFor = now - this.lastSeen;
      // hold the wheel for a moment (a missed frame), then let it return to centre
      if (s.lostFor > 300) s.steer *= Math.exp(-dt * 5); // quicker return to centre on a drop than 3
              if (s.lostFor > 400) { this.angleF.reset(); this.af1 = this.af2 = null; this.prevRaw = null; this.rawHist.length = 0; this.srcOff = 0; this.srcPrev = "none"; this.held = 0; }
    }
  }

  // hands sorted by x give angles in -90..90: keep turning past a quarter turn continuous
  private unwrap(a: number, now: number) {
    if (this.prevRaw === null || now - this.prevRawT > 400) return a;
    while (a - this.prevRaw > 90) a -= 180;
    while (a - this.prevRaw < -90) a += 180;
    return clamp(a, -160, 160);
  }

  private gestures(hands: number[][][], sides: number[], size: number, P: (q: number[]) => Pt, now: number) {
    const s = this.state;
    let cand: Gesture = s.source === "none" ? "none" : this.gesture === "none" ? "drive" : this.gesture;
    if (hands.length) {
      const grips: number[] = [];
      hands.forEach((l, k) => {
        const side = sides[k];
        const g = clamp((1.95 - openness(l, P)) / 0.7, 0, 1);
        const gf = this.gripF[side].filter(g, now);
        grips.push(gf);
        // hysteresis: a half-open hand does not flicker between states
        this.open[side] = this.open[side] ? gf < 0.45 : gf < 0.28;
      });
      s.grip = grips.reduce((a, b) => a + b, 0) / grips.length;
      // fingers of tiny far-away hands are too blurry to read: keep the last gesture then, but
      // accept hands noticeably smaller than before, so a player sitting back is still heard
      if (size >= 0.02) {
        // DRS: any open hand, wherever it is held, as long as the fingers point up. Brake: an
        // open hand with the fingers well below the wrist, which is the hand turned so the back
        // faces the camera with the fingers hanging down. A fist on the wheel is neither, and a
        // hand lying flat is neither: only a clear up/down reach counts.
        const up = (l: number[][]) => P(l[12]).y < P(l[0]).y - handSize(l, P) * 0.10;
        const down = (l: number[][]) => P(l[12]).y > P(l[0]).y + handSize(l, P) * 0.36;
        const openUp = hands.some((l, k) => this.open[sides[k]] && up(l));
        const openDown = hands.some((l, k) => this.open[sides[k]] && down(l));
        cand = openDown ? "brake" : openUp ? "drs" : "drive";
      }
    }
    if (cand !== this.candidate) { this.candidate = cand; this.candSince = now; }
    // a palm must be held a moment before the wing opens, so a loose landmark cannot tap DRS;
    // the brake answers quickly in both directions, because a late release is a lost corner
    const brake = cand === "brake" || this.gesture === "brake";
    const hold = cand === "none" ? 600 : brake ? 100 : 180;
    if (cand !== this.gesture && now - this.candSince >= hold) this.gesture = cand;
    s.gesture = this.gesture;
    s.drs = this.gesture === "drs";
    s.brake = this.gesture === "brake";
  }

  hasWheelGrip() {
    const { ready, hands, source, gesture } = this.state;
    return ready && hands === 2 && source === "hands" && gesture === "drive"
      && performance.now() - this.lastT < 300;
  }

  calibrate() {
    this.recenterHead();
    // the middle of the last few frames: one noisy sample must not become "straight ahead"
    const med = this.rawHist.length >= 3 ? [...this.rawHist].sort((a, b) => a - b)[1] : this.state.rawAngle;
    this.center = med;
    this.leanBase = this.state.lean;
    this.held = 0;
    this.wheelCentered = true;
    this.state.steer = 0;
    this.angleF.reset();
    this.rawHist.length = 0;
    // whatever offset was carried over from a previous source (two hands, one hand, body)
    // must not be added to the new centre, or the car pulls to one side after the start checks
    this.srcOff = 0;
    this.af1 = this.af2 = null;
    this.jit = 0;
  }

  stop() {
    this.running = false;
    this.headEnabled = false;
    this.headAt = -Infinity;
    this.headBase = this.headRaw = null;
    this.busy = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.worker?.terminate();
    this.hand?.close();
    this.pose?.close();
  }
}

function palm(l: number[][], P: (q: number[]) => Pt) {
  let x = 0, y = 0;
  for (const i of [0, 5, 9, 13, 17]) { const p = P(l[i]); x += p.x; y += p.y; }
  return { x: x / 5, y: y / 5 };
}

// wrist to middle knuckle, in frame-height units
function handSize(l: number[][], P: (q: number[]) => Pt) {
  const a = P(l[0]), b = P(l[9]);
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// the hand's own tilt: wrist to middle knuckle, 0 = pointing up, + = leaning right
function roll(l: number[][], P: (q: number[]) => Pt) {
  const a = P(l[0]), b = P(l[9]);
  return deg(b.x - a.x, a.y - b.y);
}

// fingertip reach relative to knuckle reach: ~2 open, ~1 fist
function openness(l: number[][], P: (q: number[]) => Pt) {
  const w = P(l[0]);
  const d = (i: number) => { const p = P(l[i]); return Math.hypot(p.x - w.x, p.y - w.y); };
  const tips = d(8) + d(12) + d(16) + d(20);
  const mcps = d(5) + d(9) + d(13) + d(17);
  return tips / Math.max(mcps, 1e-4);
}
