/**
 * 작업 세션을 띄울 때 쓰는 보호 인자. 일반 세션의 건너뛰기 옵션 대신 들어간다(`AgentLaunchContext.protectedArgs`).
 * 준비하지 못하면 던진다 — 보호 없이 시작하는 길은 없다.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { JobKind } from "../../shared/job-types";
import { CODEX_NOTIFICATION_ARGS } from "../agents/builtin-agents";

const CLAUDE_ALLOW = ["mcp__jk__job_report", "mcp__jk__job_ask"];

const CLAUDE_DENY = [
  "Read(**/.env)",
  "Read(**/.env.*)",
  "Read(**/credentials*)",
  "Read(**/*.pem)",
  "Read(**/*.key)",
  "Read(~/.ssh/**)",
  "Read(~/.aws/**)",
  "Read(~/.claude/.credentials.json)",
  "Read(~/.codex/auth.json)",
];

const RESEARCH_DENY = ["Edit", "Write", "NotebookEdit"];

const ASK_COMMANDS = [
  "git push", "git commit", "git reset", "git clean", "git branch -D", "gh", "npm publish", "npx vercel", "vercel",
  "wrangler", "supabase", "firebase", "docker push", "kubectl", "terraform", "rm", "rmdir", "del", "Remove-Item",
  "curl", "wget", "Invoke-WebRequest", "Invoke-RestMethod", "ssh", "scp",
];

/** `git -C <dir> push`처럼 명령과 push 사이에 옵션이 낀 형태. */
const ASK_PATTERNS = ["git * push*"];

const CLAUDE_ASK = [
  ...ASK_COMMANDS.map((command) => `${command}:*`),
  ...ASK_PATTERNS,
].flatMap((rule) => [`Bash(${rule})`, `PowerShell(${rule})`]);

const CODEX_WORKSPACE_LIMITS = [
  "sandbox_workspace_write.network_access=false",
  "sandbox_workspace_write.writable_roots=[]",
  "sandbox_workspace_write.exclude_tmpdir_env_var=true",
  "sandbox_workspace_write.exclude_slash_tmp=true",
];

const MCP_LIST_TIMEOUT_MS = 20_000;

/** Claude's `//` prefix means an absolute path; a Windows drive becomes its first segment. */
function claudeAbsolutePath(folder: string): string {
  const slashed = folder.replaceAll("\\", "/").replace(/\/+$/, "");
  const drive = /^([A-Za-z]):(\/.*)?$/.exec(slashed);
  if (drive) return `//${drive[1].toLowerCase()}${drive[2] ?? ""}`;
  if (/^\/(?!\/)/.test(slashed)) return `/${slashed}`;
  throw new Error(`읽기 차단 규칙을 만들 수 없는 앱 폴더 경로입니다: ${folder}`);
}

export function claudeJobSettings(base: object, kind: JobKind, userDataDir: string) {
  return {
    ...(base as Record<string, unknown>),
    // 통째로 바꾼다. 기본 설정의 allow·defaultMode가 작업 권한을 넓히지 못한다.
    permissions: {
      disableBypassPermissionsMode: "disable",
      allow: [...CLAUDE_ALLOW],
      deny: [
        ...CLAUDE_DENY,
        `Read(${claudeAbsolutePath(userDataDir)}/**)`,
        ...(kind === "research" ? RESEARCH_DENY : []),
      ],
      ask: [...CLAUDE_ASK],
    },
  };
}

async function readBaseSettings(file: string): Promise<object> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    throw new Error(`Claude 기본 설정을 읽을 수 없습니다: ${file}`, { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Claude 기본 설정이 객체가 아닙니다: ${file}`);
  }
  return parsed;
}

export async function claudeProtection(input: {
  kind: JobKind;
  baseSettingsPath: string;
  settingsPath: string;
  userDataDir: string;
  jkArgs: string[];
}): Promise<string[]> {
  const settings = claudeJobSettings(await readBaseSettings(input.baseSettingsPath), input.kind, input.userDataDir);
  await fs.mkdir(path.dirname(input.settingsPath), { recursive: true });
  await fs.writeFile(input.settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  return [
    "--settings", input.settingsPath,
    "--permission-mode", input.kind === "research" ? "manual" : "acceptEdits",
    "--strict-mcp-config",
    // 사용자·프로젝트 설정의 allow 규칙이 작업 권한을 넓히지 못하게 설정 원본을 모두 끈다. --settings는 그대로 적용된다.
    "--setting-sources=",
    // `--mcp-config`가 값을 여러 개 받으므로 맨 뒤에 둔다.
    ...input.jkArgs,
  ];
}

export function codexProtection(input: {
  kind: JobKind;
  cwd: string;
  otherMcpServers: string[];
  jkArgs: string[];
}): string[] {
  const sandbox = input.kind === "research"
    ? ["-s", "read-only", "-a", "on-request"]
    : ["-s", "workspace-write", "-a", "on-request", ...CODEX_WORKSPACE_LIMITS.flatMap((value) => ["-c", value])];
  // `jk`는 뒤의 jkArgs가 우리 서버로 정의하므로 끄지 않는다.
  const disabled = input.otherMcpServers.filter((name) => name !== "jk").flatMap((name) => {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      throw new Error(`끌 수 없는 이름의 MCP 서버가 있습니다: ${JSON.stringify(name)}`);
    }
    return ["-c", `mcp_servers.${name}.enabled=false`];
  });
  return [
    "-C", input.cwd,
    ...sandbox,
    "--disable", "apps",
    "--disable", "plugins",
    ...disabled,
    ...CODEX_NOTIFICATION_ARGS,
    ...input.jkArgs,
    "-c", 'mcp_servers.jk.default_tools_approval_mode="approve"',
  ];
}

/**
 * 셸을 거치지 않는다. npm의 `.cmd` 심만 harness/install/exec.ts와 같은 방식으로 cmd.exe에 넘긴다
 * (그 실행기는 PATH의 명령 이름만 받아 여기서는 쓸 수 없다). stderr는 읽지 않는다.
 */
function runMcpList(executable: string, cwd: string, timeoutMs: number): Promise<string> {
  const args = ["mcp", "list", "--json"];
  const isShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
  // 따옴표 안에서도 cmd.exe가 해석하는 문자.
  if (isShim && /["%]/.test(executable)) {
    return Promise.reject(new Error(`cmd.exe로 넘길 수 없는 실행 파일 경로입니다: ${executable}`));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(
      isShim ? process.env.ComSpec || "cmd.exe" : executable,
      isShim ? ["/d", "/s", "/c", `""${executable}" ${args.join(" ")}"`] : args,
      {
        cwd,
        // 심이 부르는 `node`를 cmd.exe가 작업 폴더에서 먼저 찾지 않게 한다. 보호가 서기 전이다.
        env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" },
        windowsHide: true,
        windowsVerbatimArguments: isShim,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      // 심 아래의 진짜 CLI까지 끝내야 한다. child.kill()은 cmd.exe만 끝낸다.
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
          .on("error", () => child.kill());
      } else {
        child.kill("SIGKILL");
      }
      child.stdout?.destroy();
      reject(new Error("`codex mcp list`가 제한 시간 안에 끝나지 않았습니다"));
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new Error("`codex mcp list`를 실행하지 못했습니다", { cause: error }));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
      else reject(new Error(`\`codex mcp list\`가 실패했습니다 (종료 코드 ${code})`));
    });
  });
}

/** `codex mcp list --json`의 name 목록. 실행이나 해석에 실패하면 던진다. */
export async function codexMcpServerNames(
  executable: string,
  cwd: string,
  timeoutMs: number = MCP_LIST_TIMEOUT_MS,
): Promise<string[]> {
  const output = await runMcpList(executable, cwd, timeoutMs);
  // 출력에는 env 값과 토큰이 있을 수 있다. 오류에 싣지 않는다(JSON.parse의 메시지도 원문을 인용한다).
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("`codex mcp list`의 출력이 JSON이 아닙니다");
  }
  if (!Array.isArray(parsed)) throw new Error("`codex mcp list`의 출력이 배열이 아닙니다");
  return parsed.map((entry) => {
    const name = (entry as { name?: unknown } | null)?.name;
    if (typeof name !== "string") throw new Error("`codex mcp list`의 항목에 name이 없습니다");
    return name;
  });
}
