export type Compound = "soft" | "medium" | "hard" | "intermediate" | "wet";

// Arcade-scaled compounds: soft is quickest and fades within two to three laps,
// hard is slowest and lasts the whole race. The two grooved tyres trade dry pace
// for grip that survives a wet road.
export const TIRES: Record<Compound, { name: string; short: string; color: string; grip: number; life: number; note: string }> = {
  soft: { name: "소프트", short: "S", color: "#e8322b", grip: 1.04, life: 14000, note: "가장 빠르지만 2~3랩이면 닳아요" },
  medium: { name: "미디엄", short: "M", color: "#f5c518", grip: 1.0, life: 24000, note: "속도와 수명의 균형" },
  hard: { name: "하드", short: "H", color: "#f2f2f2", grip: 0.965, life: 38000, note: "느리지만 오래 버텨요" },
  intermediate: { name: "인터미디어트", short: "I", color: "#2fbf4f", grip: 0.985, life: 20000, note: "살짝 젖은 노면용. 비가 그친 뒤에 좋아요" },
  wet: { name: "풀 웨트", short: "W", color: "#2f78e0", grip: 0.955, life: 26000, note: "폭우용. 물이 뿜어져도 그립을 지켜요" },
};

export const COMPOUNDS: Compound[] = ["soft", "medium", "hard", "intermediate", "wet"];

// A grooved wet tyre is slow and greasy on a dry track but keeps its grip in the rain, while a
// slick loses grip as the road gets wet. wetness: 0 dry .. 1 standing water.
export function wetBalance(c: Compound, wetness: number) {
  const w = Math.max(0, Math.min(1, wetness));
  if (c === "wet") return 0.96 + 0.33 * w;
  if (c === "intermediate") return 0.98 + 0.25 * w - 0.46 * Math.max(0, w - 0.58);
  return 1 - 0.16 * w;
}

// Grip from the rubber's temperature. Cold rubber is hard and greasy, the sweet spot is around
// 100 °C, and too hot a tyre gives grip away again. The window is wide and the penalty
// gentle: the car stays driveable on the first lap, but the tyres do warm up and go off.
export function tireTempGrip(temp: number) {
  const d = (temp - 100) / 55;
  return 1 - 0.26 * d * d - (temp > 145 ? (temp - 145) * 0.006 : 0);
}

// grip multiplier for a compound at a wear level (0 new .. 1 worn, beyond 1 the tyre falls off a cliff)
export function tireGrip(c: Compound, wear: number) {
  const w = Math.min(1.5, wear);
  return TIRES[c].grip * (1 - 0.085 * Math.pow(w, 1.6) - (w > 1 ? (w - 1) * 0.22 : 0));
}
