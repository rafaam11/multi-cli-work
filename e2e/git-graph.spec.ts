import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startAgentSession } from "./workspace-header-helpers";

const execFileAsync = promisify(execFile);

const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-15T00:00:00.000Z";
const SHELL_LABEL = process.platform === "win32" ? "PowerShell" : "Bash";
const SUBJECT_OF_A_MERGED_TOPIC = "feat(search): 결과를 캐시한다";
// Linux CI에는 한글 글꼴이 없어 한글이 좁게 그려진다. 영문을 이어 붙여 어떤 글꼴로도 1600px 창의 한 줄을 넘게 한다.
const LONG_SUBJECT = `feat(graph): ${"아주 긴 제목이 행을 밀어내지 않는지 봅니다 ".repeat(8)}${"and it keeps going so that no font fits it on one row ".repeat(8)}`;

let tempRoot: string;
let repo: string;
let app: ElectronApplication;
let page: Page;

async function git(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "user.email=e2e@example.com", "-c", "user.name=E2E", "-c", "core.autocrlf=false", ...args], { cwd: repo });
  return stdout;
}

async function commitFile(file: string, text: string, subject: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
  await fs.writeFile(path.join(repo, file), text, "utf8");
  await git("add", "-A");
  await git("commit", "-m", subject);
}

/** 패인을 하나 띄운다. 그 머리줄에 Git Graph 버튼이 있다. */
async function openPane(): Promise<void> {
  await page.getByRole("button", { name: "Graph Repo 폴더 선택" }).click();
  await expect(page.locator(".workspace-title")).toContainText("Graph Repo");
  if ((await page.locator(".grid-pane").count()) === 0) await startAgentSession(page, SHELL_LABEL);
  await expect(page.locator(".grid-pane").first()).toBeVisible();
}

const graphWindows = () => app.windows().filter((window) => window.url().includes("git-graph.html"));

async function openGraphFromPane(): Promise<Page> {
  const before = graphWindows();
  const button = page.locator(".grid-pane").first().getByRole("button", { name: "Git Graph 열기" });
  if (before.length > 0) {
    await button.click();
    return before[0]!;
  }
  const opening = app.waitForEvent("window");
  await button.click();
  const graph = await opening;
  await expect(graph.locator(".gg-row").first()).toBeVisible();
  return graph;
}

/** 창을 그 폭으로 바꾸고, 화면이 새 폭으로 다시 그려질 때까지 기다린다. */
async function resizeGraph(graph: Page, width: number, height = 720): Promise<void> {
  const contentWidth = await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes("git-graph.html"))!;
    window.setSize(size.width, size.height);
    return window.getContentSize()[0];
  }, { width, height });
  await expect.poll(() => graph.evaluate(() => window.innerWidth)).toBe(contentWidth);
  // 표는 ResizeObserver로 폭을 다시 잰다. 그 다음 그림까지 기다린다.
  await graph.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

test.describe.serial("Git Graph window", () => {
  test.beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "multi-cli-work-graph-"));
    repo = path.join(tempRoot, "graph-repo");
    await Promise.all([fs.mkdir(repo, { recursive: true }), fs.mkdir(path.join(tempRoot, "registry"), { recursive: true })]);
    await git("init", "-b", "main");
    await commitFile("readme.md", "graph\n", "chore: 처음");
    await git("checkout", "-b", "feature/search");
    await commitFile("src/search.ts", "export const search = 1;\n", "feat(search): 색인을 만든다");
    await commitFile("src/search.ts", "export const search = 2;\nexport const cache = true;\n", SUBJECT_OF_A_MERGED_TOPIC);
    await git("checkout", "main");
    await commitFile("src/app.ts", "export const app = 1;\n", "fix(app): 시작할 때 죽지 않는다");
    await git("merge", "--no-ff", "-m", "Merge branch 'feature/search'", "feature/search");
    await git("tag", "v1.0.0");
    for (const name of ["qa/round-1", "qa/round-2", "release/2026-12", "hotfix/a-very-long-branch-name-for-the-label-budget"]) await git("branch", name);
    await commitFile("src/app.ts", "export const app = 2;\n", LONG_SUBJECT);

    await fs.writeFile(
      path.join(tempRoot, "registry", "projects.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        updatedAt: NOW,
        projects: {
          [PROJECT_ID]: {
            id: PROJECT_ID, rootPath: repo, displayName: "Graph Repo", sources: ["manual"], providerRefs: { claude: [], codex: [] },
            status: "진행중", memo: "", tracks: [], hidden: false, order: 0, createdAt: NOW, updatedAt: NOW,
          },
        },
      })}\n`,
      "utf8",
    );
    const packagedExecutable = process.env.MULTI_CLI_WORK_E2E_EXECUTABLE;
    app = await electron.launch({
      ...(packagedExecutable ? { executablePath: packagedExecutable, args: [] } : { args: [path.resolve("out/main/index.js")] }),
      env: {
        ...process.env,
        ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        CODEX_HOME: path.join(tempRoot, "codex-home"),
        HM_HOME: path.join(tempRoot, "hm-home"),
        MULTI_CLI_WORK_USER_DATA: path.join(tempRoot, "user-data"),
        MULTI_CLI_WORK_REGISTRY_PATH: path.join(tempRoot, "registry", "projects.json"),
        MULTI_CLI_WORK_CODEX_SESSIONS_DIR: path.join(tempRoot, "codex-sessions"),
        MULTI_CLI_WORK_AGENTS_PATH: path.join(tempRoot, "registry", "agents.json"),
        MULTI_CLI_WORK_WORK_PROJECTS_PATH: path.join(tempRoot, "registry", "work-projects.json"),
        MULTI_CLI_WORK_WORKTREES_PATH: path.join(tempRoot, "registry", "worktrees.json"),
        MULTI_CLI_WORK_CLAUDE_CONFIG_DIR: path.join(tempRoot, "claude-config"),
        MULTI_CLI_WORK_PR_REVIEWS_PATH: path.join(tempRoot, "registry", "pr-reviews.json"),
        MULTI_CLI_WORK_WORKSPACE_PATH: path.join(tempRoot, "registry", "workspace.json"),
        MULTI_CLI_WORK_PROJECT_TAGS_PATH: path.join(tempRoot, "registry", "project-tags.json"),
      },
    });
    page = await app.firstWindow();
  });

  test.afterAll(async () => {
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  });

  test("opens one window per repository from the pane header", async () => {
    await openPane();
    const graph = await openGraphFromPane();
    await expect(graph.locator(".gg-title")).toHaveText("graph-repo");
    await expect(graph.locator(".gg-row-head")).toContainText("feat(graph)");
    await expect(graph.locator(".gg-ref-current")).toHaveText("main");

    // 다시 눌러도 새 창이 생기지 않고, 열린 창이 앞으로 나온다.
    await openGraphFromPane();
    await expect.poll(() => graphWindows().length).toBe(1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  });

  test("shows a commit's files and its diff in a tab, and Esc goes back", async () => {
    const graph = graphWindows()[0]!;
    await graph.locator(".gg-row", { hasText: SUBJECT_OF_A_MERGED_TOPIC }).click();
    const details = graph.getByRole("region", { name: "커밋 상세" });
    await expect(details).toContainText("E2E");
    await details.getByRole("button", { name: /search\.ts/ }).click();
    await expect(graph.getByRole("tab", { name: "search.ts" })).toHaveAttribute("aria-selected", "true");
    await expect(graph.locator(".gg-diff .monaco-diff-editor")).toBeVisible();
    await expect(graph.locator(".gg-diff-header")).toContainText("+2");
    await graph.keyboard.press("Escape");
    await expect(graph.locator(".gg-diff")).toHaveCount(0);
    await expect(details).toBeVisible();
    await graph.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
  });

  test("creates a branch from a commit's menu", async () => {
    const graph = graphWindows()[0]!;
    await graph.locator(".gg-row", { hasText: "chore: 처음" }).click({ button: "right" });
    await graph.getByRole("menuitem", { name: "브랜치 만들기…" }).click();
    const dialog = graph.getByRole("dialog", { name: "브랜치 만들기" });
    await dialog.getByRole("textbox").fill("feature/from-graph");
    await dialog.getByRole("checkbox", { name: "만들고 바로 checkout" }).uncheck();
    await dialog.getByRole("button", { name: "만들기" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(graph.locator(".gg-row", { hasText: "chore: 처음" }).locator(".gg-ref", { hasText: "feature/from-graph" })).toBeVisible();
    expect((await git("branch", "--list", "feature/from-graph")).trim()).toContain("feature/from-graph");
    expect((await git("rev-parse", "--abbrev-ref", "HEAD")).trim()).toBe("main");
  });

  test("keeps every row inside the window at 760, 1000 and 1600 pixels", async () => {
    const graph = graphWindows()[0]!;
    for (const width of [760, 1000, 1600]) {
      await resizeGraph(graph, width);
      const result = await graph.evaluate(() => {
        const table = document.querySelector<HTMLElement>(".gg-table")!;
        const overflowing = [".gg-controls", ".gg-table", ".gg-title-bar", ".gg-row"].flatMap((selector) =>
          [...document.querySelectorAll<HTMLElement>(selector)]
            .filter((element) => element.scrollWidth > element.clientWidth + 1)
            .map((element) => `${selector} ${element.scrollWidth}>${element.clientWidth}`),
        );
        const subject = [...document.querySelectorAll<HTMLElement>(".gg-subject")].find((element) => element.textContent?.startsWith("feat(graph)"))!;
        const box = subject.getBoundingClientRect();
        return {
          overflowing,
          subjectRight: box.right,
          subjectWidth: box.width,
          tableRight: table.getBoundingClientRect().right,
          textWidth: subject.scrollWidth,
          clipped: subject.scrollWidth > subject.clientWidth,
        };
      });
      const measured = JSON.stringify({ width, ...result });
      expect(result.overflowing, measured).toEqual([]);
      // 긴 제목은 남은 폭을 다 쓰고 말줄임표로 끝난다. 이름표가 제목을 밀어내지 않는다.
      expect(result.subjectRight, measured).toBeLessThanOrEqual(result.tableRight);
      expect(result.subjectWidth, measured).toBeGreaterThan(width < 1000 ? 120 : 300);
      expect(result.clipped, measured).toBe(true);
    }
    await graph.screenshot({ path: test.info().outputPath("git-graph-1600.png") });
  });
});
