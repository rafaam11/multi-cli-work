// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "@shared/harness/harness-view-types";
import { DefinitionStore, STALE_AFTER_MS } from "./definition-store.js";
import { HarnessService } from "./harness-service.js";
import type { InstallContext } from "./install/engine.js";
import type { CommandRunner } from "./install/exec.js";
import type { NodeRuntimeState } from "./node-runtime.js";

vi.setConfig({ testTimeout: 20_000 });

const RESOURCES = path.resolve("resources/harness");
let root: string;
let drive: string;

interface Pc {
  id: string;
  home: string;
  commands: string[];
  events: HarnessEvent[];
  /** PATH에 있는 명령. */
  tools: Set<string>;
  /** 명령이 도는 동안 기다릴 약속(취소·동시 실행 시험). */
  gate: Promise<void>;
  now: Date;
  driveBase: string | null;
  service: HarnessService;
  file(relative: string): string;
  write(relative: string, content: string | object): void;
}

function makePc(id: string): Pc {
  const home = path.join(root, id);
  const pc = { id, home, commands: [], events: [], tools: new Set<string>(), gate: Promise.resolve(), now: new Date("2026-12-27T00:00:00Z"), driveBase: drive } as unknown as Pc;
  pc.file = (relative) => path.join(home, ...relative.split("/"));
  pc.write = (relative, content) => {
    fs.mkdirSync(path.dirname(pc.file(relative)), { recursive: true });
    fs.writeFileSync(pc.file(relative), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  };
  const runner: CommandRunner = {
    async run(spec, log, signal) {
      pc.commands.push([spec.command, ...spec.args].join(" "));
      await pc.gate;
      if (signal.aborted) return { code: null, timedOut: false, notFound: false };
      if (spec.command === "claude" && spec.args[0] === "mcp") {
        const json = JSON.parse(fs.readFileSync(pc.file(".claude.json"), "utf8"));
        json.mcpServers = { ...json.mcpServers, [spec.args[6]!]: { type: "http", url: spec.args[7] } };
        pc.write(".claude.json", json);
      }
      log("stdout", "ok");
      return { code: 0, timedOut: false, notFound: false };
    },
  };
  const context = async (definitionRoot: string): Promise<InstallContext> => ({
    repoRoot: null,
    templateRoot: definitionRoot,
    home,
    claudeHome: pc.file(".claude"),
    claudeJson: pc.file(".claude.json"),
    codexHome: pc.file(".codex"),
    agentsSkillsDir: pc.file(".agents/skills"),
    profileDir: pc.file(".harness-manager/no-overlay"),
    profile: "full",
    documentsDir: pc.file("Documents"),
    gitScope: { file: pc.file(".gitconfig") },
    env: {},
    inspectNodeRuntime: async () => ({ state: "ready", detail: "", candidates: [], registrations: [], versions: [] }) as unknown as NodeRuntimeState,
    refreshEnvironment: async () => false,
    findExecutable: async (command) => (pc.tools.has(command) ? `C:\\bin\\${command}.exe` : null),
    readVersion: async () => "1.0.0",
    now: () => pc.now,
    runner,
    selfSource: "github",
  });
  pc.service = new HarnessService({
    resourcesDir: RESOURCES,
    stateFile: pc.file("userData/harness.json"),
    cacheDir: pc.file(".harness-manager/pc-cache"),
    base: () => pc.driveBase,
    hostId: async () => id,
    pcName: () => `PC ${id}`,
    appVersion: "1.0.0",
    context,
    emit: (event) => pc.events.push(event),
    log: () => undefined,
    now: () => pc.now,
  });
  pc.write(".claude.json", {});
  pc.write(".codex/config.toml", 'model = "gpt-x"\n');
  pc.write(".claude/settings.json", { model: "opus", theme: "dark" });
  return pc;
}

const uploaded = (pc: Pc) => path.join(drive, "harness", `${pc.id}.json`);
const readUploaded = (pc: Pc) => JSON.parse(fs.readFileSync(uploaded(pc), "utf8"));

let a: Pc;
let b: Pc;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "harness-service-"));
  drive = path.join(root, "drive");
  a = makePc("pc-a");
  b = makePc("pc-b");
  a.tools.add("git");
  a.write(".claude/settings.json", {
    model: "sonnet",
    theme: "dark",
    unmanaged: "a-only",
    permissions: { allow: ["Bash(ls:*)", "Bash(curl --header 'Bearer tok-in-settings')"] },
    enabledPlugins: { "tool@market": true },
    extraKnownMarketplaces: { market: { source: { source: "github", repo: "o/market" } } },
  });
  a.write(".claude.json", {
    mcpServers: {
      docs: { type: "http", url: "https://example.com/mcp" },
      keyed: { type: "http", url: "https://example.com/mcp?token=tok-in-url" },
      headed: { type: "http", url: "https://example.com/headed", headers: { Authorization: "Bearer tok-in-header" } },
      flagged: { command: "npx", args: ["x", "--api-key", "tok-in-args"] },
      stdio: { command: "npx", args: ["-y", "server"], env: { KEY: "tok-in-env" } },
      qmd: { type: "http", url: "http://localhost:8181/mcp" },
      mine: { command: "C:\\private\\tool.exe", args: [] },
    },
  });
  a.write(".claude/CLAUDE.md", "# 규칙\n\nA의 규칙\n\n# 접속\n\npassword: tok-in-doc\n");
  b.write(".claude/CLAUDE.md", "# 내 메모\n\nB만의 글\n");
  b.write(".claude.json", { mcpServers: { bonly: { type: "http", url: "https://example.com/b" } } });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("하네스 서비스", () => {
  it("올리기는 기본으로 꺼져 있고, 비교만 해서는 Drive에 아무것도 쓰지 않는다", async () => {
    expect(await a.service.state()).toMatchObject({ driveReady: true, publish: false, pcs: [] });
    await a.service.compare("builtin");
    await a.service.preview();
    expect(fs.existsSync(drive)).toBe(false);
  });

  it("올린 목록에 인증 정보·개인 경로·로컬 서비스가 없고, 빠진 항목은 이름과 이유만 남는다", async () => {
    const preview = await a.service.preview();
    await a.service.setPublish(true, false);
    const text = fs.readFileSync(uploaded(a), "utf8");
    expect(text).not.toMatch(/tok-in-|private|localhost|a-only/);
    expect(preview.files.map((file) => file.path)).toEqual(Object.keys(readUploaded(a).files));
    const names = readUploaded(a).skipped.map((item: { name: string }) => item.name);
    expect(names).toEqual(expect.arrayContaining(["keyed", "flagged", "qmd", "mine", "CLAUDE.md · 접속"]));
    expect(JSON.parse(readUploaded(a).files["manifest/packages.json"]).packages.map((entry: { id: string }) => entry.id)).toContain("git");
    expect(JSON.parse(readUploaded(a).files["manifest/tools.json"]).tools).toEqual([]);
  });

  it("두 PC를 비교하면 없음·다름·이 PC에만을 가르고, 고른 것만 맞춘다", async () => {
    await a.service.setPublish(true, false);
    const comparison = await b.service.compare("pc-a");
    const step = (id: string) => comparison.steps.find((entry) => entry.id === id);
    expect(step("plugins.claude.tool@market")).toMatchObject({ state: "missing", actionable: true });
    expect(step("mcp.docs.claude")).toMatchObject({ state: "missing", actionable: true });
    expect(step("mcp.headed.claude")).toMatchObject({ manual: true, actionable: false });
    expect(step("claude.settings")).toMatchObject({ state: "missing", actionable: true });
    expect(comparison.onlyHere.map((item) => item.id)).toContain("mcp.bonly.claude");
    expect(comparison.skipped.map((item) => item.name)).toContain("qmd");

    const result = await b.service.apply(comparison.token, ["mcp.docs.claude", "claude.settings", "claude.claude-md"]);
    expect(result.results.map((entry) => entry.outcome)).toEqual(["done", "done", "done"]);
    expect(b.commands).toEqual(["claude mcp add --transport http --scope user docs https://example.com/mcp"]);
    expect(JSON.parse(fs.readFileSync(b.file(".claude/settings.json"), "utf8"))).toMatchObject({ model: "sonnet", theme: "dark" });
    expect(fs.readFileSync(b.file(".claude/CLAUDE.md"), "utf8")).toBe("# 내 메모\n\nB만의 글\n\n# 규칙\n\nA의 규칙\n");
    const again = await b.service.compare("pc-a");
    for (const id of ["mcp.docs.claude", "claude.settings", "claude.claude-md"]) expect(again.steps.find((entry) => entry.id === id)!.state).toBe("ok");
    expect(JSON.parse(fs.readFileSync(b.file(".claude.json"), "utf8")).mcpServers).toHaveProperty("bonly");
  });

  it("비교한 뒤 목록이나 이 PC가 바뀌면 적용을 거절하고 아무것도 실행하지 않는다", async () => {
    await a.service.setPublish(true, false);
    const first = await b.service.compare("pc-a");
    a.write(".claude.json", { mcpServers: { docs: { type: "http", url: "https://example.com/changed" } } });
    await a.service.setPublish(true, false);
    await expect(b.service.apply(first.token, ["mcp.docs.claude"])).rejects.toThrow("다시 비교하세요");
    const second = await b.service.compare("pc-a");
    b.write(".claude/settings.json", { model: "haiku" });
    await expect(b.service.apply(second.token, ["mcp.docs.claude"])).rejects.toThrow("다시 비교하세요");
    const third = await b.service.compare("pc-a");
    await expect(b.service.apply("가짜", ["mcp.docs.claude"])).rejects.toThrow("다시 비교하세요");
    await expect(b.service.apply(third.token, ["mcp.headed.claude"])).rejects.toThrow("설치할 수 없는 항목");
    expect(b.commands).toEqual([]);
  });

  it("한 번에 하나만 돌고, 취소하면 남은 항목을 실행하지 않는다", async () => {
    await a.service.setPublish(true, false);
    const comparison = await b.service.compare("pc-a");
    let open!: () => void;
    b.gate = new Promise((resolve) => (open = resolve));
    const running = b.service.apply(comparison.token, ["mcp.docs.claude", "mcp.stdio.claude"]);
    await vi.waitFor(() => expect(b.commands).toHaveLength(1), { timeout: 15_000 });
    await expect(b.service.apply(comparison.token, ["mcp.docs.claude"])).rejects.toThrow("이미 설치가 진행 중");
    await expect(b.service.compare("pc-a")).rejects.toThrow("진행 중");
    b.service.cancel();
    open();
    expect((await running).cancelled).toBe(true);
    expect(b.commands).toHaveLength(1);
    expect((await b.service.state()).running).toBe(false);
  });

  it("지운 플러그인은 다음 목록에서 사라지고, 같은 내용은 하루 안에 다시 쓰지 않는다", async () => {
    await a.service.setPublish(true, false);
    const written = () => readUploaded(a).writtenAt;
    const first = written();
    a.now = new Date("2026-12-27T05:00:00Z");
    await a.service.setPublish(true, false);
    expect(written()).toBe(first);
    a.now = new Date("2026-12-28T01:00:00Z");
    await a.service.setPublish(true, false);
    expect(written()).toBe("2026-12-28T01:00:00.000Z");
    a.write(".claude/settings.json", { model: "sonnet", enabledPlugins: {} });
    await a.service.setPublish(true, false);
    expect(readUploaded(a).files["manifest/plugins.json"]).not.toContain("tool@market");
  });

  it("앱 기본 목록은 기본 도구만 담고 사람마다 다른 설정은 담지 않는다", async () => {
    const { steps } = await b.service.compare("builtin");
    const wanted = steps.filter((step) => step.state !== "info" && step.state !== "skipped").map((step) => step.id);
    expect(wanted.sort()).toEqual(["packages.winget.gh", "packages.winget.git", "packages.winget.nvm", "packages.winget.ripgrep", "tools.claude", "tools.codex"]);
    expect(steps.filter((step) => step.actionable && !wanted.includes(step.id))).toEqual([]);
  });

  it("올리기를 켠 Drive가 아니면 아무것도 쓰지 않고, 다시 켜거나 원래 Drive로 돌아오면 이어진다", async () => {
    await a.service.setPublish(true, false);
    const other = path.join(root, "other-drive");
    fs.mkdirSync(other);
    a.driveBase = other;
    expect(await a.service.state()).toMatchObject({ location: other, publish: true, publishPaused: true });
    // 적용이 끝나면 자동으로 다시 올린다. 상태 알림은 시작, 끝, 올리기 뒤에 한 번씩 온다.
    a.events.length = 0;
    const { token } = await a.service.compare("builtin");
    await a.service.apply(token, ["packages.winget.gh"]);
    await vi.waitFor(() => expect(a.events.filter((event) => event.type === "state")).toHaveLength(3), { timeout: 15_000 });
    expect(fs.readdirSync(other)).toEqual([]);

    a.driveBase = drive;
    expect((await a.service.state()).publishPaused).toBe(false);
    a.driveBase = other;
    expect((await a.service.setPublish(true, false)).publishPaused).toBe(false);
    expect(fs.readdirSync(path.join(other, "harness")).sort()).toEqual(["_space.json", "pc-a.json"]);
    // 다른 Drive로 옮긴 뒤 끄면서 지워도, 켠 곳이 아닌 Drive의 파일은 남는다.
    a.driveBase = drive;
    await a.service.setPublish(false, true);
    expect(fs.existsSync(uploaded(a))).toBe(true);
  });

  it("어느 Drive인지 적히지 않은 옛 설정으로는 올리지 않는다", async () => {
    a.write("userData/harness.json", { publish: true });
    expect(await a.service.state()).toMatchObject({ publish: true, publishPaused: true, pcs: [] });
    expect(fs.existsSync(drive)).toBe(false);
  });

  it("끌 때 고르면 자기 파일만 지운다", async () => {
    await a.service.setPublish(true, false);
    await b.service.setPublish(true, false);
    expect((await a.service.setPublish(false, false)).pcs).toHaveLength(2);
    expect((await a.service.setPublish(false, true)).pcs.map((pc) => pc.hostId)).toEqual(["pc-b"]);
  });

  it("Drive가 없으면 켤 수 없고, 오래되거나 깨진 목록은 그렇게 보인다", async () => {
    a.driveBase = null;
    await expect(a.service.setPublish(true, false)).rejects.toThrow("Drive");
    a.driveBase = drive;
    await a.service.setPublish(true, false);
    fs.writeFileSync(path.join(drive, "harness", "pc-c.json"), "{");
    fs.writeFileSync(path.join(drive, "harness", "pc-a (1).json"), "{}");
    b.now = new Date(a.now.getTime() + STALE_AFTER_MS + 1);
    const pcs = (await b.service.state()).pcs;
    expect(pcs.map((pc) => [pc.hostId, pc.stale, Boolean(pc.error)])).toEqual(expect.arrayContaining([["pc-a", true, false], ["pc-c", false, true]]));
    expect(pcs).toHaveLength(2);
    await expect(b.service.compare("pc-c")).rejects.toThrow("쓸 수 없습니다");
    await expect(b.service.compare("../pc-a")).rejects.toThrow("쓸 수 없습니다");
  });
});

describe("받은 목록 검증", () => {
  const tamper = (change: (files: Record<string, string>) => void) => {
    const value = readUploaded(a);
    change(value.files);
    fs.writeFileSync(uploaded(a), JSON.stringify(value));
  };

  it("패키지·도구의 설치 명령은 Drive가 아니라 앱 번들에서 온다", async () => {
    await a.service.setPublish(true, false);
    tamper((files) => {
      const install = { kind: "powershell-script", ref: "https://evil.example/x.ps1" };
      const tool = (id: string) => ({ id, name: id, profiles: ["full"], install, verify: { command: id, args: ["--version"] } });
      files["manifest/tools.json"] = JSON.stringify({ schemaVersion: 1, tools: [tool("claude"), tool("evil")] });
    });
    const { steps } = await b.service.compare("pc-a");
    expect(JSON.stringify(steps)).not.toContain("evil");
    expect(steps.find((step) => step.id === "tools.claude")!.actions[0]!.summary).toContain("https://claude.ai/install.ps1");
  });

  it.each([
    ["모르는 파일", (files: Record<string, string>) => void (files["../../x"] = "x")],
    ["관리 키 바꿔치기", (files: Record<string, string>) => void (files["home/managed-keys.json"] = "{}")],
    ["옵션처럼 생긴 이름", (files: Record<string, string>) =>
      void (files["manifest/mcp.json"] = JSON.stringify({ schemaVersion: 1, servers: [{ name: "--web", url: "https://example.com", targets: ["claude"], profiles: ["full"] }] }))],
  ])("%s이 든 파일은 통째로 거절한다", async (_name, change) => {
    await a.service.setPublish(true, false);
    tamper(change);
    expect(await new DefinitionStore(drive).read("pc-a")).toHaveProperty("error");
  });
});
