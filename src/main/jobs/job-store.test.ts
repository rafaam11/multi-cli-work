import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../../shared/job-types";
import { defaultPolicies, moveJob } from "./job-state";
import { JobStore } from "./job-store";

const AT = "2026-12-23T00:00:00.000Z";

function makeJob(patch: Partial<Job> = {}): Job {
  return {
    id: "job-00000001", title: "title", requester: "me", request: "request", requestHash: "hash",
    projectId: "project-1", kind: "code", agent: "claude", state: "running", wait: null, question: null,
    note: null, sessionId: "session-1", cwd: null, worktreeId: null, promptDelivered: false, result: null,
    approvedBy: null, history: [], createdAt: AT, updatedAt: AT, ...patch,
  };
}

const fileWith = (jobs: unknown, policies: unknown = {}) =>
  JSON.stringify({ schemaVersion: 1, updatedAt: AT, jobs, policies });

describe("JobStore", () => {
  let dir: string;
  let filePath: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "job-store-"));
    filePath = path.join(dir, "jobs.json");
  });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  const loaded = async () => {
    const store = new JobStore(filePath, () => AT);
    await store.load();
    return store;
  };

  it("저장하고 새 인스턴스로 읽으면 같다", async () => {
    const job = makeJob({
      state: "needs-answer", wait: "question", question: "q", requester: "muse",
      result: { summary: "s", files: ["a.md"] }, approvedBy: { kind: "remote", deviceId: "d1" },
      history: [{ at: AT, state: "queued", note: null }],
    });
    await (await loaded()).add(job);
    const again = await loaded();
    expect(again.list()).toEqual([job]);
    expect(again.get(job.id)).toEqual(job);
    expect(again.bySession("session-1")).toEqual(job);
    expect(again.bySession("other")).toBeNull();
    expect(again.get("job-ffffffff")).toBeNull();
  });

  it("목록은 새 것부터다", async () => {
    const store = await loaded();
    await store.add(makeJob({ id: "job-b", createdAt: "2026-12-22T00:00:00.000Z" }));
    await store.add(makeJob({ id: "job-c", createdAt: "2026-12-23T00:00:00.000Z" }));
    await store.add(makeJob({ id: "job-a", createdAt: "2026-12-21T00:00:00.000Z" }));
    expect(store.list().map(job => job.id)).toEqual(["job-c", "job-b", "job-a"]);
  });

  it("파일이 없으면 비어 있다", async () => {
    const store = await loaded();
    expect(store.list()).toEqual([]);
    expect(store.policies()).toEqual(defaultPolicies());
  });

  it.each([
    ["JSON이 아님", "{ broken"],
    ["schemaVersion이 다름", JSON.stringify({ schemaVersion: 2, updatedAt: AT, jobs: [], policies: {} })],
    ["jobs가 배열이 아님", fileWith({})],
    ["틀린 enum 값", fileWith([makeJob({ state: "paused" as Job["state"] })])],
    ["틀린 wait", fileWith([makeJob({ wait: "nap" as Job["wait"] })])],
    ["틀린 requester", fileWith([makeJob({ requester: "bob" as Job["requester"] })])],
    ["틀린 kind", fileWith([makeJob({ kind: "x" as Job["kind"] })])],
    ["틀린 agent", fileWith([makeJob({ agent: "agy" as Job["agent"] })])],
    ["빠진 필드", fileWith([{ ...makeJob(), sessionId: undefined }])],
    ["틀린 result", fileWith([makeJob({ result: { summary: "s", files: [1] as unknown as string[] } })])],
    ["틀린 approvedBy", fileWith([makeJob({ approvedBy: { kind: "remote" } as Job["approvedBy"] })])],
    ["틀린 history", fileWith([makeJob({ history: [{ at: AT, state: "nope" as Job["state"], note: null }] })])],
    ["여럿 중 하나가 틀림", fileWith([makeJob(), { ...makeJob({ id: "job-2" }), title: 3 }])],
    ["중복 id", fileWith([makeJob(), makeJob()])],
    ["틀린 policies", fileWith([], [])],
    ["틀린 정책 항목", fileWith([], { muse: { projectIds: [], kinds: ["x"], autoStart: false, maxConcurrent: 1 } })],
  ])("깨진 파일이면 load가 던지고 파일 내용이 그대로다: %s", async (_name, content) => {
    await fs.writeFile(filePath, content, "utf8");
    const store = new JobStore(filePath);
    await expect(store.load()).rejects.toThrow();
    await expect(store.add(makeJob({ id: "job-new" }))).rejects.toThrow();
    await expect(store.update("job-00000001", job => job)).rejects.toThrow();
    expect(await fs.readFile(filePath, "utf8")).toBe(content);
    expect(await fs.readdir(dir)).toEqual(["jobs.json"]);
  });

  it("load 전에는 add와 update가 던지고 파일을 만들지 않는다", async () => {
    const store = new JobStore(filePath);
    await expect(store.add(makeJob())).rejects.toThrow("not loaded");
    await expect(store.update("job-00000001", job => job)).rejects.toThrow("not loaded");
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("백업만 온전해도 load가 던지고 파일을 고치지 않는다", async () => {
    await fs.writeFile(filePath, "{ broken", "utf8");
    await fs.writeFile(`${filePath}.bak`, fileWith([]), "utf8");
    await expect(new JobStore(filePath).load()).rejects.toThrow();
    expect(await fs.readFile(filePath, "utf8")).toBe("{ broken");
    await fs.rm(filePath);
    await expect(new JobStore(filePath).load()).rejects.toThrow();
    expect(await fs.readdir(dir)).toEqual(["jobs.json.bak"]);
  });

  it("중복 id의 add와 모르는 id의 update는 던진다", async () => {
    const store = await loaded();
    await store.add(makeJob());
    await expect(store.add(makeJob({ title: "other" }))).rejects.toThrow("Duplicate");
    await expect(store.update("job-ffffffff", job => job)).rejects.toThrow("Unknown");
    expect(store.list()).toEqual([makeJob()]);
  });

  it("형식이 틀린 작업은 저장하지 않는다", async () => {
    const store = await loaded();
    await store.add(makeJob());
    const before = await fs.readFile(filePath, "utf8");
    await expect(store.add(makeJob({ id: "job-2", agent: "agy" as Job["agent"] }))).rejects.toThrow();
    await expect(store.update("job-00000001", job => ({ ...job, title: 1 as unknown as string }))).rejects.toThrow();
    await expect(store.update("job-00000001", job => ({ ...job, id: "job-renamed" }))).rejects.toThrow("id");
    expect(store.list()).toEqual([makeJob()]);
    expect(await fs.readFile(filePath, "utf8")).toBe(before);
  });

  it("동시에 update 20번을 해도 이력 20개가 모두 남는다", async () => {
    const store = await loaded();
    await store.add(makeJob());
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      store.update("job-00000001", job => moveJob(job, { state: job.state, note: `n${i}` }, AT))));
    expect((await loaded()).get("job-00000001")?.history.map(event => event.note))
      .toEqual(Array.from({ length: 20 }, (_, i) => `n${i}`));
  });

  it("change가 같은 객체를 돌려주면 쓰지 않는다", async () => {
    const store = await loaded();
    await store.add(makeJob());
    await fs.writeFile(filePath, "sentinel", "utf8");
    await expect(store.update("job-00000001", job => job)).resolves.toEqual(makeJob());
    expect(await fs.readFile(filePath, "utf8")).toBe("sentinel");
  });

  it("change가 던지면 아무것도 쓰지 않고 그 오류를 돌려준다", async () => {
    const store = await loaded();
    await store.add(makeJob());
    const before = await fs.readFile(filePath, "utf8");
    const failure = new Error("boom");
    await expect(store.update("job-00000001", job => { job.title = "mutated"; throw failure; })).rejects.toBe(failure);
    expect(store.get("job-00000001")).toEqual(makeJob());
    expect(await fs.readFile(filePath, "utf8")).toBe(before);
  });

  it("저장에 실패하면 get이 이전 값을 돌려주고 다음 호출은 진행된다", async () => {
    const store = await loaded();
    await store.add(makeJob());
    await fs.rm(filePath);
    await fs.mkdir(filePath);
    await expect(store.update("job-00000001", job => ({ ...job, title: "changed" }))).rejects.toThrow();
    await expect(store.add(makeJob({ id: "job-2" }))).rejects.toThrow();
    expect(store.get("job-00000001")).toEqual(makeJob());
    expect(store.get("job-2")).toBeNull();
    await fs.rmdir(filePath);
    await store.add(makeJob({ id: "job-3" }));
    expect((await loaded()).list().map(job => job.id).sort()).toEqual(["job-00000001", "job-3"]);
  });

  it("돌려받은 값이나 넘긴 값을 바꿔도 저장된 상태는 그대로다", async () => {
    const store = await loaded();
    const job = makeJob({ result: { summary: "s", files: [] } });
    await store.add(job);
    job.title = "x";
    store.list()[0].title = "x";
    store.get(job.id)!.result!.files.push("x");
    store.bySession("session-1")!.history.push({ at: AT, state: "done", note: null });
    store.policies().muse.projectIds.push("x");
    const updated = await store.update(job.id, current => ({ ...current, note: "n" }));
    updated.note = "x";
    expect(store.get(job.id)).toEqual(makeJob({ result: { summary: "s", files: [] }, note: "n" }));
    expect(store.policies()).toEqual(defaultPolicies());
  });

  it("권한표가 없는 비서는 승인 필요다", async () => {
    const muse = { projectIds: ["project-1"], kinds: ["research"], autoStart: true, maxConcurrent: 2 };
    await fs.writeFile(filePath, fileWith([], { muse }), "utf8");
    const store = await loaded();
    expect(store.policies()).toEqual({ ...defaultPolicies(), muse });
    await store.add(makeJob());
    expect((await loaded()).policies()).toEqual({ ...defaultPolicies(), muse });
  });
});
