import path from "node:path";

/**
 * 번들 정의(`resources/harness`: manifest/와 home/)의 위치. harness-manager에서 옮긴 템플릿이며,
 * doctor·install의 `templateRoot`로 쓴다. Electron을 import하지 않는다(엔진 원칙).
 *
 * 1. `HM_HARNESS_RESOURCES`가 있으면 그 경로.
 * 2. `mainDir`가 `app.asar` 안이면 `<app.asar가 든 폴더>/harness`
 *    (package.json build.extraResources `{ from: "resources/harness", to: "harness" }`).
 * 3. 그 밖에는 `<mainDir>/../../resources/harness`(개발 실행: main 번들은 `<레포>/out/main`에서 돈다).
 */
export function harnessResourcesDir(mainDir: string = __dirname, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.HM_HARNESS_RESOURCES?.trim();
  if (override) return path.resolve(override);
  const resolved = path.resolve(mainDir);
  // 설치본 경로는 플랫폼과 상관없이 두 구분자를 모두 본다.
  const asar = /[\\/]app\.asar(?=[\\/]|$)/i.exec(resolved);
  if (asar) return path.join(resolved.slice(0, asar.index), "harness");
  return path.resolve(resolved, "..", "..", "resources", "harness");
}
