// 같은 와이파이 멀티플레이: 이 컴퓨터가 빌드된 화면(dist)과 초대 코드 방 API를 함께 내보낸다.
// GitHub Pages 는 화면만 올려 주는 곳이라 방을 이어 줄 서버가 없다. 그래서 한 대가 서버 노릇을
// 하고, 같은 공유기에 붙은 기기들이 그 주소로 접속한다.
//
//   npm run build   (처음 한 번, 화면을 만든다)
//   npm run lan     (주소를 알려 준다. 끄려면 Ctrl+C)
//
// 카메라(손 인식)는 https 에서만 켜지므로 자체 서명 인증서를 만들어 https 로 연다. 친구 기기에서
// "안전하지 않음 → 계속" 을 한 번 누르면 카메라까지 그대로 쓸 수 있다.
import { createServer as createHttps } from "node:https";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const PORT = Number(process.env.PORT || 8443);
const CODE = /^[A-Z0-9]{6}$/;

if (!existsSync(join(DIST, "index.html"))) {
  console.error("dist 가 없어요. 먼저 `npm run build` 를 실행해 주세요.");
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
};

// ---------- 방: 초대 코드 하나에 접속한 사람들의 마지막 상태만 들고 있는다 (DB 없음)
const rooms = new Map(); // code -> Map(id -> { data, seen })
const GONE_MS = 8000;

function joinRoom(code, id, data) {
  let room = rooms.get(code);
  if (!room) rooms.set(code, (room = new Map()));
  const now = Date.now();
  room.set(id, { data, seen: now });
  for (const [key, value] of room) if (now - value.seen > GONE_MS) room.delete(key);
  return [...room].map(([connectionId, value]) => ({ connectionId, data: value.data }));
}

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

function body(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0, text = "";
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error("too large")); req.destroy(); return; }
      text += chunk;
    });
    req.on("end", () => resolve(text));
    req.on("error", reject);
  });
}

// ---------- 화면: dist 의 파일, 없는 경로는 index.html (앱 라우터가 주소를 읽는다)
function serveFile(res, path) {
  const file = normalize(join(DIST, path));
  if (!file.startsWith(DIST)) return json(res, 403, { error: "forbidden" });
  let target = file;
  try {
    if (!statSync(target).isFile()) target = join(DIST, "index.html");
  } catch {
    target = join(DIST, "index.html");
  }
  const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
  const data = readFileSync(target);
  res.writeHead(200, { "content-type": type, "cache-control": target.endsWith("index.html") ? "no-cache" : "public, max-age=3600" });
  res.end(data);
}

async function handler(req, res) {
  const url = new URL(req.url ?? "/", "http://lan");
  const room = /^\/api\/room\/([A-Za-z0-9]{6})$/.exec(url.pathname);
  if (room && req.method === "POST") {
    const code = room[1].toUpperCase();
    if (!CODE.test(code)) return json(res, 400, { error: "code" });
    let parsed;
    try { parsed = JSON.parse(await body(req)); } catch { return json(res, 400, { error: "body" }); }
    const id = typeof parsed?.id === "string" ? parsed.id.slice(0, 40) : "";
    if (!id) return json(res, 400, { error: "id" });
    return json(res, 200, { members: joinRoom(code, id, parsed.data ?? null) });
  }
  if (url.pathname === "/api/health") return json(res, 200, { ok: true });
  if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
  serveFile(res, decodeURIComponent(url.pathname));
}

// ---------- https: 카메라는 https 주소에서만 열린다
function certificate() {
  const dir = join(ROOT, ".lan-cert");
  mkdirSync(dir, { recursive: true });
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  if (!existsSync(key) || !existsSync(cert)) {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
      "-days", "3650", "-subj", "/CN=airgrid-lan",
    ], { stdio: "ignore" });
    console.log("자체 서명 인증서를 만들었어요 (.lan-cert/)");
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

let secure = true;
let server;
try {
  server = createHttps(certificate(), handler);
} catch (e) {
  secure = false;
  console.warn(`인증서를 만들지 못했어요 (${e.message}). http 로 열지만, 그 경우 브라우저가 카메라를 막을 수 있어요.`);
  server = createHttp(handler);
}

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `${PORT} 번 포트를 이미 쓰고 있어요. PORT=8444 npm run lan 처럼 다른 번호로 열어 보세요.` : e.message);
  process.exit(1);
});

const lan = () => Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);

server.listen(PORT, "0.0.0.0", () => {
  const scheme = secure ? "https" : "http";
  console.log(`\nAIR/GRID 로컬 서버 · ${scheme}://localhost:${PORT}/`);
  for (const ip of lan()) console.log(`  같은 와이파이의 다른 기기: ${scheme}://${ip}:${PORT}/`);
  if (secure) console.log("  (처음 접속하면 인증서 경고가 떠요. '고급 → 계속' 을 누르면 카메라까지 쓸 수 있어요.)");
  console.log("  멀티플레이: 한 사람이 방을 만들고 6자리 코드를 알려 주면, 나머지는 그 코드로 참가해요.");
  console.log("  끄려면 Ctrl+C\n");
});
