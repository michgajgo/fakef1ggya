// Difficulty sets the rivals' pace and how much the car helps you.
export type Level = 0 | 1 | 2 | 3;

export const LEVELS: { name: string; note: string; ai: number; assist: number; hold: number; wall: number; wear: number }[] = [
  { name: "입문", note: "상대가 느리고, 핸들을 많이 도와줘요. 벽에 닿아도 속도를 덜 잃어요.", ai: 0.875, assist: 0.7, hold: 1.4, wall: 0.55, wear: 0.6 },
  { name: "쉬움", note: "상대가 조금 느려요. 처음 카메라로 달린다면 여기부터.", ai: 0.92, assist: 0.6, hold: 1.2, wall: 0.75, wear: 0.8 },
  { name: "보통", note: "상대가 완벽 주행보다 약 4% 느려요.", ai: 0.958, assist: 0.4, hold: 1, wall: 1, wear: 1 },
  { name: "프로", note: "상대가 거의 완벽하게 달리고, 도움은 줄어들어요. 타이어도 빨리 닳아요.", ai: 0.99, assist: 0.25, hold: 0.6, wall: 1.15, wear: 1.2 },
];

export const parseLevel = (v: string | null): Level => {
  const n = Number(v ?? 2);
  return (n >= 0 && n <= 3 ? Math.round(n) : 2) as Level;
};

export const RACE_LAP_OPTIONS = [1, 3, 4, 5, 6, 7, 10, 20] as const;
const MAX_RACE_LAPS = Math.max(...RACE_LAP_OPTIONS);

export function parseRaceLaps(value: unknown) {
  const laps = Math.floor(Number(value ?? 3));
  return Number.isFinite(laps) && laps !== 0 ? Math.max(1, Math.min(MAX_RACE_LAPS, laps)) : 3;
}
