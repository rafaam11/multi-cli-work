import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // The same aliases the renderer build uses (electron.vite.config.ts). Type-only imports never
  // needed them here, but a value import from @shared does.
  resolve: {
    alias: {
      "@renderer": resolve("src/renderer/src"),
      "@shared": resolve("src/shared"),
    },
  },
  test: {
    environment: "jsdom",
    // harness 엔진 테스트가 실제 홈을 건드리지 않게 임시 홈을 먼저 잡는다.
    setupFiles: ["src/main/harness/test-setup.ts", "src/renderer/src/test/setup.ts"],
    clearMocks: true,
    exclude: [...configDefaults.exclude, "e2e/**", ".worktrees/**", "worktrees/**", "mods/**", "plugins/**"],
  },
});
