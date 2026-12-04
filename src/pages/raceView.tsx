import { useContext, useCallback } from "react";
import { Link } from "react-router";
import { RaceCtx } from "./raceCtx";
import { RacePanels } from "./racePanels";
import { CAM_NAMES, hasMirror, fmtTime } from "../game/engine";
import { WEATHER, fmtClock } from "../game/sky";
import { TIRES } from "../game/tires";
import SteeringWheel from "../components/SteeringWheel";
import { SECTOR_BG, SectorTimes, LapList, gearLabel, towerRows, cleanBest } from "./raceHud";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function RaceView() {
  const c = useContext(RaceCtx);
  const { canvasRef, grid, hud, inRoom, laps, loading, me, meta, miniRef, muted, myTeam, newPb, pb, phase, player, practice, raceRef, setMuted, startHour, tt, uiScale, vp, weather } = c;
  // the wheel reads the live input every frame, so it turns exactly when the hands do
  const liveWheel = useCallback(() => (raceRef.current?.input.steer ?? 0) * 80, [raceRef]);
  // time trial: the live gap to the player's own best lap. Plus is slower, minus is faster.
  const ttDelta: number | null = hud?.tt ? hud.delta ?? null : null;
  const ttText = ttDelta === null ? "--.---" : `${ttDelta > 0.0005 ? "+" : ttDelta < -0.0005 ? "−" : ""}${Math.abs(ttDelta).toFixed(3)}`;
  const ttTone = ttDelta === null ? "text-[#8a93a6]" : ttDelta < -0.0005 ? "text-[#3ddc84]" : ttDelta > 0.0005 ? "text-[#ff6b6b]" : "text-white";
  return (
    <div className="race fixed inset-x-0 top-0 select-none overflow-hidden bg-[#0d0f14] text-white" style={{ height: vp.h ? `${vp.h}px` : "100dvh" }}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      <div className="absolute left-0 top-0" style={{ width: `calc(100% / ${uiScale})`, height: `calc(100% / ${uiScale})`, transform: `scale(${uiScale})`, transformOrigin: "top left" }}>

      {hud?.camera === "free" && (
        <div className="absolute inset-0 touch-none cursor-grab" aria-label="자유 카메라 방향 조절"
          onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) raceRef.current?.moveFreeCamera(e.movementX, e.movementY); }}
          onWheel={e => raceRef.current?.moveFreeCamera(0, 0, -Math.sign(e.deltaY) * 2)}>
          <div className="absolute left-1/2 bottom-32 flex -translate-x-1/2 gap-2" onPointerDown={e => e.stopPropagation()}>
            <button className="lg-btn px-3 py-2" onClick={() => raceRef.current?.moveFreeCamera(0, 0, 3)}>앞으로</button>
            <button className="lg-btn px-3 py-2" onClick={() => raceRef.current?.moveFreeCamera(0, 0, -3)}>뒤로</button>
          </div>
        </div>
      )}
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
          <button onClick={() => setMuted((m) => !m)} className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm" aria-pressed={muted}>{muted ? "소리 켜기" : "소리 끄기"}</button>
          {practice && phase === "racing" && (
            <button onClick={() => raceRef.current?.endPractice()} className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs font-semibold sm:px-3 sm:text-sm">{tt ? "기록 세션 끝내기" : "연습 끝내기"}</button>
          )}
          <button onClick={() => raceRef.current?.toggleCamera()} aria-label="시점 바꾸기" className="lg-btn whitespace-nowrap px-2.5 py-2 text-xs sm:px-3 sm:text-sm">{CAM_NAMES[hud?.camera ?? "chase"]} ↻</button>
        </div>
        {(!hud || !hasMirror(hud.camera)) && (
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

      {/* practice: the lap list */}
      {practice && <LapList log={hud?.lapLog ?? []} pb={pb} clean={hud?.lapClean ?? true} running={phase === "racing"} lapTime={hud?.lapTime ?? 0} name={meta.name} />}

      {newPb > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-24 z-10 -translate-x-1/2 rounded bg-[#7b3fe4] px-4 py-2 text-center shadow-lg" role="status">
          <div className="text-xs font-semibold">개인 최고 기록</div>
          <div className="font-display text-2xl font-bold tabular-nums">{fmtTime(newPb)}</div>
        </div>
      )}

      {/* rear-view mirror: the 3D canvas draws the road behind into the same rectangle, this is
          only the housing around it. Both use 22% of the width at 1.2% from the top (the mirror
          was 30%: smaller now, so it covers less of the road ahead). */}
      {hud && hasMirror(hud.camera) && (
        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2" style={{ top: "1.2%", width: "22%" }} aria-hidden="true">
          <div className="w-full rounded-[9px] border border-white/30 shadow-[0_8px_26px_rgba(0,0,0,0.6)] ring-1 ring-black/60" style={{ aspectRatio: "3.4 / 1" }} />
        </div>
      )}

      {/* timing tower: broadcast style, dark rows, red leader, white player row */}
      <div className={`pointer-events-none absolute left-0 top-[3.5rem] hidden max-h-[calc(100dvh-4.5rem)] w-[12rem] overflow-hidden text-xs shadow-[0_14px_34px_rgba(0,0,0,0.55)] ${practice || inRoom ? "" : "md:block"}`}>
        <div className="flex items-stretch justify-between bg-[#0b0c10]/80 px-2 py-1.5">
          <span className="font-display text-[13px] font-black italic leading-none tracking-tight">에쁘 <span className="text-[#e10600]">1</span></span>
          <span className="self-center text-[10px] font-semibold uppercase tracking-[0.16em] text-[#aab2c3]">
            {tt ? "타임 트라이얼" : practice ? "연습" : <>LAP {hud?.lap ?? 1}/{laps}</>}
          </span>
        </div>
        {towerRows(hud?.tower ?? [], player).map(({ t, k, gap }) => (
          <div key={t.code + k} className={`flex items-center gap-1.5 border-b border-black/50 px-1.5 py-[1.5px] leading-[1.4] ${t.player ? "bg-white text-[#0d0f14]" : k === 0 ? "bg-[#e10600] text-white" : "bg-[#0e1014]/72 text-white"} ${gap ? "border-t border-dashed border-white/25" : ""}`}>
            <span className="w-5 text-center font-display text-[11px] font-bold tabular-nums">{k + 1}</span>
            <span className="h-3.5 w-[3px] rounded-sm" style={{ background: `linear-gradient(${t.color} 55%, ${t.color2} 55%)` }} />
            <span className="w-9 font-display font-bold">{t.code}</span>
            <span className={`ml-auto pr-0.5 font-display tabular-nums ${t.player ? "text-[#0d0f14]" : "text-white/80"}`}>{t.gap}</span>
          </div>
        ))}
      </div>

      {/* driver card, bottom left over the minimap: position, name, tyre, gap, sectors */}
      {hud && phase !== "grid" && (
        <div className="pointer-events-none absolute left-2 bottom-[calc(12.6rem+env(safe-area-inset-bottom))] hidden w-[13.5rem] overflow-hidden bg-[#0b0c10]/72 shadow-[0_10px_28px_rgba(0,0,0,0.5)] md:block [@media(max-height:640px)]:hidden">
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

      {/* minimap */}
      <div className="pointer-events-none absolute left-2 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] lg-chip p-1 max-sm:bottom-auto max-sm:top-[3.75rem] [@media(max-height:640px)]:bottom-auto [@media(max-height:640px)]:top-[3.75rem]">
        <canvas ref={miniRef} width={220} height={180} className="h-[86px] w-[106px] md:h-[140px] md:w-[172px] [@media(max-height:640px)]:h-[96px] [@media(max-height:640px)]:w-[118px]" />
      </div>

      {/* speed / gear / wheel */}
      <div className="pointer-events-none absolute left-1/2 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] flex -translate-x-1/2 items-end gap-2 sm:gap-4">
        <div className="text-right">
          <div className="font-display text-4xl font-bold leading-none tabular-nums md:text-5xl">{hud?.speed ?? 0}</div>
          <div className="text-[11px] text-[#aab2c3]">km/h</div>
        </div>
        <div className="flex flex-col items-center">
          {/* the wheel on screen follows the driver's input directly, so a hand movement and the
              displayed wheel move together instead of the wheel lagging behind the car */}
          <SteeringWheel live={liveWheel} angle={(hud?.hands ?? hud?.steer ?? 0) * 80} rpm={hud?.rpm ?? 4000} gear={gearLabel(hud?.gear ?? 0)} className="w-[132px] sm:w-[168px] md:w-[196px] [@media(max-height:640px)]:w-[132px]" />
          <div className="mt-1 flex w-32 gap-1 sm:w-40">
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-white/15"><div className="h-full bg-[#2bd46b]" style={{ width: `${(hud?.throttle ?? 0) * 100}%` }} /></div>
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-white/15"><div className="h-full bg-[#e10600]" style={{ width: `${(hud?.brake ?? 0) * 100}%` }} /></div>
          </div>
        </div>
        <div>
          <div className={`font-display text-4xl font-bold leading-none md:text-5xl ${hud?.gear === -1 ? "text-[#4ea1ff]" : ""}`}>{gearLabel(hud?.gear ?? 0)}</div>
          <div className="text-[11px] text-[#aab2c3]">기어</div>
        </div>
      </div>


      <RacePanels />
      </div>
    </div>
  );
}
