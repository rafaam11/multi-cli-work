import type { AgentView } from "@shared/agent-types";
import type { MultiCliWorkApi, TerminalSessionView, UpdaterStatus } from "@shared/api-types";
import { emptyDriveStatus, type CrossPcClaim, type CrossPcEntry, type PcSessionSummary, type ResumePlan } from "@shared/cross-pc-types";
import { emptyLocalHandoffSnapshot, type LocalSessionRecord } from "@shared/handoff-types";
import type { SharedProject } from "@shared/project-types";
import type { SharedWorktree } from "@shared/worktree-types";
import { DEFAULT_PROJECT_CATEGORIES } from "@shared/settings-types";
import type { WorkProject, WorkProjectRole } from "@shared/work-project-types";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_ASSISTANT_SNAPSHOT, type AssistantSnapshot } from "@shared/assistant-types";
import { HOME_VIEW_KEY, HomeDashboard, LEGACY_HOME_VIEW_KEY, type ActivityEntry } from "./HomeDashboard";
import { resetCompose } from "./orchestra/compose-store";
import { mail, ready } from "./orchestra/mail-fixture";
import { resetOpenRoom } from "./orchestra/room-selection";
import { resetAssistantSnapshot } from "./orchestra/use-assistants";
import { resetHandledMails } from "./orchestra/use-attention";
import { node, readyMap } from "./system-map/map-fixture";
import { resetPcJobMarks } from "./use-pc-jobs";
import { resetSystemMap } from "./system-map/use-system-map";

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetAssistantSnapshot();
  resetCompose();
  resetOpenRoom();
  resetHandledMails();
  resetPcJobMarks();
  resetSystemMap();
});

/** The three built-ins, with Codex missing from PATH — the same shape the old availability map had. */
function agentFixture(id: string, label: string, available: boolean): AgentView {
  return {
    id,
    label,
    commands: [id],
    args: [],
    newSessionArgs: [],
    resumeArgs: [],
    conversationId: "none",
    statusAdapter: "signals",
    titleSource: "none",
    shiftEnter: "enter",
    icon: id,
    accentColor: null,
    builtin: true,
    available,
  };
}

const agents: AgentView[] = [
  agentFixture("powershell", "PowerShell", true),
  agentFixture("claude", "Claude Code", true),
  agentFixture("codex", "Codex", false),
];

const atlas: SharedProject = {
  id: "project-atlas",
  rootPath: "C:\\work\\atlas",
  displayName: "Atlas",
  sources: ["manual"],
  providerRefs: { claude: [], codex: [] },
  status: null,
  memo: "",
  tracks: [],
  hidden: false,
  order: 0,
  createdAt: "2026-07-10T00:00:00.000Z",
  updatedAt: "2026-07-10T00:00:00.000Z",
};

const dashboard: SharedProject = {
  ...atlas,
  id: "project-dashboard",
  rootPath: "C:\\work\\dashboard",
  displayName: "Dashboard",
  order: 1,
  createdAt: "2026-07-09T00:00:00.000Z",
  updatedAt: "2026-07-09T00:00:00.000Z",
};

function makeSession(overrides: Partial<TerminalSessionView>): TerminalSessionView {
  return {
    id: "session",
    projectId: atlas.id,
    tool: null,
    title: null,
    name: null,
    kind: "powershell",
    cwd: atlas.rootPath,
    providerConversationId: null,
    interruptedByShutdown: false,
    status: "idle",
    pid: 100,
    exitCode: null,
    createdAt: "2026-07-11T00:00:00.000Z",
    updatedAt: "2026-07-11T00:00:00.000Z",
    ...overrides,
  };
}

function installUpdatesApi(initial: UpdaterStatus = { state: "idle" }) {
  const listeners = new Set<(status: UpdaterStatus) => void>();
  const updates: MultiCliWorkApi["updates"] = {
    appVersion: vi.fn().mockResolvedValue("1.0.1"),
    status: vi.fn().mockResolvedValue(initial),
    check: vi.fn().mockResolvedValue(undefined),
    install: vi.fn().mockResolvedValue(undefined),
    openReleases: vi.fn().mockResolvedValue(undefined),
    openRepository: vi.fn().mockResolvedValue(undefined),
    onEvent: vi.fn((listener: (status: UpdaterStatus) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  window.multiCliWork = { updates } as unknown as MultiCliWorkApi;
  return {
    updates,
    emit(status: UpdaterStatus) {
      act(() => {
        for (const listener of listeners) listener(status);
      });
    },
  };
}

function workProjectFixture(id: string, name: string, category: string): WorkProject {
  return {
    id,
    name,
    category,
    status: "진행중",
    memo: "",
    localFolders: [],
    members: [],
    order: 0,
    createdAt: "2026-07-11T00:00:00.000Z",
    updatedAt: "2026-07-11T00:00:00.000Z",
  };
}

function baseProps() {
  return {
    projects: [atlas, dashboard],
    workProjects: [] as WorkProject[],
    projectMembership: {} as Record<string, { workProjectId: string; role: WorkProjectRole }>,
    sessions: [] as TerminalSessionView[],
    agents,
    activityLog: [] as ActivityEntry[],
    pendingAction: false,
    categories: [...DEFAULT_PROJECT_CATEGORIES],
    onSelectSession: vi.fn(),
    onSelectWorkProject: vi.fn(),
    onStartSession: vi.fn(),
    onStartTool: vi.fn(),
  };
}

describe("HomeDashboard", () => {
  it("opens on the cards and switches to the live flow view, remembering the choice", () => {
    installUpdatesApi();
    const working = makeSession({ id: "s-working", status: "working", name: "Builder" });
    const first = render(<HomeDashboard {...baseProps()} sessions={[working]} />);
    const cards = screen.getByRole("button", { name: "카드" });
    const flow = screen.getByRole("button", { name: "흐름" });
    expect(cards).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "세션 모니터" })).toBeInTheDocument();

    fireEvent.click(flow);
    expect(flow).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("region", { name: "세션 모니터" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "실시간 흐름" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Builder, 작업 중" })).toBeInTheDocument();
    expect(localStorage.getItem(HOME_VIEW_KEY)).toBe("flow");

    first.unmount();
    render(<HomeDashboard {...baseProps()} sessions={[working]} />);
    expect(screen.getByRole("region", { name: "실시간 흐름" })).toBeInTheDocument();
  });

  describe("assistants view", () => {
    function installAssistants(snapshot: AssistantSnapshot) {
      installUpdatesApi();
      Object.assign(window.multiCliWork, {
        assistants: {
          snapshot: vi.fn(async () => snapshot),
          refresh: vi.fn(async () => snapshot),
          open: vi.fn(async () => undefined),
          send: vi.fn(async () => ({ group: "20261216-153012", results: [] })),
          chooseFolder: vi.fn(async () => undefined),
          clearFolder: vi.fn(async () => undefined),
          onChanged: vi.fn(() => () => undefined),
        },
      });
    }
    const pressed = () =>
      within(screen.getByRole("group", { name: "홈 보기 방식" }))
        .getAllByRole("button")
        .map((button) => [button.textContent, button.getAttribute("aria-pressed")]);

    it("opens first once the mailbox is connected, in place of the control overview", async () => {
      installAssistants(ready([mail("a")]));
      render(<HomeDashboard {...baseProps()} />);
      expect(await screen.findByRole("region", { name: "비서 무대" })).toBeInTheDocument();
      expect(pressed()).toEqual([["비서", "true"], ["단톡방", "false"], ["흐름", "false"], ["카드", "false"]]);
      expect(screen.queryByRole("region", { name: "관제 요약" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "카드" }));
      expect(screen.getByRole("region", { name: "관제 요약" })).toBeInTheDocument();
      expect(localStorage.getItem(HOME_VIEW_KEY)).toBe("cards");
    });

    it("keeps the jobs for this PC on top in every view, and out of what needs me", async () => {
      const job = mail("홈 고치기", { from: "duet", to: "mcw", sentAt: "2026-12-01T00:00:00.000Z", job: { repo: null, prompt: "ready" } });
      installAssistants(ready([job]));
      render(<HomeDashboard {...baseProps()} />);
      const jobs = await screen.findByRole("region", { name: "PC에서 할 일" });
      expect(screen.getByRole("button", { name: "내가 볼 것 없음" })).toBeInTheDocument();
      for (const view of ["단톡방", "흐름", "카드", "비서"]) {
        fireEvent.click(screen.getByRole("button", { name: view }));
        expect(jobs).toBeInTheDocument();
        expect(jobs).toHaveTextContent("홈 고치기");
      }
    });

    it("keeps the view chosen before this version while the mailbox is not connected", async () => {
      localStorage.setItem(LEGACY_HOME_VIEW_KEY, "flow");
      installAssistants({ ...EMPTY_ASSISTANT_SNAPSHOT, state: "missing", checkedAt: "2026-12-15T00:00:00.000Z" });
      render(<HomeDashboard {...baseProps()} />);
      await waitFor(() => expect(pressed()).toEqual([["비서", "false"], ["단톡방", "false"], ["흐름", "true"], ["카드", "false"]]));
      fireEvent.click(screen.getByRole("button", { name: "비서" }));
      expect(screen.getByText("비서 우편함이 이 PC에 연결되지 않았습니다")).toBeInTheDocument();
    });

    it("hides the view when the setting is off, even if it was the last choice", async () => {
      localStorage.setItem(HOME_VIEW_KEY, "assistants");
      installAssistants({ ...EMPTY_ASSISTANT_SNAPSHOT, checkedAt: "2026-12-15T00:00:00.000Z" });
      render(<HomeDashboard {...baseProps()} />);
      await waitFor(() => expect(pressed()).toEqual([["흐름", "false"], ["카드", "true"]]));
    });

    it("opens the mail a notification asked for without changing the chosen view", async () => {
      localStorage.setItem(HOME_VIEW_KEY, "cards");
      const asked = mail("a", { status: "blocked" });
      installAssistants(ready([asked]));
      const onAssistantMailShown = vi.fn();
      render(<HomeDashboard {...baseProps()} requestedAssistantMail={asked.file} onAssistantMailShown={onAssistantMailShown} />);
      expect(await screen.findByRole("complementary", { name: "a" })).toBeInTheDocument();
      expect(onAssistantMailShown).toHaveBeenCalled();
      expect(localStorage.getItem(HOME_VIEW_KEY)).toBe("cards");
    });

    it("offers the system map only on a PC that has one, and keeps it as the chosen view", async () => {
      installAssistants(ready([]));
      const read = vi.fn(async () => readyMap([node("desk")]));
      Object.assign(window.multiCliWork, { systemMap: { read, open: vi.fn() } });
      const first = render(<HomeDashboard {...baseProps()} />);
      fireEvent.click(await screen.findByRole("button", { name: "지도" }));
      expect(screen.getByRole("region", { name: "시스템 지도" })).toBeInTheDocument();
      expect(localStorage.getItem(HOME_VIEW_KEY)).toBe("map");
      fireEvent.click(screen.getByRole("button", { name: "다시 읽기" }));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      first.unmount();

      read.mockResolvedValue({ state: "missing", nodes: [] });
      render(<HomeDashboard {...baseProps()} />);
      await waitFor(() => expect(pressed()).toEqual([["비서", "true"], ["단톡방", "false"], ["흐름", "false"], ["카드", "false"]]));
    });

    describe("rooms", () => {
      const room = "20261215-090000";
      const asked = mail("발표 준비", {
        from: "jinmin",
        to: "duet",
        taskId: `${room}-duet`,
        sentAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        sections: [{ heading: "요청 사항", body: "흐름을 잡아 줘." }],
      });
      const answer = mail("발표 답", {
        from: "duet",
        to: "jinmin",
        parentTask: `${room}-duet`,
        sentAt: new Date(Date.now() - 3_600_000).toISOString(),
        sections: [{ heading: "답", body: "세 부분으로 나누면 됩니다." }],
      });
      const thread = () => screen.getByRole("log", { name: "발표 준비 대화" });

      it("shows them next to the assistants, in place of the control overview", async () => {
        installAssistants(ready([asked, answer]));
        render(<HomeDashboard {...baseProps()} />);
        fireEvent.click(await screen.findByRole("button", { name: "단톡방" }));
        expect(thread()).toHaveTextContent("세 부분으로 나누면 됩니다.");
        expect(screen.queryByRole("region", { name: "관제 요약" })).not.toBeInTheDocument();
        expect(pressed()).toEqual([["비서", "false"], ["단톡방", "true"], ["흐름", "false"], ["카드", "false"]]);
        expect(localStorage.getItem(HOME_VIEW_KEY)).toBe("rooms");
      });

      it("opens them first when they were the last choice", async () => {
        localStorage.setItem(HOME_VIEW_KEY, "rooms");
        installAssistants(ready([asked, answer]));
        render(<HomeDashboard {...baseProps()} />);
        expect(pressed()[1]).toEqual(["단톡방", "true"]);
        await waitFor(() => expect(thread()).toBeInTheDocument());
      });

      it("has no rooms while the mailbox is turned off, even if they were the last choice", async () => {
        localStorage.setItem(HOME_VIEW_KEY, "rooms");
        installAssistants({ ...EMPTY_ASSISTANT_SNAPSHOT, checkedAt: "2026-12-15T00:00:00.000Z" });
        render(<HomeDashboard {...baseProps()} />);
        await waitFor(() => expect(pressed()).toEqual([["흐름", "false"], ["카드", "true"]]));
      });

      it("opens a mail of the room in the assistants view, and the room again from that mail", async () => {
        localStorage.setItem(HOME_VIEW_KEY, "rooms");
        installAssistants(ready([asked, answer]));
        const onAssistantMailShown = vi.fn();
        render(<HomeDashboard {...baseProps()} onAssistantMailShown={onAssistantMailShown} />);
        const said = await screen.findByRole("article", { name: "Claude Duet의 답" });
        fireEvent.click(within(said).getByRole("button", { name: "우편 열기" }));
        const opened = await screen.findByRole("complementary", { name: "발표 답" });
        expect(pressed()[0]).toEqual(["비서", "true"]);
        // 알림이 부탁한 우편이 아니므로 알림 쪽에는 알리지 않고, 골라 둔 보기도 그대로다.
        expect(onAssistantMailShown).not.toHaveBeenCalled();
        expect(localStorage.getItem(HOME_VIEW_KEY)).toBe("rooms");

        fireEvent.click(within(opened).getByRole("button", { name: "방에서 보기" }));
        expect(pressed()[1]).toEqual(["단톡방", "true"]);
        expect(thread()).toBeInTheDocument();
      });

      it("opens the same mail again when I ask for it twice", async () => {
        installAssistants(ready([asked, answer]));
        render(<HomeDashboard {...baseProps()} />);
        for (let round = 0; round < 2; round += 1) {
          fireEvent.click(await screen.findByRole("button", { name: "단톡방" }));
          const said = screen.getByRole("article", { name: "Claude Duet의 답" });
          fireEvent.click(within(said).getByRole("button", { name: "우편 열기" }));
          expect(await screen.findByRole("complementary", { name: "발표 답" })).toBeInTheDocument();
        }
      });
    });

    it("leads from the sessions box to the flow view", async () => {
      installAssistants(ready([]));
      const sessions = [
        makeSession({ id: "w", status: "working" }),
        makeSession({ id: "i", status: "awaiting-input" }),
        makeSession({ id: "p", status: "awaiting-approval" }),
      ];
      render(<HomeDashboard {...baseProps()} sessions={sessions} />);
      const box = await screen.findByRole("button", { name: /이 PC의 세션 3개/ });
      expect(box).toHaveTextContent("작업 1, 입력 대기 1, 승인 대기 1");
      fireEvent.click(box);
      expect(screen.getByRole("region", { name: "실시간 흐름" })).toBeInTheDocument();
    });
  });

  it("keeps the flow view still when the app reduces motion", () => {
    installUpdatesApi();
    localStorage.setItem(HOME_VIEW_KEY, "flow");
    const { container } = render(<HomeDashboard {...baseProps()} reduceMotion />);
    expect(container.querySelector(".flow-canvas")).toHaveAttribute("data-animate", "off");
  });

  it("colours a card by the settings list and leaves an unlisted 구분 grey", () => {
    installUpdatesApi();
    render(
      <HomeDashboard
        {...baseProps()}
        workProjects={[workProjectFixture("wp-a", "알파", "개인"), workProjectFixture("wp-b", "베타", "정부지원과제")]}
        categories={[{ name: "개인", color: 6 }]}
      />,
    );
    expect(screen.getByRole("button", { name: "알파 프로젝트 열기" })).toHaveClass("accent-6");
    expect(screen.getByRole("button", { name: "베타 프로젝트 열기" })).toHaveClass("category-etc");
  });

  it("orders the session monitor by how urgently each status needs attention", () => {
    installUpdatesApi();
    const idle = makeSession({ id: "s-idle", status: "idle", name: "Idle one" });
    const approval = makeSession({ id: "s-approval", status: "awaiting-approval", name: "Needs approval" });
    const working = makeSession({ id: "s-working", status: "working", name: "Working one" });
    render(<HomeDashboard {...baseProps()} sessions={[idle, working, approval]} />);

    const rows = screen.getAllByRole("button", { name: /.* 세션으로 이동/ });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Needs approval"),
      expect.stringContaining("Working one"),
      expect.stringContaining("Idle one"),
    ]);
  });

  it("carries a session's chips and progress into its monitor row", () => {
    installUpdatesApi();
    const working = makeSession({ id: "s-working", status: "working", name: "Builder" });
    const busy = makeSession({ id: "s-busy", status: "working", name: "Busy one" });
    render(
      <HomeDashboard
        {...baseProps()}
        sessions={[working, busy]}
        sessionIndicators={{
          "s-working": { progress: { state: "normal", value: 40 }, chips: [{ key: "tests", text: "12/40", color: "blue" }] },
          "s-busy": { progress: { state: "indeterminate", value: null }, chips: [] },
        }}
      />,
    );
    const row = screen.getByRole("button", { name: "Builder 세션으로 이동" });
    expect(row).toHaveTextContent("12/40");
    expect(row).toHaveTextContent("작업 중 · 40%");
    expect(screen.getByRole("button", { name: "Busy one 세션으로 이동" })).toHaveTextContent("진행 중");
  });

  it("shows the last prompt under the session row on one line, ellipsized at 80", () => {
    installUpdatesApi();
    const session = makeSession({ id: "s-1", name: "Prompted" });
    render(
      <HomeDashboard
        {...baseProps()}
        sessions={[session]}
        lastPrompts={{ "s-1": "첫 줄\n\n  둘째 줄 " + "가".repeat(100) }}
      />,
    );
    const line = screen.getByText(/^첫 줄 둘째 줄 가/);
    expect(line).toHaveClass("monitor-last-prompt");
    const text = line.textContent ?? "";
    expect(Array.from(text).length).toBe(81);
    expect(text.endsWith("…")).toBe(true);
    expect(Array.from(line.getAttribute("title") ?? "").length).toBeLessThanOrEqual(300);
  });

  it("draws no last-prompt line without a record or for a whitespace-only prompt", () => {
    installUpdatesApi();
    const withBlank = makeSession({ id: "s-blank", name: "Blank" });
    const withNone = makeSession({ id: "s-none", name: "None" });
    const { container } = render(
      <HomeDashboard {...baseProps()} sessions={[withBlank, withNone]} lastPrompts={{ "s-blank": " \n\t " }} />,
    );
    expect(container.querySelector(".monitor-last-prompt")).toBeNull();
  });

  it("keeps an emoji whole at the 80-character boundary", () => {
    installUpdatesApi();
    const session = makeSession({ id: "s-1", name: "Emoji" });
    const { container } = render(
      <HomeDashboard {...baseProps()} sessions={[session]} lastPrompts={{ "s-1": "a".repeat(79) + "😀" + "b" }} />,
    );
    expect(container.querySelector(".monitor-last-prompt")?.textContent).toBe("a".repeat(79) + "😀…");
  });

  it("selects the session behind a clicked monitor row", () => {
    installUpdatesApi();
    const session = makeSession({ id: "s-1", name: "My session" });
    const onSelectSession = vi.fn();
    render(<HomeDashboard {...baseProps()} sessions={[session]} onSelectSession={onSelectSession} />);

    fireEvent.click(screen.getByRole("button", { name: "My session 세션으로 이동" }));
    expect(onSelectSession).toHaveBeenCalledWith(session);
  });

  it("puts 🔒 sessions at the top in both views and goes to one on click", () => {
    installUpdatesApi();
    const worktree: SharedWorktree = {
      id: "w1",
      projectId: atlas.id,
      path: "C:/work/atlas-x",
      branch: "feat/x",
      createdAt: "2026-07-10T00:00:00.000Z",
      updatedAt: "2026-07-10T00:00:00.000Z",
    };
    const a = makeSession({ id: "a", name: "Alpha", followUp: "continue", worktreeId: "w1", updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    const b = makeSession({ id: "b", name: "Bravo", followUp: "continue", updatedAt: new Date(Date.now() - 5 * 86_400_000).toISOString() });
    const c = makeSession({ id: "c", name: "Charlie" });
    const onSelectSession = vi.fn();
    const props = { ...baseProps(), sessions: [c, b, a], worktrees: [worktree], onSelectSession };
    const { unmount } = render(<HomeDashboard {...props} />);

    const group = screen.getByRole("region", { name: "이어서 할 세션" });
    const monitor = screen.getByRole("region", { name: "세션 모니터" });
    expect(group.compareDocumentPosition(monitor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rows = within(group).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Alpha 이어서 하기", "Bravo 이어서 하기"]);
    expect(rows[0].textContent).toContain("Atlas");
    expect(rows[0].textContent).toContain("feat/x");
    expect(rows[0].textContent).toMatch(/전$/);
    fireEvent.click(rows[0]);
    expect(onSelectSession).toHaveBeenCalledWith(a);
    unmount();

    localStorage.setItem(HOME_VIEW_KEY, "flow");
    render(<HomeDashboard {...props} />);
    expect(screen.getByRole("region", { name: "이어서 할 세션" })).toBeTruthy();
  });

  it("draws no follow-up group without 🔒 sessions", () => {
    installUpdatesApi();
    const sessions = [makeSession({ id: "d", followUp: "done" }), makeSession({ id: "e" })];
    render(<HomeDashboard {...baseProps()} sessions={sessions} />);
    expect(screen.queryByRole("region", { name: "이어서 할 세션" })).toBeNull();
  });

  it("marks 🔒 sessions in the session monitor", () => {
    installUpdatesApi();
    render(<HomeDashboard {...baseProps()} sessions={[makeSession({ id: "m", name: "Mon", followUp: "continue" })]} />);
    const monitor = screen.getByRole("region", { name: "세션 모니터" });
    expect(within(monitor).getByTitle("이어서 할 세션")).toBeTruthy();
  });

  it("shows the most recently active projects first in quick launch, capped at five", () => {
    installUpdatesApi();
    const projects = Array.from({ length: 6 }, (_, index) => ({
      ...atlas,
      id: `project-${index}`,
      displayName: `Project ${index}`,
      createdAt: `2026-07-0${index + 1}T00:00:00.000Z`,
      updatedAt: `2026-07-0${index + 1}T00:00:00.000Z`,
    }));
    render(<HomeDashboard {...baseProps()} projects={projects} sessions={[]} />);

    const list = screen.getByRole("region", { name: "빠른 실행" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent("Project 5");
  });

  it("업무 프로젝트 카드에 태그 칩을 단다", () => {
    installUpdatesApi();
    const workProject = workProjectFixture("wp-vsp", "가상수술계획", "외주개발");
    render(
      <HomeDashboard
        {...baseProps()}
        workProjects={[workProject]}
        tagsByWorkProject={{ "wp-vsp": ["용역", "긴급"] }}
      />,
    );

    const card = screen.getByRole("button", { name: "가상수술계획 프로젝트 열기" });
    expect(within(card).getAllByText(/용역|긴급/)).toHaveLength(2);
    expect(card.querySelectorAll(".tag-chip")).toHaveLength(2);
  });

  it("starts a session in the right project from quick launch", () => {
    installUpdatesApi();
    const onStartSession = vi.fn();
    render(<HomeDashboard {...baseProps()} sessions={[]} onStartSession={onStartSession} />);

    fireEvent.click(screen.getByRole("button", { name: "Dashboard에서 PowerShell 시작" }));
    expect(onStartSession).toHaveBeenCalledWith(dashboard, "powershell");
  });

  it("does not offer to start anything in a folder that is gone, and says why", () => {
    installUpdatesApi();
    const onStartSession = vi.fn();
    render(
      <HomeDashboard
        {...baseProps()}
        sessions={[]}
        onStartSession={onStartSession}
        disabledReasonFor={(projectId) => (projectId === dashboard.id ? "폴더를 찾을 수 없습니다" : null)}
      />,
    );

    const button = screen.getByRole("button", { name: "Dashboard에서 PowerShell 시작" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "폴더를 찾을 수 없습니다");
  });

  it("disables CLI update buttons for a provider that is not installed", () => {
    installUpdatesApi();
    render(<HomeDashboard {...baseProps()} />);
    expect(screen.getByRole("button", { name: "Codex 업데이트" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Claude Code 업데이트" })).toBeEnabled();
  });

  it("updates every installed CLI with one button", () => {
    installUpdatesApi();
    const onStartTool = vi.fn();
    render(<HomeDashboard {...baseProps()} onStartTool={onStartTool} />);
    fireEvent.click(screen.getByRole("button", { name: "CLI 모두 업데이트" }));
    expect(onStartTool).toHaveBeenCalledTimes(1);
    expect(onStartTool).toHaveBeenCalledWith("all-update");
  });

  it("jumps to the session behind an activity feed entry", () => {
    installUpdatesApi();
    const session = makeSession({ id: "s-1" });
    const onSelectSession = vi.fn();
    const activityLog: ActivityEntry[] = [
      {
        id: "entry-1",
        timestamp: "2026-07-11T00:00:00.000Z",
        projectId: atlas.id,
        sessionId: "s-1",
        sessionLabel: "PowerShell",
        fromStatus: "working",
        toStatus: "awaiting-input",
      },
    ];
    render(<HomeDashboard {...baseProps()} sessions={[session]} activityLog={activityLog} onSelectSession={onSelectSession} />);

    const feed = screen.getByRole("region", { name: "최근 활동" });
    fireEvent.click(within(feed).getByText("PowerShell"));
    expect(onSelectSession).toHaveBeenCalledWith(session);
  });

  it("uses a provider title that arrived after the activity entry was recorded", () => {
    installUpdatesApi();
    const session = makeSession({ id: "codex-1", kind: "codex", title: "알림 정책 구현" });
    const activityLog: ActivityEntry[] = [
      {
        id: "entry-1",
        timestamp: "2026-07-11T00:00:00.000Z",
        projectId: atlas.id,
        sessionId: session.id,
        sessionLabel: "Codex",
        fromStatus: "working",
        toStatus: "awaiting-input",
      },
    ];

    render(<HomeDashboard {...baseProps()} sessions={[session]} activityLog={activityLog} />);

    expect(within(screen.getByRole("region", { name: "최근 활동" })).getByText("알림 정책 구현")).toBeInTheDocument();
  });

  it("shows empty states when there is nothing to display yet", () => {
    installUpdatesApi();
    render(<HomeDashboard {...baseProps()} projects={[]} sessions={[]} />);
    expect(screen.getByText("아직 세션이 없습니다")).toBeInTheDocument();
    expect(screen.getByText("폴더를 열면 여기에 표시됩니다")).toBeInTheDocument();
    expect(screen.getByText("아직 이 세션에 활동이 없습니다")).toBeInTheDocument();
  });

  it("offers a restart action once the app update has finished downloading", async () => {
    const { updates } = installUpdatesApi({ state: "downloaded", version: "1.1.0" });
    render(<HomeDashboard {...baseProps()} />);

    fireEvent.click(await screen.findByRole("button", { name: "재시작" }));
    expect(updates.install).toHaveBeenCalledOnce();
  });

  it("checks for updates and reflects a status event", async () => {
    const { updates, emit } = installUpdatesApi();
    render(<HomeDashboard {...baseProps()} />);

    fireEvent.click(await screen.findByRole("button", { name: "확인" }));
    expect(updates.check).toHaveBeenCalledOnce();

    emit({ state: "available", version: "1.1.0" });
    expect(await screen.findByText("1.1.0 업데이트 가능")).toBeInTheDocument();
  });

  describe("cross-PC card", () => {
    function pcEntry(sessions: PcSessionSummary[]): CrossPcEntry {
      return {
        hostId: "host-a",
        pcName: "회사-데스크톱",
        appVersion: "1.66.0",
        online: false,
        writtenAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        sessions,
      };
    }

    function pcSession(lastActivityAt: string): PcSessionSummary {
      return {
        sessionId: "s1",
        kind: "claude",
        provider: null,
        label: "Claude",
        status: "idle",
        lastActivityAt,
        closedAt: null,
        project: { name: "multi-cli-work", path: "D:\\dev\\multi-cli-work", pathKind: "absolute" },
        workProject: null,
        git: { branch: "feat/cross-pc-handoff", head: "abc", remote: null, changedCount: null, ahead: null, behind: null },
        lastPrompt: { text: "P2 spec을 써 줘", at: lastActivityAt },
        lastReplyAt: null,
      };
    }

    function installPcApis(entries: CrossPcEntry[], handoff: Record<string, unknown> = {}): void {
      installUpdatesApi();
      const api = window.multiCliWork as unknown as Record<string, unknown>;
      api.handoff = {
        listPcs: vi.fn().mockResolvedValue(entries),
        onPcsChanged: vi.fn(() => () => undefined),
        ...handoff,
      };
      api.remoteHosts = {
        list: vi.fn().mockResolvedValue([]),
        onChanged: vi.fn(() => () => undefined),
      };
    }

    it("hides the cross-PC card when no PC has recent work", async () => {
      installPcApis([pcEntry([pcSession(new Date(Date.now() - 30 * 86_400_000).toISOString())])]);
      render(<HomeDashboard {...baseProps()} />);
      await screen.findByText("v1.0.1");
      expect(screen.queryByText("다른 PC에서 하던 일")).not.toBeInTheDocument();
    });

    it("shows other PCs' projects on the home dashboard", async () => {
      installPcApis([pcEntry([pcSession(new Date(Date.now() - 3 * 3_600_000).toISOString())])]);
      render(<HomeDashboard {...baseProps()} />);
      expect(await screen.findByText("다른 PC에서 하던 일")).toBeInTheDocument();
      expect(screen.getByText(/회사-데스크톱/)).toBeInTheDocument();
      expect(screen.getByText("multi-cli-work")).toBeInTheDocument();
      expect(screen.getByText("feat/cross-pc-handoff")).toBeInTheDocument();
      expect(screen.getByText("P2 spec을 써 줘")).toBeInTheDocument();
    });

    it("opens the detail panel when a cross-PC row is clicked", async () => {
      installPcApis([pcEntry([pcSession(new Date(Date.now() - 3 * 3_600_000).toISOString())])]);
      const api = window.multiCliWork as unknown as { handoff: Record<string, unknown> };
      api.handoff.read = vi.fn().mockResolvedValue(null);
      render(<HomeDashboard {...baseProps()} />);
      fireEvent.click(await screen.findByRole("button", { name: /multi-cli-work/ }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(api.handoff.read).toHaveBeenCalledWith("host-a", "s1");
      expect(await screen.findByText("아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요.")).toBeInTheDocument();
    });

    it("renders without the cross-PC preload API", async () => {
      installUpdatesApi();
      render(<HomeDashboard {...baseProps()} />);
      await screen.findByText("v1.0.1");
      expect(screen.queryByText("다른 PC에서 하던 일")).not.toBeInTheDocument();
    });

    function claimOf(overrides: Partial<CrossPcClaim> = {}): CrossPcClaim {
      return {
        sourceHostId: "host-a",
        sourceSessionId: "s1",
        // Local time, so the badge text does not depend on the test machine's time zone.
        claimedAt: new Date(2026, 11, 1, 21, 3).toISOString(),
        sourceLastActivityAt: "2026-12-01T09:00:00.000Z",
        byHostId: "host-home",
        byPcName: "집-데스크톱",
        ...overrides,
      };
    }

    function localRecord(sessionId: string, promptAt: string): LocalSessionRecord {
      return {
        sessionId,
        kind: "claude",
        provider: "claude",
        label: sessionId,
        status: "idle",
        cwd: atlas.rootPath,
        projectId: atlas.id,
        providerConversationId: null,
        lastPrompt: { text: "요청", at: promptAt, turnKey: null, truncated: false },
        lastReply: null,
        replyMatchesPrompt: false,
        git: null,
        updatedAt: promptAt,
        closedAt: null,
      };
    }

    it("badges a cross-PC row that some PC resumed", async () => {
      const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
      installPcApis([pcEntry([pcSession(at)])], {
        claims: vi.fn().mockResolvedValue([claimOf({ sourceLastActivityAt: at })]),
      });
      render(<HomeDashboard {...baseProps()} />);
      const row = await screen.findByRole("button", { name: /multi-cli-work/ });
      await waitFor(() => expect(row).toHaveTextContent("집-데스크톱에서 12/1 21:03 이어받음"));
      expect(row).not.toHaveTextContent("이후 갱신됨");
    });

    it("badges this PC's monitor row when another PC resumed that session", async () => {
      installPcApis([], {
        claims: vi.fn().mockResolvedValue([claimOf({ sourceHostId: "host-own", sourceSessionId: "s-1" })]),
        driveStatus: vi.fn().mockResolvedValue({ ...emptyDriveStatus(), hostId: "host-own" }),
        onDriveStatusChanged: vi.fn(() => () => undefined),
        local: vi.fn().mockResolvedValue({
          ...emptyLocalHandoffSnapshot(),
          sessions: [localRecord("s-1", "2026-12-01T10:00:00.000Z"), localRecord("s-2", "2026-12-01T10:00:00.000Z")],
        }),
        onChanged: vi.fn(() => () => undefined),
      });
      const mine = makeSession({ id: "s-1", name: "Mine" });
      const other = makeSession({ id: "s-2", name: "Other" });
      render(<HomeDashboard {...baseProps()} sessions={[mine, other]} />);
      const row = screen.getByRole("button", { name: "Mine 세션으로 이동" });
      await waitFor(() => expect(row).toHaveTextContent("집-데스크톱에서 12/1 21:03 이어받음 · 이후 갱신됨"));
      expect(screen.getByRole("button", { name: "Other 세션으로 이동" })).not.toHaveTextContent("이어받음");
    });

    it("passes a resumed session up and closes the detail window", async () => {
      const plan: ResumePlan = {
        state: "ready",
        token: "token-1",
        here: { openPath: "D:\\dev\\multi-cli-work", openKind: "root", branch: "feat/cross-pc-handoff", branchMismatch: null, changedCount: 0 },
        register: false,
        claims: [],
        agents: [{ id: "claude", label: "Claude Code", available: true }],
        defaultAgent: "claude",
      };
      const resume = vi.fn().mockResolvedValue({ sessionId: "resumed-1", sync: { state: "up-to-date" } });
      installPcApis([pcEntry([pcSession(new Date(Date.now() - 3 * 3_600_000).toISOString())])], {
        read: vi.fn().mockResolvedValue(null),
        resumePlan: vi.fn().mockResolvedValue(plan),
        resume,
      });
      const onResumed = vi.fn();
      render(<HomeDashboard {...baseProps()} onResumed={onResumed} />);
      fireEvent.click(await screen.findByRole("button", { name: /multi-cli-work/ }));
      fireEvent.click(await screen.findByRole("button", { name: "이 PC에서 이어받기" }));
      await waitFor(() => expect(onResumed).toHaveBeenCalledWith("resumed-1"));
      expect(resume).toHaveBeenCalledWith("token-1", "claude");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });
  });
});
