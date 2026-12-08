// Production-build WebGL smoke test: TypeScript alone cannot detect GLSL failures.
import assert from "node:assert/strict";
import { chromium } from "playwright";
const base = process.env.F1_TEST_URL ?? "http://127.0.0.1:4173/fakef1ggya/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
try {
  for (const [circuit, weather, tod] of [["shanghai", "clear", "12"], ["silverstone", "rain", "21:30"]]) {
    const page = await browser.newPage({ viewport: { width: 640, height: 400 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => {
      if (/Shader Error|VALIDATE_STATUS false|shader.*compilation failed|INVALID_FRAMEBUFFER_OPERATION|Framebuffer is incomplete/i.test(m.text())) errors.push(m.text());
    });
    try {
      await page.route("**/api/**", route => route.fulfill({ status: 503 }));
      await page.routeWebSocket(/^wss?:/, socket => socket.close());
      await page.goto(new URL(`race/${circuit}?mode=practice&control=keyboard&radio=0&metrics=1&tod=${tod}&weather=${weather}`, base).href, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__race?.performanceTiming.frames >= 2, null, { timeout: 120000 });
      const result = await page.evaluate(() => {
        const race = window.__race;
        cancelAnimationFrame(race.raf);
        const roads = [];
        race.scene.traverse(mesh => { if (mesh.name === "Road section" && mesh.isMesh) roads.push(mesh); });
        if (!roads.length || !roads.every(mesh => mesh.visible && mesh.material.map && mesh.geometry.getAttribute("lineOffset"))) throw new Error("Asphalt road sections/material missing");
        race.render(1 / 30);
        const programs = race.renderer.info.programs ?? [];
        return { count: programs.length, bad: programs.filter(p => p.diagnostics?.runnable === false).length };
      });
      assert(result.count > 0, "GPU compiled material programs");
      assert.equal(result.bad, 0, "No failed WebGL shader programs");
      assert.deepEqual(errors, [], circuit + " browser render errors");
      console.log(circuit, weather, result);
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
