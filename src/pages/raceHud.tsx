import CameraView from "../components/CameraView";
import { PART_NAMES, fmtTime, type Damage, type LapEntry, type Part, type SectorColor } from "../game/engine";
import { TIRES, type Compound } from "../game/tires";
import type { Vision, VisionState } from "../game/vision";
import type { RadioMode, VoiceStatus } from "../game/voice";

// the "박스 박스" test: what the microphone heard last and whether it counted as the pit call
export type VoiceTest = { heard: string; state: "wait" | "listening" | "miss" | "cancel" | "ok"; misses: number; quiet: boolean };
export const SECTOR_BG: Record<SectorColor, string> = { none: "bg-white/15", yellow: "bg-[#a5adba]", green: "bg-[#2bd46b]", purple: "bg-[#a64dff]" };

export const VOICE_TEST0: VoiceTest = { heard: "", state: "wait", misses: 0, quiet: false };

export function CheckPanel({ step, voiceOn, vision, vis, progress, engineer, test, radioStatus, radioMode, onSkipPose, onStart, onMic, onBack }: {
  step: "pose" | "voice"; voiceOn: boolean; vision: Vision | null; vis: Pick<VisionState, "hands" | "source" | "gesture" | "quality">;
  progress: number; engineer: string; test: VoiceTest; radioStatus: VoiceStatus; radioMode: RadioMode;
  onSkipPose: () => void; onStart: () => void; onMic: () => void; onBack: () => void;
}) {
  const steps = [["pose", "자세"], ...(voiceOn ? [["voice", "음성"]] : []), ["go", "출발"]] as [string, string][];
  const at = steps.findIndex(([k]) => k === step);
  const voiceProblem = radioStatus === "denied" ? "마이크 권한이 막혀 있어요. 주소창의 마이크 아이콘에서 허용하거나 건너뛰고 출발하세요." : radioStatus === "error" || radioStatus === "unsupported" ? "이 브라우저에서는 음성 인식이 멈췄어요. 건너뛰고 출발해도 피트 인은 P 키나 화면 버튼으로 할 수 있어요." : "";
  return (
    <div className="surface-light lg-veil absolute inset-0 z-20 flex items-start justify-center overflow-y-auto p-3 sm:items-center sm:p-4">
      <div className="lg w-full max-w-3xl p-4 md:p-6" role="dialog" aria-label="출발 전 확인">
        <ol className="flex items-center gap-2 text-sm">
          {steps.map(([k, label], i) => (
            <li key={k} className="flex items-center gap-2">
              {i > 0 && <span className="h-px w-6 bg-white/20 sm:w-10" />}
              <span className={`grid h-6 w-6 place-items-center rounded-full font-display text-xs font-bold ${i < at ? "bg-[#2bd46b] text-[#0d0f14]" : i === at ? "bg-[#e10600]" : "bg-white/10 text-[#8a93a6]"}`}>{i < at ? "✓" : i + 1}</span>
              <span className={i === at ? "font-semibold" : "text-[#8a93a6]"}>{label}</span>
            </li>
          ))}
        </ol>

        {step === "pose" ? (
          <div className="mt-4">
            <h2 className="font-display text-xl font-bold sm:text-2xl">핸들 잡은 자세를 확인할게요</h2>
            <p className="mt-1 text-sm leading-[1.7] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>두 주먹을 가슴 앞, 어깨 너비로 들고 핸들을 똑바로 잡아 주세요. 잠깐 그대로 있으면 그 자세가 핸들 가운데가 돼요.</p>
            <div className="mt-3">{vision ? <CameraView vision={vision} large /> : <div className="aspect-video rounded bg-black/50" />}</div>
            <div className="mt-3 h-2 overflow-hidden rounded bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="자세 확인">
              <div className={`h-full transition-[width] duration-100 ${progress >= 1 ? "bg-[#2bd46b]" : "bg-[#e10600]"}`} style={{ width: `${progress * 100}%` }} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-live="polite">
              <span className={progress >= 1 || vis.hands === 2 ? "text-[#2bd46b]" : vis.source === "none" ? "text-[#ff6b6b]" : "text-[#f5c518]"} style={{ wordBreak: "keep-all" }}>
                {progress >= 1 ? "자세 확인 완료 · 지금 자세가 가운데예요" : vis.hands === 2 && vis.gesture !== "drive" ? "손을 주먹으로 쥐어 주세요" : vis.hands === 2 ? "좋아요, 그대로 잠깐만요" : vis.hands === 1 ? "한 손만 보여요. 두 손을 다 보여 주세요" : "두 주먹을 카메라 앞으로 들어 주세요"}
              </span>
              {setupTip(vis.quality) && <span className="text-[#f5c518]" style={{ wordBreak: "keep-all" }}>{setupTip(vis.quality)}</span>}
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={onBack} className="lg-btn px-4 py-2 text-sm">설정으로</button>
              <button type="button" onClick={onSkipPose} className="lg-btn px-4 py-2 text-sm">건너뛰기</button>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <h2 className="font-display text-xl font-bold sm:text-2xl">팀 라디오를 시험해 볼게요</h2>
            <p className="mt-1 text-sm leading-[1.7] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
              엔지니어가 부르면 <b className="text-white">“박스 박스”</b>라고 말해 보세요. 알아들으면 바로 출발해요. 달리는 중에도 똑같이 말하면 피트로 들어오고, “취소”라고 하면 그대로 달려요.
              {radioMode === "push" && " 달리는 중엔 무전 버튼(V)을 누르고 말해요."}
              {" 엔지니어의 답은 목소리 없이 화면 글자로 나와요."}
            </p>
            <div className="mt-4 flex items-start gap-3 rounded bg-black/40 p-4">
              <span className={`mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-full ${test.state === "ok" ? "bg-[#2bd46b]/25" : radioStatus === "listening" ? "bg-[#2bd46b]/20" : "bg-white/10"}`}><MicIcon on={radioStatus === "listening" || test.state === "ok"} /></span>
              <div className="min-w-0 text-[15px] leading-[1.7]" aria-live="polite" style={{ wordBreak: "keep-all" }}>
                <div><span className="text-[#8a93a6]">엔지니어 </span>{engineer}</div>
                {test.heard
                  ? <div className={`mt-1 ${test.state === "ok" ? "text-[#2bd46b]" : test.state === "miss" ? "text-[#f5c518]" : "text-white"}`}>나 “{test.heard}”{test.state === "ok" && " ✓"}</div>
                  : <div className="mt-1 text-sm text-[#aab2c3]">{voiceProblem || (test.quiet ? "아직 아무 말도 안 들려요. 마이크가 켜져 있는지, 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요." : RADIO_TEXT[radioStatus])}</div>}
              </div>
            </div>
            <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="시험 결과">
              <TestItem done={!!test.heard} label="마이크가 내 목소리를 들어요" />
              <TestItem done={test.state === "ok"} label="“박스 박스”를 알아들어요" />
            </ul>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={onMic} aria-pressed={radioStatus === "listening" || radioStatus === "starting"}
                className={`lg-btn flex items-center gap-2 px-4 py-2 text-sm font-semibold ${radioStatus === "listening" || radioStatus === "starting" ? "lg-chip-on" : ""}`}>
                <MicIcon on={radioStatus === "listening" || radioStatus === "starting"} />
                {radioStatus === "listening" || radioStatus === "starting" ? "마이크 끄기" : "마이크 켜기"}
              </button>
              <span className="text-xs text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>마이크가 저절로 안 켜지면 이 버튼으로 직접 켜고 꺼요.</span>
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={onBack} className="lg-btn px-4 py-2 text-sm">설정으로</button>
              <button type="button" onClick={onStart} className="lg-btn lg-cta px-5 py-2 text-sm font-semibold">{test.state === "ok" ? "바로 출발" : test.misses >= 3 ? "이대로 출발" : "건너뛰고 출발"}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function TestItem({ done, label }: { done: boolean; label: string }) {
  return (
    <li className={`flex items-center gap-1.5 ${done ? "text-[#2bd46b]" : "text-[#8a93a6]"}`}>
      <span aria-hidden className={`grid h-4 w-4 place-items-center rounded-full text-[10px] font-bold ${done ? "bg-[#2bd46b] text-[#0d0f14]" : "border border-white/25"}`}>{done ? "✓" : ""}</span>
      {label}<span className="sr-only">{done ? " 완료" : " 아직"}</span>
    </li>
  );
}

// 22 cars do not fit a short window above the minimap: keep the top three and the cars around the player
export const LAP_NOTE: Record<LapEntry["note"], string> = { "": "", out: "출발 랩", off: "트랙 이탈", pit: "피트" };

// "1분 36초 1": the engineer reads the time the way people say it
export function speakTime(t: number) {
  const m = Math.floor(t / 60), sec = t - m * 60;
  const whole = Math.floor(sec), tenth = Math.floor((sec - whole) * 10);
  return `${m ? `${m}분 ` : ""}${whole}초 ${tenth}`;
}

export const cleanBest = (log: LapEntry[]) => log.reduce((b, e) => (e.note === "" && (!b || e.t < b) ? e.t : b), 0);

export function fmtDelta(d: number) {
  return `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(3)}`;
}

const SECTOR_TEXT: Record<SectorColor, string> = {
  none: "text-[#8a93a6]", yellow: "text-[#c9d0dc]", green: "text-[#5ee78e]", purple: "text-[#d3a5ff]",
};
const SECTOR_STATUS: Record<SectorColor, string> = {
  none: "기록 없음", yellow: "일반", green: "개인 최고", purple: "전체 최고",
};

export function SectorTimes({ times, colors }: { times: number[]; colors: SectorColor[] }) {
  return (
    <div className="flex gap-1">
      {[0, 1, 2].map((k) => {
        const status = times[k] > 0 ? colors[k] ?? "yellow" : "none";
        return (
          <span key={k} title={SECTOR_STATUS[status]} className={`min-w-10 border-b-2 px-0.5 text-center text-[10px] tabular-nums ${SECTOR_TEXT[status]}`}
            style={{ borderColor: status === "none" ? "#687182" : "currentColor" }}
            aria-label={`섹터 ${k + 1} ${times[k] > 0 ? times[k].toFixed(3) + "초" : ""} ${SECTOR_STATUS[status]}`}>
            {times[k] > 0 ? times[k].toFixed(3) : "—"}
          </span>
        );
      })}
    </div>
  );
}

export function LapChart({ log }: { log: LapEntry[] }) {
  const recent = log.filter((lap) => lap.t > 0 && Number.isFinite(lap.t)).slice(-20);
  if (!recent.length) return null;
  const min = Math.min(...recent.map((lap) => lap.t));
  const max = Math.max(...recent.map((lap) => lap.t));
  const best = cleanBest(log);
  return (
    <details className="mb-3 rounded-lg border border-white/15 px-3 py-2" open>
      <summary className="cursor-pointer font-semibold">랩 차트 <span className="ml-1 text-xs font-normal text-[#8a93a6]">{recent.length}개 랩</span></summary>
      <div className="mb-2 mt-1 flex flex-wrap gap-x-3 text-[11px]">
        <span className="text-[#d3a5ff]">전체 최고</span><span className="text-[#5ee78e]">개인 최고</span><span>일반</span>
      </div>
      <div className="space-y-1">
        {recent.map((lap) => (
          <div key={lap.n} className="grid grid-cols-[2rem_1fr_auto] items-center gap-x-2 rounded bg-black/25 px-1.5 py-1 text-xs text-[#e5e9f1]">
            <span className="tabular-nums">{lap.n}랩</span>
            <div className="relative h-5 min-w-0 overflow-hidden rounded bg-white/5">
              <div aria-hidden className={`h-full opacity-65 ${lap.note ? "bg-slate-500" : lap.t === best ? "bg-[#a64dff]" : "bg-[#547599]"}`}
                style={{ width: `${25 + 75 * (lap.t - min) / Math.max(0.1, max - min)}%` }} />
              <span className="absolute inset-y-0 left-1 flex items-center font-semibold tabular-nums">{fmtTime(lap.t)}{lap.note && ` · ${LAP_NOTE[lap.note]}`}</span>
            </div>
            <SectorTimes times={lap.sectors} colors={lap.note ? [] : lap.colors} />
          </div>
        ))}
      </div>
    </details>
  );
}

export function LapList({ log, pb, clean, running, lapTime, name }: { log: LapEntry[]; pb: number; clean: boolean; running: boolean; lapTime: number; name: string }) {
  const best = cleanBest(log);
  const rows = log.slice(-8).reverse();
  return (
    <div className="lg-chip pointer-events-none absolute left-3 top-16 hidden w-56 overflow-hidden text-[13px] md:block [@media(max-height:640px)]:hidden" aria-label="랩 기록">
      <div className="flex items-center justify-between bg-[#e10600] px-2 py-1 text-xs font-semibold">
        <span>{name}</span><span>연습</span>
      </div>
      <div className="flex items-center justify-between border-b border-white/10 px-2 py-1.5 text-xs text-[#aab2c3]">
        <span>내 기록</span><span className="font-display text-sm font-semibold tabular-nums text-[#c99bff]">{pb ? fmtTime(pb) : "아직 없어요"}</span>
      </div>
      {running && (
        <div className="flex items-center gap-2 px-2 py-[3px] text-[#e6e9ef]">
          <span className="w-5 text-right font-display font-semibold tabular-nums">{log.length + 1}</span>
          <span className={`font-display tabular-nums ${clean ? "" : "text-[#8a93a6] line-through decoration-[#e10600]"}`}>{fmtTime(lapTime)}</span>
          <span className="ml-auto text-[11px] text-[#8a93a6]">{clean ? (log.length ? "주행 중" : "출발 랩") : "무효"}</span>
        </div>
      )}
      {rows.map((e) => (
        <div key={e.n} className={`flex items-center gap-2 px-2 py-[3px] ${e.note ? "text-[#8a93a6]" : ""}`}>
          <span className="w-5 text-right font-display font-semibold tabular-nums">{e.n}</span>
          <span className={`font-display tabular-nums ${e.note === "" && e.t === best ? "text-[#c99bff]" : ""}`}>{fmtTime(e.t)}</span>
          <span className="ml-auto text-[11px] tabular-nums">{e.note ? LAP_NOTE[e.note] : best && e.t !== best ? fmtDelta(e.t - best) : "최고"}</span>
        </div>
      ))}
      {!log.length && !running && <div className="px-2 py-2 text-xs text-[#8a93a6]">아직 달린 랩이 없어요</div>}
    </div>
  );
}

export function PracticeResults({ log, pb, name, onHome, onAgain }: { log: LapEntry[]; pb: number; name: string; onHome: () => void; onAgain: () => void }) {
  const best = cleanBest(log);
  const clean = log.filter((e) => e.note === "");
  const avg = clean.length ? clean.reduce((a, e) => a + e.t, 0) / clean.length : 0;
  const bestSec = [0, 1, 2].map((k) => clean.reduce((b, e) => (e.sectors[k] && (!b || e.sectors[k] < b) ? e.sectors[k] : b), 0));
  const ideal = bestSec.every((x) => x > 0) ? bestSec[0] + bestSec[1] + bestSec[2] : 0;
  return (
    <div className="surface-light lg-veil absolute inset-0 z-20 flex items-center justify-center p-4">
      <div className="lg-strong flex max-h-full w-full max-w-xl flex-col p-5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-3xl font-bold">연습 끝</h2>
          <div className="text-sm text-[#aab2c3]">{name} · {log.length}랩</div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([["이번 최고", best], ["내 기록", pb], ["평균", avg], ["구간 최고 합", ideal]] as const).map(([label, t]) => (
            <div key={label} className="rounded bg-white/5 px-3 py-2">
              <div className="text-xs text-[#8a93a6]">{label}</div>
              <div className={`font-display text-lg font-semibold tabular-nums ${label === "내 기록" && pb && best === pb ? "text-[#c99bff]" : ""}`}>{fmtTime(t)}</div>
            </div>
          ))}
        </div>
        {best > 0 && best === pb && <p className="mt-2 text-sm text-[#c99bff]">이번에 내 기록을 새로 세웠어요.</p>}
        <div className="mt-4 min-h-0 flex-1 overflow-auto text-sm">
          <LapChart log={log} />
          {log.length === 0 && <p className="py-6 text-center text-[#8a93a6]">한 바퀴를 다 돌기 전에 끝냈어요.</p>}
          {log.map((e) => (
            <div key={e.n} className={`flex items-center gap-3 border-b border-white/5 px-2 py-1.5 ${e.note === "" && e.t === best ? "bg-[#7b3fe4]/20" : ""}`}>
              <span className="w-8 text-right font-display font-bold tabular-nums">{e.n}랩</span>
              <span className={`w-24 font-display tabular-nums ${e.note ? "text-[#8a93a6]" : ""}`}>{fmtTime(e.t)}</span>

              <span className="ml-auto text-right text-xs text-[#8a93a6]">{e.note ? LAP_NOTE[e.note] : e.t === best ? "최고" : fmtDelta(e.t - best)}</span>
            </div>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-3">
          <button onClick={onHome} className="lg-btn px-4 py-2">다른 서킷</button>
          <button onClick={onAgain} className="lg-btn lg-cta px-5 py-2 font-semibold">다시 연습</button>
        </div>
      </div>
    </div>
  );
}

export function towerRows<T>(tower: T[], player: number) {
  // rows are ~25 px tall (12 px text, one and a half pixels of padding each side); the list starts
  // 60 px down and must clear the bottom-left minimap, so the window is sized from the viewport height
  const fit = typeof window === "undefined" ? tower.length : Math.max(6, Math.floor((window.innerHeight - 60 - 168 - 16) / 25));
  const all = tower.map((t, k) => ({ t, k, gap: false }));
  if (fit >= tower.length) return all;
  const win = fit - 3;
  let from = Math.max(3, Math.min(tower.length - win, (player < 0 ? 0 : player) - Math.floor(win / 2)));
  if (from <= 3) from = 3;
  return [...all.slice(0, 3), ...all.slice(from, from + win).map((r, i) => ({ ...r, gap: i === 0 && from > 3 }))];
}

export const gearLabel = (g: number) => (g === -1 ? "R" : g ? String(g) : "N");

export const GESTURE_TEXT: Record<VisionState["gesture"], string> = { drive: "주행", drs: "DRS", brake: "브레이크", none: "—" };

export const RADIO_TEXT: Record<VoiceStatus, string> = {
  unsupported: "음성 인식 미지원",
  off: "팀 라디오 대기",
  starting: "마이크 켜는 중",
  listening: "듣고 있어요",
  denied: "마이크 권한이 막혔어요",
  error: "음성 인식이 멈췄어요",
};

export function setupTip(q: VisionState["quality"]) {
  if (q.light === "dark") return "조금 더 밝은 곳이 좋아요";
  if (q.light === "backlit") return "창문이나 조명을 등지지 마세요";
  if (q.distance === "near") return "조금 뒤로 앉아 주세요";
  if (q.distance === "far") return "멀어서 손 주변을 확대해서 찾고 있어요";
  return "";
}

// The stop seen from above: four wheel gunners, two jack men and the lollipop, all on one loop
// that matches the timer under it. Decoration only, so screen readers skip it.
export function PitScene({ repair }: { repair: boolean }) {
  const dot = "pit-mech pointer-events-none absolute h-[10px] w-[10px] rounded-full bg-[#e10600] ring-2 ring-white/85";
  const at = (x: number, y: number) => ({ left: `calc(50% + ${x}px)`, top: `calc(50% + ${y}px)`, margin: "-5px 0 0 -5px" });
  return (
    <div className="relative mx-auto mb-1.5 h-[84px] w-[176px]" aria-hidden="true">
      <div className="absolute inset-x-2 inset-y-0 rounded border border-dashed border-white/20" />
      {/* car, nose up */}
      <div className="absolute left-1/2 top-1/2 h-[56px] w-[18px] -translate-x-1/2 -translate-y-1/2 rounded-[4px] bg-white/80" />
      <div className="absolute left-1/2 top-[9px] h-[5px] w-[32px] -translate-x-1/2 rounded-sm bg-white/80" />
      <div className="absolute bottom-[9px] left-1/2 h-[4px] w-[26px] -translate-x-1/2 rounded-sm bg-white/60" />
      {[[-13, -18], [13, -18], [-13, 18], [13, 18]].map(([x, y]) => (
        <span key={`${x}/${y}`} className="absolute h-[9px] w-[5px] rounded-[2px] bg-black/80" style={{ ...at(x, y), margin: "-4.5px 0 0 -2.5px" }} />
      ))}
      {([["pit-a", -15, -20], ["pit-b", 15, -20], ["pit-c", -15, 20], ["pit-d", 15, 20]] as const).map(([cls, x, y]) => (
        <span key={cls} className={`${dot} ${cls}`} style={at(x, y)} />
      ))}
      <span className={`${dot} pit-jf`} style={at(0, 33)} />
      <span className={`${dot} pit-jr`} style={at(0, -33)} />
      {repair && <span className={`${dot} pit-w`} style={at(-27, -30)} />}
      {/* the lollipop in front of the nose: up to go, lowered across the car during the stop */}
      <span className="absolute h-[26px] w-[2px] origin-bottom bg-white/70" style={{ left: `calc(50% - 31px)`, top: `calc(50% - 36px)` }}>
        <span className="pit-lolli absolute inset-x-0 bottom-0 block h-full w-full origin-bottom">
          <span className="absolute -left-[6px] -top-[6px] h-[14px] w-[14px] rounded-full bg-[#2bd46b]" />
        </span>
      </span>
    </div>
  );
}

export function MicIcon({ on }: { on: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className={on ? "text-[#2bd46b]" : "text-[#ff8a80]"}>
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" />
      {!on && <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}

// Top view of the car: each wing coloured by how damaged it is.
export function DamagePanel({ d }: { d: Damage }) {
  const col = (v: number) => (v >= 1 ? "#ff3b30" : v > 0.35 ? "#ff9f0a" : v > 0.05 ? "#f5c518" : "#2bd46b");
  const worst = (Object.keys(d) as Part[]).reduce((a, k) => (d[k] > d[a] ? k : a), "fl" as Part);
  const label = d[worst] >= 1 ? `${PART_NAMES[worst]} 없음` : d[worst] > 0.05 ? `${PART_NAMES[worst]} ${Math.round(d[worst] * 100)}%` : "차체 이상 없음";
  return (
    <div className="lg-chip pointer-events-none flex items-center gap-2 px-2.5 py-1.5" aria-label={`손상: ${label}`}>
      <svg width="26" height="40" viewBox="0 0 26 40" aria-hidden="true">
        <rect x="1" y="2" width="11" height="4" rx="1" fill={col(d.fl)} opacity={d.fl >= 1 ? 0.35 : 1} />
        <rect x="14" y="2" width="11" height="4" rx="1" fill={col(d.fr)} opacity={d.fr >= 1 ? 0.35 : 1} />
        <path d="M11 6h4l2 10 3 4v10l-3 4h-8l-3-4V20l3-4z" fill="#5a6070" />
        <rect x="3" y="9" width="4" height="7" rx="1.5" fill="#2a2d35" />
        <rect x="19" y="9" width="4" height="7" rx="1.5" fill="#2a2d35" />
        <rect x="2" y="26" width="5" height="8" rx="1.5" fill="#2a2d35" />
        <rect x="19" y="26" width="5" height="8" rx="1.5" fill="#2a2d35" />
        <rect x="6" y="35" width="14" height="4" rx="1" fill={col(d.rw)} opacity={d.rw >= 1 ? 0.35 : 1} />
      </svg>
      <span className={`text-[11px] leading-tight ${d[worst] > 0.35 ? "text-[#ff9f0a]" : "text-[#aab2c3]"}`} style={{ wordBreak: "keep-all" }}>{label}</span>
    </div>
  );
}

export function TireIcon({ c }: { c: Compound }) {
  return (
    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#111] text-[10px] font-bold" style={{ boxShadow: `inset 0 0 0 3px ${TIRES[c].color}`, color: TIRES[c].color }} aria-hidden="true">
      {TIRES[c].short}
    </span>
  );
}
