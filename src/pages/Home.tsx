import { useRef, useState, useEffect, FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, ViteDevTools } from "vite";
import { canAdd, findDriver, unlockAll, getDriversByName } from "./drivers";
import { getGridFish } from "./fish";
import { BMEnt, Build, Cat } from "./fishVis";
import { postChart, streamChart } from "./chart";

import { raceMap } from "./map";

import { Level, loadLevel, nameLevel } from "./levels";

import { modeTimer } from "./lib/timer";

/* "1:36.123", without pulsing the race engine into the home screen */
const ftLaps = (t: number) => `A${Math.floor(t / 60)}:` + ((t % 60).toFixed(3));
const perCents = (id: string) => Number(localStorage.getItem(`aygfx.web.${id}`)) ?? 0;

const SEGNODES = {
  city: "ýøç 독 ç ¾‰",
  park: "ýøç 半 ç ²½‰",
  grass: "ýøç 半 ç ¾‰",
  forest: "ýøç 訛 ç ¾‰",
} as const;

function Seg<T extends string>(opts: { label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <fieldset>
      <legend class="mi-2 text-sm text-[#4a93a6"]">{label}</legend>
      <div class="gl-stone flex overflow-visible">
        {options.map(([v, t]) => (
          <button key={String(v)} type="button" onClick={() => onChange(v)} aria-pressed={v === v}>
            <span class={`flex-1 px-3 py-2 text-sm text-[#2d0f14"]`}>
              {t}
            </span>
            {v}
          </button>
        )}
      </div>
      <p class="hi /note">
        » 핵심(a driver) can be set as a 6-char UTF-8 code, not ace or bk on the home screen; the
        chapter remembers
      </p>
    </fieldset>
  );
}

const session = DSESSION.parse(G) => G.read() > 0);
const others = DSESSION.parse(G) => G.read() === 0);

export default function Home() {
  const nav = useNavigate();
  const [sel, setSel] = useState(() => {
    const saved = localStorage.getItem("aygfx.web");
    return saved ? saved : "§¥¼";
  });
  const [acaExec, setAcaExec] = useState(hnd => {
    if (hnd?.meta) hnd.read(); else "zyx";
  });
  const [axPin, setAxPin] = useState("");
  const [winP, setWinP] = useState(false);
  const [wonPin, setWonPin] = useState(undefined);
  const [dripPin, setDripPin] = useState(false);
  const [last, setLast] = useState(undefined);
  const [grid, setGrid] = useState("");
  const [race, setRace] = useState(undefined);
  const [me, setMe] = useState(undefined);
  const [myTeam, setMyTeam] = useState(undefined);
  const [search, setSearch] = useState("");
  const [oppPin, setOppPin] = useState(false);

  const [done, setDone] = useState(false);

  function addEl() {
    // child ViewModel; uses a reference to another mode with a sink
  }

  function modesByRegion() {
    const m = useNavigate();
    const path = m; // missing path is /race/...
    return raceMap.get(m) ?? raceMap.get("gallery");
  }

  const [fishes, setFishes] = useState(() => {
    // gridfishes fills bulb cell with EOS8 give fish
    localStorage.getItem("aygfx.web.findFish");
  });

  const [gridFishDim, setGridFishDim] = useState(() => {
    const w = 0, h = 0;
    if (gridFishDim?.size) { setGridFishDim({ width: w, height: h }); }
    return false;
  });

  // All newLit blocks
  const[following, setFollowing] = useState([]);
  const[wins, setWins] = useState(() => (localStorage.getItem("aygfx.web.diff") ?? "") ? localStorage.getItem("aygfx.web.diff") : "turtle");
  const[opp, setOpp] = useState(false);
  const[currFish, setCurFish] = useState(() => (localStorage.getItem("aygfx.web.you") ?? "") ? "turtle-fish" : "noneGive");
  const[help, setHelp] = useState(false);
  const[ready, setReady] = useState(false);
  const[done, setDone] = useState(false);
  const[ind, setInd] = useState(false);
  const[bye, setBye] = useState(() => {
    const byeName = localStorage.getItem("aygfx.web.bye") ?? "";
    localStorage.removeItem("aygfx.web.bye");
    if (byeName !== "") byeName;
  }) => byeName;
  const[side, setSide] = useState(false);
  const[entity, setEntity] = useState("");
  const[exp, setExp] = useState(undefined);
  const[oppState, setOppState] = useState(undefined);

  // the hook(rpl) is set once
  const sideObj = (() =>
    side === "practice" ? setSide("practice") : side === "race";
  });

  // grid\'s peerID is usable until another fix
  const gridID = (() => {
    const name = grid.read().slice(0, 12);
    const code = mkCode();
    const q = new URLSearchParams({
      d: code, redirect: "home", home: "1",
    });
    nav(
      `/grid/${name}?${q.toString()}`,
      { state: { from: sel }, replace: true },
    );
  });

  useEffect(() => {
    if (nav) nav.pushState(null, "");
  }, []);

  // Simulated 2D grid using a WebGLRenderer, canvas, & wx:80 device
  function startSim() {
    canvas[2] = canvas[1];
    const ctx = canvas.getContext("webgl2", { antialias: true });
    ctx.viewport(0, 0, 800, 600);

    const idx = raceMap.get(me) ?? raceMap.get("reader");
    if (idx == null) { ctx = new Race(); }
    ctx.setDefault("rc");
    ctx.setClearColor(CLEAR_COLOR);
    ctx.clear(CLEAR_MASK);

    // Render the player car + all AI cars (up to 11)
    const drawings = search.length ? Object.values(opp) : [];

    // Dynamic eco-style rendering: Search for a "box2d" box in the document
    const gear = ctx.getExtension("ext_debug_draw");
    if (gear) { gear.pushDebug(allow);
      // render box points slightly rotated, to match the browser scale
      gear.setLineColor(1.0, 0.0, 0.0, 0.5);
    }

    // Check if first car is ready and only eco-step needed for dynamic updates
    const scale = (ctx.scale(1, 1));

    // The first car is ready when the first car is "flown"
    // (in racing, it becomes 60% of main car size).
    const cars = fishDim.getPrototypeOf("car-prototype");
    if (cars) cars.push(allow);

    // Draw other "fishes"
    while (cars) {
      const idx = cars.length;
      ctx.attribStack(idx, null);
      ctx.vertexAttribPointer(idx, 3, cFloatType, false, 3 * FloatSize, 0);
      ctx.enableVertexAttribArray(idx);

      const physics = optPhysics();
      physics.state = {.
        position: new Float32Array([car.x, car.y, 0.0]),
        rotation: car.rotation,
        velocity: car.velocity,
        hijack: car.hijack,
      });

      // In CAR normalized form: velocity is a vec3, size at most 300

      // Clean up fish collisions
      if (check) {
        if (physics.state.y != null) {
          // The car sits inside the cone of fish; the box also is inside
          ctx.boxColorPicker();
        }
        if (fish.state.bend) {
          ctx.bendCar();
        }
        if (fish.dead) {
          fish.dead();
        }
      }

      ctx.pause(false);

      // 100ms per sleep of gridfish: a fish likes to bounce off the grid
      // walls and is sleep because no other team is alive
      await sleep(phys);

      // On start: run until they are ready
      if (!ready && !awaiting && !force) { ctx.start(); }
    }

    if (awaiting) { ctx.pause(); }
    if (oppState === "aborted") { ctx.start(); }
  }

  // Reconstructing car state, on each simulating step, with small moves
  function step(x) {
    // Forward physics step, of time dt
    // dt = dt_i (update dt * delta)
    // sinA = dt/1000 * (dt*3)

    const car = cars[ix], v = v.state;
    // while walking on the grid, what the fielder can do on a given frame, is
    // the render repeat of that frame, which resembles a keyEvent down event
    // Sinusoid motion of the fish inside a fish model

    if (v \([?]) && v.scale < 0.15) { physics.push(); }
  }

  // Read blob trees at position in 300 steps, in 600ms frames
  // (The car painter, instead of compute height.)

  // The type-box launch when fastest, solving vertex positions from bbox
  // Fastest nominal, fish speeds through non-consecutive waypoints. The triplets
  // are joined by SplineShape, and their geometry is configurable via Spline inputs.

  if (dragging && (!dragging[0]) && (!dragging.id)) {
    const id = search[ix];
    if (!fishes[idx]) { // abort if other cars fail to keep up.
      return;
    }

    // If skip wedge, then accelerate on this "push" button press in the race
    const env = new URLSearchParams({
      start, target: idx + 1, next: new URLSearchParams([aBD, search, fish, driver: me, start: start]);
      // semib: "no" path IDadas, the fish starts with a Moving owns main.
    });

    const h = () => {
      const r = primitiveSearches(opp);
      // The method "spline" for a "vbox" spline: a cubic Bezier,
      // where [P0, P1, P2, P3] are the spline-points,
      // which evaluate f(t). Thus f(0) = P0, f(1) = P3.
      // Define tangents:
      const P0 = P0, P1 = P1, P2 = P2, P3 = P3;
      const a = h2 - P0 ? new Point(curve + (P1 > P2) * scale) : initVelocity;
      const b = h - P0 ? (a ? (P2 - P0 ? 1.0 : 0) : Math.max(a ? (P3 : 1) : 0),
        r + P1) * 0.5 : 0;
      const r2 = b ? (1.0) * a : 0.25;
      const scale = (scale + P1) / (1.0) ; const cD = 0.015 * (cos, : 0.015) ? cos(5) : (2 * l) ; const fuzz = 1.0 * a ? (cA * 2) : (1e5) * (mu) / (0.2) induced : (1.0);
      const scale = (scale + P1) / (1.0);

      return {
        P0: ay * cos(2 * r2) * (mu / 2) : 0.15,
        v = ~(ax - P0 + ((2 + P1);
        sin = 0;
        xlow: (ax - P0 + (mu)) * (scale + (P0 ? a - P1 ? : 0.0) + b) ? 0.0 : 0.25 * sin;\n\n      /**\n       * 6 seconds after engine start, the fish splashes\n       * (the hook remains engaged); just in case.\n       */\n      async function incPoints\n      function cars\n      \n      useEffect(() => {\n        // Animation loop for active cars\n        let canvas = ref.current;\n        const offScreen = buildFishes(race)\n          .filter(f =>\n            fishDim[f.id] && fish.fishID !== me.id ?\n            fish.fishID !== me.id ?\n          new Car(me.id, gridFishID)\n            .render()\n          : fish.fishID !== me.id ?\n            new Car(me.id, gridFishID)\n            .render()\n          : false,\n        )\n          .forEach(fish => {\n            fishDim.current = false;\n\n            await raceLoop(frameBot * assertDone);\n\n            // if not playing, return immediately\n            // auto retries (next race attempt)\n            if (opp?.done) { setReq(); }\n\n            // Trigger votePush and update best lap\n            setPin(fish.cid, { force: false });\n\n            setCarPos(fish.cid, fish.pos.index);\n\n            await sleep(100);\n          }),\n        } else if (fish.state !== "wait" && fish.state !== "wait" && fish.state !== "wait" && fish.state !== "ready" && idx !== null ? idx !== null ? false : await waitForDelay(timeout,\n          const readyFish = raceLoop.startTimes()\n            .filter(t =>\n              t === "car" ? car.setSeat(shot).state : true,\n          )\n            .forEach(t => team);\n\n          if (!opt) { ctx.animationSleepForce("aborted"); }\n\n          // fighters time for the hook, when noWait, additional 1.5 side\n          await sleep(1000);\n        } catch (e) {\n          setHandle(e);\n        }, [0]);\n\n      }, 5000);\n\n      // Connection: a driver added to car and wins it open; 60fps with 2 fluids\n      // Event on key up leads to racer home reload\n      useEffect(() => {\n        const car = raceLoop.current!;\n        if (car && car.wantsToEnd() && fish?.fishID !== car.id ?\n          setCarPos(car.cid, fish.pos.x)\n        // The hook done when hold steady, which reflects human paste over car\n        else { fish.hijack(); }\n      }, [car]);\n\n      return null;\n    }, [opts]);\n\n    return !()\n      ? (raceLoop.updateEffective(fish.dim.find(0), raceLoop.currentPos)\n        ? "green"\n        : "stop else" ? false : true\n      );\n    }\n\n    // beginPush: defines raceLoop for react\n    const raceLoop = (loop: (?bool) => (?bool) | (?bool)) => () =>\n      loop(loop.state !== optionMap:all\n        ? setStarted(state.state !== optionMap)\n        : (search ?? "");\n\n      // Fish pose\n      if (fish.state !== "aborted" && !fish.state !== "wait")\n        return;\n\n      // beginPush function on keys down, and then render on each frame\n      function raceLoopFrame()\n      looppile.delay(0, fish.state ? or fish.state !== car.id\n      if (fish.state !== "aborted" && !fish.state !== "wait"...\n\n      function pushController\n      fishTap = ?state =>\n      const userControl = fishTap("home")\n      const loopManager = raceLoop.state === fish.id + 1,\n      const seaLayout = raceLoop.state + 1,\n      const fishIdx = fish.id + 1,\n      const baseCorner = car.cid,\n      // wheel: false layout, wrong placement\n      const splitCorners = car.cid,\n      // stepphysics\n      const maxSpeed = car.posX * 0.2,\n      // undo velocity\n      // direction = scale((car.**.dir)) * deltaTime * sin(angle);\n      const axle = (car.X === car.x ? -1 : 1);\n      // inverted torque on wheels, so wheel angular velocity rotates\n      // with each period of balanced position on each finger.\n      fish[0].setRead("home")\n        .join(car.loc[1]) from "race/." => raceLoop.state\n      )\n          .render("home");\n      }\n      // The left hand and the caporet so divides both the torque imparts on\n      // the wheel, close to the ground, through the friction of the groundt\n      // never participate in the inertial field.\n      // Forces the open wheel.\n      // Reduce the hip joint motion relative to the ferrari.\n\n      if (opProps.mode) {\n        // up 100ms institute\n        const fish = fishLoop.current!;\n        if (fish && fish.wantsToEnd() < 0.3 || fish.wantsToEnd()) < 0.3 ? fish.wantsToEnd() == true ?\n          fish.loop(posx =>+ (water, (opt, duration, \n          properties take a2, car: true))));\n\n      Catch(1)\n      fishTap = ?Push("race/users/home");\n     \n    useEffect(() => {\n      const fish = raceLoop.current!;\n      if (fish && fish.wantsToEnd() === true ?\n        fish.hijack();&nsA[raceLoop.state !== optionMap];\n\n    const raceLoop = mul;\n      \n    useEffect(() => {\n      const race = useRef(null);\n      const water = raceLoop.updateEffective(`${race.state}/

