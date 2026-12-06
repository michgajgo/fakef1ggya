// Run against a served production build with the standard Playwright package.
// PLAYWRIGHT_MODULE and CHROMIUM_PATH can point to a locally installed browser toolchain.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const dist = process.env.F1_TEST_DIST && resolve(process.env.F1_TEST_DIST);
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".mp3": "audio/mpeg", ".wasm": "application/wasm" };
const prefix = process.env.F1_TEST_PREFIX ?? "/fakef1ggya/";
const server = dist ? createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (!path.startsWith(prefix)) return res.writeHead(404).end();
  const rest = path.slice(prefix.length);
  if (rest.startsWith("api/")) return res.writeHead(404).end();
  const file = resolve(dist, extname(rest) ? rest : "index.html");
  if (!file.startsWith(dist + sep) || !(await stat(file).catch(() => null))?.isFile()) return res.writeHead(404).end();
  res.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
  createReadStream(file).pipe(res);
}) : null;
if (server) await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = server ? `http://127.0.0.1:${server.address().port}${prefix}` : process.env.F1_TEST_URL ?? "http://localhost:4173/fakef1ggya/";
const executablePath = process.env.CHROMIUM_PATH;
const browser = await chromium.launch({
  executablePath,
  args: ["--autoplay-policy=no-user-gesture-required", ...(process.env.F1_SOFTWARE_GL ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [])],
});
try {
  const page = await browser.newPage({ viewport: { width: 860, height: 540 } });
  const errors = [];
  await page.route("**/api/multiplayer/**", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/room/**", (route) => route.fulfill({ status: 503 }));
  await page.routeWebSocket(/^wss?:/, (socket) => socket.close());
  await page.addInitScript(() => {
    let seed = 857;
    Math.random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/Shader Error|INVALID_FRAMEBUFFER_OPERATION|Framebuffer is incomplete/.test(message.text())) errors.push(message.text());
  });
  const run = async (physics, fps, extra = "") => {
    await page.goto(new URL(`race/shanghai?mode=practice&control=keyboard&radio=0&metrics=1&tod=12&weather=clear&physics=${physics}${extra}`, base).href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__race), null, { timeout: 90000 });
    await page.evaluate(() => cancelAnimationFrame(window.__race.raf));
    // Start through the ordinary practice UI, then advance simulation time deterministically.
    if (!extra) await page.getByRole("button", { name: "연습 시작", exact: true }).click();
    const result = await page.evaluate(({ fps, extra }) => {
      const race = window.__race;
      if (extra) return { rate: race.simulationTiming.stepHz, solo: race.solo };
      const player = race.player;
      const frame = () => race.advancePhysics(1 / fps);
      race.input.auto = false;
      race.input.throttle = 0;
      const initialS = player.s;
      let sawLight = false;
      let steps = 0;
      if (race.phase !== "lights") throw new Error("Start button skipped the lights");
      const stepHz = race.simulationTiming.stepHz;
      // Advance one physics tick at a time under the lights so each run starts
      // its three seconds of identical throttle on the same simulation tick.
      race.acc = 0;
      while (race.phase === "lights" && steps++ < stepHz * 8) {
        race.advancePhysics(1 / stepHz);
        sawLight ||= race.lightsOn > 0;
        if (player.s !== initialS || player.v !== 0) throw new Error("Moved before throttle");
      }
      if (!sawLight || race.phase !== "racing") throw new Error("Lights did not complete");
      race.input.throttle = 1;
      const begin = race.simulationTiming;
      for (let i = 0; i < fps * 3; i++) frame();
      const end = race.simulationTiming;
      if (Math.abs(player.steer) > 1e-6) throw new Error("Neutral steering input turned the wheel");
      const result = { speed: player.v * 3.6, distance: player.s - initialS,
        rate: end.stepHz, steps: end.steps - begin.steps, lost: end.droppedSeconds - begin.droppedSeconds };
      player.s = race.track.drsZones[0].a + 5;
      race.input.drs = true;
      race.updateDrs(player);
      if (!race.drsOn) throw new Error("Dry practice DRS failed in its zone");
      race.rainRate = 1;
      race.updateDrs(player);
      if (race.drsOn) throw new Error("DRS stayed open in rain");
      race.render(1 / fps);
      const gl = race.renderer.getContext();
      if (gl.getError() !== gl.NO_ERROR) throw new Error("WebGL render error");
      if (fps === 30) {
        race.hour = 21.5;
        race.weather = "rain";
        race.wetness = 0.95;
        race.rainRate = 0.95;
        race.updateSky();
        race.cameraMode = "dash";
        race.metrics.startFrame();
        race.render(1 / 30);
        race.metrics.finishFrame(performance.now(), 0);
        if (gl.getError() !== gl.NO_ERROR) throw new Error("Wet night render error");
        const metrics = race.performanceTiming;
        if (metrics.output !== "SDR/sRGB" || metrics.calls < 10 || metrics.triangles < 1000 || !metrics.cpuMs.mirrorOverlay) {
          throw new Error("Wet scene or mirror not measured");
        }
        result.wet = { draws: metrics.calls, tris: metrics.triangles, color: metrics.output, gpuTimer: metrics.gpuMs !== null };
        const pixel = new Uint8Array(4);
        const rows = [0.25, 0.45, 0.63, 0.80];
        let lit = 0;
        for (const y of rows) for (const x of [0.19, 0.37, 0.63, 0.81]) {
          gl.readPixels(Math.floor(gl.drawingBufferWidth * x), Math.floor(gl.drawingBufferHeight * y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (pixel[0] + pixel[1] + pixel[2] > 18) lit++;
        }
        if (lit < 4) throw new Error("Main view outside the mirror is black");

        Object.assign(player, { pit: "box", pitT: 0, stopTime: 3.7, pitFault: 0.9, pitNext: "soft", s: player.pitBox, repair: ["fl"] });
        player.broken.fl = true;
        const previous = player.compound;
        for (let i = 0; i < 1600; i++) race.stepPit(player, 0.002);
        if (player.compound !== previous || !player.broken.fl || player.pit !== "box" || player.v !== 0) throw new Error("Pit service committed early");
        for (let i = 0; i < 251; i++) race.stepPit(player, 0.002);
        if (player.pit !== "out" || player.compound !== "soft" || player.broken.fl || player.stops !== 1) throw new Error("Pit service failed to commit once");
        result.pit = "held through 3.2s; repaired and exited at 3.7s";
      }
      return result;
    }, { fps, extra });
    console.log({ physics, fps, ...result });
    return result;
  };

  {
    const rate = 500;
    const results = [];
    for (const fps of [30, 60, 120, 144, 240]) {
      const result = await run(fps === 60 ? 120 : rate, fps);
      assert.equal(result.rate, rate);
      assert.equal(result.steps, 3 * rate);
      assert.equal(result.lost, 0);
      assert(result.speed > 40, "car accelerated after green");
      results.push(result);
    }
    for (const result of results.slice(1)) {
      assert(Math.abs(result.speed - results[0].speed) < 0.3, "speed varies with display cadence");
      assert(Math.abs(result.distance - results[0].distance) < 0.2, "distance varies with display cadence");
    }
  }
  const lobby = await run(500, 60, "&room=ABC123&name=Test");
  assert.deepEqual(lobby, { rate: 500, solo: true });
  const turnSoundOn = page.getByRole("button", { name: "소리 켜기", exact: true });
  if (await turnSoundOn.isVisible()) await page.keyboard.press('m'); // grid overlay covers the HUD button
  const audio = await page.evaluate(async () => {
    const r = window.__race;
    r.enableAudio();
    await r.audio.ctx.resume();
    const engine = r.audio, started = engine.ctx.state;
    window.dispatchEvent(new Event("pagehide"));
    // Attempted resume after pagehide must be ignored; the state change is asynchronous.
    engine.resume();
    window.dispatchEvent(new Event("pageshow"));
    navigator.mediaDevices?.dispatchEvent(new Event("devicechange"));
    r.enableAudio();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { started, ended: engine.ctx.state, detached: r.audio === null };
  });
  assert.deepEqual(audio, { started: "running", ended: "closed", detached: true });
  assert.deepEqual(errors, []);

  const touch = await browser.newPage({ viewport: { width: 768, height: 430 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const touchErrors = [];
  touch.on("pageerror", (e) => touchErrors.push(e.message));
  touch.on("console", (m) => { if (/Shader Error|INVALID_FRAMEBUFFER_OPERATION|Framebuffer is incomplete/.test(m.text())) touchErrors.push(m.text()); });
  await touch.goto(new URL("race/shanghai?mode=practice&control=keyboard&radio=0&metrics=1&tod=21:30&weather=rain", base).href, { waitUntil: "domcontentloaded" });
  await touch.waitForFunction(() => window.__race?.performanceTiming.frames >= 2, null, { timeout: 90000 });
  const mobile = await touch.evaluate(() => {
    const r = window.__race;
    r.cameraMode = "dash";
    r.render(1 / 30);
    const gl = r.renderer.getContext();
    return { pipeline: r.performanceTiming.internal, visor: r.visor.mode, ratio: r.renderer.getPixelRatio(),
      mirror: !!r.performanceTiming.cpuMs.mirrorOverlay, error: gl.getError() };
  });
  assert.equal(mobile.pipeline, "direct WebGL2");
  assert.equal(mobile.visor, "2d");
  assert(mobile.ratio > 1, "high-density canvas");
  assert(mobile.mirror, "mirror overlay drawn on touch device");
  assert.equal(mobile.error, 0);
  assert.deepEqual(touchErrors, []);
  console.log({ audio, mobile });
} finally {
  await browser.close();
  server?.close();
}
