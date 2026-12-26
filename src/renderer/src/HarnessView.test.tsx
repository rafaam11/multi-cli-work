import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessComparison, HarnessEvent, HarnessState } from "@shared/harness/harness-view-types";
import type { QmdState } from "@shared/harness/qmd-types";
import { HarnessView } from "./HarnessView";

const step = (id: string, patch: object) => ({ id, section: "mcp", title: id, state: "ok", detail: "", actionable: false, manual: false, actions: [], ...patch });

const comparison = {
  token: "t1",
  source: "pc-b",
  steps: [
    step("mcp.docs.claude", { state: "missing", detail: "등록되어 있지 않습니다", actionable: true, actions: [{ kind: "command", summary: "claude mcp add --transport http --scope user docs https://example.com/mcp" }] }),
    step("mcp.team.claude", { state: "missing", manual: true, actions: [{ kind: "manual", summary: "직접 등록하세요" }] }),
    step("mcp.same.claude", {}),
  ],
  onlyHere: [{ id: "mcp.mine.claude", section: "mcp", title: "mcp.mine.claude" }],
  skipped: [{ section: "mcp", name: "local-svc", reason: "로컬 서비스" }],
} as unknown as HarnessComparison;

let state: HarnessState;
let emit: (event: HarnessEvent) => void;
let api: Record<string, ReturnType<typeof vi.fn>>;
let qmdState: QmdState;
let qmd: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  state = {
    driveReady: true,
    location: "G:\\내 드라이브\\_config\\multi-cli-work",
    publish: false,
    publishPaused: false,
    publishError: null,
    running: false,
    pcs: [
      { hostId: "pc-a", pcName: "집", updatedAt: "2026-12-27T00:00:00Z", stale: false, self: true },
      { hostId: "pc-b", pcName: "회사", updatedAt: "2026-12-01T00:00:00Z", stale: true, self: false },
      { hostId: "pc-c", pcName: "깨짐", updatedAt: null, stale: false, self: false, error: "깨졌습니다" },
    ],
  };
  qmdState = {
    supported: true, blocked: null, dir: "C:\\kb", settings: "ready", settingsProblem: null, canSave: false, installed: "none",
    running: false, steps: [], syncedAt: null, documents: null, outdated: false, review: null,
  };
  qmd = {
    state: vi.fn(async () => qmdState),
    install: vi.fn(async () => qmdState),
    control: vi.fn(async () => qmdState),
    preview: vi.fn(async () => ({ token: "p1", items: ["예약 작업 qmd-kb"] })),
    confirm: vi.fn(async () => qmdState),
  };
  api = {
    state: vi.fn(async () => state),
    preview: vi.fn(async () => ({ files: [{ path: "manifest/mcp.json", text: "올라갈 글" }], skipped: [] })),
    setPublish: vi.fn(async (publish: boolean) => (state = { ...state, publish, publishPaused: false })),
    compare: vi.fn(async () => comparison),
    apply: vi.fn(async () => ({ results: [], verify: [], cancelled: false })),
    cancel: vi.fn(async () => undefined),
    onEvent: vi.fn((listener: (event: HarnessEvent) => void) => {
      emit = listener;
      return () => undefined;
    }),
  };
  Object.defineProperty(window, "multiCliWork", { configurable: true, value: { harness: { ...api, qmd } } });
});
afterEach(cleanup);

describe("하네스 화면", () => {
  it("쓸 수 있는 다른 PC를 먼저 비교하고 차이만 보여 준다", async () => {
    render(<HarnessView onClose={vi.fn()} />);
    expect(await screen.findByText("차이 2개 · 전체 3개")).toBeTruthy();
    expect(api.compare).toHaveBeenCalledExactlyOnceWith("pc-b");
    expect(screen.getByRole("option", { name: "회사 (오래됨)" })).toBeTruthy();
    expect((screen.getByRole("option", { name: "깨짐 (읽을 수 없음)" }) as HTMLOptionElement).disabled).toBe(true);
    expect(screen.queryByText("mcp.same.claude")).toBeNull();
    fireEvent.click(screen.getByLabelText("차이만 보기"));
    expect(screen.getByText("mcp.same.claude")).toBeTruthy();
    expect(screen.getByText("이 PC에만 있는 항목 1개")).toBeTruthy();
    // 직접 할 것과 이 PC에만 있는 것은 고를 수 없다.
    expect(screen.getAllByRole("checkbox", { name: /선택$/ })).toHaveLength(1);
  });

  it("펼치면 실행할 명령이 보이고, 확인한 뒤 고른 것만 보낸다", async () => {
    render(<HarnessView onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "mcp.docs.claude" }));
    expect(screen.getByText(/claude mcp add --transport http/)).toBeTruthy();
    const apply = screen.getByRole("button", { name: "고른 0개 적용" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("mcp.docs.claude 선택"));
    fireEvent.click(screen.getByRole("button", { name: "고른 1개 적용" }));
    const confirm = screen.getByRole("dialog", { name: /적용할까요/ });
    expect(api.apply).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "적용" }));
    await waitFor(() => expect(api.apply).toHaveBeenCalledExactlyOnceWith("t1", ["mcp.docs.claude"]));
  });

  it("거절되면 이유를 남기고 다시 비교한다", async () => {
    api.apply!.mockRejectedValue(new Error("다시 비교하세요"));
    render(<HarnessView onClose={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("mcp.docs.claude 선택"));
    fireEvent.click(screen.getByRole("button", { name: "고른 1개 적용" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: /적용할까요/ })).getByRole("button", { name: "적용" }));
    await waitFor(() => expect(api.compare).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole("alert")).textContent).toContain("다시 비교하세요");
  });

  it("설치 중에는 진행 상황과 취소만 있고, 끝나면 결과와 직접 할 로그인을 보여 준다", async () => {
    render(<HarnessView onClose={vi.fn()} />);
    await screen.findByText("차이 2개 · 전체 3개");
    state = { ...state, running: true };
    await act(async () => {
      emit({ type: "state" });
      emit({ type: "run-start", total: 1 });
      emit({ type: "step-start", id: "mcp.docs.claude", index: 0, title: "docs" });
      emit({ type: "log", id: "mcp.docs.claude", stream: "stdout", line: "등록했습니다" });
    });
    expect(screen.getByText("1/1 docs")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /적용$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "설치 취소" }));
    expect(api.cancel).toHaveBeenCalledOnce();
    state = { ...state, running: false };
    await act(async () => {
      emit({ type: "run-done", result: { results: [{ id: "mcp.docs.claude", outcome: "done", after: "ok", detail: "" }], verify: [], cancelled: false } });
      emit({ type: "state" });
    });
    expect(screen.getByRole("region", { name: "적용 결과" }).textContent).toContain("Claude Code에서 /mcp");
    await waitFor(() => expect(api.compare).toHaveBeenCalledTimes(2));
  });

  it("Drive가 바뀌어 멈췄으면 위치와 함께 알리고, 내용을 보여 준 뒤에만 다시 켠다", async () => {
    state = { ...state, publish: true, publishPaused: true };
    render(<HarnessView onClose={vi.fn()} />);
    expect(await screen.findByText(/^Drive 위치: G:/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("이 PC 목록을 Drive에 올리기"));
    expect(screen.queryByRole("button", { name: "끄고 지우기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "내용 보고 다시 켜기" }));
    expect(await screen.findByText("올라갈 글")).toBeTruthy();
    expect(api.setPublish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "올리기 켜기" }));
    await waitFor(() => expect(api.setPublish).toHaveBeenCalledWith(true, false));
    await waitFor(() => expect(screen.queryByRole("button", { name: "내용 보고 다시 켜기" })).toBeNull());
  });

  it("올리기는 내용을 보여 준 뒤에만 켜지고, 끌 때 지울지 묻는다", async () => {
    render(<HarnessView onClose={vi.fn()} />);
    const toggle = await screen.findByLabelText("이 PC 목록을 Drive에 올리기");
    await screen.findByText("차이 2개 · 전체 3개");
    fireEvent.click(toggle);
    expect(await screen.findByText("올라갈 글")).toBeTruthy();
    expect(api.setPublish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "올리기 켜기" }));
    await waitFor(() => expect(api.setPublish).toHaveBeenCalledWith(true, false));
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "끄고 지우기" }));
    await waitFor(() => expect(api.setPublish).toHaveBeenLastCalledWith(false, true));
  });
});

describe("내 문서 검색", () => {
  const button = (name: string) => screen.queryByRole("button", { name, hidden: true }) as HTMLButtonElement | null;

  it("구분을 정하지 않은 PC에서는 이유를 보여 주고 설치를 막는다", async () => {
    qmdState = { ...qmdState, blocked: "이 PC가 개인 PC인지 정하지 않았습니다." };
    render(<HarnessView onClose={vi.fn()} />);
    expect(await screen.findByText("이 PC가 개인 PC인지 정하지 않았습니다.")).toBeTruthy();
    expect(button("설치")!.disabled).toBe(true);
  });

  it("제외된 문서가 많으면 이유별 개수를 보여 주고, 확인한 지문으로 이어서 설치한다", async () => {
    qmdState = { ...qmdState, installed: "partial", review: { token: "r1", kept: 6, excluded: 4, reasons: [{ why: "낱말 x", count: 4 }] } };
    render(<HarnessView onClose={vi.fn()} />);
    expect(await screen.findByText(/10개 중 4개\(40%\)/)).toBeTruthy();
    expect(screen.getByText("낱말 x: 4개")).toBeTruthy();
    await waitFor(() => expect(button("확인했고 이어서 설치")!.disabled).toBe(false));
    fireEvent.click(button("확인했고 이어서 설치")!);
    await waitFor(() => expect(qmd.install).toHaveBeenCalledExactlyOnceWith("r1"));
  });

  it("지울 항목을 먼저 보여 주고, 누른 뒤에만 지운다", async () => {
    qmdState = { ...qmdState, installed: "full", running: true };
    render(<HarnessView onClose={vi.fn()} />);
    await waitFor(() => expect(button("제거")?.disabled).toBe(false));
    fireEvent.click(button("제거")!);
    expect(await screen.findByText("예약 작업 qmd-kb")).toBeTruthy();
    expect(qmd.confirm).not.toHaveBeenCalled();
    fireEvent.click(button("지우기")!);
    await waitFor(() => expect(qmd.confirm).toHaveBeenCalledExactlyOnceWith("uninstall", "p1"));
  });
});
