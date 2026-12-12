import fs from "node:fs";
import path from "node:path";

/**
 * `jinmin` 마켓플레이스는 multi-cli-work(MCW) 레포에 있다. manifest의 `{ kind: "self" }`는 MCW를 가리킨다.
 * harness-manager에서 옮기면서(2026-12-12, HM 폐기 Task 4) "HM 레포 옆의 multi-cli-work" 규칙을 버리고
 * 아래 경로 규칙을 쓴다.
 */
export const JINMIN_GITHUB_SOURCE = "rafaam11/multi-cli-work";

/**
 * 마켓플레이스 파일이 있는 폴더만 쓴다. 폐기하는 harness-manager 클론도 같은 마켓플레이스를 아직 갖고 있으므로
 * package.json 이름이 harness-manager인 폴더는 제외한다(그쪽을 가리키면 doctor가 drift로 알린다).
 */
function isJinminDirectory(dir: string): boolean {
  if (!fs.existsSync(path.join(dir, ".claude-plugin", "marketplace.json"))) return false;
  try {
    return (JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown }).name !== "harness-manager";
  } catch {
    return true;
  }
}

/**
 * 개발 실행(`electron-vite dev`·`preview`)이면 레포 루트. main 번들은 `<레포>/out/main`에서 돈다.
 * 설치본(`app.asar` 안)과 소스에서 바로 도는 테스트는 null이다.
 */
export function devRepoRoot(mainDir: string = __dirname): string | null {
  const resolved = path.resolve(mainDir);
  if (resolved.split(path.sep).some((part) => part.toLowerCase() === "app.asar")) return null;
  if (path.basename(resolved) !== "main" || path.basename(path.dirname(resolved)) !== "out") return null;
  return path.dirname(path.dirname(resolved));
}

/** Claude `known_marketplaces.json`에 등록된 `jinmin` directory 경로. 없거나 directory 소스가 아니면 null. */
function registeredJinminDirectory(claudeHome: string): string | null {
  try {
    const known = JSON.parse(fs.readFileSync(path.join(claudeHome, "plugins", "known_marketplaces.json"), "utf8")) as Record<
      string,
      { source?: { source?: unknown; path?: unknown } }
    >;
    const source = known.jinmin?.source;
    return source?.source === "directory" && typeof source.path === "string" ? path.resolve(source.path) : null;
  } catch {
    return null;
  }
}

/**
 * directory 소스로 쓸 MCW 폴더. 우선순위는 `HM_JINMIN_DIR` → 개발 실행이면 레포 루트 →
 * `known_marketplaces.json`의 `jinmin` directory 경로다. 앞 후보는 마켓플레이스 파일이 있을 때만 쓴다.
 * 모두 없으면 null이다. 이때 install은 GitHub 소스를 쓰고 doctor는 drift로 알린다.
 */
export function jinminDirectory(
  claudeHome: string,
  env: Record<string, string | undefined> = process.env,
  mainDir: string = __dirname,
): string | null {
  const candidates = [env.HM_JINMIN_DIR ? path.resolve(env.HM_JINMIN_DIR) : null, devRepoRoot(mainDir), registeredJinminDirectory(claudeHome)];
  return candidates.find((candidate): candidate is string => candidate !== null && isJinminDirectory(candidate)) ?? null;
}

/** `claude|codex plugin marketplace add`에 넘길 소스. */
export function jinminSource(
  selfSource: "directory" | "github",
  claudeHome: string,
  env?: Record<string, string | undefined>,
): string {
  return (selfSource === "directory" && jinminDirectory(claudeHome, env)) || JINMIN_GITHUB_SOURCE;
}
