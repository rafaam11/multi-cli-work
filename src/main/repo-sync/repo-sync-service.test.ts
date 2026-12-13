// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoSyncReport } from "../../shared/repo-sync-types";
import type { GitRunner } from "./engine/git";
import { startRepoSync, type RepoSyncOptions, type RepoSyncRun } from "./engine/runner";
import { createRemoteFixture, type RemoteFixture } from "./engine/test-fixtures";
import { createRepoSyncService } from "./repo-sync-service";

// mcw: 실제 git을 여러 번 부른다. 전체 스위트가 병렬로 돌 때 5초 기본값을 넘긴다.
vi.setConfig({ testTimeout: 30_000 });

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-repo-sync-service-"));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function report(paths: string[], label?: string): RepoSyncReport {
  return {
    schemaVersion: 1,
    ...(label === undefined ? {} : { label }),
    startedAt: "2026-10-26T00:00:00.000Z",
    finishedAt: "2026-10-26T00:00:01.000Z",
    results: paths.map((p) => ({ path: p, status: "up-to-date", finishedAt: "2026-10-26T00:00:01.000Z", cached: false })),
    pending: [],
    summary: "요약",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** 엔진 대신 쓰는 가짜 실행. 첫 번째 실행만 gate가 풀릴 때 끝나고, 이후 실행은 바로 끝난다. */
function fakeStart(gate?: Promise<void>) {
  let first = true;
  return vi.fn((options: RepoSyncOptions): RepoSyncRun => {
    const wait = first && gate ? gate : Promise.resolve();
    first = false;
    const done = wait.then(() => report(options.paths, options.label));
    return { snapshot: () => ({ ...report([], options.label), pending: options.paths }), done };
  });
}

const target = { label: "VSP", paths: ["D:\\dev\\a", "D:\\dev\\b"] };

describe("createRepoSyncService", () => {
  it("엔진에 경로·라벨·force와 HM 상태 폴더를 넘기고, 동시에 온 호출은 한 번으로 묶는다", async () => {
    const gate = deferred<void>();
    const start = fakeStart(gate.promise);
    const service = createRepoSyncService({ resolve: async () => target, root, start });

    const first = service.sync("wp", { force: false });
    const second = service.sync("wp", { force: false });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    gate.resolve();

    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ report: report(target.paths, "VSP") });
    expect(b).toBe(a);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ paths: target.paths, label: "VSP", force: false, stateDir: path.join(root, "repo-sync") });
  });

  it("waitMs가 지나면 그때까지의 보고서를 돌려준다", async () => {
    const gate = deferred<void>();
    const service = createRepoSyncService({ resolve: async () => target, root, start: fakeStart(gate.promise) });

    const early = await service.sync("wp", { force: false, waitMs: 20 });
    expect(early?.report.pending).toEqual(target.paths);
    gate.resolve();
  });

  it("버튼(force)은 진행 중인 쿨다운 실행을 기다린 뒤 다시 돈다", async () => {
    const gate = deferred<void>();
    const start = fakeStart(gate.promise);
    const service = createRepoSyncService({ resolve: async () => target, root, start });

    const auto = service.sync("wp", { force: false, waitMs: 3000 });
    const manual = service.sync("wp", { force: true });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    gate.resolve();
    await Promise.all([auto, manual]);

    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]?.[0]).toMatchObject({ paths: target.paths, label: "VSP", force: true });
  });

  it("syncPaths는 같은 경로의 sync와 같은 키로 묶여 엔진을 한 번만 부른다", async () => {
    const gate = deferred<void>();
    const start = fakeStart(gate.promise);
    const service = createRepoSyncService({ resolve: async () => target, root, start });

    const bySync = service.sync("wp", { force: false, waitMs: 3000 });
    const byPaths = service.syncPaths("이어받기", target.paths, { force: false, waitMs: 3000 });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    gate.resolve();

    const [a, b] = await Promise.all([bySync, byPaths]);
    expect(b).toBe(a);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("syncPaths(force)는 진행 중인 쿨다운 실행을 기다린 뒤 자기 라벨로 다시 돈다", async () => {
    const gate = deferred<void>();
    const start = fakeStart(gate.promise);
    const service = createRepoSyncService({ resolve: async () => null, root, start });

    const auto = service.syncPaths("자동", ["D:\\dev\\a"], { force: false, waitMs: 3000 });
    const manual = service.syncPaths("이어받기", ["D:\\dev\\a"], { force: true, waitMs: 10_000 });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    gate.resolve();
    await Promise.all([auto, manual]);

    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]?.[0]).toMatchObject({ paths: ["D:\\dev\\a"], label: "이어받기", force: true });
  });

  it("syncPaths는 빈 경로 목록이면 아무것도 돌리지 않는다", async () => {
    const start = fakeStart();
    const service = createRepoSyncService({ resolve: async () => null, root, start });
    expect(await service.syncPaths("x", [], { force: true })).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("레포가 없는 업무 프로젝트는 아무것도 돌리지 않는다", async () => {
    const start = fakeStart();
    const service = createRepoSyncService({ resolve: async () => ({ label: "x", paths: [] }), root, start });
    expect(await service.sync("wp", { force: true })).toBeNull();
    expect(await service.last("wp")).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("HM 설치 기록(bin/hm-cli.json)이 있어도 HM CLI를 부르지 않고 엔진으로 돈다", async () => {
    await fs.mkdir(path.join(root, "bin"), { recursive: true });
    await fs.writeFile(path.join(root, "bin", "hm-cli.json"), JSON.stringify({ schemaVersion: 1, command: process.execPath, args: [] }));
    const start = fakeStart();
    const service = createRepoSyncService({ resolve: async () => target, root, start });
    expect(await service.sync("wp", { force: true })).toEqual({ report: report(target.paths, "VSP") });
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe("createRepoSyncService — 실제 git", () => {
  let fx: RemoteFixture;

  beforeEach(() => {
    fx = createRemoteFixture();
  });

  afterEach(() => {
    fx.cleanup();
  });

  it("엔진으로 최신화하고 state.json을 HM과 같은 자리에 남긴다", async () => {
    fx.pushFromOther(1);
    const service = createRepoSyncService({
      resolve: async () => ({ label: "VSP", paths: [fx.work] }),
      root,
      start: (options) => startRepoSync({ ...options, cloudRoots: [] }),
    });

    const result = await service.sync("wp", { force: true });
    expect(result?.report.results).toMatchObject([{ status: "updated", commits: 1, cached: false }]);
    expect(result?.report.summary).toContain("최신화");

    const last = await service.last("wp");
    expect(last?.report.results).toMatchObject([{ status: "updated", cached: true }]);
    await expect(fs.access(path.join(root, "repo-sync", "state.json"))).resolves.toBeUndefined();
  });

  it("waitMs 안에 끝나지 않은 레포는 pending으로 돌려주고 뒤에서 마저 끝낸다", async () => {
    const slowGit: GitRunner = async (cwd, args, timeoutMs) => {
      if (args.includes("fetch")) await new Promise((r) => setTimeout(r, 600));
      const { runGit } = await import("./engine/git");
      return runGit(cwd, args, timeoutMs);
    };
    const service = createRepoSyncService({
      resolve: async () => ({ label: "VSP", paths: [fx.work] }),
      root,
      start: (options) => startRepoSync({ ...options, git: slowGit, cloudRoots: [] }),
    });

    const early = await service.sync("wp", { force: false, waitMs: 50 });
    expect(early?.report.pending).toEqual([path.resolve(fx.work)]);
    expect(early?.report.summary).toContain("진행 중");
    await vi.waitFor(async () => expect((await service.last("wp"))?.report.pending).toEqual([]), { timeout: 10_000 });
  });
});
