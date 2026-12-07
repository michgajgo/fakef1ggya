import { useCallback, useContext, useEffect, useRef, useState, type PointerEvent } from "react";
import { RaceCtx } from "./raceCtx";
import { TrialReplay } from "./TrialReplay";
import CameraView from "../components/CameraView";
import { CAM_NAMES, PART_NAMES, fmtTime, type CamMode } from "../game/engine";
import { TEAMS } from "../game/circuits";
import { COMPOUNDS, TIRES } from "../game/tires";
import type { Level } from "../game/settings";
import { CheckPanel, DamagePanel, GESTURE_TEXT, LapChart, PracticeResults, TireIcon, setupTip } from "./raceHud";

type TouchKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function RacePanels() {
  const c = useContext(RaceCtx);
  const [replayOpen, setReplayOpen] = useState(false);
  const { wheelCode, phoneStatus, phoneReady, phoneVerify, approvePhone, reconnectPhone, copyPhoneLink, phoneCopied, LEVELS, WEATHER, allReady, cam, camMsg, camReady, check, control, copied, copyRoom, countdown, diff, engineer, fmtClock, go, grid, hud, inRoom, keys, laps, loading, me, meta, micToggle, myReady, myTeam, nav, partOfDay, pb, phase, pit, pitButton, player, poseProgress, practice, tt, raceRef, radioMode, radioOn, radioStatus, readyCount, rerollTime, rerollWeather, restart, roomCode, roomPlayers, roomSize, roomStatus, sens, setControl, setDiff, setRadioMode, setRadioOn, setSens, setTire, startCamera, startHour, startNow, tire, touchDrive, toggleReady, vis, visionRef, voiceCheck, voiceTest, weather, mist, setMistLevel, setRainLevel } = c;
  const replayRace = tt && phase === "finished" ? raceRef.current : null;
  const replayTrace = replayRace?.getTrialBest();
  const rainLevel = weather === "rain" ? 1 : weather === "drizzle" ? 0.45 : 0;
  // Track every active pointer by pointerId so multi-touch steering + pedal inputs stay independent
  // and any pointerup, pointercancel, blur, tab hide, or phase exit releases stuck keys immediately.
  const activePointers = useRef<Map<number, TouchKey>>(new Map());
  const [padHeld, setPadHeld] = useState<Record<TouchKey, boolean>>({
    ArrowLeft: false,
    ArrowRight: false,
    ArrowUp: false,
    ArrowDown: false,
  });
  const syncTouchKeys = useCallback(() => {
    const held: Record<TouchKey, boolean> = {
      ArrowLeft: false,
      ArrowRight: false,
      ArrowUp: false,
      ArrowDown: false,
    };
    for (const code of activePointers.current.values()) held[code] = true;
    keys.current.ArrowLeft = held.ArrowLeft;
    keys.current.ArrowRight = held.ArrowRight;
    keys.current.ArrowUp = held.ArrowUp;
    keys.current.ArrowDown = held.ArrowDown;
    setPadHeld((prev) =>
      prev.ArrowLeft === held.ArrowLeft &&
      prev.ArrowRight === held.ArrowRight &&
      prev.ArrowUp === held.ArrowUp &&
      prev.ArrowDown === held.ArrowDown
        ? prev
        : held,
    );
  }, [keys]);
  const clearTouchKeys = useCallback(() => {
    if (activePointers.current.size === 0 && !keys.current.ArrowLeft && !keys.current.ArrowRight && !keys.current.ArrowUp && !keys.current.ArrowDown) return;
    activePointers.current.clear();
    syncTouchKeys();
  }, [keys, syncTouchKeys]);
  const onPadDown = useCallback((code: TouchKey) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    if (e.pointerType === "touch") touchDrive.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or unsupported capture */ }
    activePointers.current.set(e.pointerId, code);
    syncTouchKeys();
  }, [syncTouchKeys, touchDrive]);
  const onPadUp = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    if (!activePointers.current.has(e.pointerId)) return;
    activePointers.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch { /* already released */ }
    syncTouchKeys();
  }, [syncTouchKeys]);
  const onPadCancel = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    if (!activePointers.current.has(e.pointerId)) return;
    activePointers.current.delete(e.pointerId);
    syncTouchKeys();
  }, [syncTouchKeys]);
  useEffect(() => {
    if (phase !== "racing") clearTouchKeys();
  }, [phase, clearTouchKeys]);
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState !== "visible") clearTouchKeys(); };
    window.addEventListener("blur", clearTouchKeys);
    window.addEventListener("pagehide", clearTouchKeys);
    window.addEventListener("orientationchange", clearTouchKeys);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", clearTouchKeys);
      window.removeEventListener("pagehide", clearTouchKeys);
      window.removeEventListener("orientationchange", clearTouchKeys);
      document.removeEventListener("visibilitychange", onHidden);
      clearTouchKeys();
    };
  }, [clearTouchKeys]);
  // On a phone (or on a keyboard without a camera) DRS is a button rather than a hand signal.
  // It writes its own flag, not the D key, because D also steers the car right.
  const [touchDrs, setTouchDrs] = useState(false);
  useEffect(() => () => { delete keys.current.DRS; }, [keys]);
  const toggleDrs = () => {
    const next = !touchDrs;
    setTouchDrs(next);
    keys.current.DRS = next;
  };
  return (
    <>
      {phase === "racing" && hud?.radio && (
        <div role="status" className="pointer-events-none absolute inset-x-0 top-[5.45rem] z-10 mx-auto w-fit max-w-[min(90%,26rem)] rounded border border-sky-300/30 bg-[#0a1828]/95 px-3 py-2 text-center text-xs text-white">
          <span className="mr-2 font-bold text-[#9ed7ff]">팀 라디오</span>{hud.radio}
        </div>
      )}
      {/* tyre + pit */}
      {phase !== "grid" && hud && (
        <div className="absolute right-2 top-[5.8rem] flex flex-col items-end gap-1">
          <div className="pointer-events-none flex items-center gap-2 rounded bg-black/40 px-2 py-1 text-[10px] tabular-nums" aria-label="차량 및 타이어 상태">
            <DamagePanel d={hud.damage} />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1">
                <span className="font-bold" style={{color:TIRES[hud.tire].color}}>{TIRES[hud.tire].short}</span>
                <span className="h-1 w-10 overflow-hidden rounded bg-white/20"><span className="block h-full" style={{width:`${Math.max(0,100-hud.wear*100)}%`,background:hud.wear>0.7?"#ffb72e":"#40e57a"}} /></span>
                <span>{Math.max(0,Math.round(100-hud.wear*100))}%</span>
              </div>
              <div className="flex gap-2 text-white/80">
                <span title="노면 온도">노면 {hud.surfaceTemp.toFixed(0)}°</span>
                <span title="타이어 온도" className={hud.tireTemp>132?"text-red-400":"text-cyan-300"}>타이어 {hud.tireTemp}°</span>
              </div>
            </div>
          </div>
          {phase === "racing" && pit?.state === "none" && (
            <div className="lg-chip flex items-center gap-1 p-1">
              {pit.requested && COMPOUNDS.map((c) => (
                <button key={c} type="button" onClick={() => raceRef.current?.setPitTire(c)} aria-pressed={pit.next === c} aria-label={`${TIRES[c].name}로 교체`}
                  className={`grid h-9 w-9 place-items-center rounded ${pit.next === c ? "bg-white/25" : "hover:bg-white/10"}`}><TireIcon c={c} /></button>
              ))}
              <button type="button" onClick={pitButton} aria-pressed={pit.requested}
                className={`lg-btn h-9 px-3 text-sm font-semibold ${pit.requested ? "lg-on-yellow" : ""}`}>
                {pit.requested ? "피트 인 취소" : pit.repair.length ? "피트 인 · 수리" : "피트 인"}
              </button>
            </div>
          )}
          {inRoom && (
            <div className="lg-chip hidden w-[196px] px-2.5 py-1.5 text-xs sm:block">
              <div className="flex items-center justify-between">
                <span className="text-[#aab2c3]">게스트 방</span>
                <span className={roomStatus === "online" ? "text-[#2bd46b]" : "text-[#f5c518]"}>
                  {roomStatus === "online" ? `${readyCount}/${roomSize} 준비` : roomStatus === "offline" ? "다시 연결 중" : "연결 중"}
                </span>
              </div>
              <button type="button" onClick={copyRoom} aria-label={`초대 코드 ${roomCode} 복사`} className="lg-btn mt-1 flex w-full items-center justify-between px-2 py-1">
                <span className="font-display text-sm font-bold tracking-[0.3em]">{roomCode}</span>
                <span className="text-[10px] text-[#8a93a6]">{copied ? "복사됨" : "복사"}</span>
              </button>
              {roomPlayers.length === 0 ? (
                <div className="mt-1 text-[11px] leading-snug text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>친구에게 코드를 보내면 같이 달려요</div>
              ) : roomPlayers.map((p) => (
                <div key={p.id} className="mt-1 flex items-center gap-1.5 text-[11px]">
                  <span className="h-2.5 w-1 rounded-sm" style={{ background: TEAMS[p.team]?.primary ?? "#888" }} />
                  <span className="min-w-0 flex-1 truncate">{p.name}{p.host ? " · 방장" : ""}</span>
                  <span className={p.ready ? "text-[#2bd46b]" : "text-[#aab2c3]"}>{p.ready ? "✓" : ""}</span>
                  <span className="font-display tabular-nums text-[#aab2c3]">{p.lap > 0 ? `${p.lap}랩` : "출발 전"}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {pit && pit.state !== "none" && (
        <div className="pointer-events-none absolute left-1/2 top-[38%] -translate-x-1/2 text-center">
          {pit.state === "box" ? (
            <div className="lg px-6 py-3">
              <div className="text-sm font-medium text-[#f5c518] mb-1">수리 중</div>
              <div className="text-sm text-[#aab2c3] mb-2">{pit.repair.length ? pit.repair.map((k) => PART_NAMES[k]).join(" · ") : "프론트 윙 왼쪽 · 프론트 윙 오른쪽 · 리어 윙"} 복원 중</div>
              <div className="font-display text-4xl font-bold tabular-nums text-[#fff]">{pit.timer.toFixed(1)}<span className="text-lg text-[#aab2c3]">초</span></div>
              <div className="mx-auto mt-2 h-1.5 w-44 overflow-hidden rounded bg-white/15"><div className="h-full bg-[#2bd46b]" style={{ width: `${Math.min(100, (pit.timer / Math.max(0.1, pit.stop)) * 100)}%` }} /></div>
              <div className="text-[10px] text-[#8a93a6] mt-2">수리 완료 후 바로 재출발</div>
            </div>
          ) : pit.limiter ? (
            <div className="rounded bg-[#1f6feb] px-4 py-1.5 font-display text-lg font-bold">피트 리미터 80</div>
          ) : null}
        </div>
      )}

      {control === "phone" && (phase === "racing" || phase === "lights") && phoneStatus !== "online" && (
        <div className="lg-chip absolute z-20 left-1/2 top-1/3 w-[min(90vw,360px)] -translate-x-1/2 space-y-2 p-3 text-center text-sm">
          <b className="text-amber-300">핸들 연결 끊김 · 자동 감속 중</b>
          <input readOnly value={wheelCode} aria-label="재연결 코드" onFocus={e => e.target.select()} className="w-full rounded bg-black p-2 text-center text-2xl tracking-[.25em] font-mono" />
          {phoneVerify && <div className="space-y-1"><p>휴대폰 확인 번호와 같은지 확인: <b>{phoneVerify}</b></p><button onClick={approvePhone} className="lg-btn lg-cta px-3 py-2">연결 허용</button></div>}
          <div className="flex justify-center gap-2"><button onClick={reconnectPhone} className="lg-btn px-3 py-2">새 코드</button><button onClick={copyPhoneLink} className="lg-btn px-3 py-2">링크 복사</button><button onClick={() => setControl("keyboard")} className="lg-btn px-3 py-2">터치 전환</button></div>
        </div>
      )}
      {control === "phone" && phase === "racing" && phoneStatus === "online" && !phoneReady && <div className="lg-chip pointer-events-none absolute left-1/2 top-1/3 -translate-x-1/2 px-4 py-3 text-center text-sm text-amber-300">자이로 신호 대기 · 휴대폰에서 중앙 보정을 확인하세요.</div>}
      {/* camera feed */}
      {camReady && visionRef.current && (
        <div className="absolute right-2 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] w-[136px] max-sm:bottom-auto max-sm:top-[3.75rem] md:w-[216px] [@media(max-height:640px)]:w-[152px]">
          <CameraView vision={visionRef.current} />
          <div className="mt-1 lg-chip flex items-center justify-between gap-1 px-2 py-1 text-[10px] md:text-xs">
            <span className={vis.hands === 2 ? "text-[#2bd46b]" : vis.source === "none" ? "text-[#ff6b6b]" : "text-[#f5c518]"}>
              {vis.source === "hands" ? "두 손 인식" : vis.source === "body" ? "몸으로 인식" : vis.source === "one-hand" ? "한 손 인식" : "손이 안 보여요"}
            </span>
            <span className={vis.gesture === "drs" ? "text-[#c99bff]" : "text-[#aab2c3]"}>{GESTURE_TEXT[vis.gesture]}</span>
            <span className="tabular-nums text-[#8a93a6]">인식 {vis.fps}</span>
          </div>
        </div>
      )}

      {/* messages, lights */}
      {hud?.message && phase !== "grid" && (
        <div className="lg-chip pointer-events-none absolute left-1/2 top-24 max-w-[90vw] -translate-x-1/2 px-4 py-2 text-center text-lg font-semibold max-sm:top-48 max-sm:text-base">{hud.message}</div>
      )}
      {camReady && phase === "racing" && vis.source === "none" && vis.lostFor > 700 && (
        <div className="pointer-events-none absolute left-1/2 top-1/3 -translate-x-1/2 rounded bg-[#e10600] px-5 py-3 text-lg font-semibold">두 손을 카메라 앞으로 들어 주세요</div>
      )}
      {phase === "lights" && (
        <div className="lg-chip pointer-events-none absolute left-1/2 top-24 flex -translate-x-1/2 gap-2 p-3 max-sm:top-[34%] sm:gap-3 sm:p-4 [@media(max-height:640px)]:top-16 [@media(max-height:640px)]:p-2.5">
          {[0, 1, 2, 3, 4].map((k) => (
            <div key={k} className="flex flex-col gap-2">
              {[0, 1].map((r) => <div key={r} className={`h-8 w-8 rounded-full md:h-11 md:w-11 [@media(max-height:640px)]:h-7 [@media(max-height:640px)]:w-7 ${k < (hud?.lights ?? 0) ? "bg-[#ff1a1a] shadow-[0_0_24px_#ff1a1a]" : "bg-[#2a0b0b]"}`} />)}
            </div>
          ))}
        </div>
      )}
      {phase === "lights" && camReady && (
        <div className="lg-chip pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 px-4 py-2 text-center text-sm font-semibold sm:text-base max-sm:top-[52%]" style={{ wordBreak: "keep-all" }} aria-live="polite">
          {vis.hands === 2 ? <span className="text-[#2bd46b]">핸들 인식 중 · 신호가 꺼지면 출발</span> : "두 주먹을 가슴 앞에 똑바로 들고 기다려요"}
        </div>
      )}

      {/* pre-race setup */}
      {phase === "grid" && !loading && check && (
        <CheckPanel
          step={check} voiceOn={voiceCheck} vision={visionRef.current} vis={vis} progress={poseProgress}
          engineer={engineer} test={voiceTest} radioStatus={radioStatus} radioMode={radioMode}
          onStart={startNow} onMic={micToggle}
          onBack={c.cancelStart}
        />
      )}

      {phase === "grid" && !loading && !check && (
        <div className="surface-light absolute inset-0 z-20 flex overflow-y-auto bg-black/55 p-3 sm:p-4">
          <div className="lg m-auto w-full max-w-5xl p-4 sm:p-5 md:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h1 className="font-display text-2xl font-bold sm:text-3xl">{meta.name} <span className="text-base font-normal text-[#8a93a6] sm:text-lg">{meta.country}</span></h1>
              <div className="text-sm text-[#aab2c3]">{meta.km.toFixed(3)} km · {meta.turns}개 코너 · {tt ? <>타임 트라이얼 · 내 기록 {pb ? fmtTime(pb) : "없음"}</> : practice ? <>혼자 연습 · 내 기록 {pb ? fmtTime(pb) : "없음"}</> : inRoom ? <>{laps}랩 · 게스트 경기</> : <>{laps}랩 · {grid + 1}번 그리드</>}</div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-1.5 rounded-sm" style={{ background: myTeam.primary }} />
                <b className="font-display tabular-nums">{me.num}</b> {me.name} <span className="text-[#8a93a6]">{myTeam.name} {myTeam.car}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-[#8a93a6]">현지 시각</span>
                <b className="font-display tabular-nums">{fmtClock(startHour)}</b>
                <span className="text-[#aab2c3]">{partOfDay(startHour)}</span>
                <button type="button" onClick={rerollTime} className="lg-btn px-2 py-1 text-xs">다른 시간</button>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-[#8a93a6]">날씨</span>
                <b className={weather === "rain" ? "text-[#7cc4ff]" : ""}><span aria-hidden>{WEATHER[weather].icon} </span>{WEATHER[weather].name}</b>
                <span className="text-[#aab2c3]">{WEATHER[weather].note}</span>
                <button type="button" onClick={rerollWeather} className="lg-btn px-2 py-1 text-xs">다른 날씨</button>
              </span>
              <label className="flex items-center gap-2">
                <span className="text-[#8a93a6]">시점 미리 변경</span>
                <select aria-label="출발 시점" className="lg-btn px-2 py-1 text-xs bg-[#171b24] text-white" value={hud?.camera ?? "tcam"} onChange={(e) => raceRef.current?.setCamera(e.target.value as CamMode)}>
                  {(Object.keys(CAM_NAMES) as CamMode[]).map(mode => <option key={mode} value={mode}>{CAM_NAMES[mode]}</option>)}
                </select>
              </label>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
              <span className="flex items-center gap-1.5">
                <span className="text-[#8a93a6]">비 강도</span>
                {[{ v: 0, l: "비 없음" }, { v: 0.45, l: "적은 비" }, { v: 1, l: "많은 비" }].map((x) => (
                  <button key={x.v} type="button" onClick={() => setRainLevel(x.v)} aria-pressed={Math.abs(rainLevel - x.v) < 0.01}
                    className={`lg-chip px-2 py-1 ${Math.abs(rainLevel - x.v) < 0.01 ? "lg-chip-on" : ""}`}>{x.l}</button>
                ))}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="text-[#8a93a6]">안개</span>
                {[{ v: 0, l: "없음" }, { v: 0.45, l: "옅게" }, { v: 0.8, l: "보통" }, { v: 1.35, l: "짙게" }].map((x) => (
                  <button key={x.v} type="button" onClick={() => setMistLevel(x.v)} aria-pressed={Math.abs(mist - x.v) < 0.01}
                    className={`lg-chip px-2 py-1 ${Math.abs(mist - x.v) < 0.01 ? "lg-chip-on" : ""}`}>{x.l}</button>
                ))}
              </span>
            </div>
            {tt && !inRoom && (
              <fieldset className="mt-3 border-t border-white/15 pt-2 text-sm">
                <legend className="pr-2 font-semibold">타임 트라이얼 표시</legend>
                <div className="flex flex-wrap gap-x-5">
                  <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={c.trialGhostOn} onChange={(e) => c.setTrialGhostOn(e.target.checked)} />내 기록 고스트</label>
                  <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={c.trialGuideOn} onChange={(e) => c.setTrialGuideOn(e.target.checked)} />레이싱 라인</label>
                </div>
                <p className="text-xs leading-relaxed text-[#aab2c3]">{c.trialHasGhost ? "이 브라우저에 저장한 타임 트라이얼 최고 랩과 달려요." : "준비 랩 다음에 깨끗한 랩을 완주하면, 같은 서킷에서 고스트와 달릴 수 있어요."}</p>
              </fieldset>
            )}
            {inRoom && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-[#7b3fe4]/50 bg-[#7b3fe4]/10 px-3 py-2 text-sm">
                <span className="font-semibold">게스트 방</span>
                <button type="button" onClick={copyRoom} className="lg-btn px-2 py-0.5 font-display text-base font-bold tracking-[0.35em]" aria-label={`초대 코드 ${roomCode} 복사`}>{roomCode}</button>
                <span className="text-[#aab2c3]">{copied ? "복사했어요" : "눌러서 복사"}</span>
                <span className={roomStatus === "online" ? "text-[#2bd46b]" : "text-[#f5c518]"}>{roomStatus === "online" ? `친구 ${roomPlayers.length}명 접속` : roomStatus === "offline" ? "다시 연결하는 중" : "방에 연결하는 중"}</span>
                <span className="w-full text-xs text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
                  이 방에는 컴퓨터 차가 없어요. 친구들 차만 같은 트랙에 보여요. 모두 준비를 누르면 4.5초 뒤에 함께 출발해요.
                </span>
                <span className="w-full text-xs text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
                  같은 와이파이의 친구는 초대 코드만 넣으면 이어져요. (개발용으로 한 컴퓨터에서 <b className="text-[#c8cfdc]">npm run lan</b>으로 직접 열 수도 있어요.)
                </span>
                {roomPlayers.length > 0 && (
                  <ul className="flex w-full flex-wrap gap-x-3 gap-y-1 text-xs">
                    {roomPlayers.map((p) => (
                      <li key={p.id} className={`flex items-center gap-1 ${p.ready ? "text-[#2bd46b]" : "text-[#aab2c3]"}`}>
                        <span className="h-2.5 w-1 rounded-sm" style={{ background: TEAMS[p.team]?.primary ?? "#888" }} />
                        {p.name}{p.ready ? " 준비 ✓" : " 준비 중"}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="mt-4 grid gap-5 md:grid-cols-[1.15fr_1fr]">
              {/* left: camera check or keyboard help */}
              <div>
                <div className="mb-2 flex overflow-hidden rounded border border-white/10 text-sm">
                  {(["camera", "keyboard", "phone"] as const).map((c) => (
                    <button key={c} type="button" onClick={() => setControl(c)} aria-pressed={control === c}
                      className={`flex-1 px-3 py-2 ${control === c ? "bg-white font-semibold text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
                      {c === "camera" ? "카메라 (손·몸)" : c === "phone" ? "스마트폰 핸들" : "키보드 · 터치"}
                    </button>
                  ))}
                </div>
                {control === "phone" ? (
                  <div className="space-y-3 rounded bg-black/40 p-4 text-sm">
                    <b className={phoneStatus === "online" ? "text-green-400" : "text-amber-300"}>{phoneStatus === "online" ? (phoneReady ? "핸들 연결 및 자이로 보정 완료" : "핸들 연결됨 · 휴대폰에서 자이로 활성화") : phoneStatus === "offline" ? "연결 실패 · 새 코드 생성" : "스마트폰 연결 대기 중"}</b>
                    <p>인터넷에 연결한 휴대폰에서 게임의 ‘이 기기를 스마트폰 핸들로 사용’을 선택하고 6자리 코드를 입력하세요. 휴대폰 확인 번호와 일치하면 연결 허용을 누르세요. 또는 아래 연결 링크를 휴대폰에서 여세요.</p>
                    <input readOnly value={wheelCode} aria-label="스마트폰 핸들 연결 코드" onFocus={e => e.target.select()} className="w-full rounded bg-black/60 p-2 text-center font-mono text-3xl tracking-[.25em]" />
                    {phoneVerify && phoneStatus !== "online" && <div className="rounded border border-green-400/40 p-3 text-center"><p>휴대폰에 표시된 확인 번호와 일치하나요?</p><div className="my-2 font-mono text-2xl tracking-[.2em] text-green-300">{phoneVerify}</div><button onClick={approvePhone} className="lg-btn lg-cta px-4 py-2">연결 허용</button></div>}
                    <div className="flex flex-wrap gap-2"><button onClick={copyPhoneLink} className="lg-btn px-3 py-2">{phoneCopied ? "복사 완료" : "연결 링크 복사"}</button><button onClick={reconnectPhone} className="lg-btn px-3 py-2">새 코드</button></div>
                    <p className="text-xs text-[#aab2c3]">휴대폰에서 자이로 센서를 켜고 가로로 잡으세요. 기기 자체를 좌우로 돌리면 조향됩니다. 자동 가속·감속을 지원하며 브레이크가 우선합니다. 지원 휴대폰에서는 충돌 진동이 전달됩니다. 연결 또는 센서 신호가 끊기면 자동 감속합니다.</p>
                  </div>
                ) : control === "keyboard" ? (
                  <div className="rounded bg-black/40 p-4 text-sm leading-[1.8] text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
                    <div><b className="text-white">← →</b> 조향 · <b className="text-white">↑</b> 가속 · <b className="text-white">↓ / 스페이스</b> 브레이크 (멈춘 뒤 계속 누르면 후진)</div>
                    <div><b className="text-white">P</b> 피트 인 · <b className="text-white">V</b> 무전 · <b className="text-white">D</b> DRS · <b className="text-white">C</b> 시점 · <b className="text-white">R</b> 트랙 복귀 · <b className="text-white">M</b> 소리</div>
                    <div className="mt-2 text-[#8a93a6]">휴대폰·태블릿에서는 화면 아래 버튼으로 조종하고 가속은 자동이에요. 브레이크를 누르면 서고, 멈춘 뒤 계속 누르면 후진해요. 키보드로는 가속도 직접 하며, 손을 떼면 차는 알아서 달리지 않아요.</div>
                  </div>
                ) : cam === "on" && visionRef.current ? (
                  <div>
                    <CameraView vision={visionRef.current} large />
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-live="polite">
                      <span className={vis.hands === 2 ? "text-[#2bd46b]" : vis.source === "none" ? "text-[#ff6b6b]" : "text-[#f5c518]"}>
                        {vis.hands === 2 ? "두 손을 잡았어요" : vis.source === "one-hand" ? "한 손만 보여요" : vis.source === "body" ? "몸으로 조종해요" : "두 주먹을 가슴 앞으로 들어 주세요"}
                      </span>
                      {setupTip(vis.quality) && <span className="text-[#f5c518]" style={{ wordBreak: "keep-all" }}>{setupTip(vis.quality)}</span>}
                      <span className="tabular-nums text-[#8a93a6]" aria-label="손 회전 각도">손 회전 {Math.round(vis.turn)}°</span>
                      <span className="ml-auto tabular-nums text-[#8a93a6]">인식 {vis.fps}/초</span>
                    </div>
                    <div className="mt-2 flex items-center gap-2 text-sm">
                      <span className="text-[#8a93a6]">핸들 민감도</span>
                      <div className="flex overflow-hidden rounded border border-white/10">
                        {(["low", "normal", "high"] as const).map((x) => (
                          <button key={x} type="button" aria-pressed={sens === x} onClick={() => { setSens(x); visionRef.current?.setSensitivity(x); }}
                            className={`px-3 py-1.5 ${sens === x ? "bg-white font-semibold text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
                            {x === "low" ? "둔하게" : x === "normal" ? "보통" : "민감하게"}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid aspect-[16/9] place-items-center rounded bg-black/50 p-6 text-center">
                    <div>
                      <div className="text-sm leading-relaxed text-[#c8cfdc]" style={{ wordBreak: "keep-all" }}>
                        {cam === "loading" ? camMsg || "준비하고 있어요" : cam === "error" ? camMsg : `버튼을 누르면 ${voiceCheck ? "먼저 “박스 박스”로 팀 라디오를 시험하고, " : ""}카메라가 켜져 핸들 자세를 확인한 뒤 자동으로 출발해요.`}
                      </div>
                      {cam === "error" && (
                        <div className="mt-4 flex justify-center gap-2">
                          <button onClick={startCamera} className="rounded bg-white px-4 py-2 font-semibold text-[#0d0f14] hover:bg-[#e8e8e8]">다시 시도</button>
                          <button onClick={() => setControl("keyboard")} className="lg-btn px-4 py-2">키보드로 달리기</button>
                        </div>
                      )}
                      {cam === "loading" && <div className="mx-auto mt-4 h-1 w-32 overflow-hidden rounded bg-white/10"><div className="h-full w-1/3 animate-[load_1.2s_ease-in-out_infinite] bg-[#e10600]" /></div>}
                    </div>
                  </div>
                )}
                {control === "camera" && (
                  <details className="mt-3 rounded bg-black/30 px-3 py-2 text-sm text-[#c8cfdc]" open={cam !== "on"}>
                    <summary className="cursor-pointer font-semibold text-white">카메라로 조종하는 방법</summary>
                    <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-[1.7]" style={{ wordBreak: "keep-all" }}>
                      <li>두 주먹을 <b className="text-white">가슴 앞, 어깨 너비</b>로 들고 진짜 핸들처럼 <b className="text-white">돌려요</b>. 손을 앞뒤로 움직여도 돌린 각도만 읽어요.</li>
                      <li>가운데에서는 부드럽게 조향하고, 손을 더 돌릴수록 깊게 꺾여요. 보통 감도에서는 약 52°에서 최대 조향에 도달해요.</li>
                      <li><b className="text-white">손바닥을 펴고 손가락을 위로</b> 하면 DRS가 열려요. 어느 위치든 상관없고, 두 손 중 한 손만 펴도 돼요. 다시 주먹을 쥐면 닫혀요.</li>
                      <li><b className="text-white">손등이 카메라를 향하게 손가락을 아래로</b> 내리면 그동안 브레이크가 잡혀요. 다시 주먹을 쥐면 바로 풀려요.</li>
                      <li>DRS는 직선 구간(DRS 존)에서 앞차와 1초 안쪽일 때만 열리고, 첫 랩·비 오는 날은 막혀요. 브레이크를 잡으면 DRS는 닫혀요. 후진은 키보드(↓)로 해요.</li>
                      <li>한 손이 화면 밖으로 나가도 남은 손으로 계속 조종돼요. 두 손이 다 사라지면 차가 천천히 멈춰요.</li>
                      <li>멀리 앉아도 손 주변을 확대해서 찾아요. 얼굴과 손이 밝게 보이도록 조명을 마주 보세요.</li>
                    </ul>
                  </details>
                )}
              </div>

              {/* right: difficulty, tyres, assists */}
              <div className="flex flex-col gap-4 text-sm">
                <fieldset>
                  <legend className="mb-2 text-[#8a93a6]">난이도</legend>
                  <div className="grid grid-cols-4 overflow-hidden rounded border border-white/10">
                    {LEVELS.map((l, k) => (
                      <button key={l.name} type="button" onClick={() => setDiff(k as Level)} aria-pressed={diff === k}
                        className={`px-2 py-2 ${diff === k ? "bg-[#e10600] font-semibold text-white" : "text-[#c8cfdc] hover:bg-white/5"}`}>{l.name}</button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{practice ? "연습에선 상대가 없어요. 난이도는 핸들 도움, 벽에 닿을 때 잃는 속도, 타이어 마모만 바꿔요." : LEVELS[diff].note}</p>
                </fieldset>
                <fieldset>
                  <legend className="mb-2 text-[#8a93a6]">출발 타이어</legend>
                  <div className="grid grid-cols-3 gap-2">
                    {COMPOUNDS.map((c) => (
                      <button key={c} type="button" onClick={() => setTire(c)} aria-pressed={tire === c}
                        className={`rounded border p-2.5 text-left transition-colors ${tire === c ? "border-white bg-white/10" : "border-white/10 hover:border-white/30"}`}>
                        <div className="flex items-center gap-2">
                          <TireIcon c={c} />
                          <span className="font-semibold">{TIRES[c].name}</span>
                        </div>
                        <div className="mt-1 text-[11px] leading-snug text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{TIRES[c].note}</div>
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>타이어는 달릴수록 닳아 코너에서 미끄러져요. 레이스 중 피트 인(P 키, 화면 버튼, “박스 박스”)으로 바꿀 수 있어요. 부서진 윙도 그때 갈아요.</p>
                </fieldset>
                <p className="text-xs text-[#8a93a6]">핸들은 직접 조종해요. 카메라·터치 조작에서는 속도를 자동으로 조절해요.</p>
                <div>
                  <label className={`flex items-start gap-2 ${radioStatus === "unsupported" ? "opacity-60" : ""}`}>
                    <input type="checkbox" checked={radioOn} disabled={radioStatus === "unsupported"} onChange={(e) => setRadioOn(e.target.checked)} className="mt-1 h-4 w-4 accent-[#e10600]" />
                    <span style={{ wordBreak: "keep-all" }}>
                      팀 라디오: <b>“박스 박스”</b>라고 말하면 피트 인, <b>“취소”</b>라고 하면 그대로 달려요. 엔지니어의 답은 목소리 없이 화면 글자로 나와요.
                      {radioStatus === "unsupported" && <span className="block text-xs text-[#f5c518]">이 브라우저는 음성 인식을 지원하지 않아요. 크롬이나 엣지에서 쓸 수 있어요.</span>}
                      {radioStatus === "denied" && <span className="block text-xs text-[#f5c518]">마이크 권한이 막혀 있어요. 주소창에서 마이크를 허용해 주세요.</span>}
                    </span>
                  </label>
                  <div className="pl-6">
                    {radioOn && radioStatus !== "unsupported" && (
                      <div className="mt-1.5 flex overflow-hidden rounded border border-white/10 text-xs">
                        {(["push", "always"] as const).map((m) => (
                          <button key={m} type="button" onClick={() => setRadioMode(m)} aria-pressed={radioMode === m}
                            className={`flex-1 px-2 py-1.5 ${radioMode === m ? "bg-white font-semibold text-[#0d0f14]" : "text-[#c8cfdc] hover:bg-white/5"}`}>
                            {m === "push" ? "무전 버튼 누를 때만 듣기" : "계속 듣기"}
                          </button>
                        ))}
                      </div>
                    )}
                    {radioOn && radioStatus !== "unsupported" && (
                      <p className="mt-1 text-xs leading-relaxed text-[#8a93a6]" style={{ wordBreak: "keep-all" }}>
                        {radioMode === "push" ? "레이스 중엔 무전 버튼(V 키)을 누른 뒤 5초 동안만 들어요. 마이크가 꺼져 있는 동안 소리가 깨끗해요." : "마이크가 계속 켜져 있어요. 휴대폰·블루투스 이어폰은 통화 모드로 바뀌어 소리가 거칠어질 수 있어요."}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-auto flex flex-col items-stretch gap-2 pt-2">
                  {inRoom ? (
                    <>
                      <button onClick={toggleReady} disabled={allReady || (control === "phone" && !phoneReady && !myReady)}
                        className={`lg-btn px-6 py-3 font-display text-lg font-bold ${myReady ? "" : "lg-cta"}`}>
                        {allReady ? (countdown > 0 ? `출발까지 ${countdown.toFixed(1)}` : "출발!") : myReady ? "준비 취소" : "준비"}
                      </button>
                      <p className="text-center text-xs leading-relaxed text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>
                        방에 있는 사람이 모두 준비를 누르면 출발 신호가 함께 들어가요. <span className="tabular-nums text-white">{readyCount}/{roomSize} 준비</span>
                      </p>
                    </>
                  ) : (
                    <button onClick={go} disabled={(control === "camera" && cam === "loading") || (control === "phone" && !phoneReady)} className="lg-btn lg-cta px-6 py-3 font-display text-lg font-bold disabled:cursor-wait">
                      {control === "camera" ? (cam === "loading" ? "카메라 준비 중…" : voiceCheck ? "마이크 시험하고 출발" : "자세 확인하고 출발") : voiceCheck ? "무전 시험하고 출발" : tt ? "타임 트라이얼 시작" : practice ? "연습 시작" : "출발 신호 받기"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* results */}
      {hud?.results && practice && (
        <PracticeResults log={hud.lapLog} pb={pb} name={meta.name} onHome={() => nav("/")} onAgain={() => { setReplayOpen(false); restart(); }}
          replay={replayTrace && <>
            <button type="button" aria-expanded={replayOpen} className="lg-btn min-h-11 px-3" onClick={() => setReplayOpen((open) => !open)}>최고 랩 지도 리플레이</button>
            {replayOpen && <TrialReplay trace={replayTrace} track={replayRace.track} />}
          </>} />
      )}
      {hud?.results && !practice && (
        <div className="surface-light lg-veil absolute inset-0 z-20 flex items-center justify-center p-4">
          <div className="lg-strong flex max-h-full w-full max-w-xl flex-col p-5">
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-3xl font-bold">P{(player ?? 0) + 1} 완주</h2>
              <div className="text-sm text-[#aab2c3]">{meta.name} · {laps}랩</div>
            </div>
            <div className="mt-4 min-h-0 flex-1 overflow-auto text-sm">
              <LapChart log={hud.lapLog} />
              {hud.results.map((r) => (
                <div key={r.pos} className={`flex items-center gap-3 border-b border-white/5 px-2 py-1.5 ${r.player ? "bg-white text-[#0d0f14]" : ""}`}>
                  <span className="w-6 text-right font-display font-bold tabular-nums">{r.pos}</span>
                  <span className="h-4 w-1 rounded-sm" style={{ background: `linear-gradient(${r.color} 55%, ${r.color2} 55%)` }} />
                  <span className="w-10 font-display font-semibold">{r.code}</span>
                  <span className="min-w-0 flex-1 truncate">{r.name} <span className={`hidden sm:inline ${r.player ? "text-[#4a5060]" : "text-[#8a93a6]"}`}>· {r.team}</span></span>
                  <span className="ml-auto w-24 text-right font-display tabular-nums">{r.time}</span>
                  <span className={`w-20 text-right font-display tabular-nums ${r.player ? "" : "text-[#8a93a6]"}`}>{r.best}</span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-3">
              <button onClick={() => nav("/")} className="lg-btn px-4 py-2">다른 서킷</button>
              <button onClick={restart} className="lg-btn lg-cta px-5 py-2 font-semibold">다시 달리기</button>
            </div>
          </div>
        </div>
      )}

      {/* touch controls */}
      {phase === "racing" && control !== "phone" && !camReady && (
        <div
          data-testid="touch-controls"
          className="pointer-events-none absolute inset-x-0 bottom-[max(14px,env(safe-area-inset-bottom))] flex items-end justify-between pl-[max(4px,env(safe-area-inset-left))] pr-[max(12px,env(safe-area-inset-right))] sm:bottom-[max(20px,env(safe-area-inset-bottom))] [@media(max-height:520px)]:bottom-[max(10px,env(safe-area-inset-bottom))]"
        >
          <div className="pointer-events-auto flex gap-2.5 touch-none sm:gap-3">
            {([["ArrowLeft", "◀", "왼쪽"], ["ArrowRight", "▶", "오른쪽"]] as const).map(([code, label, aria]) => (
              <button
                key={code}
                type="button"
                data-testid={`touch-${code}`}
                aria-label={aria}
                aria-pressed={padHeld[code]}
                style={{ touchAction: "none" }}
                className={`grid h-[clamp(74px,15vw,120px)] w-[clamp(74px,15vw,120px)] place-items-center select-none rounded-full border text-3xl font-bold backdrop-blur-sm transition-colors [@media(max-height:520px)]:h-[68px] [@media(max-height:520px)]:w-[68px] [@media(max-height:520px)]:text-2xl ${
                  padHeld[code]
                    ? "border-white/60 bg-white/30 text-white"
                    : "border-white/20 bg-black/30 text-white/85"
                }`}
                onPointerDown={onPadDown(code)}
                onPointerUp={onPadUp}
                onPointerCancel={onPadCancel}
                onLostPointerCapture={onPadCancel}
                onContextMenu={(e) => e.preventDefault()}
              >
                <span aria-hidden>{label}</span>
              </button>
            ))}
          </div>
          {/* brake and throttle sit side-by-side on the right thumb so they never overlap the top-right HUD */}
          <div className="pointer-events-auto flex flex-col items-end gap-2 touch-none sm:gap-2.5">
            <button
              type="button"
              data-testid="touch-DRS"
              onClick={toggleDrs}
              onPointerDown={(e) => { if (e.pointerType === "touch") touchDrive.current = true; }}
              onContextMenu={(e) => e.preventDefault()}
              aria-pressed={touchDrs}
              aria-label="DRS 열기 또는 닫기"
              style={{ touchAction: "none" }}
              className={`h-[62px] min-w-[100px] select-none rounded-full border px-4 text-sm font-bold tracking-wider backdrop-blur-sm transition-colors sm:h-[64px] sm:min-w-[116px] sm:text-base ${
                touchDrs
                  ? "border-[#2bd46b]/80 bg-[#2bd46b]/55 text-white"
                  : "border-white/20 bg-black/30 text-white/85"
              }`}
            >
              DRS
            </button>
            <div className="flex items-end gap-2.5 sm:gap-3">
              <button
                type="button"
                data-testid="touch-ArrowDown"
                aria-label="브레이크 (멈춘 뒤 계속 누르면 후진)"
                aria-pressed={padHeld.ArrowDown}
                style={{ touchAction: "none" }}
                className={`grid h-[clamp(78px,15vw,118px)] min-w-[clamp(78px,15vw,118px)] place-items-center select-none rounded-full border px-4 text-base font-bold backdrop-blur-sm transition-colors sm:text-lg [@media(max-height:520px)]:h-[70px] [@media(max-height:520px)]:min-w-[78px] [@media(max-height:520px)]:text-sm ${
                  padHeld.ArrowDown
                    ? "border-[#ff6b6b]/80 bg-[#e10600]/45 text-white"
                    : "border-white/20 bg-black/30 text-white/85"
                }`}
                onPointerDown={onPadDown("ArrowDown")}
                onPointerUp={onPadUp}
                onPointerCancel={onPadCancel}
                onLostPointerCapture={onPadCancel}
                onContextMenu={(e) => e.preventDefault()}
              >
                브레이크
              </button>
              {/* the car accelerates itself on a touch screen; this button is a full-throttle override */}
              <button
                type="button"
                data-testid="touch-ArrowUp"
                aria-label="가속"
                aria-pressed={padHeld.ArrowUp}
                style={{ touchAction: "none" }}
                className={`grid h-[clamp(78px,15vw,118px)] min-w-[clamp(78px,15vw,118px)] place-items-center select-none rounded-full border px-4 text-base font-bold backdrop-blur-sm transition-colors sm:text-lg [@media(max-height:520px)]:h-[70px] [@media(max-height:520px)]:min-w-[78px] [@media(max-height:520px)]:text-sm ${
                  padHeld.ArrowUp
                    ? "border-[#2bd46b]/85 bg-[#2bd46b]/50 text-white"
                    : "border-[#2bd46b]/35 bg-[#2bd46b]/22 text-white/90"
                }`}
                onPointerDown={onPadDown("ArrowUp")}
                onPointerUp={onPadUp}
                onPointerCancel={onPadCancel}
                onLostPointerCapture={onPadCancel}
                onContextMenu={(e) => e.preventDefault()}
              >
                가속
              </button>
            </div>
          </div>
        </div>
      )}

    </>
  );
}
