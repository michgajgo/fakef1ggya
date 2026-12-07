// Hand + body tracking off the main thread, so the race keeps its frame rate.
// Classic worker: MediaPipe's loader needs importScripts.
importScripts("./vision_bundle.js");

let hand = null;
let pose = null;
let lastT = 0;

// When the game is hosted without the big model files next to it, the same official copies are
// loaded from a CDN, so the camera works on both kinds of host.
const CDN = {
  wasm: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm",
  hand: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  pose: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
};

async function load(src, prefer) {
  const files = await Vision.FilesetResolver.forVisionTasks(src.wasm);
  const make = async (delegate) => {
    hand = await Vision.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: src.hand, delegate },
      runningMode: "VIDEO",
      numHands: 2,
      // the same forgiving thresholds as the main-thread path: hands at arm's length, or a player
      // sitting back from the camera, are worth far more than the odd loose landmark
      minHandDetectionConfidence: 0.12,
      minHandPresenceConfidence: 0.12,
      minTrackingConfidence: 0.12,
    });
    pose = await Vision.PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: src.pose, delegate },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  };
  const order = prefer === "CPU" ? ["CPU", "GPU"] : ["GPU", "CPU"];
  try {
    await make(order[0]);
    return order[0];
  } catch (e) {
    hand = null;
    pose = null;
    await make(order[1]);
    return order[1];
  }
}

async function init(base, prefer, cdn) {
  let delegate;
  try {
    delegate = await load({ wasm: base + "/wasm", hand: base + "/hand_landmarker.task", pose: base + "/pose_landmarker_lite.task" }, prefer);
  } catch (e) {
    hand = null;
    pose = null;
    delegate = await load(cdn || CDN, prefer);
  }
  // Compile both model graphs on a throwaway frame before the camera opens. Otherwise the first
  // real frame carries the pipeline and shader warm-up, and the wheel seems not to see the hands
  // for half a second right after the camera starts.
  try {
    const cv = new OffscreenCanvas(256, 256);
    const g = cv.getContext("2d");
    g.fillStyle = "#808080";
    g.fillRect(0, 0, 256, 256);
    hand.detectForVideo(cv, 1);
    pose.detectForVideo(cv, 1);
    lastT = 2;
  } catch (e) { /* a failed warm-up only costs the old first-frame stall */ }
  return delegate;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === "init") {
    try {
      const delegate = await init(m.base, m.prefer, m.cdn);
      self.postMessage({ type: "ready", delegate });
    } catch (err) {
      self.postMessage({ type: "error", msg: String(err && err.message ? err.message : err) });
    }
    return;
  }
  if (m.type === "frame") {
    const bmp = m.bitmap;
    const t0 = performance.now();
    // timestamps must keep increasing for the VIDEO running mode
    const t = Math.max(lastT + 1, Math.round(m.t));
    lastT = t;
    let out = { type: "result", t: m.t, hands: [], handed: [], pose: null, ms: 0 };
    try {
      // a far-away player: look for hands in a zoomed square, then map back to the whole picture
      let src = bmp, rx = 0, ry = 0, rw = 1, rh = 1;
      const roi = m.roi;
      if (roi && roi.w < 0.999) {
        const W = bmp.width, H = bmp.height;
        const sx = Math.round(roi.x * W), sy = Math.round(roi.y * H), sw = Math.max(16, Math.round(roi.w * W)), sh = Math.max(16, Math.round(roi.h * H));
        src = await createImageBitmap(bmp, sx, sy, sw, sh);
        rx = sx / W; ry = sy / H; rw = sw / W; rh = sh / H;
      }
      const hr = hand.detectForVideo(src, t);
      if (src !== bmp && src.close) src.close();
      out.hands = (hr.landmarks || []).map((l) => l.map((q) => [rx + q.x * rw, ry + q.y * rh]));
      out.handed = (hr.handedness || []).map((h) => (h[0] ? h[0].categoryName : ""));
      if (m.pose) {
        const pr = pose.detectForVideo(bmp, t);
        const L = pr.landmarks && pr.landmarks[0];
        if (L) out.pose = [11, 12, 13, 14, 15, 16].map((i) => [L[i].x, L[i].y, L[i].visibility || 0]);
        // Reuse pose landmarks; no second model or camera stream.
      }
    } catch (err) {
      out.error = String(err);
    }
    if (bmp.close) bmp.close();
    out.ms = performance.now() - t0;
    self.postMessage(out);
  }
};
