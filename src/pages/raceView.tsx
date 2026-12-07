import { useContext } from "react";
import { Link } from "react-router";
import { RaceCtx } from "./raceCtx";
import { RacePanels } from "./racePanels";
import { CAM_NAMES, fmtTime } from "../game/engine";
import { WEATHER, fmtClock } from "../game/sky";
import { TIRES } from "../game/tires";
import { SECTOR_BG, SectorTimes, LapList, towerRows, cleanBest } from "./raceHud";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function RaceView({ runKey, loadIssue, contextLost }: { runKey: number; loadIssue: "load" | "graphics" | null; contextLost: boolean }) {
  const c = useContext(RaceCtx);
  const { camReady, canvasRef, control, grid, hud, inRoom, laps, loading, me, meta, miniRef, myTeam, newPb, pb, phase, player, practice, raceRef, startHour, tt, uiScale, vp, weather } = c;

  // time trial: the live gap to the player's own best lap. Plus is slower, minus is faster.
  const ttDelta: number | null = hud?.tt ? hud.delta ?? null : null;
  const ttText = ttDelta === null ? "--.---" : `${ttDelta > 0.0005 ? "+" : ttDelta < -0.0005 ? "−" : ""}${Math.abs(ttDelta).toFixed(3)}`;
  const ttTone = ttDelta === null ? "text-[#8a93a6]" : ttDelta < -0.0005 ? "text-[#3ddc84]" : ttDelta > 0.0005 ? "text-[#ff6b6b]" : "text-white";
  return (
    <div className="race fixed inset-x-0 top-0 select-none overflow-hidden bg-[#0d0f14] text-white" style={{ height: vp.h ? `${vp.h}px` : "100dvh" }}>
      <canvas key={runKey} ref={canvasRef} className="absolute inset-0 h-full w-full" />
      {(loadIssue || contextLost) && (
        <section role="alert" className="absolute inset-0 z-40 grid place-items-center bg-[#0d0f14] p-5">
          <div className="lg w-full max-w-sm p-6">
            <h1 className="text-xl font-bold">{loadIssue === "load" ? "서킷을 불러오지 못했어요" : contextLost ? "게임 화면이 잠시 멈췄어요" : "게임 화면을 띄우지 못했어요"}</h1>
            <p className="mt-2 text-sm leading-relaxed text-[#bac3d3] [word-break:keep-all]">{contextLost ? "화면이 복구되면 이어서 달릴 수 있어요. 계속 멈춰 있으면 레이스를 다시 열어 주세요." : "다시 열거나 서킷 선택 화면으로 돌아갈 수 있어요."}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={loadIssue === "load" ? () => window.location.reload() : c.restart} className="lg-btn lg-cta min-h-11 px-4">레이스 다시 열기</button>
              <Link to="/" className="lg-btn inline-flex min-h-11 items-center px-4">서킷으로 돌아가기</Link>
            </div>
          </div>
        </section>
      )}
      <div inert={Boolean(loadIssue || contextLost)} className="absolute left-0 top-0" style={{ width: `calc(100% / ${uiScale})`, height: `calc(100% / ${uiScale})`, transform: `scale(${uiScale})`, transformOrigin: "top left" }}>

      {loading && (
        <div className="absolute inset-0 z-30 grid place-items-center bg-[#0d0f14]">
          <div className="text-center">
            <div className="font-display text-3xl font-bold">{meta.name}</div>
            <div className="mt-2 text-sm text-[#8a93a6]">서킷을 짓고 있어요 · 현지 시각 {fmtClock(startHour)} · {WEATHER[weather].name}</div>
            <div className="mt-1 text-xs text-[#6f7789]">제작자: 성주현</div>
          </div>
        </div>
      )}

      {/* top bar: position, lap, times */}
      <div className="pointer-events-none absolute left-0 right-0 top-0 flex items-start justify-between p-3 md:p-4">
        <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2">
          <Link to="/" className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm">← 서킷</Link>
          {practice && phase === "racing" && (
            <button onClick={() => raceRef.current?.endPractice()} className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs font-semibold sm:px-3 sm:text-sm">{tt ? "기록 세션 끝내기" : "연습 끝내기"}</button>
          )}
          <button onClick={() => raceRef.current?.toggleCamera()} aria-label="시점 바꾸기" className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm">{CAM_NAMES[hud?.camera ?? "tcam"]} ↻</button>
          {phase === "racing" && (
            <button onClick={() => raceRef.current?.resetCar()} aria-label="차를 트랙으로 옮기기" title="차를 트랙 가운데로 옮겨요" className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm">↺<span className="ml-1 hidden sm:inline">리셋</span></button>
          )}
        </div>
        {hud?.camera !== "dash" && (
          <div className="pointer-events-none absolute left-1/2 top-1 hidden -translate-x-1/2 text-[11px] tabular-nums text-white/45 md:block">{hud?.fps ?? 0} fps{hud ? ` · ${hud.res}p` : ""}</div>
        )}
        <div className="lg-chip flex items-stretch overflow-hidden">
          <div className="grid place-items-center bg-[#e10600] px-2.5 sm:px-3">
            {practice
              ? (
                <div className="py-1.5 text-center sm:py-0">
                  <div className="font-display text-xl font-bold leading-none max-sm:hidden">연습</div>
                  {/* phones: no room for the lap-time boxes, so the red box carries the times */}
                  <div className={`font-display text-base font-bold leading-none tabular-nums sm:hidden ${hud && !hud.lapClean && phase === "racing" ? "line-through decoration-white/70" : ""}`}>{fmtTime(hud?.lapTime ?? 0)}</div>
                  <div className="mt-1 text-[10px] leading-none tabular-nums text-white/85 sm:hidden">최고 {fmtTime(cleanBest(hud?.lapLog ?? []))}</div>
                </div>
              )
              : <div className="font-display text-xl sm:text-2xl font-bold leading-none tabular-nums">P{hud?.position ?? grid + 1}</div>}
          </div>
          <div className="hidden border-r border-white/10 px-2.5 py-1.5 sm:block">
            <div className="whitespace-nowrap text-[10px] text-[#aab2c3]">현지 시각 · <span aria-hidden>{WEATHER[hud?.weather ?? weather].icon} </span>{WEATHER[hud?.weather ?? weather].name}{hud?.damp && hud.weather !== "rain" ? " · 젖은 노면" : ""}</div>
            <div className="font-display text-base font-semibold tabular-nums">{hud?.clock ?? fmtClock(startHour)}</div>
          </div>
          {hud?.tt && (
            <div className="px-2.5 py-1.5 sm:px-3">
              <div className="text-[10px] text-[#aab2c3]">델타 · 내 최고 랩</div>
              <div className={`font-display text-base font-semibold tabular-nums ${ttTone}`} aria-live="off">{ttText}</div>
              {hud.trialSectorDelta.length > 0 && <div className="hidden gap-1.5 text-[10px] tabular-nums sm:flex" aria-label="구간별 최고 랩 차이">
                {hud.trialSectorDelta.map((d, i) => d !== null && <span key={i} className={d <= 0 ? "text-[#69e6a1]" : "text-[#ff9c9c]"}>{i + 1}구간 {d >= 0 ? "+" : "−"}{Math.abs(d).toFixed(2)}</span>)}
              </div>}
            </div>
          )}
          <div className={`px-2.5 py-1.5 sm:px-3 ${practice ? "max-sm:hidden" : ""}`}>
            <div className="text-[10px] text-[#aab2c3]">랩</div>
            <div className="font-display text-base font-semibold tabular-nums">{hud?.lap ?? 1}{!practice && <span className="text-[#8a93a6]">/{laps}</span>}</div>
          </div>
          <div className="hidden px-3 py-1.5 sm:block">
            <div className="text-[10px] text-[#aab2c3]">현재 랩</div>
            <div className={`font-display text-base font-semibold tabular-nums ${hud && !hud.lapClean && phase === "racing" ? "text-[#8a93a6] line-through decoration-[#e10600]" : ""}`}>{fmtTime(hud?.lapTime ?? 0)}</div>
            <SectorTimes times={hud?.sectorTimes ?? []} colors={hud?.sectors ?? []} />
          </div>
          <div className="hidden px-3 py-1.5 md:block">
            <div className="text-[10px] text-[#aab2c3]">최고 랩</div>
            <div className="font-display text-base font-semibold tabular-nums text-[#c99bff]">{fmtTime(practice ? cleanBest(hud?.lapLog ?? []) : hud?.bestLap ?? 0)}</div>
            <div className="text-[10px] tabular-nums text-[#8a93a6]">{practice ? <>내 기록 {pb ? fmtTime(pb) : "없음"}</> : <>직전 {fmtTime(hud?.lastLap ?? 0)}</>}</div>
          </div>
        </div>
      </div>

      {newPb > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-24 z-10 -translate-x-1/2 rounded bg-[#7b3fe4] px-4 py-2 text-center shadow-lg" role="status">
          <div className="text-xs font-semibold">개인 최고 기록</div>
          <div className="font-display text-2xl font-bold tabular-nums">{fmtTime(newPb)}</div>
        </div>
      )}

      {/* top-left unified HUD group: ranking board (or practice lap list) + minimap beside it + numeric speed below */}
      <div data-testid="hud-left-cluster" className="pointer-events-none absolute left-0 top-[3.5rem] flex items-start gap-1.5 max-sm:left-1.5 max-sm:top-[3.4rem] md:gap-2.5">
        {!practice && !inRoom && (
          <div data-testid="hud-ranking" className="max-h-[calc(100dvh-11rem)] w-[7.75rem] overflow-hidden text-[11px] shadow-[0_14px_34px_rgba(0,0,0,0.55)] sm:w-[9.5rem] md:w-[12rem] md:text-xs">
            <div className="flex items-stretch justify-between bg-[#0b0c10]/80 px-2 py-1 md:py-1.5">
              <span className="font-display text-[12px] font-black italic leading-none tracking-tight md:text-[13px]">에쁘 <span className="text-[#e10600]">1</span></span>
              <span className="self-center text-[9px] font-semibold uppercase tracking-[0.12em] text-[#aab2c3] md:text-[10px] md:tracking-[0.16em]">
                {tt ? "타임 트라이얼" : practice ? "연습" : <>LAP {hud?.lap ?? 1}/{laps}</>}
              </span>
            </div>
            {towerRows(hud?.tower ?? [], player).map(({ t, k, gap }) => (
              <div key={t.code + k} className={`flex items-center gap-1 border-b border-black/50 px-1.5 py-[1px] leading-[1.35] md:gap-1.5 md:py-[1.5px] md:leading-[1.4] ${t.player ? "bg-white text-[#0d0f14]" : k === 0 ? "bg-[#e10600] text-white" : "bg-[#0e1014]/72 text-white"} ${gap ? "border-t border-dashed border-white/25" : ""}`}>
                <span className="w-4 text-center font-display text-[10px] font-bold tabular-nums md:w-5 md:text-[11px]">{k + 1}</span>
                <span className="h-3 w-[3px] rounded-sm md:h-3.5" style={{ background: `linear-gradient(${t.color} 55%, ${t.color2} 55%)` }} />
                <span className="w-7 font-display font-bold md:w-9">{t.code}</span>
                <span className={`ml-auto pr-0.5 font-display tabular-nums ${t.player ? "text-[#0d0f14]" : "text-white/80"}`}>{t.gap}</span>
              </div>
            ))}
          </div>
        )}

        {practice && hud?.camera !== "dash" && (
          <LapList log={hud?.lapLog ?? []} pb={pb} clean={hud?.lapClean ?? true} running={phase === "racing"} lapTime={hud?.lapTime ?? 0} name={meta.name} />
        )}

        {/* transparent circuit minimap right beside the ranking board, with pure km/h integer directly underneath */}
        <div data-testid="hud-minimap-group" className="flex flex-col items-center">
          <div aria-label="서킷 지도">
            <canvas ref={miniRef} width={240} height={200} className="h-[67px] w-[80px] sm:h-[84px] sm:w-[100px] md:h-[96px] md:w-[115px] [@media(max-height:500px)]:h-[60px] [@media(max-height:500px)]:w-[72px]" />
          </div>
          <div
            data-testid="hud-speed"
            aria-label={`속도 ${hud?.speed ?? 0} km/h`}
            className="mt-0.5 font-display text-[26px] font-bold leading-none tabular-nums tracking-tight text-white [text-shadow:0_2px_10px_rgba(0,0,0,0.9)] sm:text-[32px] md:text-[38px] [@media(max-height:500px)]:text-[22px]"
          >
            {hud?.speed ?? 0}
          </div>
        </div>
      </div>

      {/* driver card: shown only when bottom-left touch pads are not active */}
      {hud && phase !== "grid" && (control === "phone" || camReady) && (
        <div className="pointer-events-none absolute left-2 bottom-[calc(1rem+env(safe-area-inset-bottom))] hidden w-[9rem] overflow-hidden bg-[#0b0c10]/72 shadow-[0_10px_28px_rgba(0,0,0,0.5)] md:block [@media(max-height:640px)]:hidden">
          <div className="flex items-stretch border-b border-white/10">
            <div className="grid w-8 place-items-center bg-white/12 font-display text-base font-bold tabular-nums">{hud.position}</div>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1">
              <span className="h-3.5 w-[3px] shrink-0 rounded-sm" style={{ background: myTeam.primary }} />
              <span className="truncate font-display text-[13px] font-bold uppercase tracking-wide">{me.code}</span>
              <span className="ml-auto shrink-0 font-display text-[11px] font-bold" style={{ color: TIRES[hud.tire].color }}>{TIRES[hud.tire].short}</span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <span className="font-display text-lg font-bold leading-none tabular-nums">{hud.tower[player]?.gap || "—"}</span>
            <span className="flex gap-1">
              {(hud.sectors ?? ["none", "none", "none"]).map((s, k) => <span key={k} className={`h-1.5 w-5 rounded-sm ${SECTOR_BG[s]}`} />)}
            </span>
          </div>
        </div>
      )}

      {!loadIssue && !contextLost && <RacePanels />}
      </div>
    </div>
  );
}
