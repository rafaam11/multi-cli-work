import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin(),
      {
        // harness 엔진의 Node 보호 검사(node-runtime.ts)가 out/main/node-runtime.ps1을 PowerShell로 돌린다.
        // 설치본에서는 package.json build.asarUnpack으로 app.asar.unpacked에 풀린다.
        name: "bundle-node-runtime-script",
        generateBundle() {
          this.emitFile({ type: "asset", fileName: "node-runtime.ps1", source: readFileSync(resolve("scripts/node-runtime.ps1")) });
        },
      },
    ],
    // harness 엔진(harness-manager에서 옮김)은 @shared 별칭으로 공유 타입을 import한다.
    resolve: {
      alias: { "@shared": resolve("src/shared") },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts"),
          "terminal-worker": resolve("src/main/terminal-worker.ts"),
          // Copied to userData/bin and run on its own in node mode: it must not share chunks with index.
          "jk-mcp": resolve("src/main/jk-mcp.ts"),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { "@shared": resolve("src/shared") },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          // 원격 창(다른 PC가 서빙한 페이지)에 심는 셸 브리지.
          "remote-shell": resolve("src/preload/remote-shell.ts"),
          "git-graph": resolve("src/preload/git-graph.ts"),
        },
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src"),
        "@shared": resolve("src/shared"),
      },
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          // 모바일 컴패니언 화면. 데스크톱 설치본에 같이 들어가고 원격 서버가 /mobile/로 서빙한다.
          mobile: resolve("src/renderer/mobile.html"),
          // 저장소마다 하나 뜨는 Git Graph 창.
          "git-graph": resolve("src/renderer/git-graph.html"),
        },
      },
    },
  },
});
