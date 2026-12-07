// Browser E2E verification for HUD layout, removed status cards, audio settings,
// touch-pad hit sizes, multi-touch independence, pointercancel, blur release, and screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const baseUrl = process.env.F1_DEV_URL || "http://localhost:5173";
const shotDir = process.env.F1_SHOT_DIR || "/tmp/opencode/f1-verify";

await mkdir(shotDir, { recursive: true });

const browser = await chromium.launch({
  args: [
    "--autoplay-policy=no-user-gesture-required",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});

const overlap = (a, b, tol = 2) =>
  a.left < b.right - tol &&
  a.right > b.left + tol &&
  a.top < b.bottom - tol &&
  a.bottom > b.top + tol;

try {
  // 1. Home screen: desktop & mobile, audio button removed from start header, settings preserved
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(baseUrl, { waitUntil: "networkidle" });

    // No top-level visible sound toggle button on start screen (audio pause/volume stays collapsed in settings)
    const soundBtns = page.locator('button[aria-label="배경 음악 끄기"], button[aria-label="배경 음악 켜기"], button:has-text("소리 켜기"), button:has-text("소리 끄기")');
    const count = await soundBtns.count();
    for (let i = 0; i < count; i++) {
      assert.equal(await soundBtns.nth(i).isVisible(), false, "start screen must not show a visible sound toggle button");
    }

    // Collapsible audio settings exists and reveals volume slider + pause/resume button
    const audioDetails = page.locator("details", { hasText: "오디오 설정" });
    assert.equal(await audioDetails.count(), 1, "audio settings section exists");
    await audioDetails.locator("summary").click();
    const volumeSlider = page.getByLabel("전체 음량");
    await volumeSlider.waitFor({ state: "visible" });
    await volumeSlider.fill("65");
    await volumeSlider.dispatchEvent("change");
    assert.equal(await page.evaluate(() => Number(localStorage.getItem("airgrid.volume")).toFixed(2)), "0.65");
    await audioDetails.locator("summary").click(); // collapse back for clean screenshot

    // Silverstone 2024 and Silverstone Movie both present with honest 2024 labeling
    const bodyText = await page.locator("body").innerText();
    assert.ok(bodyText.includes("실버스톤"), "Silverstone circuit present");
    assert.ok(bodyText.includes("실버스톤 · F1 더 무비"), "Silverstone Movie theme present");

    await page.screenshot({ path: `${shotDir}/home-desktop.png` });
    assert.deepEqual(errors, [], "no desktop home page errors");
    await page.close();

    // Mobile home screenshot
    const mPage = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mPage.goto(baseUrl, { waitUntil: "networkidle" });
    await mPage.screenshot({ path: `${shotDir}/home-mobile.png` });
    await mPage.close();
  }

  // 2. Race HUD & Touch controls across Desktop, iPad Landscape, Mobile Landscape, Mobile Portrait
  const viewports = [
    { name: "desktop", width: 1280, height: 800, isMobile: false, hasTouch: false },
    { name: "ipad-landscape", width: 1180, height: 820, isMobile: true, hasTouch: true },
    { name: "mobile-landscape", width: 768, height: 430, isMobile: true, hasTouch: true },
    { name: "mobile-portrait", width: 390, height: 844, isMobile: true, hasTouch: true },
  ];

  const results = [];

  for (const vp of viewports) {
    const page = await browser.newPage({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (/Shader Error|INVALID_FRAMEBUFFER_OPERATION|Framebuffer is incomplete/.test(m.text())) errors.push(m.text());
    });

    await page.goto(
      `${baseUrl}/race/monza?control=keyboard&radio=0&metrics=1&tod=14:30&weather=rain`,
      { waitUntil: "domcontentloaded" },
    );
    await page.waitForFunction(() => Boolean(window.__race), null, { timeout: 90000 });
    await page.evaluate(() => cancelAnimationFrame(window.__race.raf));
    await page.getByRole("button", { name: "출발 신호 받기" }).click();

    // Advance straight through lights to racing so we test real racing HUD & touch pads deterministically
    await page.evaluate(() => {
      const r = window.__race;
      cancelAnimationFrame(r.raf);
      let n = 0;
      while (r.phase !== "racing" && n++ < 4000) r.step(0.002);
      // Accelerate briefly so speed shows a realistic non-zero km/h number
      r.input.auto = false;
      r.input.throttle = 1;
      for (let i = 0; i < 600; i++) r.step(0.002);
      r.input.throttle = 0;
      r.render(0.016);
      // Force immediate HUD emission so DOM matches latest simulation state
      r.emitHud();
    });
    await page.waitForSelector('[data-testid="touch-ArrowLeft"]', { timeout: 10000 });
    await page.waitForTimeout(100);

    // Verify HUD layout: ranking board + minimap beside it + pure numeric speed underneath
    const layout = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const speedEl = document.querySelector('[data-testid="hud-speed"]');
      const ranking = rect('[data-testid="hud-ranking"]');
      const minimap = rect('[data-testid="hud-minimap-group"] canvas');
      const speed = rect('[data-testid="hud-speed"]');
      const leftCluster = rect('[data-testid="hud-left-cluster"]');
      const leftBtn = rect('[data-testid="touch-ArrowLeft"]');
      const rightBtn = rect('[data-testid="touch-ArrowRight"]');
      const brakeBtn = rect('[data-testid="touch-ArrowDown"]');
      const gasBtn = rect('[data-testid="touch-ArrowUp"]');
      const drsBtn = rect('[data-testid="touch-DRS"]');
      const damageBox = rect('[aria-label="차량 및 타이어 상태"]');
      const pitBtn = (() => {
        const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes("피트 인"));
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      })();
      return {
        speedText: speedEl?.textContent?.trim() ?? "",
        bodyText: document.body.innerText,
        ranking,
        minimap,
        speed,
        leftCluster,
        leftBtn,
        rightBtn,
        brakeBtn,
        gasBtn,
        drsBtn,
        damageBox,
        pitBtn,
      };
    });

    // Assertions on HUD content
    assert.ok(layout.ranking, `${vp.name}: ranking board visible`);
    assert.ok(layout.minimap, `${vp.name}: minimap visible`);
    assert.ok(layout.speed, `${vp.name}: speed readout visible`);
    assert.match(layout.speedText, /^\d+$/, `${vp.name}: speed shows digits only (got "${layout.speedText}")`);
    assert.ok(layout.minimap.left >= layout.ranking.right - 2, `${vp.name}: minimap sits to the right of ranking board`);
    assert.ok(Math.abs(layout.minimap.top - layout.ranking.top) < 24, `${vp.name}: minimap aligned beside ranking top`);
    assert.ok(layout.speed.top >= layout.minimap.bottom - 4, `${vp.name}: speed sits directly below minimap`);

    // Removed 3 status UIs must NOT appear during driving (even in rain!)
    assert.ok(!layout.bodyText.includes("추천"), `${vp.name}: tire recommendation UI removed`);
    assert.ok(!layout.bodyText.includes("열림 · 최고 속도"), `${vp.name}: DRS status text removed`);
    assert.ok(!layout.bodyText.includes("사용 가능 ·"), `${vp.name}: DRS recommendation text removed`);
    assert.ok(!layout.bodyText.includes("무전 꺼짐"), `${vp.name}: radio status UI removed`);
    assert.ok(!layout.bodyText.includes("말하세요 · 박스 박스"), `${vp.name}: radio prompt chip removed`);

    // Core retained UI: pit button & vehicle/tire damage box & touch controls
    assert.ok(layout.damageBox, `${vp.name}: vehicle/tire state retained`);
    assert.ok(layout.pitBtn, `${vp.name}: pit button retained`);
    for (const [k, r] of Object.entries({
      leftBtn: layout.leftBtn,
      rightBtn: layout.rightBtn,
      brakeBtn: layout.brakeBtn,
      gasBtn: layout.gasBtn,
      drsBtn: layout.drsBtn,
    })) {
      assert.ok(r, `${vp.name}: ${k} visible`);
      assert.ok(r.width >= 44 && r.height >= 44, `${vp.name}: ${k} meets >=44px touch target (${Math.round(r.width)}x${Math.round(r.height)})`);
      assert.ok(r.right <= vp.width + 2 && r.bottom <= vp.height + 2 && r.left >= -2 && r.top >= -2, `${vp.name}: ${k} stays within viewport`);
    }

    // Check touch pads don't overlap each other or top-right HUD
    assert.ok(!overlap(layout.leftBtn, layout.rightBtn), `${vp.name}: left/right pads do not overlap`);
    assert.ok(!overlap(layout.brakeBtn, layout.gasBtn), `${vp.name}: brake/gas pads do not overlap`);
    assert.ok(!overlap(layout.drsBtn, layout.gasBtn), `${vp.name}: DRS/gas pads do not overlap`);
    assert.ok(!overlap(layout.drsBtn, layout.damageBox), `${vp.name}: DRS pad does not overlap damage/tire HUD`);
    assert.ok(!overlap(layout.drsBtn, layout.pitBtn), `${vp.name}: DRS pad does not overlap pit button`);

    // 3. Multi-touch + pointercancel + blur release verification (run on ipad-landscape)
    if (vp.name === "ipad-landscape") {
      const touchCheck = await page.evaluate(async () => {
        const wait = () => new Promise((r) => setTimeout(r, 40));
        const left = document.querySelector('[data-testid="touch-ArrowLeft"]');
        const gas = document.querySelector('[data-testid="touch-ArrowUp"]');
        const drs = document.querySelector('[data-testid="touch-DRS"]');
        const fire = (el, type, pointerId) =>
          el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: "touch", button: 0 }));

        // Simultaneous press: Left (pointer 1) + Gas (pointer 2)
        fire(left, "pointerdown", 1);
        fire(gas, "pointerdown", 2);
        await wait();
        const bothHeld = {
          left: left.getAttribute("aria-pressed"),
          gas: gas.getAttribute("aria-pressed"),
          steerNeg: window.__race.input.steer < 0,
          throttle: window.__race.input.throttle,
        };

        // Release only pointer 1 (Left); Gas (pointer 2) MUST stay held
        fire(left, "pointerup", 1);
        await wait();
        const afterLeftUp = {
          left: left.getAttribute("aria-pressed"),
          gas: gas.getAttribute("aria-pressed"),
          throttle: window.__race.input.throttle,
        };

        // Pointercancel on pointer 2 MUST release Gas immediately
        fire(gas, "pointercancel", 2);
        await wait();
        const afterCancel = {
          left: left.getAttribute("aria-pressed"),
          gas: gas.getAttribute("aria-pressed"),
          throttle: window.__race.input.throttle,
        };

        // Press both again, then trigger window blur -> MUST release ALL held keys
        fire(left, "pointerdown", 3);
        fire(gas, "pointerdown", 4);
        await wait();
        window.dispatchEvent(new Event("blur"));
        await wait();
        const afterBlur = {
          left: left.getAttribute("aria-pressed"),
          gas: gas.getAttribute("aria-pressed"),
          throttle: window.__race.input.throttle,
        };

        // Toggle DRS touch button -> sets DRS flag
        drs.click();
        await wait();
        const drsPressed = { attr: drs.getAttribute("aria-pressed"), input: window.__race.input.drs };
        drs.click();
        await wait();
        const drsReleased = { attr: drs.getAttribute("aria-pressed"), input: window.__race.input.drs };

        return { bothHeld, afterLeftUp, afterCancel, afterBlur, drsPressed, drsReleased };
      });
      assert.deepEqual(touchCheck.bothHeld, { left: "true", gas: "true", steerNeg: true, throttle: 1 }, "simultaneous steering + gas held");
      assert.deepEqual(touchCheck.afterLeftUp, { left: "false", gas: "true", throttle: 1 }, "releasing left keeps gas held");
      assert.deepEqual(touchCheck.afterCancel, { left: "false", gas: "false", throttle: 0 }, "pointercancel releases gas");
      assert.deepEqual(touchCheck.afterBlur, { left: "false", gas: "false", throttle: 0 }, "window blur releases all pads");
      assert.deepEqual(touchCheck.drsPressed, { attr: "true", input: true }, "touch DRS toggles on");
      assert.deepEqual(touchCheck.drsReleased, { attr: "false", input: false }, "touch DRS toggles off");
    }

    await page.screenshot({ path: `${shotDir}/race-${vp.name}.png`, timeout: 90000, animations: "disabled" });
    assert.deepEqual(errors, [], `${vp.name}: zero page/shader errors`);
    results.push({
      viewport: vp.name,
      speedText: layout.speedText,
      leftPad: `${Math.round(layout.leftBtn.width)}x${Math.round(layout.leftBtn.height)}`,
      gasPad: `${Math.round(layout.gasBtn.width)}x${Math.round(layout.gasBtn.height)}`,
      drsPad: `${Math.round(layout.drsBtn.width)}x${Math.round(layout.drsBtn.height)}`,
    });
    await page.close();
  }

  // 4. Silverstone Movie (2024-based) race screen check with generous timeout for GLB load
  {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${baseUrl}/race/silverstone-movie?control=keyboard&radio=0&metrics=1&q=perf&tod=18:35&weather=clear`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__race), null, { timeout: 120000 });
    await page.evaluate(() => {
      const r = window.__race;
      cancelAnimationFrame(r.raf);
      r.render(0.016);
      r.emitHud();
    });
    await page.screenshot({ path: `${shotDir}/silverstone-movie-grid.png`, timeout: 90000, animations: "disabled" });
    await page.getByRole("button", { name: "출발 신호 받기" }).click();
    await page.evaluate(() => {
      const r = window.__race;
      cancelAnimationFrame(r.raf);
      let n = 0;
      while (r.phase !== "racing" && n++ < 4000) r.step(0.002);
      r.input.auto = false;
      r.input.throttle = 1;
      for (let i = 0; i < 500; i++) r.step(0.002);
      r.input.throttle = 0;
      r.render(0.016);
      r.emitHud();
    });
    await page.waitForSelector('[data-testid="touch-ArrowLeft"]', { timeout: 10000 });
    await page.waitForTimeout(100);
    await page.screenshot({ path: `${shotDir}/silverstone-movie-race.png`, timeout: 90000, animations: "disabled" });
    assert.deepEqual(errors, [], "silverstone-movie: zero page errors");
    await page.close();
  }

  console.log("HUD & touch E2E checks passed:", JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
