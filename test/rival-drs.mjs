import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";

// Import the real stepAI without allocating a renderer or mocking any vehicle dynamics.
globalThis.document = new EventTarget();
globalThis.window = new EventTarget();
if (!globalThis.navigator) globalThis.navigator = {};
const server = await createServer({ configFile: false, appType: "custom", server: { middlewareMode: true, ws: false } });
try {
  const { Race } = await server.ssrLoadModule("/src/game/engine.ts");
  const { Track } = await server.ssrLoadModule("/src/game/track.ts");
  const { findCircuit } = await server.ssrLoadModule("/src/game/circuits.ts");
  const raw = JSON.parse(await readFile(new URL("../src/game/tracks/monza.json", import.meta.url), "utf8"));
  const track = new Track(findCircuit("monza"), raw);
  const leader = { s: 0, d: 5, v: 50, pit: "none" };
  const rival = {
    v: 50, temp: 85, compound: "medium", wear: 0, pit: "none", react: 0, team: 0,
    dmg: { fl: 0, fr: 0, rw: 0 }, broken: {}, drsArm: -Infinity,
    pace: new Float32Array(track.vProfile.length).fill(90),
    style: "balanced", laneOff: 0, latV: 0, vd: 0, steer: 0, psi: 0, moveUntil: 0,
  };
  const race = Object.assign(Object.create(Race.prototype), {
    cars: [rival, leader], phase: "racing", raceTime: 90, track, practice: false,
    rainRate: 0, surfaceWater: 0, surfaceTemp: 30,
  });
  const L = track.length, zone = track.drsZones.reduce((best, z) => z.len > best.len ? z : best);
  const step = (s, gap = 120, targetV = 55) => {
    Object.assign(rival, { s, v: 50, d: 0, targetV });
    leader.s = s + gap;
    race.stepAI(rival, 0.002);
    assert.ok(Number.isFinite(rival.s + rival.d + rival.v));
    return rival.drs;
  };
  const secondLap = L + zone.a;
  step(zone.a - 90, 20);
  assert.equal(step(zone.a + 1), false, "locked on lap one even with a nearby car");
  assert.equal(step(secondLap + 1), false, "no permission from the previous lap");
  step(secondLap - 90, 51);
  assert.equal(step(secondLap + 1), false, "51 metres at 50 m/s is over one second");
  step(secondLap - 90, 20);
  assert.equal(step(secondLap + 1), true, "earned at detection with an eligible lead car");
  assert.equal(step(secondLap + 1, 120, 45), false, "closes under braking");
  race.rainRate = 0.8;
  assert.equal(step(secondLap + 1), false, "wet weather clears the permission");
  race.rainRate = 0;
  assert.equal(step(secondLap + 1), false, "cannot resume mid-zone after rain");
  step(secondLap - 90, 20);
  rival.broken.rw = true;
  assert.equal(step(secondLap + 1), false, "broken rear wing blocks DRS");
  console.log("AI DRS: first lap, one-second detection, braking, rain and broken rear wing passed");
} finally { await server.close(); }
