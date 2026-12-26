import path from "node:path";
import { APP_STATE_DIR, CLAUDE_HOME } from "./config.js";
import { pcDoctorContext } from "./doctor/doctor.js";
import type { InstallContext } from "./install/engine.js";
import { processRunner } from "./install/exec.js";
import { jinminDirectory } from "./jinmin-source.js";

/**
 * 정의 폴더 하나를 이 PC와 비교하는 컨텍스트. 옛 셋업 프로필 저장소(`SetupProfileStore`)를 읽거나 만들지 않는다.
 * 개인 오버레이도 보지 않는다 — 비교 대상은 고른 PC의 목록뿐이다. 설치 범위는 늘 `full`이다.
 */
export async function pcInstallContext(definitionRoot: string): Promise<InstallContext> {
  const context = await pcDoctorContext({
    repoRoot: null,
    templateRoot: definitionRoot,
    profileDir: path.join(APP_STATE_DIR, "no-overlay"),
    profile: "full",
  });
  return {
    ...context,
    runner: processRunner,
    selfSource: jinminDirectory(CLAUDE_HOME, context.env) ? "directory" : "github",
    logDir: path.join(APP_STATE_DIR, "logs", "install"),
  };
}
