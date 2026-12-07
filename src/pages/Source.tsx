import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, Check, ChevronRight, Copy, Download, ExternalLink, File as FileIcon, FileCode2, FileJson, FileText, Folder, FolderOpen, Search, WrapText } from "lucide-react";
import hljs from "highlight.js/lib/core";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import { CIRCUITS } from "../game/circuits";

hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("css", css);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("sql", sql);

type SrcFile = { path: string; size: number; text: boolean; lines: number; url: string };
type Dir = { name: string; path: string; dirs: Dir[]; files: SrcFile[]; count: number };

const LANG: Record<string, [string, string]> = {
  ts: ["typescript", "TypeScript"], tsx: ["typescript", "TypeScript · 화면"], js: ["javascript", "JavaScript"],
  mjs: ["javascript", "JavaScript"], cjs: ["javascript", "JavaScript"], json: ["json", "JSON 데이터"], jsonc: ["json", "JSON 설정"],
  css: ["css", "CSS 스타일"], html: ["xml", "HTML"], svg: ["xml", "SVG 그림"], md: ["markdown", "문서"], sql: ["sql", "SQL"],
};
const BINARY_LABEL: Record<string, string> = { task: "AI 모델", wasm: "WebAssembly 실행 파일", glb: "3D 지도 모델", gltf: "3D 모델" };

const FOLDER_NOTE: Record<string, string> = {
  src: "게임 화면과 게임 엔진",
  "src/game": "게임 엔진: 차 물리, 서킷, 손 인식, 소리, 3D 풍경",
  "src/game/tracks": "서킷마다 하나씩, 트랙 좌표",
  "src/pages": "화면: 첫 화면, 레이스, 소스코드",
  "src/components": "여러 화면이 함께 쓰는 부품",
  "src/lib": "기본 틀의 도우미 코드",
  "src/owner": "기본 틀에 있던 관리자 화면 부품",
  worker: "게시된 주소에서 화면과 파일을 내보내는 서버 코드",
  scripts: "미리보기·빌드 도우미",
  public: "손대지 않고 그대로 내보내는 파일",
  "public/mediapipe": "손·몸 인식 AI 모델과 실행 엔진 (Google MediaPipe)",
  "public/mediapipe/wasm": "인식 엔진 본체",
  "public/audio": "게임에서 나오는 음원 파일",
  "public/models": "서킷 3D 지도 모델",
  "public/models/imola.glb": "이몰라 서킷 3D 지도 (제작자 제공 Sketchfab 모델, Draco 압축)",
  "public/models/f1/slick.glb": "플레이어 차량용 슬릭 타이어 형상",
  "public/models/f1/steering.glb": "첨부된 포뮬러 핸들 3D 모델",
  "public/models/f1/STEERING-CREDITS.txt": "포뮬러 핸들 원작자와 라이선스",
  "public/models/f1/CREDITS.txt": "차량과 타이어 원작자 및 라이선스",
  "public/draco": "3D 모델 압축 해제기 (Google Draco, Apache License 2.0)",
  "public/audio/f1-intro.mp3": "첫 화면부터 나오는 F1 배경 음악 (레이스를 시작하면 꺼져요)",
  "public/audio/dragon-fish.mp3": "제작자가 보내 준 제작과정 화면 배경 음악",
  "src/pages/Credits.tsx": "제작자와 게임을 만든 과정을 보여 주는 엔딩 크레딧",
  "src/pages/credits.css": "제작과정 화면의 영화 엔딩 크레딧 움직임과 화면 스타일",
  "test/competition-profile.mjs": "같은 조건의 22대 레이스에서 물리 처리 시간을 비교하는 시험",
  "test/credits-browser.mjs": "제작과정 화면과 음악 제어를 확인하는 브라우저 시험",
  "test/vision-cancel-browser.mjs": "카메라 권한 대기 중 화면을 나갈 때 장치가 정리되는지 확인하는 시험",
  "public/audio/box-box.mp3": "\"박스 박스\"라고 말했을 때 나오는 무전 음원",
  test: "점검 스크립트",
};

const FILE_NOTE: Record<string, string> = {
  "src/game/engine.ts": "레이스의 중심: 차 물리, 상대 AI, 충돌·파손, 피트 스톱, 3D 화면 그리기",
  "src/game/raceMetrics.ts": "실제로 그린 프레임, CPU·GPU 시간과 렌더 패스 비용 측정",
  "src/game/pitService.ts": "차와 정비사가 함께 쓰는 잭·타이어·프론트 윙 작업 시계",
  "docs/quality-preview.md": "품질 개선 범위, 측정 방법, 실기기에서 남은 확인 항목",
  "src/game/vision.ts": "카메라 영상에서 두 손을 찾아 핸들 각도와 브레이크 손짓으로 바꿔요",
  "src/game/track.ts": "서킷 좌표로 도로 폭, 레이싱 라인, 코너 속도 한계를 계산해요",
  "src/game/circuits.ts": "서킷 정보(길이·코너·일정)와 2026 드라이버·팀 색",
  "src/game/world.ts": "관중석·건물·나무·조명 같은 서킷 주변 3D 풍경",
  "src/game/carModel.ts": "F1 차 3D 모형과 팀 색 도색",
  "src/game/visor.ts": "헬멧 바이저에 맺히는 물방울: WebGPU 셰이더로 그리고, WebGPU가 없으면 2D 캔버스로 대신해요",
  "src/game/webgpu.ts": "WebGPU 장치를 준비해요. 만들 수 없으면 게임은 그대로 WebGL로 계속 달려요",
  "src/game/specularAa.ts": "표면 하이라이트가 카메라 움직임에 깜빡이지 않게 하는 빛 번짐 보정 (LibreCorsa 기법)",
  "src/game/sky.ts": "현지 시각, 하늘색, 해·달·별",
  "src/game/audio.ts": "엔진 소리와 충돌음을 직접 합성해요",
  "src/game/voice.ts": "팀 라디오: 음성 인식(박스 박스)과 엔지니어 목소리",
  "src/game/tires.ts": "타이어 종류(소프트·미디엄·하드·인터미디어트·풀 웨트)와 마모",
  "src/game/settings.ts": "난이도별 상대 속도와 주행 보조",
  "src/game/fx.ts": "충돌 불꽃과 피트 크루",
  "src/game/textures.ts": "아스팔트·연석·구름 무늬를 코드로 그려요",
  "src/game/offscreen.ts": "화면에 붙지 않는 OffscreenCanvas에 무늬를 그려 메인 화면 일을 줄여요",
  "src/game/fog.ts": "높이에 따라 짙어지고 옅어지는 볼류메트릭 안개 (거리·고도·빛 번짐)",
  "src/game/flora.ts": "나무 모양 만들기 (활엽수 수관·침엽수 층·사이프러스·줄기, 가까운 나무와 먼 나무 두 단계)",
  "src/game/postfx.ts": "자연스러운 블룸과 색 보정 (밝은 등·반사가 번지고 대비·채도·비네트)",
  "src/game/outline.ts": "첫 화면의 서킷 그림을 불러와요",
  "src/game/outlines.json": "첫 화면용 서킷 윤곽선",
  "src/game/tracks.json": "서킷 좌표 묶음 (지금은 tracks 폴더의 서킷별 파일을 불러요)",
  "src/pages/Home.tsx": "첫 화면: 서킷·드라이버·랩 수·난이도 고르기",
  "src/pages/Race.tsx": "레이스 화면: 설정, 출발 전 확인, 계기판, 결과표, 키보드·카메라 입력",
  "src/pages/Source.tsx": "지금 보고 있는 이 소스코드 화면",
  "src/pages/Admin.tsx": "기본 틀의 관리자 화면",
  "src/components/CameraView.tsx": "카메라 화면 위에 손 위치와 핸들을 겹쳐 그려요",
  "src/components/SteeringWheel.tsx": "별도 핸들 모형의 기존 디자인",
  "src/game/lapTrace.ts": "깨끗한 타임 트라이얼 랩을 기록하고 같은 지점의 시간을 비교해요",
  "src/game/timeTrialGhost.ts": "내 최고 랩을 충돌 없는 반투명 차량으로 보여 줘요",
  "src/pages/TrialReplay.tsx": "최고 랩의 주행 위치를 결과 화면 지도에서 다시 봐요",
  "src/routes.tsx": "주소마다 어떤 화면을 보여 줄지",
  "src/main.tsx": "앱이 시작하는 곳",
  "src/App.tsx": "모든 화면을 감싸는 틀",
  "src/styles.css": "글꼴·색 같은 공통 스타일",
  "src/content.ts": "기본 문구",
  "index.html": "웹페이지 뼈대와 제목",
  "package.json": "앱 이름과 쓰는 라이브러리 목록",
  "package-lock.json": "라이브러리의 정확한 버전 기록",
  "vite.config.ts": "미리보기·빌드 설정",
  "wrangler.jsonc": "게시(호스팅) 설정",
  "worker/index.ts": "게시된 주소의 서버 시작점",
  "test/race-browser.mjs": "500Hz 물리, 빗길 화면·미러, 피트 정비와 잠금 시 오디오를 확인하는 브라우저 시험",
  "test/audio-session-browser.mjs": "일시정지·화면 복귀·마이크 종료 뒤 소리가 다시 켜지지 않는지 확인하는 시험",
  "docs/ipad-audio.md": "아이패드 오디오 변경 내용과 실제 기기에서 점검할 항목",
  "scripts/source-files.mjs": "이 소스코드 화면에 파일 목록과 내용을 만들어 줘요",
  "AGENTS.md": "만들면서 정한 것들을 적은 작업 노트",
  "DESIGN.md": "기본 틀의 디자인 규칙",
  "schema.sql": "저장소 표 구조 (이 게임은 저장하는 데이터가 없어요)",
  "public/mediapipe/hand_landmarker.task": "손마다 관절 21개를 찾는 AI 모델",
  "public/mediapipe/pose_landmarker_lite.task": "어깨와 손목을 찾는 몸 자세 AI 모델",
  "public/mediapipe/vision-worker.js": "손 인식을 화면과 따로 돌리는 작업자",
  "public/mediapipe/vision_bundle.js": "MediaPipe 인식 라이브러리 (압축된 코드)",
  "public/mediapipe/wasm/vision_wasm_internal.js": "인식 엔진 본체를 불러오는 코드 (압축된 코드)",
  "public/mediapipe/wasm/vision_wasm_internal.wasm": "인식 엔진 본체",
};

const FEATURED = ["src/game/engine.ts", "src/game/vision.ts", "src/game/track.ts", "src/pages/Race.tsx", "src/game/world.ts", "src/pages/Home.tsx"];
// the game itself first, then the server, the helpers and the files served as they are
const DIR_ORDER = ["src", "src/game", "src/pages", "src/components", "worker", "scripts", "public", "test"];
const COLLAPSED = new Set(["src/game/tracks", "src/lib", "src/owner", "public/mediapipe/wasm"]);

const ext = (p: string) => { const n = p.slice(p.lastIndexOf("/") + 1); const i = n.lastIndexOf("."); return i > 0 ? n.slice(i + 1).toLowerCase() : ""; };
const fmtSize = (b: number) => (b < 1024 ? `${b}B` : b < 1048576 ? `${(b / 1024).toFixed(b < 10240 ? 1 : 0)}KB` : `${(b / 1048576).toFixed(1)}MB`);
const fmtNum = (n: number) => n.toLocaleString("ko-KR");

function noteFor(path: string) {
  if (FILE_NOTE[path]) return FILE_NOTE[path];
  const m = path.match(/^src\/game\/tracks\/(.+)\.json$/);
  if (m) {
    const c = CIRCUITS.find((x) => x.id === m[1]);
    return c ? `${c.name}(${c.country}) 트랙 좌표 · 공식 길이 ${c.km.toFixed(3)}km` : "서킷 트랙 좌표";
  }
  return undefined;
}

function buildTree(files: SrcFile[]) {
  const root: Dir = { name: "", path: "", dirs: [], files: [], count: 0 };
  for (const f of files) {
    const parts = f.path.split("/");
    let d = root;
    d.count++;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join("/");
      let n = d.dirs.find((x) => x.path === p);
      if (!n) { n = { name: parts[i], path: p, dirs: [], files: [], count: 0 }; d.dirs.push(n); }
      d = n;
      d.count++;
    }
    d.files.push(f);
  }
  const rank = (p: string) => { const i = DIR_ORDER.indexOf(p); return i < 0 ? DIR_ORDER.length : i; };
  const sort = (d: Dir) => { d.dirs.sort((a, b) => rank(a.path) - rank(b.path) || a.name.localeCompare(b.name)); d.files.sort((a, b) => a.path.localeCompare(b.path)); d.dirs.forEach(sort); };
  sort(root);
  return root;
}

const cache = new Map<string, string>();
async function loadText(f: SrcFile) {
  const hit = cache.get(f.path);
  if (hit !== undefined) return hit;
  const r = await fetch(import.meta.env.BASE_URL + f.url.replace(/^\//, ""));
  if (!r.ok) throw new Error(String(r.status));
  const t = await r.text();
  // a missing file comes back as the app's own page
  if (ext(f.path) !== "html" && /^\s*<!doctype html/i.test(t)) throw new Error("missing");
  cache.set(f.path, t);
  return t;
}

function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function TypeIcon({ f }: { f: SrcFile }) {
  const e = ext(f.path), cls = "h-4 w-4 shrink-0";
  if (!f.text) return <FileIcon className={`${cls} text-[#6f7789]`} aria-hidden="true" />;
  if (e === "json" || e === "jsonc") return <FileJson className={`${cls} text-[#f5c518]`} aria-hidden="true" />;
  if (e === "md" || e === "") return <FileText className={`${cls} text-[#aab2c3]`} aria-hidden="true" />;
  const color = e === "css" ? "text-[#c792ea]" : e === "html" || e === "svg" ? "text-[#ff8a5c]" : e.startsWith("ts") ? "text-[#5ea8ff]" : "text-[#e8d44d]";
  return <FileCode2 className={`${cls} ${color}`} aria-hidden="true" />;
}

function FileRow({ f, depth, sel, onPick, full }: { f: SrcFile; depth: number; sel: string | null; onPick: (p: string) => void; full?: boolean }) {
  const on = sel === f.path;
  const name = full ? f.path : f.path.slice(f.path.lastIndexOf("/") + 1);
  return (
    <button type="button" onClick={() => onPick(f.path)} aria-current={on ? "true" : undefined}
      className={`flex w-full items-center gap-2 border-l-2 py-1.5 pr-3 text-left transition-colors ${on ? "border-[#e10600] bg-white/[0.08]" : "border-transparent hover:bg-white/5"}`}
      style={{ paddingLeft: 12 + depth * 14 }}>
      <TypeIcon f={f} />
      <span className={`min-w-0 flex-1 truncate font-mono text-[13px] ${on ? "text-white" : "text-[#d4d9e3]"}`}>{name}</span>
      <span className="shrink-0 text-[11px] tabular-nums text-[#6f7789]">{fmtSize(f.size)}</span>
    </button>
  );
}

function TreeDir({ dir, depth, open, toggle, sel, onPick }: { dir: Dir; depth: number; open: Set<string>; toggle: (p: string) => void; sel: string | null; onPick: (p: string) => void }) {
  return (
    <ul>
      {dir.dirs.map((d) => {
        const isOpen = open.has(d.path);
        return (
          <li key={d.path}>
            <button type="button" aria-expanded={isOpen} onClick={() => toggle(d.path)}
              className="flex w-full items-center gap-1.5 py-1.5 pr-3 text-left transition-colors hover:bg-white/5" style={{ paddingLeft: 6 + depth * 14 }}>
              <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-[#6f7789] transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden="true" />
              {isOpen ? <FolderOpen className="h-4 w-4 shrink-0 text-[#8a93a6]" aria-hidden="true" /> : <Folder className="h-4 w-4 shrink-0 text-[#8a93a6]" aria-hidden="true" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{d.name}</span>
                {FOLDER_NOTE[d.path] && <span className="block truncate text-[11px] text-[#6f7789]">{FOLDER_NOTE[d.path]}</span>}
              </span>
              <span className="shrink-0 text-[11px] tabular-nums text-[#6f7789]">{d.count}개</span>
            </button>
            {isOpen && <TreeDir dir={d} depth={depth + 1} open={open} toggle={toggle} sel={sel} onPick={onPick} />}
          </li>
        );
      })}
      {dir.files.map((f) => (
        <li key={f.path}><FileRow f={f} depth={depth} sel={sel} onPick={onPick} /></li>
      ))}
    </ul>
  );
}

function ToolButton({ onClick, href, download, children, label, pressed }: { onClick?: () => void; href?: string; download?: string; children: ReactNode; label: string; pressed?: boolean }) {
  const cls = `inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded border px-2 text-[13px] transition-colors hover:border-white/35 hover:text-white lg:px-2.5 ${pressed ? "border-white/40 bg-white/10 text-white" : "border-white/15 text-[#d4d9e3]"}`;
  if (href) return <a href={href} download={download} target={download ? undefined : "_blank"} rel="noreferrer" className={cls} aria-label={label} title={label}>{children}</a>;
  return <button type="button" onClick={onClick} className={cls} aria-label={label} title={label} aria-pressed={pressed}>{children}</button>;
}

function Viewer({ file, onBack }: { file: SrcFile; onBack: () => void }) {
  const [st, setSt] = useState<{ path: string; text?: string; err?: boolean }>({ path: file.path });
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  useEffect(() => {
    let live = true;
    setSt({ path: file.path });
    setCopied(false);
    setWrap(file.lines <= 3 && file.size > 4000);
    if (file.text) loadText(file).then((t) => live && setSt({ path: file.path, text: t }), () => live && setSt({ path: file.path, err: true }));
    return () => { live = false; };
  }, [file]);
  const text = st.path === file.path ? st.text : undefined;
  const lang = LANG[ext(file.path)];
  const big = file.size > 160_000;
  const html = useMemo(() => {
    if (text === undefined || !lang || big) return null;
    try { return hljs.highlight(text, { language: lang[0], ignoreIllegals: true }).value; } catch { return null; }
  }, [text, lang, big]);
  const lineCount = text === undefined ? file.lines : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const nums = useMemo(() => Array.from({ length: Math.max(1, lineCount) }, (_, i) => i + 1).join("\n"), [lineCount]);
  const slash = file.path.lastIndexOf("/");
  const note = noteFor(file.path);
  const copy = async () => {
    if (text === undefined) return;
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* clipboard blocked: the code can still be selected */ }
  };
  const name = file.path.slice(slash + 1);

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-white/10 px-4 py-2.5 md:px-6 md:py-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <button type="button" onClick={onBack} className="mb-1 inline-flex items-center gap-1 text-[13px] text-[#8a93a6] hover:text-white md:hidden">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> 파일 목록
            </button>
            <h2 className="font-mono text-[15px] font-semibold [overflow-wrap:anywhere]">
              {slash > 0 && <span className="font-normal text-[#6f7789]">{file.path.slice(0, slash).split("/").map((seg) => <span key={seg}>{seg}/<wbr /></span>)}</span>}{name}
            </h2>
            <div className="text-xs text-[#8a93a6]">
              {file.text ? `${lang?.[1] ?? "글자 파일"} · ${fmtNum(lineCount)}줄 · ${fmtSize(file.size)}` : `${BINARY_LABEL[ext(file.path)] ?? "데이터 파일"} · ${fmtSize(file.size)}`}
            </div>
          </div>
          <div className="flex shrink-0 gap-1.5">
            {file.text && (
              <ToolButton onClick={() => setWrap((w) => !w)} label="긴 줄 접어서 보기" pressed={wrap}>
                <WrapText className="h-3.5 w-3.5" aria-hidden="true" /><span className="max-lg:hidden">줄바꿈</span>
              </ToolButton>
            )}
            {file.text && (
              <ToolButton onClick={copy} label="코드 복사">
                {copied ? <Check className="h-3.5 w-3.5 text-[#2bd46b]" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                <span className="max-lg:hidden">{copied ? "복사했어요" : "복사"}</span>
              </ToolButton>
            )}
            {file.text
              ? <ToolButton onClick={() => text !== undefined && save(new Blob([text], { type: "text/plain;charset=utf-8" }), name)} label="이 파일 내려받기"><Download className="h-3.5 w-3.5" aria-hidden="true" /><span className="max-lg:hidden">내려받기</span></ToolButton>
              : <ToolButton href={file.url} download={name} label="이 파일 내려받기"><Download className="h-3.5 w-3.5" aria-hidden="true" /><span className="max-lg:hidden">내려받기</span></ToolButton>}
            {file.text && <ToolButton href={file.url} label="새 창에서 원본 보기"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /><span className="max-lg:hidden">원본</span></ToolButton>}
          </div>
        </div>
        {note && <p className="mt-1.5 text-sm leading-[1.6] text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{note}</p>}
      </div>

      {!file.text ? (
        <div className="m-4 max-w-md rounded border border-white/10 bg-white/[0.03] p-5 md:m-6">
          <FileIcon className="h-6 w-6 text-[#8a93a6]" aria-hidden="true" />
          <p className="mt-3 text-[15px] font-semibold">글자로 된 코드가 아니라 데이터 파일이에요</p>
          <p className="mt-1 text-sm leading-[1.7] text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>
            컴퓨터가 바로 읽는 숫자 덩어리라 화면에 글자로 보여 줄 수 없어요. 내려받아서 파일 그대로 볼 수 있어요.
          </p>
        </div>
      ) : st.err && st.path === file.path ? (
        <p className="m-4 text-sm text-[#ff8a80] md:m-6" role="alert">파일을 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요.</p>
      ) : text === undefined ? (
        <p className="m-4 text-sm text-[#8a93a6] md:m-6" role="status">불러오는 중…</p>
      ) : (
        <div className="code-view min-h-0 flex-1 overflow-auto" tabIndex={0} aria-label={`${name} 코드`}>
          {big && <p className="sticky left-0 border-b border-white/5 px-4 py-1.5 text-xs text-[#6f7789]">파일이 커서 색 구분 없이 보여 줘요.</p>}
          <div className={`flex font-mono text-[12px] leading-[1.65] md:text-[13px] ${wrap ? "" : "min-w-max"}`}>
            {/* wrapped lines would no longer match their numbers */}
            {!wrap && <pre aria-hidden="true" className="sticky left-0 select-none border-r border-white/5 bg-[#101218] py-3 pl-3 pr-3 text-right text-[#4b5263] md:pl-5">{nums}</pre>}
            <pre className={`py-3 pl-4 pr-8 ${wrap ? "min-w-0 flex-1 whitespace-pre-wrap break-all" : ""} ${html === null ? "text-[#d4d9e3]" : ""}`}>
              {html !== null ? <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function Overview({ files, onPick }: { files: SrcFile[]; onPick: (p: string) => void }) {
  const total = files.reduce((a, f) => a + f.size, 0);
  const own = files.filter((f) => f.path.startsWith("src/") && /\.(ts|tsx|css)$/.test(f.path));
  const ownLines = own.reduce((a, f) => a + f.lines, 0);
  const tracks = files.filter((f) => f.path.startsWith("src/game/tracks/")).length;
  const featured = FEATURED.map((p) => files.find((f) => f.path === p)).filter((f): f is SrcFile => !!f);
  return (
    <div className="h-full overflow-y-auto px-6 py-6 lg:px-10 lg:py-8">
      <h2 className="font-display text-2xl font-bold tracking-tight">이 게임에 담긴 것</h2>
      <p className="mt-2 max-w-xl text-[15px] leading-[1.75] text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>
        AIR/GRID를 이루는 파일을 모두 그대로 보여 줘요. 왼쪽 목록에서 파일을 누르면 코드 전체가 열려요.
      </p>
      <dl className="mt-6 grid max-w-2xl grid-cols-2 gap-px overflow-hidden rounded border border-white/10 bg-white/10 sm:grid-cols-4">
        {[["파일", `${fmtNum(files.length)}개`], ["직접 만든 코드", `${fmtNum(ownLines)}줄`], ["서킷 데이터", `${tracks}곳`], ["전체 크기", fmtSize(total)]].map(([k, v]) => (
          <div key={k} className="bg-[#101218] px-4 py-3">
            <dt className="text-xs text-[#8a93a6]">{k}</dt>
            <dd className="mt-0.5 font-display text-xl font-bold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-8 text-sm text-[#8a93a6]">먼저 볼 만한 파일</h3>
      <ul className="mt-2 grid max-w-3xl gap-1.5 lg:grid-cols-2">
        {featured.map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => onPick(f.path)} className="flex h-full w-full items-start gap-3 rounded border border-white/10 px-3.5 py-3 text-left transition-colors hover:border-white/30">
              <TypeIcon f={f} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="truncate font-mono text-[13px] font-semibold">{f.path.slice(f.path.lastIndexOf("/") + 1)}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-[#6f7789]">{fmtNum(f.lines)}줄</span>
                </span>
                <span className="mt-0.5 block text-[13px] leading-[1.6] text-[#aab2c3]" style={{ wordBreak: "keep-all" }}>{noteFor(f.path)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-8 max-w-xl text-xs leading-[1.7] text-[#6f7789]" style={{ wordBreak: "keep-all" }}>
        비밀번호·열쇠 값이 들어가는 설정 파일과 설치된 라이브러리 폴더는 목록에서 빠져요.
      </p>
    </div>
  );
}

export default function Source() {
  const [params, setParams] = useSearchParams();
  const sel = params.get("f");
  const [files, setFiles] = useState<SrcFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [zip, setZip] = useState<string | null>(null);

  useEffect(() => {
    const prev = document.title;
    document.title = "소스코드 · 에쁘 1 시뮬 ㅠㅠㅠ";
    fetch(`${import.meta.env.BASE_URL}source-files/index.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: { files: SrcFile[] }) => {
        setFiles(d.files);
        const dirs = new Set<string>();
        for (const f of d.files) { const parts = f.path.split("/"); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/")); }
        setOpen(new Set([...dirs].filter((p) => !COLLAPSED.has(p))));
      })
      .catch(() => setFailed(true));
    return () => { document.title = prev; };
  }, []);

  const tree = useMemo(() => (files ? buildTree(files) : null), [files]);
  const file = files?.find((f) => f.path === sel) ?? null;
  const textFiles = files?.filter((f) => f.text) ?? [];
  const lines = textFiles.reduce((a, f) => a + f.lines, 0);
  const query = q.trim().toLowerCase();
  const hits = query && files ? files.filter((f) => f.path.toLowerCase().includes(query) || (noteFor(f.path) ?? "").toLowerCase().includes(query)) : null;

  const pick = (p: string) => {
    setOpen((o) => { const n = new Set(o); const parts = p.split("/"); for (let i = 1; i < parts.length; i++) n.add(parts.slice(0, i).join("/")); return n; });
    setParams({ f: p });
  };
  const toggle = (p: string) => setOpen((o) => { const n = new Set(o); if (n.has(p)) n.delete(p); else n.add(p); return n; });

  const downloadAll = async () => {
    if (!files || zip) return;
    try {
      const { zipSync, strToU8 } = await import("fflate");
      const out: Record<string, Uint8Array> = {};
      let next = 0, done = 0;
      setZip(`0/${textFiles.length}`);
      await Promise.all(Array.from({ length: 6 }, async () => {
        while (next < textFiles.length) {
          const f = textFiles[next++];
          out[`airgrid/${f.path}`] = strToU8(await loadText(f));
          setZip(`${++done}/${textFiles.length}`);
        }
      }));
      save(new Blob([zipSync(out, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: "application/zip" }), "airgrid-source.zip");
      setZip(null);
    } catch {
      setZip("다시 눌러 주세요");
      setTimeout(() => setZip(null), 2500);
    }
  };

  return (
    <main className="flex h-dvh flex-col bg-[#101218] text-white">
      <header className="flex shrink-0 items-center gap-3 border-b border-white/10 px-4 py-2.5 md:px-6">
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-[#aab2c3] hover:text-white">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span className="font-display font-bold tracking-tight">AIR<span className="text-[#e10600]">/</span>GRID</span>
        </Link>
        <h1 className="font-display text-lg font-bold">소스코드</h1>
        {files && <span className="text-xs tabular-nums text-[#8a93a6] max-sm:hidden">파일 {fmtNum(files.length)}개 · {fmtNum(lines)}줄</span>}
        <button type="button" onClick={downloadAll} disabled={!files || !!zip}
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded bg-white px-3 text-[13px] font-semibold text-[#0d0f14] transition-opacity hover:opacity-90 disabled:opacity-60"
          title="글자로 된 파일을 모두 압축 파일 하나로 받아요. AI 모델 같은 데이터 파일은 빠져요.">
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {zip ? (zip.includes("/") ? `모으는 중 ${zip}` : zip) : <><span className="max-sm:hidden">전체 코드</span> 내려받기</>}
        </button>
      </header>

      {failed ? (
        <p className="m-6 text-sm text-[#ff8a80]" role="alert">파일 목록을 불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>
      ) : !files || !tree ? (
        <p className="m-6 text-sm text-[#8a93a6]" role="status">파일 목록을 불러오는 중…</p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className={`flex w-full shrink-0 flex-col border-white/10 md:w-[300px] md:border-r lg:w-[340px] ${file ? "max-md:hidden" : ""}`}>
            <div className="shrink-0 p-3">
              <label htmlFor="src-q" className="sr-only">파일 찾기</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6f7789]" aria-hidden="true" />
                <input id="src-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름·설명으로 찾기 (예: 핸들)" autoComplete="off"
                  className="h-9 w-full rounded border border-white/15 bg-white/[0.04] pl-8 pr-3 text-sm placeholder:text-[#6f7789] focus:border-white/40 focus:outline-none" />
              </div>
            </div>
            <nav aria-label="파일 목록" className="min-h-0 flex-1 overflow-y-auto pb-6">
              {hits ? (
                hits.length ? (
                  <ul>{hits.map((f) => <li key={f.path}><FileRow f={f} depth={0} sel={sel} onPick={pick} full /></li>)}</ul>
                ) : <p className="px-4 py-3 text-sm text-[#8a93a6]">“{q.trim()}”에 맞는 파일이 없어요.</p>
              ) : (
                <TreeDir dir={tree} depth={0} open={open} toggle={toggle} sel={sel} onPick={pick} />
              )}
            </nav>
          </aside>
          <section className={`min-w-0 flex-1 ${file ? "" : "max-md:hidden"}`} aria-label={file ? "코드" : "소개"}>
            {file ? <Viewer file={file} onBack={() => setParams({})} /> : <Overview files={files} onPick={pick} />}
          </section>
        </div>
      )}
    </main>
  );
}
