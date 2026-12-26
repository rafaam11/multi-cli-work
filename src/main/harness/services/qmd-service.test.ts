// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "@shared/harness/harness-view-types";
import type { PcClass } from "@shared/harness/qmd-types";
import type { InstallContext } from "../install/engine.js";
import { InstallSession } from "../install/session.js";
import { fromKbConfig, parseSettings, readCollections, serializeSettings, toKbConfig, type QmdSettings } from "./qmd-config.js";
import { QmdService } from "./qmd-service.js";

vi.setConfig({ testTimeout: 20_000 });

const RESOURCES = path.resolve("resources/harness/services/qmd");
let root: string;
let drive: string;
let dir: string;
let commands: string[];
let events: HarnessEvent[];
let pcClass: PcClass | null;
let serving: boolean;
let busy: boolean;
let task: string | null;
let excluded: number;
/** 이 글자가 든 명령을 실패시킨다. */
let failOn: string | null;
let service: QmdService;

const home = (...parts: string[]) => path.join(root, "home", ...parts);
const at = (...parts: string[]) => path.join(dir, ...parts);
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file: string) => fs.readFileSync(file, "utf8");
const settings: QmdSettings = {
  refreshMinutes: 30, firstRefreshSeconds: 120, sources: { notes: { path: "drive/메모", context: "내 메모" } }, denyPaths: [], denyWords: ["비밀"], allow: [],
};
const settingsFile = () => path.join(drive, "_config", "harness", "services", "qmd.json");
const roots = () => ({ dev: null, data: null, work: null, drive, home: root });

/** 실제 명령이 남기는 파일만 흉내 낸다. */
function fake(command: string, args: string[]): number {
  const line = [command, ...args].join(" ");
  commands.push(line.replace(at("kb.mjs"), "KB").replace(dir, "DIR"));
  if (failOn && line.includes(failOn)) return 1;
  if (command === "npm") {
    write(at("app/node_modules/@tobilu/qmd/dist/cli/qmd.js"), "");
    fs.copyFileSync(at("app/package-lock.json"), at("app/node_modules/.package-lock.json"));
  } else if (command === "schtasks") {
    if (args[0] === "/query") return task === null ? 1 : 0;
    if (args[0] === "/create") task = fs.readFileSync(args[4]!, "utf16le");
    if (args[0] === "/run") serving = true;
    if (args[0] === "/delete") task = null;
  } else if (command === "powershell") serving = false;
  else if (command === "claude") {
    const json = JSON.parse(read(home(".claude.json")));
    if (args[1] === "add") json.mcpServers.qmd = { type: "http", url: args[7] };
    else delete json.mcpServers.qmd;
    write(home(".claude.json"), JSON.stringify(json));
  } else if (command === "codex") write(home(".codex/config.toml"), args[1] === "add" ? `[mcp_servers.qmd]\nurl = "${args[4]}"\n` : "");
  else if (args[1] === "sync") {
    write(at("state.json"), JSON.stringify({ at: "2026-12-27T00:00:00Z", kept: 6 }));
    write(at("excluded.json"), JSON.stringify(Array.from({ length: excluded }, (_, i) => ({ file: `비공개 ${i}`, why: "낱말 비밀" }))));
  } else if (args[1] === "refresh") {
    write(at("cache/qmd/index.sqlite"), "");
    fs.rmSync(at("pending"), { force: true });
  } else if (args[2] === "pull") for (const name of ["a", "b", "c"]) for (const end of [".gguf", ".gguf.etag"]) write(at("cache/qmd/models", name + end), "");
  else if (args[3] === "add" && args[2] === "collection") write(at("config/qmd/index.yml"), `collections:\n  ${args[6]}:\n    path: x\n`);
  return 0;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "qmd-service-"));
  drive = path.join(root, "drive");
  dir = path.join(root, "qmd-kb");
  [commands, events, pcClass, serving, busy, task, excluded, failOn] = [[], [], "personal", false, false, null, 0, null];
  write(path.join(drive, "메모", "a.md"), "원본");
  write(settingsFile(), serializeSettings(settings));
  write(home(".claude.json"), JSON.stringify({ mcpServers: { mine: { url: "x" } } }));
  write(home(".claude/CLAUDE.md"), "# 내 규칙\r\n\r\n글\r\n");
  write(home(".codex/config.toml"), "");
  const context = {
    home: home(), claudeHome: home(".claude"), claudeJson: home(".claude.json"), codexHome: home(".codex"),
    env: { USERNAME: "me", USERDOMAIN: "PC" },
    findExecutable: async (command: string) => `C:\\bin\\${command}.exe`,
    readVersion: async () => "v24.0.0",
    runner: {
      run: async (spec: { command: string; args: string[] }, log: (stream: string, line: string) => void) => {
        const code = fake(spec.command, spec.args);
        if (spec.args[0] === "/query" && task) log("stdout", task);
        return { code, timedOut: false, notFound: false };
      },
    },
  } as unknown as InstallContext;
  service = new QmdService({
    resourcesDir: RESOURCES, dir, platform: "win32",
    pcClass: () => pcClass, base: () => path.join(drive, "_config"), roots,
    context: async () => context, session: new InstallSession(), emit: (event) => events.push(event),
    health: async () => serving, portBusy: async () => busy, freeBytes: async () => 20 * 1024 ** 3, wait: async () => undefined,
  });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const ran = () => commands.filter((line) => !line.startsWith("schtasks /query") && !line.startsWith("powershell"));

describe("qmd 서비스", () => {
  it.each([["work", "회사 PC"], [null, "정하지 않았습니다"]] as const)("구분이 %s이면 main이 설치·시작·갱신·저장을 거절하고 아무것도 만들지 않는다", async (kind, reason) => {
    pcClass = kind;
    expect((await service.state()).blocked).toContain(reason);
    await expect(service.install(null)).rejects.toThrow(reason);
    await expect(service.control("start")).rejects.toThrow(reason);
    await expect(service.control("refresh")).rejects.toThrow(reason);
    await expect(service.preview("save")).rejects.toThrow(reason);
    expect(commands).toEqual([]);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("순서대로 설치하고, 다시 설치하면 끝난 단계를 건너뛴다", async () => {
    expect(await service.install(null)).toMatchObject({ installed: "full", running: true, documents: 6, review: null });
    expect(ran()).toEqual([
      "npm ci --omit=dev --no-fund --no-audit",
      "node KB sync",
      `node KB qmd collection add ${path.join("DIR", "staging", "notes")} --name notes`,
      "node KB qmd context add qmd://notes 내 메모",
      "node KB qmd pull",
      "node KB refresh",
      `schtasks /create /tn qmd-kb /xml ${path.join("DIR", "task.xml")}`,
      "claude mcp add --transport http --scope user qmd http://localhost:8181/mcp",
      "codex mcp add qmd --url http://localhost:8181/mcp",
      "schtasks /run /tn qmd-kb",
    ]);
    expect(JSON.parse(read(at("config.json"))).sources.notes).toBe(path.join(drive, "메모").replace(/\\/g, "/"));
    expect(read(home(".claude/CLAUDE.md"))).toMatch(/^# 내 규칙\r\n\r\n글\r\n\r\n<!-- USER:QMD:START -->\r\n/);
    commands = [];
    await service.install(null);
    expect(ran()).toEqual([]);
  });

  it("실패하면 멈추고, 다음에는 그 단계부터 한다", async () => {
    failOn = "qmd pull";
    await expect(service.install(null)).rejects.toThrow("종료 코드 1");
    expect(task).toBeNull();
    expect((await service.state()).installed).toBe("partial");
    failOn = null;
    commands = [];
    expect((await service.install(null)).installed).toBe("full");
    expect(ran()[0]).toBe("node KB qmd pull");
  });

  it("제외가 20%를 넘으면 모델·예약 작업·MCP 전에 멈추고, 확인한 지문이 맞을 때만 이어 간다", async () => {
    excluded = 4;
    const { review } = await service.install(null);
    expect(review).toMatchObject({ kept: 6, excluded: 4, reasons: [{ why: "낱말 비밀", count: 4 }] });
    expect(JSON.stringify(review)).not.toContain("비공개");
    expect(ran().at(-1)).toBe("node KB sync");
    await expect(service.install("0".repeat(64))).rejects.toThrow("다시 확인하세요");
    expect((await service.install(null)).review).not.toBeNull();
    expect(task).toBeNull();
    expect(await service.install(review!.token)).toMatchObject({ installed: "full", review: null });
  });

  it("Drive의 제외 규칙이 바뀌면 다시 고르고 색인한다", async () => {
    await service.install(null);
    write(settingsFile(), serializeSettings({ ...settings, denyWords: ["비밀", "새 낱말"] }));
    expect((await service.state()).steps.filter((step) => !step.done).map((step) => step.id)).toEqual(["qmd.config"]);
    commands = [];
    fs.utimesSync(at("state.json"), new Date(0), new Date(0));
    await service.install(null);
    expect(ran()).toEqual(["node KB sync", "node KB refresh", "schtasks /run /tn qmd-kb"]);
  });

  it("다른 프로그램의 포트·예약 작업·MCP는 덮어쓰지 않는다", async () => {
    busy = true;
    await expect(service.install(null)).rejects.toThrow("8181 포트");
    expect(ran()).toEqual([]);
    busy = false;
    task = "<Task>남의 작업</Task>";
    await expect(service.install(null)).rejects.toThrow("다른 예약 작업");
    task = null;
    write(home(".claude.json"), JSON.stringify({ mcpServers: { qmd: { url: "http://other" } } }));
    await expect(service.install(null)).rejects.toThrow("다른 MCP");
    expect(JSON.parse(read(home(".claude.json"))).mcpServers.qmd.url).toBe("http://other");
  });

  it("보여 준 것만 정해진 순서로 지우고, 원본과 Drive 설정은 남긴다", async () => {
    await service.install(null);
    write(at("backup", "old.md"), "예전 글");
    pcClass = "work";
    const { token, items } = await service.preview("uninstall");
    expect(items.join("\n")).toContain("예약 작업 qmd-kb");
    write(at("새로 생긴 파일.txt"), "사용자 파일");
    await expect(service.confirm("uninstall", token)).rejects.toThrow("다시 확인하세요");
    expect(fs.existsSync(dir)).toBe(true);
    fs.rmSync(at("새로 생긴 파일.txt"));
    commands = [];
    events = [];
    expect((await service.confirm("uninstall", token)).installed).toBe("none");
    expect(events.flatMap((event) => (event.type === "step-start" ? [event.id] : []))).toEqual(["qmd.stop", "qmd.task", "qmd.mcp", "qmd.guide", "qmd.dir"]);
    expect(ran()).toEqual(["schtasks /delete /tn qmd-kb /f", "claude mcp remove --scope user qmd", "codex mcp remove qmd"]);
    expect(read(home(".claude/CLAUDE.md"))).toBe("# 내 규칙\r\n\r\n글\r\n");
    expect(JSON.parse(read(home(".claude.json"))).mcpServers).toEqual({ mine: { url: "x" } });
    expect(read(path.join(drive, "메모", "a.md"))).toBe("원본");
    expect(fs.existsSync(settingsFile())).toBe(true);
  });

  it("이 PC의 설정을 논리 경로로 저장하고, 저장 전 내용을 먼저 보여 준다", async () => {
    await service.install(null);
    fs.rmSync(settingsFile());
    const preview = await service.preview("save");
    expect(fs.existsSync(settingsFile())).toBe(false);
    expect(preview.text).toContain('"drive/메모"');
    expect(preview.text).not.toContain(JSON.stringify(drive).slice(1, -1));
    await service.confirm("save", preview.token);
    expect(read(settingsFile())).toBe(preview.text);
    expect((await service.state()).installed).toBe("full");
  });
});

describe("qmd 설정", () => {
  it("Drive 글자가 다른 PC에서도 같은 폴더를 가리킨다", () => {
    const pc = (drive: string) => ({ dev: null, data: null, work: null, home: null, drive });
    const here = toKbConfig(settings, pc("G:\\내 드라이브"), 8181);
    expect(here.sources.notes).toBe("G:/내 드라이브/메모");
    const saved = fromKbConfig(here, { notes: "내 메모" }, pc("G:\\내 드라이브"));
    expect(saved).toEqual(settings);
    expect(toKbConfig(saved, pc("H:\\My Drive"), 8181).sources.notes).toBe("H:/My Drive/메모");
    expect(() => fromKbConfig({ ...here, sources: { x: "C:/Users/me" } }, {}, pc("G:\\내 드라이브"))).toThrow("Drive 밖");
  });

  it.each(["home/x", "drive", "drive/", "drive/../x", "C:/x", "drive/a\\..\\b"])("원본 폴더 %s는 받지 않는다", (source) => {
    const bad = serializeSettings({ ...settings, sources: { notes: { path: source, context: "" } } });
    expect(() => parseSettings(bad)).toThrow("Drive 안의 폴더");
  });

  it("옵션처럼 보이는 설명과 잘못된 식을 거절한다", () => {
    expect(() => parseSettings(serializeSettings({ ...settings, sources: { notes: { path: "drive/a", context: "--index x" } } }))).toThrow("설명");
    expect(() => parseSettings(serializeSettings({ ...settings, denyWords: ["("] }))).toThrow("제외 낱말");
  });

  it("qmd의 목록 파일에서 컬렉션과 설명을 읽는다", () => {
    const yml = 'collections:\n  a-b:\n    path: C:\\x\n    context:\n      "": 메모(생각, 링크)\n  c:\n    path: y\nmodels:\n  embed: z\n';
    expect(readCollections(yml)).toEqual({ "a-b": "메모(생각, 링크)", c: "" });
  });
});
