import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcClaim, PcHandoffFile, PcSnapshot } from "../../shared/cross-pc-types";
import { emptyLocalHandoffSnapshot, type LocalHandoffSnapshot, type LocalSessionRecord } from "../../shared/handoff-types";
import { fromLogicalPath, type LogicalRoots } from "../../shared/logical-path";
import type { PcRootsInfo } from "../../shared/pc-roots-types";
import type { HandoffSettings } from "../../shared/settings-types";
import type { WorkProject } from "../../shared/work-project-types";
import { CrossPcService, type CrossPcServiceOptions } from "./cross-pc-service";
import { DriveStore } from "./drive-store";

const HOST = "host-a";
const OTHER = "host-b";
const realSetTimeout = globalThis.setTimeout;

/** Waits on the real clock (the fake one must not move). */
function realDelay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => realSetTimeout(resolve, ms));
}

let tmpDirs: string[] = [];
let services: CrossPcService[] = [];

async function tmp(prefix = "cps-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function rootsInfo(configuredDrive: string | null, effectiveDrive: string | null): PcRootsInfo {
  const set = (drive: string | null) => ({ dev: null, data: null, work: null, drive });
  return {
    configured: set(configuredDrive),
    detected: set(effectiveDrive),
    effective: set(effectiveDrive),
    driveKind: { configured: null, effective: "folder" },
    home: os.tmpdir(),
  };
}

interface Harness {
  service: CrossPcService;
  send: ReturnType<typeof vi.fn>;
  redetect: ReturnType<typeof vi.fn>;
  state: { info: PcRootsInfo; settings: HandoffSettings; logicalRoots: LogicalRoots };
  userData: string;
  sent(channel: string): number;
}

async function harness(
  options: {
    env?: NodeJS.ProcessEnv;
    isPackaged?: boolean;
    info?: PcRootsInfo;
    settings?: Partial<HandoffSettings>;
    hostId?: () => Promise<string>;
    isDirectory?: (p: string) => Promise<boolean>;
    logicalRoots?: Partial<LogicalRoots>;
    local?: () => LocalHandoffSnapshot;
    lookups?: CrossPcServiceOptions["lookups"];
  } = {},
): Promise<Harness> {
  const userData = await tmp("cps-ud-");
  const state = {
    info: options.info ?? rootsInfo(null, null),
    settings: { turnRecord: true, publish: true, pcName: null, excludedWorkProjects: [], ...options.settings } as HandoffSettings,
    logicalRoots: { dev: null, data: null, work: null, drive: null, home: null, ...options.logicalRoots },
  };
  const send = vi.fn();
  const redetect = vi.fn(() => state.info);
  const serviceOptions: CrossPcServiceOptions = {
    env: options.env ?? {},
    isPackaged: options.isPackaged ?? false,
    pcRoots: { info: () => state.info, redetect, logicalRoots: () => state.logicalRoots },
    hostId: options.hostId ?? (async () => HOST),
    settings: () => state.settings,
    local: options.local ?? (() => emptyLocalHandoffSnapshot()),
    lookups: options.lookups ?? (async () => ({ projects: {}, workProjects: {} })),
    appVersion: "1.2.3",
    userDataDir: userData,
    hostname: () => "host-name",
    send,
    ...(options.isDirectory ? { isDirectory: options.isDirectory } : {}),
  };
  const service = new CrossPcService(serviceOptions);
  services.push(service);
  return {
    service,
    send,
    redetect,
    state,
    userData,
    sent: (channel) => send.mock.calls.filter((call) => call[0] === channel).length,
  };
}

function snapshotOf(hostId: string, pcName = "other-pc"): PcSnapshot {
  return {
    format: "multi-cli-work-pc",
    version: 1,
    hostId,
    pcName,
    appVersion: "1.0.0",
    online: true,
    writtenAt: "2026-12-01T10:00:00.000Z",
    sessions: [],
  };
}

async function writeOtherPc(base: string, hostId = OTHER): Promise<void> {
  const store = new DriveStore({ base, hostId });
  await store.write("pc.json", JSON.stringify(snapshotOf(hostId)));
}

function handoffOf(hostId: string, sessionId: string, project: PcHandoffFile["session"]["project"]): PcHandoffFile {
  return {
    format: "multi-cli-work-handoff",
    version: 1,
    hostId,
    pcName: "other-pc",
    writtenAt: "2026-12-01T10:00:00.000Z",
    session: {
      sessionId,
      kind: "claude",
      provider: null,
      label: "s",
      status: "idle",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      closedAt: null,
      project,
      workProject: null,
      git: null,
      lastPrompt: null,
      lastReplyAt: null,
    } as PcHandoffFile["session"],
    lastPrompt: null,
    lastReply: null,
    replyMatchesPrompt: false,
    git: null,
    authored: null,
  };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function publishNow(h: Harness): Promise<void> {
  await vi.advanceTimersByTimeAsync(5_000);
  await h.service.idle();
}

/** A claim made `minutesAgo` before now; claims older than 30 days are dropped, so times follow the clock. */
function claimOf(sourceHostId: string, sourceSessionId: string, minutesAgo: number): PcClaim {
  return {
    sourceHostId,
    sourceSessionId,
    claimedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    sourceLastActivityAt: new Date(Date.now() - (minutesAgo + 30) * 60_000).toISOString(),
  };
}

async function writeClaims(base: string, hostId: string, claims: PcClaim[]): Promise<void> {
  const store = new DriveStore({ base, hostId });
  await store.write(
    "claims.json",
    JSON.stringify({ format: "multi-cli-work-claims", version: 1, hostId, writtenAt: new Date().toISOString(), claims }),
  );
}

/** Waits on the real clock until `check` holds (the reader's first read runs in the background). */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await realDelay(5);
  expect(check()).toBe(true);
}

describe("CrossPcService", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(async () => {
    await Promise.all(services.map((s) => s.stop({ timeoutMs: 1_000 })));
    // With no Drive target left, stop() does not wait for a publish already writing files, and that
    // write can race the folder removal below. Bounded, because a test may leave start() pending.
    await Promise.race([Promise.all(services.map((s) => s.idle())), realDelay(2_000)]);
    services = [];
    vi.useRealTimers();
    await Promise.all(tmpDirs.map((d) => fs.rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
    tmpDirs = [];
  });

  it("prefers MULTI_CLI_WORK_HANDOFF_DIR", async () => {
    const base = await tmp();
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: `  ${base}  ` }, isPackaged: false });
    await h.service.start();
    expect(h.service.status().base).toBe(base);
    expect(h.service.status().hostId).toBe(HOST);
  });

  it("stays off Drive in dev and e2e", async () => {
    const drive = await tmp();
    const dev = await harness({ isPackaged: false, info: rootsInfo(null, drive) });
    const e2e = await harness({
      isPackaged: true,
      env: { MULTI_CLI_WORK_USER_DATA: "x" },
      info: rootsInfo(null, drive),
    });
    await dev.service.start();
    await e2e.service.start();
    for (const h of [dev, e2e]) {
      expect(h.service.status().state).toBe("drive-missing");
      expect(h.service.status().base).toBeNull();
    }
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(await exists(path.join(drive, "_config"))).toBe(false);
    expect(dev.redetect).not.toHaveBeenCalled();
    expect(e2e.redetect).not.toHaveBeenCalled();
  });

  it("joins _config\\multi-cli-work under the effective drive", async () => {
    const drive = await tmp();
    const h = await harness({ isPackaged: true, info: rootsInfo(null, drive) });
    await h.service.start();
    expect(h.service.status().base).toBe(path.join(drive, "_config", "multi-cli-work"));

    const missing = await harness({ isPackaged: true, info: rootsInfo(null, path.join(drive, "none")) });
    await missing.service.start();
    expect(missing.service.status().base).toBeNull();

    const notDir = await harness({
      isPackaged: true,
      info: rootsInfo(null, drive),
      isDirectory: async () => false,
    });
    await notDir.service.start();
    expect(notDir.service.status().base).toBeNull();
    expect(notDir.service.status().state).toBe("drive-missing");
  });

  it("redetects at 1, 2, 5 and 10 minutes and then every 10 minutes", async () => {
    const h = await harness({ isPackaged: true });
    await h.service.start();
    const expected: Array<[number, number]> = [
      [59_999, 0],
      [60_000, 1],
      [119_999, 1],
      [120_000, 2],
      [299_999, 2],
      [300_000, 3],
      [599_999, 3],
      [600_000, 4],
      [1_199_999, 4],
      [1_200_000, 5],
      [1_800_000, 6],
    ];
    let elapsed = 0;
    for (const [at, calls] of expected) {
      await vi.advanceTimersByTimeAsync(at - elapsed);
      elapsed = at;
      expect(h.redetect, `at ${at}`).toHaveBeenCalledTimes(calls);
    }
  });

  it("keeps the schedule when redetect throws", async () => {
    const h = await harness({ isPackaged: true });
    h.redetect.mockImplementation(() => {
      throw new Error("stat failed");
    });
    await h.service.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.redetect).toHaveBeenCalledTimes(2);
  });

  it("does not redetect when the user set a drive root", async () => {
    const drive = path.join(await tmp(), "gone");
    const h = await harness({ isPackaged: true, info: rootsInfo(drive, drive) });
    await h.service.start();
    await vi.advanceTimersByTimeAsync(2_000_000);
    expect(h.redetect).not.toHaveBeenCalled();
    expect(h.service.status().state).toBe("drive-missing");
  });

  it("applies rootsChanged at once", async () => {
    const drive = await tmp();
    const base = path.join(drive, "_config", "multi-cli-work");
    await writeOtherPc(base);
    const h = await harness({ isPackaged: true });
    await h.service.start();
    expect(h.service.listPcs()).toEqual([]);

    h.state.info = rootsInfo(null, drive);
    await h.service.rootsChanged();
    expect(h.service.status().base).toBe(base);
    expect(h.service.status().state).toBe("ok");
    expect(h.service.listPcs().map((e) => e.hostId)).toEqual([OTHER]);
    expect(h.sent("handoff:pcs-changed")).toBeGreaterThan(0);

    await publishNow(h);
    const pc = JSON.parse(await fs.readFile(path.join(base, "pcs", HOST, "pc.json"), "utf8")) as PcSnapshot;
    expect(pc.hostId).toBe(HOST);

    await vi.advanceTimersByTimeAsync(1_800_000);
    expect(h.redetect).not.toHaveBeenCalled();
  });

  it("announces an emptied PC list after the base goes away", async () => {
    const drive = await tmp();
    await writeOtherPc(path.join(drive, "_config", "multi-cli-work"));
    const h = await harness({ isPackaged: true });
    await h.service.start();
    h.state.info = rootsInfo(null, drive);
    await h.service.rootsChanged();
    expect(h.service.listPcs().map((e) => e.hostId)).toEqual([OTHER]);
    const before = h.sent("handoff:pcs-changed");

    h.state.info = rootsInfo(null, null);
    await h.service.rootsChanged();
    expect(h.service.listPcs()).toEqual([]);
    expect(h.sent("handoff:pcs-changed")).toBe(before + 1);
  });

  it("announces an emptied PC list when the new base has no other PCs", async () => {
    const driveA = await tmp();
    const driveB = await tmp();
    await writeOtherPc(path.join(driveA, "_config", "multi-cli-work"));
    await fs.mkdir(path.join(driveB, "_config", "multi-cli-work"), { recursive: true });
    const h = await harness({ isPackaged: true });
    await h.service.start();
    h.state.info = rootsInfo(null, driveA);
    await h.service.rootsChanged();
    expect(h.service.listPcs()).toHaveLength(1);
    const before = h.sent("handoff:pcs-changed");

    h.state.info = rootsInfo(null, driveB);
    await h.service.rootsChanged();
    expect(h.service.listPcs()).toEqual([]);
    expect(h.sent("handoff:pcs-changed")).toBe(before + 1);
  });

  it("stays off Drive when MULTI_CLI_WORK_USER_DATA is only whitespace", async () => {
    const drive = await tmp();
    const h = await harness({
      isPackaged: true,
      env: { MULTI_CLI_WORK_USER_DATA: "   " },
      info: rootsInfo(null, drive),
    });
    await h.service.start();
    expect(h.service.status().state).toBe("drive-missing");
    expect(h.service.status().base).toBeNull();
    expect(await exists(path.join(drive, "_config"))).toBe(false);
  });

  it("re-arms the redetect timer when rootsChanged finds no drive again", async () => {
    const drive = await tmp();
    const h = await harness({ isPackaged: true, info: rootsInfo(null, drive) });
    await h.service.start();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(h.redetect).not.toHaveBeenCalled();

    h.state.info = rootsInfo(null, null);
    await h.service.rootsChanged();
    expect(h.service.status().state).toBe("drive-missing");
    await vi.advanceTimersByTimeAsync(59_999);
    expect(h.redetect).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.redetect).toHaveBeenCalledTimes(1);
  });

  it("orders status as drive-missing, off, write-failed, ok", async () => {
    const none = await harness({ isPackaged: false, settings: { publish: false } });
    await none.service.start();
    expect(none.service.status().state).toBe("drive-missing");

    const base = await tmp();
    const env = { MULTI_CLI_WORK_HANDOFF_DIR: base };
    const off = await harness({ env, settings: { publish: false } });
    await off.service.start();
    expect(off.service.status().state).toBe("off");

    // pcs is a plain file, so the first publish fails.
    await fs.writeFile(path.join(base, "pcs"), "not a folder");
    const failing = await harness({ env });
    await failing.service.start();
    await publishNow(failing);
    expect(failing.service.status().state).toBe("write-failed");
    expect(failing.service.status().lastError).toBeTruthy();

    const okBase = await tmp();
    const ok = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: okBase } });
    await ok.service.start();
    expect(ok.service.status().state).toBe("ok");
    await publishNow(ok);
    expect(ok.service.status().state).toBe("ok");
    expect(ok.service.status().lastPublishedAt).not.toBeNull();
    expect(ok.service.status().lastError).toBeNull();
  });

  it("goes write-failed when the host id cannot be read", async () => {
    const base = await tmp();
    const h = await harness({
      env: { MULTI_CLI_WORK_HANDOFF_DIR: base },
      hostId: async () => {
        throw new Error("no host id");
      },
    });
    await h.service.start();
    const status = h.service.status();
    expect(status.state).toBe("write-failed");
    expect(status.lastError).toBe("no host id");
    expect(status.hostId).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    await h.service.idle();
    expect(await fs.readdir(base)).toEqual([]);
    expect(h.service.listPcs()).toEqual([]);
    expect(await h.service.read(OTHER, "s1")).toBeNull();
  });

  it.each(["..", "a b"])("goes write-failed when the stored host id %j is not a valid id", async (bad) => {
    const base = await tmp();
    const other = new DriveStore({ base, hostId: OTHER });
    await other.write(`handoffs/s1.json`, JSON.stringify(handoffOf(OTHER, "s1", { name: "x", path: "/x", pathKind: "absolute" })));
    const before = await fs.readdir(base);
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base }, hostId: async () => bad });
    await h.service.start();
    const status = h.service.status();
    expect(status.state).toBe("write-failed");
    expect(status.lastError).toBeTruthy();
    expect(status.hostId).toBeNull();
    await vi.advanceTimersByTimeAsync(700_000);
    await h.service.idle();
    expect(await fs.readdir(base)).toEqual(before);
    expect(await fs.readdir(path.join(base, "pcs"))).toEqual([OTHER]);
    expect(h.service.listPcs()).toEqual([]);
    expect(await h.service.read(OTHER, "s1")).toBeNull();
  });

  it("sends drive-status-changed once per change", async () => {
    const base = await tmp();
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base }, settings: { publish: false } });
    await h.service.start();
    expect(h.sent("handoff:drive-status-changed")).toBe(1);
    await h.service.setPublish(false);
    h.service.pcNameChanged();
    await h.service.rootsChanged();
    expect(h.sent("handoff:drive-status-changed")).toBe(1);
    await h.service.setPublish(true);
    expect(h.sent("handoff:drive-status-changed")).toBe(2);
    await h.service.setPublish(true);
    expect(h.sent("handoff:drive-status-changed")).toBe(2);
    h.state.settings = { ...h.state.settings, pcName: "renamed" };
    h.service.pcNameChanged();
    expect(h.sent("handoff:drive-status-changed")).toBe(3);
    expect(h.service.status().pcName).toBe("renamed");
  });

  it("rejects clearOwn while publishing", async () => {
    const base = await tmp();
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base } });
    await h.service.start();
    await publishNow(h);
    const own = path.join(base, "pcs", HOST);
    expect(await exists(own)).toBe(true);

    await expect(h.service.clearOwn()).rejects.toThrow("Drive 발행을 먼저 끄세요");
    expect(await exists(own)).toBe(true);

    await h.service.setPublish(false);
    const status = await h.service.clearOwn();
    expect(status.state).toBe("off");
    expect(await exists(own)).toBe(false);
  });

  it("clears the own folder only after the online:false write of a disable", async () => {
    const base = await tmp();
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base } });
    await h.service.start();
    await publishNow(h);
    const own = path.join(base, "pcs", HOST);
    expect(await exists(own)).toBe(true);

    const realWrite = DriveStore.prototype.write;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    const write = vi
      .spyOn(DriveStore.prototype, "write")
      .mockImplementation(async function (this: DriveStore, rel: string, text: string) {
        held = true;
        await gate;
        return realWrite.call(this, rel, text);
      });
    try {
      const turningOff = h.service.setPublish(false);
      for (let i = 0; i < 1_000 && !held; i += 1) await realDelay(5);
      expect(held).toBe(true);
      let cleared = false;
      const clearing = h.service.clearOwn().then(() => {
        cleared = true;
      });
      await realDelay(50);
      expect(cleared).toBe(false);
      release();
      await Promise.all([turningOff, clearing]);
      expect(await exists(own)).toBe(false);
    } finally {
      release();
      write.mockRestore();
    }
  });

  it("resolves the local path of a handoff", async () => {
    const base = await tmp();
    const dev = await tmp("cps-dev-");
    const abs = await tmp("cps-abs-");
    await fs.mkdir(path.join(dev, "x"));
    const h = await harness({
      env: { MULTI_CLI_WORK_HANDOFF_DIR: base },
      logicalRoots: { dev },
    });
    await h.service.start();
    const other = new DriveStore({ base, hostId: OTHER });
    const put = (id: string, project: PcHandoffFile["session"]["project"]) =>
      other.write(`handoffs/${id}.json`, JSON.stringify(handoffOf(OTHER, id, project)));
    await put("s-logical", { name: "x", path: "dev/x", pathKind: "logical" });
    await put("s-abs", { name: "a", path: abs, pathKind: "absolute" });
    await put("s-missing", { name: "m", path: "dev/none", pathKind: "logical" });
    await put("s-noroot", { name: "n", path: "work/x", pathKind: "logical" });

    const logical = await h.service.read(OTHER, "s-logical");
    expect(logical?.file.session.sessionId).toBe("s-logical");
    expect(logical?.localPath).toBe(fromLogicalPath("dev/x", h.state.logicalRoots));
    expect((await h.service.read(OTHER, "s-abs"))?.localPath).toBe(abs);
    expect((await h.service.read(OTHER, "s-missing"))?.localPath).toBeNull();
    expect((await h.service.read(OTHER, "s-noroot"))?.localPath).toBeNull();
    expect(await h.service.read(OTHER, "nope")).toBeNull();
  });

  it("treats a UNC project path as absent without looking it up", async () => {
    const base = await tmp();
    const isDirectory = vi.fn(async () => true);
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base }, isDirectory });
    await h.service.start();
    const other = new DriveStore({ base, hostId: OTHER });
    const put = (id: string, p: string) =>
      other.write(`handoffs/${id}.json`, JSON.stringify(handoffOf(OTHER, id, { name: "x", path: p, pathKind: "absolute" })));
    await put("s-unc", "\\\\server\\share\\x");
    await put("s-slash", "//server/share/x");

    const unc = await h.service.read(OTHER, "s-unc");
    expect(unc?.file.session.sessionId).toBe("s-unc");
    expect(unc?.localPath).toBeNull();
    expect((await h.service.read(OTHER, "s-slash"))?.localPath).toBeNull();
    expect(isDirectory).not.toHaveBeenCalled();
  });


  it("returns null from read when there is no base", async () => {
    const h = await harness({ isPackaged: false });
    await h.service.start();
    expect(await h.service.read(OTHER, "s1")).toBeNull();
  });

  it("drops an excluded work project's sessions from Drive on the next publish", async () => {
    const base = await tmp();
    const record = {
      sessionId: "s-med",
      kind: "claude",
      provider: "claude",
      label: "med",
      status: "idle",
      cwd: "C:\\NeuroPilot\\app",
      projectId: "p-med",
      lastPrompt: null,
      lastReply: null,
      replyMatchesPrompt: false,
      git: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
      closedAt: null,
    } as unknown as LocalSessionRecord;
    const workProject = {
      id: "w-med",
      name: "G_보건의료과제",
      members: [{ projectId: "p-med", role: "repo" }],
    } as unknown as WorkProject;
    const h = await harness({
      env: { MULTI_CLI_WORK_HANDOFF_DIR: base },
      local: () => ({ ...emptyLocalHandoffSnapshot(), sessions: [record] }),
      lookups: async () => ({ projects: {}, workProjects: { "w-med": workProject } }),
    });
    await h.service.start();
    await publishNow(h);
    const handoff = path.join(base, "pcs", HOST, "handoffs", "s-med.json");
    const pcJson = path.join(base, "pcs", HOST, "pc.json");
    expect(await exists(handoff)).toBe(true);

    h.state.settings = { ...h.state.settings, excludedWorkProjects: ["w-med"] };
    h.service.notify();
    // A second run waits out the 15-second minimum gap after the first.
    await vi.advanceTimersByTimeAsync(15_000);
    await h.service.idle();
    expect(await exists(handoff)).toBe(false);
    const pc = JSON.parse(await fs.readFile(pcJson, "utf8")) as PcSnapshot;
    expect(pc.sessions).toEqual([]);
  });

  it("records a claim in its own folder and lists every PC's claims with the claiming PC's name", async () => {
    const base = await tmp();
    await writeOtherPc(base);
    const theirs = claimOf(HOST, "s-mine", 60);
    await writeClaims(base, OTHER, [theirs]);
    const otherFile = path.join(base, "pcs", OTHER, "claims.json");
    const otherBefore = await fs.readFile(otherFile, "utf8");
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base }, settings: { pcName: "Home" } });
    await h.service.start();

    const mine = claimOf(OTHER, "s-theirs", 1);
    expect(await h.service.recordClaim(mine)).toBe(true);

    const own = JSON.parse(await fs.readFile(path.join(base, "pcs", HOST, "claims.json"), "utf8")) as {
      hostId: string;
      claims: PcClaim[];
    };
    expect(own.hostId).toBe(HOST);
    expect(own.claims).toEqual([mine]);
    expect(await fs.readFile(otherFile, "utf8")).toBe(otherBefore);
    expect(h.service.claims()).toEqual([
      { ...mine, byHostId: HOST, byPcName: "Home" },
      { ...theirs, byHostId: OTHER, byPcName: "other-pc" },
    ]);
    expect(h.sent("handoff:pcs-changed")).toBeGreaterThan(0);
  });

  it("keeps reading other PCs' claims but writes none while publishing is off", async () => {
    const base = await tmp();
    const theirs = claimOf(HOST, "s-mine", 5);
    await writeClaims(base, "abcdef123456", [theirs]);
    const h = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base }, settings: { publish: false } });
    await h.service.start();
    await until(() => h.service.claims().length === 1);
    // No pc.json for that PC: the claim is named by the start of its host id.
    expect(h.service.claims()).toEqual([{ ...theirs, byHostId: "abcdef123456", byPcName: "abcdef12" }]);

    expect(await h.service.recordClaim(claimOf("abcdef123456", "s-x", 1))).toBe(false);
    expect(await exists(path.join(base, "pcs", HOST, "claims.json"))).toBe(false);
  });

  it("does not record a claim without a Drive base", async () => {
    const h = await harness({ isPackaged: false });
    await h.service.start();
    expect(await h.service.recordClaim(claimOf(OTHER, "s1", 1))).toBe(false);
    expect(h.service.claims()).toEqual([]);
  });

  it("uses the setting PC name or the host name", async () => {
    const base = await tmp();
    const named = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: base }, settings: { pcName: "Office" } });
    await named.service.start();
    expect(named.service.status().pcName).toBe("Office");
    await publishNow(named);
    const pc = JSON.parse(await fs.readFile(path.join(base, "pcs", HOST, "pc.json"), "utf8")) as PcSnapshot;
    expect(pc.pcName).toBe("Office");

    const unnamed = await harness({ env: { MULTI_CLI_WORK_HANDOFF_DIR: await tmp() } });
    await unnamed.service.start();
    expect(unnamed.service.status().pcName).toBe("host-name");
  });
});
