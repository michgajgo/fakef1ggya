import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const base = process.env.F1_DEV_URL ?? "http://localhost:5173";
const url = `${base}/race/monza?mode=tt&control=keyboard&radio=0&metrics=1&grid=invalid&tod=12&weather=clear&q=perf&nopost`;
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 650 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.failGraphics = sessionStorage.getItem("test.graphics-retry") !== "1";
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, args) {
      if (window.failGraphics && kind.startsWith("webgl")) return null;
      return context.call(this, kind, args);
    };
  });
  await page.goto(url);
  await page.getByRole("heading", { name: "게임 화면을 띄우지 못했어요" }).waitFor();
  await page.evaluate(() => { window.failGraphics = false; sessionStorage.setItem("test.graphics-retry", "1"); });
  await page.getByRole("button", { name: "레이스 다시 열기" }).click();
  const line = page.getByRole("checkbox", { name: "레이싱 라인" });
  await line.uncheck({ timeout: 90_000 });
  await page.waitForFunction(() => window.__race?.trialGuideEnabled === false);
  await line.check();
  await page.waitForFunction(() => window.__race?.trialGuideEnabled === true);
  await page.getByRole("button", { name: "타임 트라이얼 시작" }).click();
  await page.evaluate(() => {
    const race = window.__race;
    if (race.phase !== "lights") throw new Error(`Expected start lights, got ${race.phase}`);
    cancelAnimationFrame(race.raf);
    // Software rendering can run below 1 FPS; advance the real fixed-step start clock.
    for (let i = 0; i < 4000 && race.phase === "lights"; i++) race.step(0.002);
    race.emitHud();
  });
  await page.getByRole("button", { name: "기록 세션 끝내기" }).waitFor({ timeout: 45_000 });
  await page.keyboard.down("KeyD");
  await page.waitForFunction(() => window.__race?.input.drs === true);
  assert.equal(await page.evaluate(() => window.__race.input.steer), 0, "the DRS key does not steer");
  await page.keyboard.up("KeyD");
  const result = await page.evaluate(() => {
    const race = window.__race;
    cancelAnimationFrame(race.raf);
    // Verify scene state without submitting another expensive software-rendered frame.
    race.renderer.render = () => {};
    const p = race.player, L = race.track.length;
    // Controlled trajectory exercises the real lap clock, clean-lap recording and wraps.
    race.stepPlayer = (car, dt) => { car.s += 68 * dt; car.v = 68; car.d = 0; car.psi = 0; };
    for (let i = 0; i < 200_000 && p.laps < 2; i++) race.step(0.002);
    const first = race.getTrialBest();
    if (!first) throw new Error("Clean lap was not captured");
    race.resetCar();
    for (let i = 0; i < 100_000 && p.laps < 3; i++) race.step(0.002);
    // Move into the next valid lap and slightly off the recorded path to expose the mesh.
    for (let i = 0; i < 800; i++) race.step(0.002);
    p.d = 2;
    race.render(0.016);
    race.emitHud();
    const ghost = race.scene.getObjectByName("Personal best ghost");
    return { laps: p.laps, onlyPlayer: race.cars.length === 1, visible: ghost.visible, close: Math.abs(p.s - 3 * L - 68 * 1.6) < 1, unchanged: race.getTrialBest() === first, stored: !!localStorage.getItem("airgrid.trial.trace.v1.monza") };
  });
  assert.deepEqual(result, { laps: 3, onlyPlayer: true, visible: true, close: true, unchanged: true, stored: true });
  await page.getByRole("button", { name: "기록 세션 끝내기" }).click();
  await page.evaluate(() => window.__race.emitHud());
  await page.getByRole("button", { name: "최고 랩 지도 리플레이" }).click();
  const slider = page.getByRole("slider", { name: /재생 위치/ });
  await slider.focus();
  await slider.press("End");
  assert.ok(Number(await slider.inputValue()) > 20, "keyboard reaches end of the replay");
  await page.getByRole("button", { name: "재생", exact: true }).click();
  await page.getByRole("button", { name: "일시정지", exact: true }).click();
  await page.reload();
  await page.getByText("이 브라우저에 저장한 타임 트라이얼 최고 랩과 달려요.").waitFor({ timeout: 90_000 });
  assert.deepEqual(errors, []);
  console.log("Graphics retry, DRS, clean-lap ghost, reset invalidation, map replay and reload persistence passed");
} finally { await browser.close(); }
