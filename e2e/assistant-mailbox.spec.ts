import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// This run may itself live inside Multi CLI Work, so drop every inherited MULTI_CLI_WORK_* variable
// before adding the overrides; otherwise the app would touch the real app's folders (and Drive).
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_")),
) as Record<string, string>;

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
const mailText = (status: string, title: string, parent = "null") =>
  `---\ntask_id: 1\nstatus: ${status}\npriority: normal\ncreated: ${today}\nparent_task: ${parent}\n---\n# ${title}\n\n## 요청 사항\n1. 가짜 우편함의 시험 일감\n`;

test("the home catches the assistants' mail that needs me, sends mine, and maps the systems, without changing a file that was there", async () => {
  test.setTimeout(120_000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-mailbox-"));
  const mailbox = path.join(root, "mailbox");
  await fs.mkdir(path.join(mailbox, "아카이브"), { recursive: true });
  /** 시험이 우편함에 둔 파일. 앱이 그대로 두었는지 끝에서 견준다. */
  const placed = new Map<string, string>();
  const place = async (name: string, text: string) => {
    placed.set(name, text);
    await fs.writeFile(path.join(mailbox, name), text);
  };
  const put = (name: string, status: string, title: string, parent?: string) =>
    place(`${today}-${name}.md`, mailText(status, title, parent));
  await put("muse-to-duet-시험-하나", "pending", "첫 일감");
  await put("pickle-to-dots-시험-둘", "in_progress", "둘째 일감");
  await place("README.md", "# 우편이 아닌 파일");
  // 이 파일이 있는 폴더에만 우편을 넣는다.
  await place("_릴레이 규칙.md", "# 릴레이 규칙");
  const systems = path.join(root, "vault", "Wiki", "systems");
  await fs.mkdir(systems, { recursive: true });
  const note = (title: string, kind: string, reads: string) =>
    `---\ntitle: ${title}\nnote_type: system\nkind: ${kind}\nstatus: 사용 중\nreads: [${reads}]\nwrites: []\n---\n# ${title}\n\n## 목표\n\n- 시험용 노트\n`;
  await fs.writeFile(path.join(systems, "desk.md"), note("책상", "app", '"[[systems/shelf|선반]]"'));
  await fs.writeFile(path.join(systems, "shelf.md"), note("선반", "storage", ""));

  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...baseEnv,
      CODEX_HOME: path.join(root, "codex-home"),
      HM_HOME: path.join(root, "hm-home"),
      MULTI_CLI_WORK_USER_DATA: path.join(root, "user-data"),
      MULTI_CLI_WORK_ASSISTANT_MAILBOX: mailbox,
      MULTI_CLI_WORK_SYSTEM_MAP: systems,
      ...Object.fromEntries([
        ["REGISTRY_PATH", "projects.json"], ["WORKSPACE_PATH", "workspace.json"],
        ["AGENTS_PATH", "agents.json"], ["WORK_PROJECTS_PATH", "work-projects.json"],
        ["WORKTREES_PATH", "worktrees.json"],
        ["PROJECT_TAGS_PATH", "tags.json"], ["PR_REVIEWS_PATH", "reviews.json"],
        ["CLAUDE_CONFIG_DIR", "claude-config"], ["CLAUDE_PROJECTS_DIR", "claude-projects"],
        ["CODEX_SESSIONS_DIR", "codex-sessions"],
      ].map(([key, name]) => [`MULTI_CLI_WORK_${key}`, path.join(root, name)])),
    },
  });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // 진짜 클립보드와 브라우저는 건드리지 않는다.
    await app.evaluate(({ clipboard, shell }) => {
      const seen = { copied: "", opened: "" };
      (globalThis as unknown as { seen: typeof seen }).seen = seen;
      clipboard.writeText = (text) => void (seen.copied = text);
      shell.openExternal = async (url) => void (seen.opened = url);
    });
    await page.getByRole("button", { name: "홈 대시보드 열기" }).click();

    const stage = page.getByRole("region", { name: "비서 무대" });
    await expect(stage.getByRole("button", { name: "Claude Duet, 깨워야 함 1" })).toBeVisible();
    await expect(stage.getByRole("button", { name: "GPT DOTS, 진행 1" })).toBeVisible();
    await expect(page.getByRole("button", { name: "홈 대시보드 열기 (내가 볼 일감 1개)" })).toBeVisible();
    // 로고 파일이 패키지 CSP 안에서 실제로 그려진다.
    const widths = await stage.locator(".orchestra-tile img").evaluateAll((images) => images.map((image) => (image as HTMLImageElement).naturalWidth));
    expect(widths).toHaveLength(4);
    expect(widths.every((width) => width > 0)).toBe(true);

    // 새 우편이 오면 편지가 날고, 받은 쪽 숫자가 바뀐다. 60초 주기를 기다리지 않고 지금 읽게 한다.
    const refresh = () => page.evaluate(() => window.multiCliWork.assistants.refresh().then(() => undefined));
    await put("duet-to-muse-시험-셋", "pending", "셋째 일감");
    await refresh();
    await expect(stage.locator(".orchestra-flight")).toHaveCount(1);
    await expect(stage.getByRole("button", { name: "Meta Muse, 안 읽음 1" })).toBeVisible();

    // 우편함을 스스로 열지 않는 비서는 내가 깨운다. 답을 복사하고 그 비서의 대화창을 연다.
    const queue = page.getByRole("complementary", { name: "내가 볼 것" });
    await queue.getByRole("button", { name: /첫 일감/ }).click();
    const first = page.getByRole("complementary", { name: "첫 일감" });
    await first.getByRole("button", { name: "복사하고 Claude Duet 열기" }).click();
    await expect(first.getByRole("status")).toContainText("답을 복사했습니다");
    const lastSeen = () => app.evaluate(() => (globalThis as unknown as { seen: { copied: string; opened: string } }).seen);
    const seen = await lastSeen();
    expect(seen.opened).toBe("https://claude.ai/duet");
    expect(seen.copied).toContain(`인계 파일: ${today}-muse-to-duet-시험-하나.md`);
    expect(seen.copied).not.toContain("가짜 우편함의 시험 일감");
    await page.keyboard.press("Escape");
    await expect(queue.getByRole("region", { name: "답하고 기다리는 것" })).toContainText("첫 일감");
    await expect(stage.getByRole("button", { name: "내가 볼 것 없음" })).toBeVisible();

    // 막히면 내가 볼 것이 된다.
    await put("duet-to-muse-시험-셋", "blocked", "셋째 일감");
    await refresh();
    await expect(stage.getByRole("button", { name: "Meta Muse, 막힘 1" })).toBeVisible();
    await queue.getByRole("button", { name: /셋째 일감/ }).click();
    const detail = page.getByRole("complementary", { name: "셋째 일감" });
    await expect(detail).toContainText("1. 가짜 우편함의 시험 일감");
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);

    // 같은 말을 두 비서에게 한 번에 넣는다. 양옆 패널이 열린 1280 폭에서도 넣는 버튼이 보인다.
    const resize = (width: number) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width);
    await resize(1280);
    await page.getByRole("button", { name: "우편 쓰기" }).click();
    const compose = page.getByRole("complementary", { name: "우편 쓰기" });
    await compose.getByRole("checkbox", { name: /Claude Duet/ }).check();
    await compose.getByRole("checkbox", { name: /GPT DOTS/ }).check();
    await compose.getByRole("textbox", { name: "제목" }).fill("두 비서에게");
    await compose.getByRole("textbox", { name: "할 말" }).fill("# 첫 줄\n둘째 줄");
    await expect(compose.getByRole("button", { name: "우편 넣기" })).toBeInViewport({ ratio: 1 });
    const added = async () => (await fs.readdir(mailbox)).filter((name) => !placed.has(name) && name !== "아카이브").sort();
    // 넣은 우편은 되돌릴 수 없다. 칸에서 누른 Enter로는 들어가지 않는다.
    for (const field of [compose.getByRole("textbox", { name: "제목" }), compose.getByRole("checkbox", { name: "급함" })]) {
      await field.press("Enter");
      await page.waitForTimeout(500);
      expect(await added()).toEqual([]);
    }
    // 움직임을 줄인 화면에서도 보낸 일이 보이는 곳으로 간다. 부드럽게 움직일 때만 맞던 적이 있다.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await compose.getByRole("button", { name: "우편 넣기" }).click();
    await expect(compose).toHaveCount(0);
    const mine = await added();
    expect(mine).toEqual([
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}-jinmin-to-dots-두-비서에게\.md$/),
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}-jinmin-to-duet-두-비서에게\.md$/),
    ]);
    const [toDots, toDuet] = await Promise.all(mine.map((name) => fs.readFile(path.join(mailbox, name), "utf8")));
    for (const text of [toDots, toDuet]) expect(text).toContain("\\# 첫 줄\n둘째 줄");

    // 보낸 일에서 비서마다 한 칸이다. 깨우는 문구는 파일을 가리키고 할 말은 옮기지 않는다.
    const sent = page.getByRole("region", { name: "보낸 일" });
    await expect(sent.getByRole("button", { name: /두 비서에게/ })).toHaveAttribute("aria-expanded", "true");
    const duet = sent.getByRole("group", { name: "Claude Duet" });
    const dots = sent.getByRole("group", { name: "GPT DOTS" });
    await expect(duet).toContainText("대기");
    await expect(dots).toContainText("대기");
    await expect(duet).toBeInViewport();
    await page.emulateMedia({ reducedMotion: null });
    // 노트북 폭에서도 두 칸이 나란하다. 화면이 움직이는 중에도 어긋나지 않게 한 번에 잰다.
    await resize(1440);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThan(1400);
    const [left, right] = await sent.getByRole("group").evaluateAll((cells) =>
      cells.map((cell) => cell.getBoundingClientRect()).map(({ x, y, width }) => ({ x, y, width })));
    expect(right.y).toBe(left.y);
    expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
    await duet.getByRole("button", { name: "문구 복사하고 열기" }).click();
    await expect(duet.getByRole("status")).toContainText("문구를 복사했습니다");
    const woken = await lastSeen();
    expect(woken.copied).toContain(`인계 파일: ${mine[1]}`);
    expect(woken.copied).not.toContain("둘째 줄");

    // 답이 온 칸만 바뀌고, 그 답은 내가 볼 것에도 모인다.
    const task = /^task_id: (.+)$/m.exec(toDuet)![1];
    await put("duet-to-jinmin-시험-답", "pending", "듀엣의 답", task);
    await refresh();
    await expect(duet).toContainText("답 옴");
    await expect(duet).toContainText("1. 가짜 우편함의 시험 일감");
    await expect(dots).toContainText("대기");
    await stage.getByRole("button", { name: /^내가 볼 것 \d+개$/ }).click();
    await expect(queue).toContainText("Claude Duet, 답이 왔습니다");

    // 목록 밖의 이름은 열지 않는다.
    await expect(page.evaluate(() => window.multiCliWork.assistants.open("README.md"))).rejects.toThrow(/우편함에 없는 파일/);

    // 시스템 지도는 노트와, 노트가 없는 비서를 함께 보인다.
    await page.getByRole("button", { name: "지도", exact: true }).click();
    const map = page.getByRole("region", { name: "시스템 지도" });
    await expect(map.getByRole("button", { name: "Claude Duet, 에이전트, 노트 없음" })).toBeVisible();
    await map.getByRole("button", { name: "책상, 앱" }).click();
    const desk = page.getByRole("complementary", { name: "책상" });
    await expect(desk).toContainText("시험용 노트");
    await desk.getByRole("button", { name: "선반, 읽기" }).click();
    await expect(page.getByRole("complementary", { name: "선반" })).toBeVisible();
    await expect(page.evaluate(() => window.multiCliWork.systemMap.open("../../../mailbox/README"))).rejects.toThrow(/지도에 없는 노트/);
    await page.getByRole("button", { name: "비서", exact: true }).click();

    // 설정에서 끄면 비서 보기가 사라지고, 예전 보기가 남는다.
    await page.evaluate(() => window.multiCliWork.settings.update({ general: { assistantMailbox: false } }));
    await expect(page.getByRole("button", { name: "비서", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "관제 요약" })).toBeVisible();

    // 있던 파일은 그대로고, 늘어난 것은 내가 넣은 두 통뿐이다.
    for (const [name, text] of placed) expect(await fs.readFile(path.join(mailbox, name), "utf8"), name).toBe(text);
    expect(await added()).toEqual(mine);
    expect(await Promise.all(mine.map((name) => fs.readFile(path.join(mailbox, name), "utf8")))).toEqual([toDots, toDuet]);
    expect(await fs.readdir(path.join(mailbox, "아카이브"))).toEqual([]);
    expect((await fs.readdir(systems)).sort()).toEqual(["desk.md", "shelf.md"]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
