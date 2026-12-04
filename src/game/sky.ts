import * as THREE from "three";

// Local time of day for a race: a random start between morning and night that keeps moving during the race.

export const CLOCK_SPEED = 20; // game seconds per real second (a 5-minute race spans about 1h40)
export const START_MIN = 7, START_MAX = 22;

export function randomStartHour() {
  return START_MIN + Math.round(Math.random() * (START_MAX - START_MIN) * 6) / 6;
}

export function parseHour(v: string | null): number | null {
  if (!v) return null;
  const m = /^(\d{1,2})(?::?(\d{2}))?$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]) + Number(m[2] ?? 0) / 60;
  return h >= 0 && h < 24 ? h : null;
}

export function fmtClock(h: number) {
  const t = ((h % 24) + 24) % 24;
  const hh = Math.floor(t), mm = Math.floor((t - hh) * 60);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function partOfDay(h: number) {
  const t = ((h % 24) + 24) % 24;
  if (t < 5) return "한밤";
  if (t < 7.5) return "새벽";
  if (t < 11) return "아침";
  if (t < 16) return "한낮";
  if (t < 18) return "오후";
  if (t < 20) return "해 질 녘";
  return "밤";
}

// Starting conditions and their visual presets.
// cover: share of the sky under cloud; rain: 0 dry .. 1 heavy; grip/brake: what the wet road leaves.
export type Weather = "clear" | "cloudy" | "overcast" | "drizzle" | "rain";
export const WEATHER: Record<Weather, { name: string; icon: string; cover: number; rain: number; grip: number; brake: number; note: string }> = {
  clear: { name: "맑음", icon: "☀", cover: 0.18, rain: 0, grip: 1, brake: 1, note: "마른 노면" },
  cloudy: { name: "구름 많음", icon: "⛅", cover: 0.6, rain: 0, grip: 1, brake: 1, note: "마른 노면" },
  overcast: { name: "흐림", icon: "☁", cover: 1, rain: 0, grip: 1, brake: 1, note: "마른 노면 · 조금 어두워요" },
  drizzle: { name: "약한 비", icon: "🌦", cover: 1, rain: 0.45, grip: 0.93, brake: 0.94, note: "조금 젖은 노면 · 미끄러워요" },
  rain: { name: "많은 비", icon: "☂", cover: 1, rain: 1, grip: 0.84, brake: 0.86, note: "젖은 노면 · 미끄러워요" },
};
export const WEATHERS: Weather[] = ["clear", "cloudy", "overcast", "drizzle", "rain"];

// desert circuits rarely see rain; `not` rerolls into something different from what is showing
export function randomWeather(desert = false, not?: Weather): Weather {
  const odds: [Weather, number][] = desert
    ? [["clear", 0.62], ["cloudy", 0.24], ["overcast", 0.08], ["drizzle", 0.04], ["rain", 0.04]]
    : [["clear", 0.34], ["cloudy", 0.27], ["overcast", 0.16], ["drizzle", 0.12], ["rain", 0.16]];
  const pool = odds.filter(([w]) => w !== not);
  let r = Math.random() * pool.reduce((s, [, p]) => s + p, 0);
  for (const [w, p] of pool) if ((r -= p) <= 0) return w;
  return pool[0][0];
}

export function parseWeather(v: string | null): Weather | null {
  return v && (WEATHERS as string[]).includes(v) ? (v as Weather) : null;
}

// How thick the mist is while it rains: one race can be clear in the rain, the next hazier, the
// next properly foggy. Rolled when the rain arrives (not every frame), so the fog never flickers
// during a shower. 0 = no fog, 1 = thick fog with the far side of the circuit swallowed.
export function randomMist() {
  const r = Math.random();
  if (r < 0.2) return 0; // a clean wet race: rain without mist
  if (r < 0.5) return 0.45; // a light haze over the wet road
  if (r < 0.8) return 0.8; // proper fog: the next corner goes soft at the edges
  if (r < 0.93) return 1.05; // thick: the braking boards come out of the grey
  return 1.35; // a bank so dense the car ahead can disappear from view
}

// sun height in degrees: rises around 6:10, sets around 18:50, 64° at noon
export function sunElevation(h: number) {
  return 64 * Math.sin((Math.PI * (h - 6.2)) / 12.6);
}

type Key = {
  e: number;
  top: string; hor: string; fog: string;
  sun: string; sunI: number;
  hemiSky: string; hemiGround: string; hemiI: number;
  env: number; exposure: number; stars: number; lamps: number;
  fogNear: number; fogFar: number; cloud: string; cloudA: number; glow: string;
};

// colours keyed by sun elevation; everything in between is blended
const KEYS: Key[] = [
  // Night keeps a deep blue in the sky and a warm city glow on the horizon instead of going flat
  // black: the floodlights then have something to reflect off, which is what makes a night race
  // read as lit rather than merely dark.
  { e: -30, top: "#040a22", hor: "#262a4e", fog: "#141a33", sun: "#dfe6ff", sunI: 1.35, hemiSky: "#7d92d8", hemiGround: "#171822", hemiI: 0.72, env: 0.42, exposure: 1.2, stars: 1, lamps: 1, fogNear: 240, fogFar: 1700, cloud: "#2f3450", cloudA: 0.35, glow: "#120c1e" },
  { e: -9, top: "#0a1738", hor: "#4a3a6e", fog: "#232242", sun: "#d7ddff", sunI: 1.3, hemiSky: "#8494d2", hemiGround: "#1b1c26", hemiI: 0.74, env: 0.48, exposure: 1.18, stars: 0.9, lamps: 1, fogNear: 260, fogFar: 1800, cloud: "#463c5a", cloudA: 0.45, glow: "#4a2438" },
  { e: -3, top: "#1d3475", hor: "#ff9270", fog: "#8a6278", sun: "#ffb08a", sunI: 1.4, hemiSky: "#a49ad0", hemiGround: "#2e2830", hemiI: 0.78, env: 0.58, exposure: 1.12, stars: 0.25, lamps: 1, fogNear: 300, fogFar: 2100, cloud: "#f0a890", cloudA: 0.8, glow: "#ff7a3c" },
  { e: 4, top: "#34539c", hor: "#ffa05e", fog: "#d99a78", sun: "#ffad6a", sunI: 2.5, hemiSky: "#ffc49a", hemiGround: "#3e3a2c", hemiI: 0.8, env: 0.82, exposure: 1.05, stars: 0, lamps: 0.55, fogNear: 340, fogFar: 2400, cloud: "#ffcaa2", cloudA: 0.9, glow: "#ff8a40" },
  { e: 14, top: "#2f66c6", hor: "#d8e5f2", fog: "#d3dce4", sun: "#ffe2bd", sunI: 2.9, hemiSky: "#c8d8f6", hemiGround: "#4a5732", hemiI: 0.88, env: 0.95, exposure: 1.02, stars: 0, lamps: 0, fogNear: 380, fogFar: 2550, cloud: "#fff1e2", cloudA: 0.9, glow: "#ffb070" },
  { e: 40, top: "#2461c8", hor: "#b8d6f2", fog: "#c4d8ea", sun: "#fff4e4", sunI: 3.1, hemiSky: "#bcd8ff", hemiGround: "#4a5a32", hemiI: 0.92, env: 1, exposure: 1, stars: 0, lamps: 0, fogNear: 400, fogFar: 2600, cloud: "#ffffff", cloudA: 0.9, glow: "#ffd2a0" },
  { e: 70, top: "#2260c6", hor: "#b4d4f1", fog: "#c2d7ea", sun: "#fff8ee", sunI: 3.2, hemiSky: "#bcd8ff", hemiGround: "#4a5a32", hemiI: 0.95, env: 1, exposure: 1, stars: 0, lamps: 0, fogNear: 400, fogFar: 2600, cloud: "#ffffff", cloudA: 0.9, glow: "#ffe0b0" },
];

export type SkyState = {
  hour: number;
  elevation: number;
  dark: number; // 0 full daylight .. 1 night
  top: THREE.Color; hor: THREE.Color; fog: THREE.Color; sun: THREE.Color; hemiSky: THREE.Color; hemiGround: THREE.Color;
  cloud: THREE.Color; glow: THREE.Color;
  sunI: number; hemiI: number; env: number; exposure: number; stars: number; lamps: number; fogNear: number; fogFar: number; cloudA: number;
  sunDir: THREE.Vector3; // where the sun really is (may be under the horizon)
  lightDir: THREE.Vector3; // where the key light comes from: the sun by day, the floodlights at night
  cover: number; // 0 clear .. 1 a closed cloud deck
  rain: number; // 0 dry .. 1 raining, the road wet
};

const ca = new THREE.Color(), cb = new THREE.Color();
const FLOOD = new THREE.Vector3(0.22, 1, 0.12).normalize();

export function makeSky(): SkyState {
  return {
    hour: 12, elevation: 60, dark: 0,
    top: new THREE.Color(), hor: new THREE.Color(), fog: new THREE.Color(), sun: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(),
    cloud: new THREE.Color(), glow: new THREE.Color(),
    sunI: 3, hemiI: 0.9, env: 1, exposure: 1, stars: 0, lamps: 0, fogNear: 400, fogFar: 2600, cloudA: 0.9,
    sunDir: new THREE.Vector3(0, 1, 0), lightDir: new THREE.Vector3(0, 1, 0),
    cover: 0.18, rain: 0,
  };
}

// toward a flat grey of the same brightness (times `dim`), the way a cloud deck washes out colour
function greyOut(c: THREE.Color, amount: number, dim: number) {
  const l = (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) * dim;
  c.lerp(ca.setRGB(l * 0.97, l, l * 1.05), amount);
}

// clouds and rain on top of the time of day: greyer sky, softer sun, closer haze
export function applyWeather(out: SkyState, w: Weather, rain = WEATHER[w].rain, mist = 0) {
  const cover = w === "rain" || w === "overcast" ? 1 : WEATHER[w].cover;
  out.cover = cover; out.rain = rain;
  const heavy = Math.max(0, (cover - 0.6) / 0.4) * (0.75 + 0.25 * rain);
  if (cover > 0.3) {
    const s = (cover - 0.3) / 0.7;
    out.sunI *= 1 - 0.3 * s - 0.55 * heavy;
    out.glow.multiplyScalar(1 - 0.45 * s - 0.5 * heavy);
    out.stars *= 1 - 0.4 * s - 0.6 * heavy;
  }
  if (heavy > 0) {
    const dim = 0.92 - 0.14 * rain;
    greyOut(out.top, 0.85 * heavy, dim);
    greyOut(out.hor, 0.8 * heavy, dim);
    greyOut(out.fog, 0.85 * heavy, dim);
    greyOut(out.cloud, 0.9 * heavy, 0.86 - 0.14 * rain);
    greyOut(out.hemiSky, 0.6 * heavy, 1);
    out.sun.lerp(ca.set("#dfe4ea"), 0.6 * heavy);
    out.hemiI *= 1 + 0.22 * heavy;
    out.env *= 1 - 0.15 * heavy;
    out.cloudA = Math.min(1, out.cloudA + 0.1 * heavy);
    out.exposure *= 1 + 0.06 * heavy;
    // the rain itself only closes the view a little: how thick the fog gets is rolled per race
    // below, so a wet session can be clear, hazy or properly fogged in
    out.fogNear *= 1 - (0.2 + 0.15 * rain) * heavy;
    out.fogFar *= 1 - (0.15 + 0.2 * rain) * heavy;
    // the circuit lights come on early under a dark sky
    out.lamps = Math.max(out.lamps, (0.3 + 0.35 * rain) * heavy);
    out.dark = Math.max(out.dark, (0.12 + 0.18 * rain) * heavy);
  }
  // Rain mist, on top of the sky haze: from none to a bank thick enough to hide the next corner.
  // Only while it actually rains, so a dry race never picks up fog it did not have. The bank is
  // rolled per race (and again when a shower starts), so one wet race is clear, the next is
  // hazy and the next is a proper pea-souper where the car in front fades out.
  if (mist > 0 && (rain > 0.02 || w === "overcast" || w === "cloudy" || w === "rain")) {
    const m = mist * Math.min(1, 0.45 + 0.55 * rain);
    out.fogNear = Math.max(35, out.fogNear * (1 - 0.70 * m));
    out.fogFar = Math.max(90, out.fogFar * (1 - 0.82 * m));
    // Thick mist is not a dark haze: it washes the whole horizon toward a pale grey, the way a
    // real fog bank does. Kept dimmer at night so the floodlights still read.
    if (m > 0.4) {
      const w = Math.min(0.55, (m - 0.4) * 0.7);
      ca.setRGB(0.80, 0.82, 0.85).multiplyScalar(0.35 + 0.65 * (1 - out.dark));
      out.fog.lerp(ca, w);
      out.hor.lerp(ca, w * 0.75);
    }
  }
  return out;
}

// `heading` turns the sun's path for each circuit so shadows fall differently on each one
export function skyAt(hour: number, heading: number, out: SkyState) {
  const e = sunElevation(hour);
  let k = 0;
  while (k < KEYS.length - 2 && e > KEYS[k + 1].e) k++;
  const A = KEYS[k], B = KEYS[k + 1];
  const t = Math.max(0, Math.min(1, (e - A.e) / (B.e - A.e)));
  const mixC = (o: THREE.Color, a: string, b: string) => o.copy(ca.set(a)).lerp(cb.set(b), t);
  const mixN = (a: number, b: number) => a + (b - a) * t;
  out.hour = hour; out.elevation = e;
  mixC(out.top, A.top, B.top); mixC(out.hor, A.hor, B.hor); mixC(out.fog, A.fog, B.fog); mixC(out.sun, A.sun, B.sun);
  mixC(out.hemiSky, A.hemiSky, B.hemiSky); mixC(out.hemiGround, A.hemiGround, B.hemiGround); mixC(out.cloud, A.cloud, B.cloud); mixC(out.glow, A.glow, B.glow);
  out.sunI = mixN(A.sunI, B.sunI); out.hemiI = mixN(A.hemiI, B.hemiI); out.env = mixN(A.env, B.env); out.exposure = mixN(A.exposure, B.exposure);
  out.stars = mixN(A.stars, B.stars); out.lamps = mixN(A.lamps, B.lamps); out.fogNear = mixN(A.fogNear, B.fogNear); out.fogFar = mixN(A.fogFar, B.fogFar);
  out.cloudA = mixN(A.cloudA, B.cloudA);
  out.dark = Math.max(0, Math.min(1, (6 - e) / 14));
  // east at sunrise, south-ish at noon, west at sunset
  const az = (Math.PI * (hour - 6)) / 12 + heading;
  const el = THREE.MathUtils.degToRad(e);
  out.sunDir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az) * 0.8 + 0.2 * Math.cos(el)).normalize();
  // key light: never lower than 9°, swings over to the floodlights as it gets dark
  const elL = THREE.MathUtils.degToRad(Math.max(9, e));
  out.lightDir.set(Math.cos(elL) * Math.cos(az), Math.sin(elL), Math.cos(elL) * Math.sin(az) * 0.8 + 0.2 * Math.cos(elL)).normalize();
  out.lightDir.lerp(FLOOD, Math.min(1, out.dark * 1.15)).normalize();
  return out;
}
