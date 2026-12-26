import type { AgentView } from "@shared/agent-types";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MultiCliWorkApi } from "@shared/api-types";
import type { DriveStatus } from "@shared/cross-pc-types";
import { DEFAULT_SETTINGS, type AppSettings } from "@shared/settings-types";
import { SettingsDialog } from "./SettingsDialog";

const DEFAULT_CATEGORIES = DEFAULT_SETTINGS.projects.categories;

function categoryRows() {
  return within(screen.getByRole("list", { name: "구분 목록" })).getAllByRole("listitem");
}

const update = vi.fn().mockResolvedValue(DEFAULT_SETTINGS);
const linear = {
  status: vi.fn(),
  setKey: vi.fn(),
  clearKey: vi.fn(),
};

beforeEach(() => {
  update.mockClear();
  linear.status.mockReset().mockResolvedValue({ configured: false, encryptionAvailable: true, lastError: null });
  linear.setKey.mockReset().mockResolvedValue({ configured: true, encryptionAvailable: true, lastError: null });
  linear.clearKey.mockReset().mockResolvedValue({ configured: false, encryptionAvailable: true, lastError: null });
  window.multiCliWork = {
    settings: { get: vi.fn().mockResolvedValue(DEFAULT_SETTINGS), update, onChange: vi.fn(() => () => undefined) },
    linear,
    remote: {
      status: vi.fn().mockResolvedValue({ state: "off", url: null, port: 47821, message: null }),
      issuePairingCode: vi.fn(),
      listDevices: vi.fn().mockResolvedValue([]),
      revokeDevice: vi.fn(),
    },
    remoteHosts: { list: vi.fn().mockResolvedValue([]), onChanged: vi.fn(() => () => undefined) },
  } as unknown as MultiCliWorkApi;
});

afterEach(cleanup);

describe("SettingsDialog", () => {
  it("일반 탭에서 트레이·자동 재개·업데이트 확인이 부분 패치로 저장된다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByLabelText("창을 닫으면 트레이에 남기기"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { closeToTray: false } }));
    fireEvent.click(screen.getByLabelText("애니메이션 줄이기"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { reduceMotion: true } }));
  });

  it("비서 우편함 보기를 끄고, 폴더를 고르거나 자동으로 되돌린다", async () => {
    const assistants = {
      chooseFolder: vi.fn().mockRejectedValueOnce(new Error("고를 수 없는 폴더입니다")).mockResolvedValue(undefined),
      clearFolder: vi.fn(async () => undefined),
    };
    Object.assign(window.multiCliWork, { assistants });
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.getByText("이 PC의 Drive에서 자동으로 찾기")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "비서 우편함 폴더 자동으로" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "비서 우편함 폴더 지정" }));
    expect(await screen.findByText(/고를 수 없는 폴더입니다/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/^PC에서 할 일/));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { assistantMailbox: false } }));

    cleanup();
    const general = { ...DEFAULT_SETTINGS.general, assistantMailboxDir: "D:\\mail" };
    render(<SettingsDialog settings={{ ...DEFAULT_SETTINGS, general }} onClose={() => undefined} />);
    expect(screen.getByText("D:\\mail")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "비서 우편함 폴더 자동으로" }));
    expect(assistants.clearFolder).toHaveBeenCalled();

    cleanup();
    render(<SettingsDialog settings={{ ...DEFAULT_SETTINGS, general: { ...general, assistantMailbox: false } }} onClose={() => undefined} />);
    expect(screen.queryByText("D:\\mail")).not.toBeInTheDocument();
  });

  it("없앤 비서 화면의 설정을 보이지 않는다", () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.queryByLabelText("피클 대화창 주소")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "알림" }));
    expect(screen.queryByLabelText("비서가 막히거나 나를 기다릴 때")).not.toBeInTheDocument();
  });

  it("CLI를 하나씩 또는 모두 업데이트하고, 설치되지 않은 것은 누를 수 없다", () => {
    const onStartTool = vi.fn();
    const agents = [
      { id: "claude", label: "Claude Code", available: true },
      { id: "codex", label: "Codex", available: false },
    ] as AgentView[];
    render(<SettingsDialog settings={DEFAULT_SETTINGS} agents={agents} onStartTool={onStartTool} onClose={() => undefined} />);
    expect(screen.getByRole("button", { name: "Codex 업데이트" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "CLI 모두 업데이트" }));
    expect(onStartTool).toHaveBeenCalledWith("all-update");
  });

  it("알림 탭의 구독 사용량 아래에 이력을 보인다", () => {
    Object.assign(window.multiCliWork, { usage: { history: vi.fn(async () => ({ samples: [] })) } });
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "알림" }));
    expect(screen.getByRole("region", { name: "사용량 이력" })).toBeInTheDocument();
  });

  it("알림 탭에서 방해 금지 시간대를 켜고 시각을 바꾼다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "알림" }));

    expect(screen.getByLabelText("방해 금지 시작")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("방해 금지 시간"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ notifications: { quietHours: { enabled: true } } }));

    cleanup();
    const quiet = {
      ...DEFAULT_SETTINGS,
      notifications: { ...DEFAULT_SETTINGS.notifications, quietHours: { enabled: true, start: "22:00", end: "08:00" } },
    };
    render(<SettingsDialog settings={quiet} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "알림" }));
    fireEvent.change(screen.getByLabelText("방해 금지 끝"), { target: { value: "07:30" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ notifications: { quietHours: { end: "07:30" } } }));
  });

  it("알림을 1시간 끄고, 꺼져 있으면 언제까지인지 말하며 다시 켤 수 있다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "알림" }));
    fireEvent.click(screen.getByRole("button", { name: "1시간 끄기" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ notifications: { snoozedUntil: expect.any(String) } }),
    );
    const until = Date.parse(update.mock.calls.at(-1)![0].notifications.snoozedUntil);
    expect(until - Date.now()).toBeGreaterThan(59 * 60_000);

    cleanup();
    const snoozed = {
      ...DEFAULT_SETTINGS,
      notifications: { ...DEFAULT_SETTINGS.notifications, snoozedUntil: new Date(Date.now() + 30 * 60_000).toISOString() },
    };
    render(<SettingsDialog settings={snoozed} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "알림" }));
    expect(screen.getByText(/까지 알림을 끕니다/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 켜기" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ notifications: { snoozedUntil: null } }));
  });

  it("창 불러오기 단축키를 눌러 지정하고, 수식어 없는 키는 받지 않으며, 해제할 수 있다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.getByLabelText("창 불러오기 단축키 값")).toHaveTextContent("없음");
    fireEvent.click(screen.getByRole("button", { name: "키 지정" }));

    fireEvent.keyDown(window, { key: "m" });
    expect(await screen.findByText("전역 단축키에는 Ctrl이나 Alt가 필요합니다")).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "m", ctrlKey: true, altKey: true });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { summonShortcut: "Ctrl+Alt+M" } }));

    cleanup();
    const bound = { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, summonShortcut: "Ctrl+Alt+M" } };
    render(<SettingsDialog settings={bound} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "해제" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { summonShortcut: null } }));
  });

  it("저장이 거부되면 main이 준 사유를 그대로 보여 준다", async () => {
    update.mockRejectedValueOnce(
      new Error("Error invoking remote method 'settings:update': Error: Ctrl+Alt+T는 다른 프로그램이 이미 쓰고 있어 등록할 수 없습니다"),
    );
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByLabelText("창을 닫으면 트레이에 남기기"));
    expect(await screen.findByText(/다른 프로그램이 이미 쓰고 있어/)).toBeInTheDocument();
  });

  it("일반 탭에서 테마를 고른다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.getByLabelText("테마")).toHaveValue("dark");
    fireEvent.change(screen.getByLabelText("테마"), { target: { value: "system" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appearance: { theme: "system" } }));
  });

  it("Claude Code 화면이 앱 테마를 따라가는 것을 끌 수 있다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    const toggle = screen.getByLabelText("Claude Code 화면도 앱 테마 따라가기 — 새로 시작하는 세션부터");
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appearance: { claudeTheme: false } }));
  });
  it("시각 효과와 화면 밀도를 저장하고 검색으로 다른 분류를 연다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText("시각 효과 · 즉시 적용"), { target: { value: "minimal" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appearance: { effects: "minimal" } }));
    fireEvent.change(screen.getByLabelText("화면 밀도 · 즉시 적용"), { target: { value: "compact" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ appearance: { density: "compact" } }));
    fireEvent.change(screen.getByRole("searchbox", { name: "설정 검색어" }), { target: { value: "font" } });
    fireEvent.click(screen.getByRole("button", { name: /터미널 글꼴/ }));
    expect(screen.getByLabelText("글꼴")).toBeInTheDocument();
  });

  it("적용되지 않는 언어 선택은 보여 주지 않는다", () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.queryByLabelText("언어")).not.toBeInTheDocument();
    expect(screen.queryByText(/다음 버전에서 적용/)).not.toBeInTheDocument();
  });

  it("터미널 탭의 글꼴 크기 변경이 저장되고, 범위 밖 값은 보내지 않는다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "터미널" }));
    const fontSize = screen.getByLabelText("글꼴 크기");
    fireEvent.change(fontSize, { target: { value: "16" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ terminal: { fontSize: 16 } }));
    update.mockClear();
    fireEvent.change(fontSize, { target: { value: "99" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(update).not.toHaveBeenCalled();
  });

  it("알림 탭에서 마스터·상태별 토글이 저장된다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "알림" }));
    fireEvent.click(screen.getByLabelText("데스크톱 알림"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ notifications: { desktop: false } }));
    fireEvent.click(screen.getByLabelText("종료"));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ notifications: { statuses: { exited: true } } }),
    );
  });

  it("ESC와 바깥 클릭이 닫는다", () => {
    const onClose = vi.fn();
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(document.querySelector(".modal-backdrop")!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("프로젝트 탭", () => {
  function openProjects(settings = DEFAULT_SETTINGS) {
    render(<SettingsDialog settings={settings} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "프로젝트" }));
  }

  it("기본 목록 4행을 순서대로 보여주고, 첫 행의 색이 선택돼 있다", () => {
    openProjects();
    const list = screen.getByRole("list", { name: "구분 목록" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(screen.getByLabelText("구분 1 이름")).toHaveValue("업무");
    const swatches = within(rows[0]!).getByRole("radiogroup", { name: "업무 색" });
    expect(within(swatches).getByRole("radio", { name: "색 1" })).toHaveAttribute("aria-checked", "true");
  });

  it("색을 클릭하면 그 행만 바뀐 전체 목록을 즉시 저장한다", async () => {
    openProjects();
    const firstRow = screen.getAllByRole("listitem")[0]!;
    fireEvent.click(within(firstRow).getByRole("radio", { name: "색 6" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        projects: { categories: [{ name: "업무", color: 6 }, ...DEFAULT_CATEGORIES.slice(1)] },
      }),
    );
  });

  it("위로 버튼이 항목 순서를 바꾼다", async () => {
    openProjects();
    fireEvent.click(screen.getByRole("button", { name: "개인 위로" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const sent = update.mock.calls.at(-1)![0];
    expect(sent.projects.categories[0].name).toBe("개인");
    expect(screen.getByLabelText("구분 1 이름")).toHaveValue("개인");
  });

  it("하나만 남으면 삭제가 비활성화된다", async () => {
    openProjects();
    fireEvent.click(screen.getByRole("button", { name: "개인 삭제" }));
    fireEvent.click(screen.getByRole("button", { name: "연구 삭제" }));
    fireEvent.click(screen.getByRole("button", { name: "기타 삭제" }));
    await waitFor(() => expect(categoryRows()).toHaveLength(1));
    expect(screen.getByRole("button", { name: "업무 삭제" })).toBeDisabled();
  });

  it("구분 추가는 새 구분을 끝에 붙이고 그 입력에 포커스한다", () => {
    openProjects();
    fireEvent.click(screen.getByRole("button", { name: "구분 추가" }));
    expect(categoryRows()).toHaveLength(5);
    const newInput = screen.getByLabelText("구분 5 이름");
    expect(newInput).toHaveValue("새 구분");
    expect(newInput).toHaveFocus();
  });

  it("이름은 blur에서만 저장되고, 빈 값 blur는 저장 없이 원복한다", async () => {
    openProjects();
    const input = screen.getByLabelText("구분 1 이름");
    fireEvent.change(input, { target: { value: "영업" } });
    expect(update).not.toHaveBeenCalled();
    fireEvent.blur(input);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        projects: { categories: [{ name: "영업", color: 1 }, ...DEFAULT_CATEGORIES.slice(1)] },
      }),
    );
    update.mockClear();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(update).not.toHaveBeenCalled();
    expect(input).toHaveValue("영업");
  });

  it("기본 구분 선택이 즉시 저장된다", async () => {
    openProjects();
    fireEvent.change(screen.getByLabelText("기본 구분"), { target: { value: "연구" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ projects: { defaultCategory: "연구" } }));
  });

  it("기본 구분을 지우면 목록만 보내고, 화면은 첫 항목을 새 기본 구분으로 보여준다", async () => {
    openProjects(); // 기본 구분은 DEFAULT_SETTINGS 기준 "기타"(4번째 행)
    fireEvent.click(screen.getByRole("button", { name: "기타 삭제" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        projects: { categories: DEFAULT_CATEGORIES.slice(0, 3) },
      }),
    );
    expect(screen.getByLabelText("기본 구분")).toHaveValue("업무");
  });

  it("기본 구분의 이름을 바꾸면 한 패치에 목록과 새 기본 구분을 함께 보낸다", async () => {
    openProjects();
    const input = screen.getByLabelText("구분 4 이름"); // "기타" — 기본 구분
    fireEvent.change(input, { target: { value: "잡무" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        projects: {
          categories: [...DEFAULT_CATEGORIES.slice(0, 3), { name: "잡무", color: 5 }],
          defaultCategory: "잡무",
        },
      }),
    );
    expect(screen.getByLabelText("기본 구분")).toHaveValue("잡무");
  });

  it("Enter는 이름을 커밋하고, 조합 중 Enter는 무시한다", async () => {
    openProjects();
    const input = screen.getByLabelText("구분 1 이름");
    input.focus(); // blur()는 실제로 포커스된 엘리먼트에서만 이벤트를 낸다
    fireEvent.change(input, { target: { value: "영업" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(update).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        projects: { categories: [{ name: "영업", color: 1 }, ...DEFAULT_CATEGORIES.slice(1)] },
      }),
    );
  });
});

describe("원격 탭", () => {
  it("원격 접속 설정을 보여 준다", async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "원격" }));
    expect(screen.getByLabelText("원격 접속 허용")).not.toBeChecked();
    expect(await screen.findByText("꺼짐")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "다른 PC에 접속" })).toBeInTheDocument();
  });

  it("처음부터 원격 탭으로 열 수 있다", () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} initialTab="mobile" onClose={() => undefined} />);
    expect(screen.getByLabelText("원격 접속 허용")).toBeInTheDocument();
  });
});

describe("Linear 탭", () => {
  async function openLinear() {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Linear" }));
    await waitFor(() => expect(linear.status).toHaveBeenCalled());
  }

  it("saves a Linear key and shows 설정됨", async () => {
    await openLinear();
    expect(await screen.findByText("설정되지 않음")).toBeInTheDocument();
    const input = document.getElementById("settings-linear-key") as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "  lin_api_supersecret  " } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(linear.setKey).toHaveBeenCalledWith("lin_api_supersecret"));
    expect(await screen.findByText("설정됨")).toBeInTheDocument();
    expect(input.value).toBe("");
    expect(document.body.innerHTML).not.toContain("lin_api_supersecret");
  });

  it("shows lastError from status", async () => {
    linear.status.mockResolvedValue({ configured: true, encryptionAvailable: true, lastError: "Linear API 키가 거부됐습니다" });
    await openLinear();
    expect(await screen.findByText(/Linear API 키가 거부됐습니다/)).toBeInTheDocument();
  });

  it("toggles linearBrief and linearRecordReminder", async () => {
    linear.status.mockResolvedValue({ configured: true, encryptionAvailable: true, lastError: null });
    await openLinear();
    await screen.findByText("설정됨");
    fireEvent.click(screen.getByLabelText("브리프에 Linear 맥락 싣기"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { linearBrief: false } }));
    fireEvent.click(screen.getByLabelText("커밋 후 기록 리마인드(Claude)"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ general: { linearRecordReminder: false } }));
  });

  it("disables both toggles without a key", async () => {
    await openLinear();
    await screen.findByText("설정되지 않음");
    expect(screen.getByLabelText("브리프에 Linear 맥락 싣기")).toBeDisabled();
    expect(screen.getByLabelText("커밋 후 기록 리마인드(Claude)")).toBeDisabled();
  });
});

describe("노션 탭", () => {
  it("is gone from the tab list", () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.queryByRole("button", { name: "노션" })).toBeNull();
  });
});

describe("팀 프리셋 탭", () => {
  it("is gone from the tab list and from settings search", () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    expect(screen.queryByRole("button", { name: "팀 프리셋" })).toBeNull();
    expect(screen.queryByText("팀 프리셋")).toBeNull();
  });
});

describe("파일 탭", () => {
  function openFiles(settings = DEFAULT_SETTINGS) {
    render(<SettingsDialog settings={settings} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "파일" }));
  }

  it("기본 열기는 연결 프로그램에서 시작하고, 바꾸면 부분 패치로 저장된다", async () => {
    openFiles();
    const select = screen.getByLabelText("기본 열기");
    expect(select).toHaveValue("os");
    fireEvent.change(select, { target: { value: "in-app" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ files: { defaultOpenWith: "in-app" } }));
  });

  it("미지원 파일 자동 전환 토글이 부분 패치로 저장된다", async () => {
    openFiles();
    fireEvent.click(screen.getByLabelText("인앱으로 열 때 미리보기를 지원하지 않는 파일은 연결 프로그램으로 열기"));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ files: { unsupportedOpensWithOs: false } }),
    );
  });

  it("확장자를 추가하면 기존 맵에 더해 통째로 저장한다", async () => {
    openFiles({ ...DEFAULT_SETTINGS, files: { defaultOpenWith: "os", openWith: { md: "os" }, unsupportedOpensWithOs: true, compactFolders: true } });
    fireEvent.change(screen.getByPlaceholderText("예: pdf"), { target: { value: "PDF" } });
    fireEvent.click(screen.getByRole("button", { name: "추가" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ files: { openWith: { md: "os", pdf: "os" } } }),
    );
  });

  it("잘못된 확장자는 추가 버튼을 비활성화한다", () => {
    openFiles();
    fireEvent.change(screen.getByPlaceholderText("예: pdf"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "추가" })).toBeDisabled();
  });

  it("기존 확장자의 동작을 바꾸거나 삭제할 수 있다", async () => {
    openFiles({ ...DEFAULT_SETTINGS, files: { defaultOpenWith: "os", openWith: { md: "os" }, unsupportedOpensWithOs: true, compactFolders: true } });
    fireEvent.change(screen.getByLabelText(".md 여는 방법"), { target: { value: "vscode" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ files: { openWith: { md: "vscode" } } }));

    update.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ files: { openWith: {} } }));
  });
});

describe("단축키 탭", () => {
  function openKeybindings(settings = DEFAULT_SETTINGS) {
    render(<SettingsDialog settings={settings} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "단축키" }));
  }

  it("카테고리별 목록과 현재 키를 보여주고, 고정 액션에는 변경 버튼이 없다", () => {
    openKeybindings();
    expect(screen.getByText("빠른 열기")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+P")).toBeInTheDocument();
    expect(screen.getByText("슬롯 1 포커스")).toBeInTheDocument();
    const pasteRow = screen.getByText("붙여넣기").closest(".settings-key-row")! as HTMLElement;
    expect(within(pasteRow).getByText("고정")).toBeInTheDocument();
    expect(within(pasteRow).queryByRole("button", { name: "키 변경" })).toBeNull();
  });

  it("키 캡처가 다음 입력을 오버라이드로 저장하고, 기본값 선택은 오버라이드를 지운다", async () => {
    openKeybindings();
    const row = screen.getByText("빠른 열기").closest(".settings-key-row")! as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "키 변경" }));
    expect(document.querySelector("[data-key-capture]")).not.toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ keybindings: { "view.quick-open": "Ctrl+K" } }));
  });

  it("수식어 없는 단독 문자는 거부하고 캡처를 유지한다", async () => {
    openKeybindings();
    const row = screen.getByText("빠른 열기").closest(".settings-key-row")! as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "키 변경" }));
    fireEvent.keyDown(window, { key: "a" });
    expect(update).not.toHaveBeenCalled();
    expect(document.querySelector("[data-key-capture]")).not.toBeNull(); // 계속 캡처 중
  });

  it("충돌 시 기존 바인딩 해제를 물어보고, 확인하면 둘 다 반영한다", async () => {
    openKeybindings();
    const row = screen.getByText("새로고침").closest(".settings-key-row")! as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "키 변경" }));
    fireEvent.keyDown(window, { key: "p", ctrlKey: true }); // 빠른 열기의 Ctrl+P와 충돌
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("빠른 열기"); // 충돌 안내
    fireEvent.click(screen.getByRole("button", { name: "기존 바인딩 해제" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        keybindings: { "session.refresh": "Ctrl+P", "view.quick-open": null },
      }),
    );
  });

  it("고정 키(Ctrl+V 등)와의 충돌은 거부한다", async () => {
    openKeybindings();
    const row = screen.getByText("새로고침").closest(".settings-key-row")! as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "키 변경" }));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    expect(await screen.findByText(/고정 키입니다/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("모두 초기화는 빈 오버라이드 맵을 저장한다", async () => {
    openKeybindings({ ...DEFAULT_SETTINGS, keybindings: { "view.quick-open": "Ctrl+K" } });
    fireEvent.click(screen.getByRole("button", { name: "모두 초기화" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ keybindings: {} }));
  });
});

/**
 * 이 탭에는 지금까지 테스트가 없었다 — 문구가 v2 어휘로 바뀌는 지점이라 여기서 못박는다.
 * `WorkspaceSettings`는 내부 컴포넌트이므로 대화상자를 띄워 탭을 눌러 들어간다.
 */
describe("워크스페이스 탭", () => {
  const prjShell = (key: string, title: string, groupLabel: string) => ({
    root: "C:\\work",
    ref: `projects/${key}`,
    channel: "projects",
    shell: key,
    groupLabel,
    topics: [],
    title,
    status: "active",
    mode: "continuous",
    archived: false,
    path: `C:\\work\\projects\\${key}`,
    repos: [],
    externalPaths: [],
    data: [],
    drivePath: null,
    wikiPath: null,
  });

  const snapshotOf = (warnings: string[] = []) => ({
    registry: {
      schemaVersion: 1,
      updatedAt: "2026-09-21T00:00:00.000Z",
      roots: [{ work: "C:\\work", dev: "C:\\dev", data: "C:\\data", label: "work-root" }],
      shellLinks: [],
    },
    shells: [
      prjShell("PRJ-0017-secondbrain", "세컨드브레인", "개인"),
      prjShell("PRJ-0006-vsp", "가상수술계획", "병원 공동연구"),
    ],
    repoOwners: {},
    warnings,
  });

  const list = vi.fn();
  const sync = vi.fn();

  beforeEach(() => {
    list.mockReset().mockResolvedValue(snapshotOf());
    sync.mockReset().mockResolvedValue({ workspace: snapshotOf(), workProjects: null });
    window.multiCliWork = {
      ...window.multiCliWork,
      workspace: { list, add: vi.fn(), remove: vi.fn(), sync },
    } as unknown as MultiCliWorkApi;
  });

  const openTab = async () => {
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "워크스페이스" }));
    await waitFor(() => expect(list).toHaveBeenCalled());
  };

  it("루트 한 줄에 dev·data와 프로젝트 수를 적는다", async () => {
    await openTab();
    await waitFor(() => expect(screen.getByText(/프로젝트 2개/)).toBeInTheDocument());
    expect(screen.queryByText(/셸 2개/)).toBeNull();
  });

  it("다시 읽기 알림이 프로젝트 어휘를 쓴다", async () => {
    await openTab();
    fireEvent.click(screen.getByRole("button", { name: "다시 읽기" }));
    await waitFor(() => expect(screen.getByText("프로젝트를 다시 읽었습니다")).toBeInTheDocument());
  });

  it("스캔 경고를 그대로 보여 준다", async () => {
    list.mockResolvedValue(
      snapshotOf(["[project-key] projects/not-a-key: 프로젝트 키 규약 위반(PRJ-####-slug)"]),
    );
    await openTab();
    await waitFor(() =>
      expect(
        screen.getByText("[project-key] projects/not-a-key: 프로젝트 키 규약 위반(PRJ-####-slug)"),
      ).toBeInTheDocument(),
    );
  });
});

describe("구분 코드", () => {
  const CODED = {
    ...DEFAULT_SETTINGS,
    projects: {
      categories: [
        { name: "기타", color: 5, code: "Z" },
        { name: "정부과제", color: 1, code: "G" },
        { name: "미분류", color: 2 },
      ],
      defaultCategory: "기타",
      folderTemplates: [],
    },
  };

  function openProjects() {
    render(<SettingsDialog settings={CODED} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "프로젝트" }));
  }

  it("코드는 대문자로 저장하고, 겹치거나 글자가 아니면 저장하지 않고 이유를 보인다", async () => {
    openProjects();
    fireEvent.change(screen.getByLabelText("구분 3 코드"), { target: { value: "r" } });
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({
        projects: { categories: [CODED.projects.categories[0], CODED.projects.categories[1], { name: "미분류", color: 2, code: "R" }] },
      }),
    );
    update.mockClear();
    fireEvent.change(screen.getByLabelText("구분 3 코드"), { target: { value: "G" } });
    expect(screen.getByRole("alert")).toHaveTextContent("코드 G는 이미 다른 구분이 쓰고 있습니다");
    fireEvent.change(screen.getByLabelText("구분 3 코드"), { target: { value: "1" } });
    expect(screen.getByRole("alert")).toHaveTextContent("영문 대문자 한 글자");
    expect(update).not.toHaveBeenCalled();
  });

  it("코드순 정렬은 코드 알파벳순으로 두고 코드 없는 구분을 뒤에 둔다", async () => {
    openProjects();
    fireEvent.click(screen.getByRole("button", { name: "코드순 정렬" }));
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({
        projects: {
          categories: [
            { name: "정부과제", color: 1, code: "G" },
            { name: "기타", color: 5, code: "Z" },
            { name: "미분류", color: 2 },
          ],
        },
      }),
    );
  });
});

describe("PC · 프로필 탭", () => {
  const noRoots = { dev: null, data: null, work: null, drive: null };
  const info = {
    configured: { ...noRoots, dev: "D:\\dev" },
    detected: { ...noRoots, dev: "C:\\dev", drive: "G:\\내 드라이브" },
    effective: { ...noRoots, dev: "D:\\dev", drive: "G:\\내 드라이브" },
    driveKind: { configured: null, effective: "gdrive" as const },
    home: "C:\\Users\\u",
  };

  function install(opts: { drive?: DriveStatus; settings?: AppSettings; withHandoff?: boolean } = {}) {
    const pcRoots = {
      get: vi.fn().mockResolvedValue(info),
      redetect: vi.fn().mockResolvedValue(info),
      choose: vi.fn().mockResolvedValue(null),
      clear: vi.fn().mockResolvedValue({ ...info, configured: noRoots, effective: { ...info.effective, dev: "C:\\dev" } }),
      setDriveKind: vi.fn().mockResolvedValue({ ...info, driveKind: { configured: "nas", effective: "nas" } }),
    };
    const profile = {
      defaultPath: vi.fn().mockResolvedValue("G:\\내 드라이브\\_config\\multi-cli-work\\profile.json"),
      export: vi.fn().mockResolvedValue({ path: "G:\\내 드라이브\\_config\\multi-cli-work\\profile.json", folderCount: 5, workProjectCount: 3 }),
      preview: vi.fn().mockResolvedValue({
        path: "p.json",
        exportedAt: "2026-10-15T01:02:00.000Z",
        exportedFrom: "OFFICE-DESKTOP",
        settingsChanged: ["projects", "appearance"],
        workProjects: [
          { name: "R_DOTORI", action: "update" },
          { name: "G_전략연구과제", action: "add" },
        ],
        folders: [
          { path: "dev/multi-cli-work", resolvedPath: "D:\\dev\\multi-cli-work", action: "exists" },
          { path: "dev/dotori_rcs", resolvedPath: "D:\\dev\\dotori_rcs", action: "missing" },
        ],
      }),
      apply: vi.fn().mockResolvedValue({ addedWorkProjects: 1, updatedWorkProjects: 1, addedFolders: 0, missingFolders: ["dev/dotori_rcs"], backupDir: "C:\\bak" }),
    };
    let changed: () => void = () => undefined;
    const handoff = {
      driveStatus: vi.fn().mockResolvedValue(opts.drive ?? driveStatus()),
      onDriveStatusChanged: vi.fn((listener: () => void) => {
        changed = listener;
        return () => undefined;
      }),
      clearOwn: vi.fn().mockResolvedValue(driveStatus({ state: "off" })),
    };
    Object.assign(window.multiCliWork, { pcRoots, profile });
    if (opts.withHandoff) Object.assign(window.multiCliWork, { handoff });
    render(<SettingsDialog settings={opts.settings ?? DEFAULT_SETTINGS} onClose={() => undefined} initialTab="pc" />);
    return { pcRoots, profile, handoff, fireChanged: () => changed() };
  }

  function driveStatus(patch: Partial<DriveStatus> = {}): DriveStatus {
    return {
      state: "ok",
      base: "G:\\내 드라이브\\_handoff",
      hostId: "host-1",
      pcName: "OFFICE-DESKTOP",
      lastPublishedAt: null,
      lastError: null,
      ...patch,
    };
  }

  const hhmm = (date: Date) =>
    `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const withHandoff = (patch: Partial<AppSettings["handoff"]>): AppSettings => ({
    ...DEFAULT_SETTINGS,
    handoff: { ...DEFAULT_SETTINGS.handoff, ...patch },
  });

  it("saves the PC name on blur and on Enter", async () => {
    install({ withHandoff: true });
    const input = await screen.findByRole("textbox", { name: "PC 이름" });
    expect(input).toHaveAttribute("maxLength", "40");
    await waitFor(() => expect(input).toHaveAttribute("placeholder", "OFFICE-DESKTOP"));

    fireEvent.change(input, { target: { value: " 사무실 " } });
    fireEvent.blur(input);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ handoff: { pcName: "사무실" } }));

    update.mockClear();
    fireEvent.change(input, { target: { value: "집" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ handoff: { pcName: "집" } }));

    update.mockClear();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(update).not.toHaveBeenCalled();
  });

  it("patches the two handoff toggles", async () => {
    install({ withHandoff: true });
    fireEvent.click(await screen.findByLabelText("턴 기록"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ handoff: { turnRecord: false } }));
    fireEvent.click(screen.getByLabelText("Drive 발행"));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ handoff: { publish: false } }));
    expect(
      screen.getByText("끄면 새로 여는 세션부터 기록하지 않습니다. 이미 열린 세션은 닫을 때까지 기록합니다."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "마지막 요청·답변 발췌와 브랜치·변경 파일 경로가 Drive에 올라갑니다. 답변에 회사 코드가 섞일 수 있습니다. 업무 프로젝트 상세에서 프로젝트마다 발행에서 뺄 수 있습니다(지금 0개).",
      ),
    ).toBeInTheDocument();
  });

  it("words the four Drive states", async () => {
    const at = new Date(2026, 11, 1, 18, 40);
    const { handoff } = install({ withHandoff: true, drive: driveStatus({ lastPublishedAt: at.toISOString() }) });
    expect(await screen.findByText(`G:\\내 드라이브\\_handoff · 마지막 발행 ${hhmm(at)}`)).toBeInTheDocument();
    cleanup();

    handoff.driveStatus.mockResolvedValue(driveStatus());
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} initialTab="pc" />);
    expect(await screen.findByText("G:\\내 드라이브\\_handoff · 발행 대기 중")).toBeInTheDocument();
    cleanup();

    handoff.driveStatus.mockResolvedValue(driveStatus({ state: "off" }));
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} initialTab="pc" />);
    expect(await screen.findByText("발행 꺼짐")).toBeInTheDocument();
    cleanup();

    handoff.driveStatus.mockResolvedValue(driveStatus({ state: "drive-missing", base: null }));
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} initialTab="pc" />);
    expect(
      await screen.findByText("Drive를 찾지 못했습니다. 위에서 Drive 루트를 지정하거나 '다시 찾기'를 누르세요."),
    ).toBeInTheDocument();
    cleanup();

    handoff.driveStatus.mockResolvedValue(
      driveStatus({ state: "write-failed", lastError: "EACCES", lastPublishedAt: at.toISOString() }),
    );
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} initialTab="pc" />);
    expect(await screen.findByText(`쓰기 실패: EACCES · 마지막 발행 ${hhmm(at)}`)).toBeInTheDocument();
    cleanup();

    handoff.driveStatus.mockResolvedValue(driveStatus({ state: "write-failed", lastError: "EACCES" }));
    render(<SettingsDialog settings={DEFAULT_SETTINGS} onClose={() => undefined} initialTab="pc" />);
    expect(await screen.findByText("쓰기 실패: EACCES")).toBeInTheDocument();
  });

  it("updates the status line on drive-status-changed", async () => {
    const { handoff, fireChanged } = install({ withHandoff: true, drive: driveStatus({ state: "off" }) });
    expect(await screen.findByText("발행 꺼짐")).toBeInTheDocument();
    handoff.driveStatus.mockResolvedValue(driveStatus({ state: "drive-missing", base: null }));
    fireChanged();
    expect(
      await screen.findByText("Drive를 찾지 못했습니다. 위에서 Drive 루트를 지정하거나 '다시 찾기'를 누르세요."),
    ).toBeInTheDocument();
  });

  it("disables clearing while publishing", async () => {
    install({ withHandoff: true, settings: withHandoff({ publish: true }) });
    expect(await screen.findByRole("button", { name: "이 PC 기록 지우기" })).toBeDisabled();
  });

  it("disables clearing without a host id", async () => {
    install({
      withHandoff: true,
      settings: withHandoff({ publish: false }),
      drive: driveStatus({ state: "off", hostId: null }),
    });
    await screen.findByText("발행 꺼짐");
    expect(screen.getByRole("button", { name: "이 PC 기록 지우기" })).toBeDisabled();
  });

  it("clears the own folder after confirmation and not on cancel", async () => {
    const { handoff } = install({
      withHandoff: true,
      settings: withHandoff({ publish: false }),
      drive: driveStatus({ state: "off" }),
    });
    const button = await screen.findByRole("button", { name: "이 PC 기록 지우기" });
    await waitFor(() => expect(button).toBeEnabled());

    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "이 PC 기록 지우기" });
    expect(dialog).toHaveTextContent(
      "Drive에서 이 PC 폴더(pcs\\host-1)를 지웁니다. 다른 PC 기록은 그대로입니다.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "이 PC 기록 지우기" })).toBeNull());
    expect(handoff.clearOwn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "이 PC 기록 지우기" }));
    const again = await screen.findByRole("dialog", { name: "이 PC 기록 지우기" });
    fireEvent.click(within(again).getByRole("button", { name: "지우기" }));
    await waitFor(() => expect(handoff.clearOwn).toHaveBeenCalledTimes(1));
  });

  it("shows why clearing failed", async () => {
    const { handoff } = install({
      withHandoff: true,
      settings: withHandoff({ publish: false }),
      drive: driveStatus({ state: "off" }),
    });
    handoff.clearOwn.mockRejectedValue(new Error("Drive 발행을 먼저 끄세요"));
    const button = await screen.findByRole("button", { name: "이 PC 기록 지우기" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "이 PC 기록 지우기" });
    fireEvent.click(within(dialog).getByRole("button", { name: "지우기" }));
    expect(await screen.findByText("지우지 못했습니다: Drive 발행을 먼저 끄세요")).toBeInTheDocument();
  });

  it("renders the PC section without the handoff preload API", async () => {
    install();
    expect(await screen.findByText("다른 PC와 이어 가기")).toBeInTheDocument();
    expect(screen.queryByText("발행 꺼짐")).toBeNull();
    expect(screen.queryByText(/마지막 발행|발행 대기 중|쓰기 실패/)).toBeNull();
  });

  it("루트의 실제 값과 출처(지정·자동)를 보이고, 지정을 지우면 자동으로 돌아간다", async () => {
    const { pcRoots } = install();
    expect(await screen.findByTitle("D:\\dev")).toHaveTextContent("· 지정");
    expect(screen.getByRole("button", { name: "문서 루트 자동으로" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "dev 루트 자동으로" }));
    await waitFor(() => expect(pcRoots.clear).toHaveBeenCalledWith("dev"));
    expect(await screen.findByTitle("C:\\dev")).toHaveTextContent("· 자동");
  });

  it("문서 루트 종류는 자동(경로로 짐작)에서 시작하고, 아이콘을 고르면 저장한다", async () => {
    const { pcRoots } = install();
    const group = await screen.findByRole("radiogroup", { name: "문서 루트 종류" });
    expect(within(group).getByRole("radio", { name: "자동 (Google Drive)" })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(within(group).getByRole("radio", { name: "NAS" }));
    await waitFor(() => expect(pcRoots.setDriveKind).toHaveBeenCalledWith("nas"));
    expect(await within(group).findByRole("radio", { name: "NAS" })).toHaveAttribute("aria-checked", "true");
  });

  it("내보내고, 불러올 프로필을 미리 본 뒤 적용한다", async () => {
    const { profile } = install();
    expect(await screen.findByText("G:\\내 드라이브\\_config\\multi-cli-work\\profile.json")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "내보내기" }));
    expect(await screen.findByRole("status")).toHaveTextContent("업무 프로젝트 3개, 폴더 5개");

    fireEvent.click(screen.getByRole("button", { name: "불러오기…" }));
    const region = await screen.findByRole("region", { name: "불러오기 미리보기" });
    expect(region).toHaveTextContent("OFFICE-DESKTOP");
    expect(region).toHaveTextContent("설정: 프로젝트 구분·폴더 템플릿, 테마");
    expect(region).toHaveTextContent("추가 1개 · 갱신 1개");
    expect(region).toHaveTextContent("이 PC에 없음 1개");

    fireEvent.click(within(region).getByRole("button", { name: "적용" }));
    await waitFor(() => expect(profile.apply).toHaveBeenCalledOnce());
    expect(await screen.findByRole("status")).toHaveTextContent("건너뛴 폴더 1개");
    expect(screen.queryByRole("region", { name: "불러오기 미리보기" })).toBeNull();
  });
});

describe("드라이브 폴더 템플릿", () => {
  const TEMPLATES = [
    { id: "minimal", name: "최소", folders: ["01_문서", "tmp"] },
    { id: "project", name: "과제형", folders: ["01_계획서"] },
  ];
  const WITH_TEMPLATES = {
    ...DEFAULT_SETTINGS,
    projects: {
      categories: [
        { name: "정부과제", color: 1, code: "G", templateId: "project" },
        { name: "연구개발", color: 3, code: "R" },
      ],
      defaultCategory: "정부과제",
      folderTemplates: TEMPLATES,
    },
  };

  function openProjects() {
    render(<SettingsDialog settings={WITH_TEMPLATES} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "프로젝트" }));
  }

  it("구분마다 기본 템플릿을 고른다", async () => {
    openProjects();
    expect(screen.getByLabelText("정부과제 폴더 템플릿")).toHaveValue("project");
    fireEvent.change(screen.getByLabelText("연구개발 폴더 템플릿"), { target: { value: "minimal" } });
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({
        projects: {
          categories: [
            { name: "정부과제", color: 1, code: "G", templateId: "project" },
            { name: "연구개발", color: 3, code: "R", templateId: "minimal" },
          ],
        },
      }),
    );
  });

  it("폴더 목록은 blur에 정리해 저장하고, 잘못된 줄이 있으면 저장하지 않고 줄 번호를 보인다", async () => {
    openProjects();
    const list = screen.getByLabelText("최소 폴더 목록");
    fireEvent.change(list, { target: { value: "01_문서\n02_미디어\\사진\n\n01_문서" } });
    fireEvent.blur(list);
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({
        projects: { folderTemplates: [{ ...TEMPLATES[0], folders: ["01_문서", "02_미디어/사진"] }, TEMPLATES[1]] },
      }),
    );
    expect(list).toHaveValue("01_문서\n02_미디어/사진");

    update.mockClear();
    fireEvent.change(list, { target: { value: "01_문서\n../밖" } });
    fireEvent.blur(list);
    expect(await screen.findByRole("alert")).toHaveTextContent("2번째 줄");
    expect(update).not.toHaveBeenCalled();
  });

  it("템플릿을 지우면 그 템플릿을 쓰던 구분도 같은 패치에서 템플릿 없음이 된다", async () => {
    openProjects();
    fireEvent.click(screen.getByRole("button", { name: "과제형 템플릿 삭제" }));
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({
        projects: {
          folderTemplates: [TEMPLATES[0]],
          categories: [
            { name: "정부과제", color: 1, code: "G" },
            { name: "연구개발", color: 3, code: "R" },
          ],
        },
      }),
    );
    expect(screen.getByLabelText("정부과제 폴더 템플릿")).toHaveValue("");
  });

  it("기본값으로 되돌리면 기본 두 벌로 돌아가고 편집 중이던 내용도 버린다", async () => {
    openProjects();
    fireEvent.change(screen.getByLabelText("최소 폴더 목록"), { target: { value: "임시" } });
    fireEvent.click(screen.getByRole("button", { name: "기본값으로 되돌리기" }));
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({ projects: { folderTemplates: DEFAULT_SETTINGS.projects.folderTemplates } }),
    );
    expect(screen.getByLabelText("최소 폴더 목록")).toHaveValue(DEFAULT_SETTINGS.projects.folderTemplates[0]!.folders.join("\n"));
  });
});
