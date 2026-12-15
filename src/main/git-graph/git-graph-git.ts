import { execFile } from "node:child_process";

export const QUERY_TIMEOUT_MS = 15_000;
/** 작업 폴더를 다시 쓰는 일. 큰 저장소에서 중간에 끊기면 반쯤 바뀐 채 남으므로 넉넉히 준다. */
export const MUTATE_TIMEOUT_MS = 120_000;
export const REMOTE_TIMEOUT_MS = 120_000;
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const HASH_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export class GitGraphError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitGraphError";
  }
}

/** git이 실패했다. merge 충돌은 stderr가 아니라 stdout에 적히므로 둘 다 들고 있는다. */
export class GitGraphRunError extends Error {
  constructor(
    readonly command: string,
    readonly stdout: string,
    readonly stderr: string,
    readonly exitCode: number | null,
    readonly timedOut: boolean,
  ) {
    super(`git ${command} failed`);
    this.name = "GitGraphRunError";
  }
}

/**
 * 편집기나 암호 입력 창이 뜨면 아무도 못 보는 곳에서 시간 한도까지 멈춘다. 메시지는 git이 만든 그대로 쓰고,
 * 인증이 필요하면 바로 실패하게 한다.
 */
const NON_INTERACTIVE_ENV = {
  GIT_EDITOR: "true",
  GIT_SEQUENCE_EDITOR: "true",
  GIT_MERGE_AUTOEDIT: "no",
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
};

function execute(rootPath: string, args: string[], timeout: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", rootPath, "-c", "core.quotepath=false", ...args],
      {
        windowsHide: true,
        timeout,
        maxBuffer: MAX_BUFFER_BYTES,
        encoding: "buffer",
        env: { ...process.env, ...NON_INTERACTIVE_ENV },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const code = (error as { code?: unknown }).code;
        reject(
          new GitGraphRunError(
            args.find((arg) => !arg.startsWith("-")) ?? "",
            stdout.toString("utf8"),
            stderr.toString("utf8"),
            typeof code === "number" ? code : null,
            Boolean(error.killed),
          ),
        );
      },
    );
  });
}

/**
 * 읽기. `--no-optional-locks`가 없으면 `git status`가 index를 새로 쓰려고 잠금을 잡아, 같은 폴더에서 커밋하던
 * 세션이 "index.lock이 이미 있다"며 실패할 수 있다.
 */
export async function readGit(rootPath: string, args: string[]): Promise<string> {
  return (await execute(rootPath, ["--no-optional-locks", ...args], QUERY_TIMEOUT_MS)).toString("utf8");
}

export function readGitBuffer(rootPath: string, args: string[]): Promise<Buffer> {
  return execute(rootPath, ["--no-optional-locks", ...args], QUERY_TIMEOUT_MS);
}

/** 실패가 "없음"을 뜻하는 조회용. */
export async function readGitOrNull(rootPath: string, args: string[]): Promise<string | null> {
  try {
    return (await readGit(rootPath, args)).trim() || null;
  } catch {
    return null;
  }
}

export async function changeGit(rootPath: string, args: string[], timeout = MUTATE_TIMEOUT_MS): Promise<string> {
  return (await execute(rootPath, args, timeout)).toString("utf8");
}

export function assertCommitHash(value: unknown): asserts value is string {
  if (typeof value !== "string" || !HASH_PATTERN.test(value)) throw new GitGraphError("커밋 해시가 올바르지 않습니다");
}

/** 사용자에게 보일 한 덩어리. git이 적은 말을 그대로 쓰되 힌트 줄은 뺀다. */
export function gitFailureText(error: GitGraphRunError): string {
  if (error.timedOut) return `git ${error.command}이 제때 끝나지 않았습니다`;
  const conflicts = error.stdout.split(/\r?\n/).filter((line) => /^(CONFLICT|error:|fatal:)/.test(line));
  const details = error.stderr.split(/\r?\n/).filter((line) => line.trim() && !/^(hint|warning): /.test(line));
  return [...conflicts, ...details].join("\n").trim() || `git ${error.command}이 실패했습니다`;
}

export function asGitGraphError(error: unknown): GitGraphError {
  if (error instanceof GitGraphError) return error;
  if (error instanceof GitGraphRunError) return new GitGraphError(gitFailureText(error), { cause: error });
  return new GitGraphError(error instanceof Error ? error.message : String(error), { cause: error });
}
