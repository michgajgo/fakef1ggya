import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import sourceFiles from "./scripts/source-files.mjs";

// 미리보기는 샌드박스 밖에서 열린다: 0.0.0.0 에 붙고 모든 호스트를 받는다.
// /api 는 같은 샌드박스의 wrangler dev(8787)로 넘긴다. 배포 뒤에는 같은 Worker 가 받는다.
export default defineConfig({
  // GitHub Pages serves the site under /<repo-name>/ ; the deploy workflow sets BASE_PATH.
  base: process.env.BASE_PATH || "/",
  plugins: [react(), tailwindcss(), sourceFiles(), {
    name: "fakef1-share-metadata",
    transformIndexHtml(html) {
      const target = process.env.BASE_PATH ? `https://michgajgo.github.io${process.env.BASE_PATH}` : "https://fakef1-quality-preview.baze.cloud/";
      return html.replaceAll("__FAKEF1_SHARE_BASE__", target);
    },
  }],
  build: {
    // 아이패드/아이폰 사파리는 모두 WebKit 이고, 구형 기기는 최신 문법을 해석하지 못해
    // 흰 화면이 된다. 문법을 Safari 14 수준까지 낮춰서 같은 파일이 더 많은 기기에서 실행되게 한다.
    target: ["safari14", "chrome100", "firefox100", "edge100"],
    // CSS 는 Tailwind 4 산출물이라 modern 문법이 필요하다: 구형 사파리에서도 레이아웃이
    // 깨지지 않도록 CSS 쪽 기준은 따로 둔다.
    cssTarget: ["safari16", "chrome100", "firefox100", "edge100"],
    // Big libraries in their own files: the first screen only needs React, and the race page's
    // three.js arrives in parallel with the circuit data instead of as one giant chunk. A change
    // in game code then only re-downloads that small chunk, not the whole engine.
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router"],
          three: ["three"],
          // The hand tracker is only loaded when the camera starts, and the icon set and source
          // viewer are only used by their own screens: naming them keeps each in its own cache
          // entry so a game change never re-downloads them.
          vision: ["@mediapipe/tasks-vision"],
          icons: ["lucide-react"],
        },
      },
    },
  },
  server: { host: "0.0.0.0", port: 5173, allowedHosts: true, proxy: { "/api": "http://127.0.0.1:8787" } },
});
