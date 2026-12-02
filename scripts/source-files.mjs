// 소스코드 화면(/source)이 읽는 파일 목록과 내용.
// 미리보기에서는 디스크에서 바로 읽어 주고, 빌드할 때는 dist/source-files/ 에 그대로 복사한다.
// 비밀값이 들어가는 파일(.env, .dev.vars)과 설치물·빌드 결과·플랫폼 폴더는 빼고 보여 준다.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

const BASE = "/source-files/";
const SKIP_DIRS = new Set([".openai", "node_modules", ".git", "dist", ".wrangler", ".baze", ".baze-files", ".cache"]);
const TEXT_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".jsonc", ".html", ".css", ".md", ".sql", ".txt", ".svg", ".toml", ".yml", ".yaml", ".py", ""]);
const secret = (name) => name.startsWith(".dev.vars") || (name.startsWith(".env") && name !== ".env.example");

function walk(root, dir = root, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, join(dir, e.name), out);
      continue;
    }
    if (!e.isFile() || secret(e.name) || e.name === ".DS_Store") continue;
    const abs = join(dir, e.name);
    const path = relative(root, abs).split("\\").join("/");
    const size = statSync(abs).size;
    let text = TEXT_EXT.has(extname(e.name).toLowerCase());
    let lines = 0;
    if (text) {
      const buf = readFileSync(abs);
      text = !buf.subarray(0, 8000).includes(0);
      if (text) { lines = 1; for (const b of buf) if (b === 10) lines++; if (buf[buf.length - 1] === 10) lines--; }
    }
    const pub = path.startsWith("public/");
    // hosting skips dotfiles: .gitignore is copied as dot.gitignore.txt
    out.push({ path, size, text, lines, url: pub ? "/" + path.slice(7) : `${BASE}${path.replace(/(^|\/)\./g, "$1dot.")}.txt` });
  }
  return out;
}

const list = (root) => walk(root).sort((a, b) => a.path.localeCompare(b.path));

export default function sourceFiles() {
  let root = process.cwd();
  return {
    name: "source-files",
    configResolved(c) { root = c.root; },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent((req.url || "").split("?")[0]);
        if (!url.startsWith(BASE)) return next();
        const files = list(root);
        res.setHeader("cache-control", "no-store");
        if (url === `${BASE}index.json`) {
          res.setHeader("content-type", "application/json; charset=utf-8");
          return res.end(JSON.stringify({ files }));
        }
        // only files from the list: nothing outside the project, nothing secret
        const f = files.find((x) => x.text && x.url === url);
        if (!f) { res.statusCode = 404; return res.end("not found"); }
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end(readFileSync(join(root, f.path)));
      });
    },
    generateBundle() {
      const files = list(root);
      this.emitFile({ type: "asset", fileName: "source-files/index.json", source: JSON.stringify({ files }) });
      for (const f of files) {
        if (f.text && !f.path.startsWith("public/")) this.emitFile({ type: "asset", fileName: f.url.slice(1), source: readFileSync(join(root, f.path)) });
      }
    },
  };
}
