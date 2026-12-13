import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// harness 엔진(harness-manager에서 옮김)의 config.ts는 import 시점에 HM_HOME을 읽는다.
// 백업·프로필 초기화까지 실제 사용자 홈 밖에서 하도록 모든 테스트 프로세스를 임시 홈으로 돌린다(HM 테스트 설정과 같다).
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "hm-test-home-"));
const saved = {
  HM_HOME: process.env.HM_HOME,
  HM_CLAUDE_HOME: process.env.HM_CLAUDE_HOME,
  HM_CODEX_HOME: process.env.HM_CODEX_HOME,
  HM_JINMIN_DIR: process.env.HM_JINMIN_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
};
process.env.HM_HOME = testHome;
delete process.env.HM_CLAUDE_HOME;
delete process.env.HM_CODEX_HOME;
delete process.env.HM_JINMIN_DIR;
delete process.env.CODEX_HOME;
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (path.resolve(testHome).startsWith(path.resolve(os.tmpdir()) + path.sep)) fs.rmSync(testHome, { recursive: true, force: true });
});
