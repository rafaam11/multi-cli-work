// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { harnessResourcesDir } from "./paths.js";

describe("harnessResourcesDir", () => {
  const root = path.resolve("/opt/mcw");

  it("HM_HARNESS_RESOURCES가 있으면 그 경로를 쓴다", () => {
    const dir = path.join(root, "custom", "harness");
    expect(harnessResourcesDir(path.join(root, "resources", "app.asar", "out", "main"), { HM_HARNESS_RESOURCES: dir })).toBe(dir);
    expect(harnessResourcesDir(path.join(root, "out", "main"), { HM_HARNESS_RESOURCES: "  " })).toBe(path.join(root, "resources", "harness"));
  });

  it("설치본(app.asar 안)이면 app.asar가 든 폴더의 harness를 쓴다", () => {
    expect(harnessResourcesDir(path.join(root, "resources", "app.asar", "out", "main"), {})).toBe(path.join(root, "resources", "harness"));
    expect(harnessResourcesDir(path.join(root, "resources", "app.asar"), {})).toBe(path.join(root, "resources", "harness"));
    // app.asar.unpacked는 app.asar가 아니다.
    expect(harnessResourcesDir(path.join(root, "resources", "app.asar.unpacked", "out", "main"), {})).toBe(path.join(root, "resources", "app.asar.unpacked", "resources", "harness"));
  });

  it("개발 실행이면 out/main의 두 단계 위 레포의 resources/harness를 쓴다", () => {
    expect(harnessResourcesDir(path.join(root, "out", "main"), {})).toBe(path.join(root, "resources", "harness"));
    const repo = path.resolve(__dirname, "../../..");
    const dir = harnessResourcesDir(path.join(repo, "out", "main"), {});
    expect(fs.existsSync(path.join(dir, "manifest", "plugins.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "home", "managed-keys.json"))).toBe(true);
  });
});
