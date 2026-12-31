import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBrowserState } from "@shared/agent-browser-types";
import * as agentBrowserModule from "./agent-browser";
import { BrowserApprovalStrip, BrowserLoginButton, PaneBrowserButton, PaneBrowserLoginButton } from "./agent-browser";

const EMPTY: AgentBrowserState = { pages: [], approvals: [], loginOpen: false, browser: "chrome" };

function install(initial: AgentBrowserState = EMPTY) {
  let publish: (state: AgentBrowserState) => void = () => undefined;
  const api = {
    state: vi.fn(async () => initial),
    onChanged: vi.fn((listener: (state: AgentBrowserState) => void) => {
      publish = listener;
      return () => undefined;
    }),
    toggleWindow: vi.fn(async () => undefined),
    openLogin: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    answerApproval: vi.fn(async () => undefined),
    clearData: vi.fn(async () => undefined),
  };
  window.multiCliWork = { agentBrowser: api } as unknown as typeof window.multiCliWork;
  return { api, publish: (state: Partial<AgentBrowserState>) => act(() => publish({ ...EMPTY, ...state })) };
}

const page = (overrides: Partial<AgentBrowserState["pages"][number]> = {}) => ({
  sessionId: "s1",
  url: "http://localhost:3000/",
  title: "Dev page",
  loading: false,
  visible: false,
  showReason: null,
  needsGoogleSignIn: false,
  ...overrides,
});

afterEach(() => {
  cleanup();
});

describe("session browser in the window", () => {
  it("shows the globe only for a session that has a browser, and brings its Chrome window out", async () => {
    const { api, publish } = install();
    render(
      <>
        <PaneBrowserButton sessionId="s1" />
        <PaneBrowserButton sessionId="s2" />
      </>,
    );
    expect(screen.queryByRole("button", { name: "이 세션의 브라우저 창 보기" })).toBeNull();
    await publish({ pages: [page({ showReason: "캡차" })] });
    const button = screen.getByRole("button", { name: "이 세션의 브라우저 창 보기" });
    expect(button.title).toBe("이 세션의 Chrome 창 꺼내기 — 캡차");
    expect(button.className).toContain("active");
    fireEvent.click(button);
    expect(api.toggleWindow).toHaveBeenCalledWith("s1");

    await publish({ pages: [page({ visible: true })] });
    const hide = screen.getByRole("button", { name: "이 세션의 브라우저 창 숨기기" });
    expect(hide.title).toBe("Chrome 창 숨기기");
    fireEvent.click(hide);
    expect(api.toggleWindow).toHaveBeenCalledTimes(2);
  });

  it("asks about a site under the session that wants it, and passes the answer on", async () => {
    const { api, publish } = install();
    render(<BrowserApprovalStrip sessionId="s1" />);
    await publish({ pages: [page()], approvals: [{ id: "a1", sessionId: "s1", site: "example.com" }, { id: "a2", sessionId: "s2", site: "other.test" }] });
    expect(screen.getByRole("alert").textContent).toContain("example.com");
    expect(screen.queryByText("other.test")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "이번만" }));
    expect(api.answerApproval).toHaveBeenCalledWith("a1", "once");
    fireEvent.click(screen.getByRole("button", { name: "거절" }));
    expect(api.answerApproval).toHaveBeenCalledWith("a1", "deny");
  });

  it("offers Google sign-in only on the session that is stuck on Google's sign-in screen", async () => {
    const { publish } = install();
    render(
      <>
        <PaneBrowserLoginButton sessionId="s1" />
        <PaneBrowserLoginButton sessionId="s2" />
      </>,
    );
    await publish({ pages: [page(), page({ sessionId: "s2", needsGoogleSignIn: true })] });
    const buttons = screen.getAllByRole("button", { name: "구글 로그인" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0].title).toBe("로그인 창을 엽니다. 세션들의 브라우저는 닫힙니다.");
  });

  it("warns how many sessions lose their browser before opening the sign-in window", async () => {
    const { api, publish } = install();
    render(<BrowserLoginButton label="로그인 창 열기" />);
    await publish({ pages: [page(), page({ sessionId: "s2" })] });
    fireEvent.click(screen.getByRole("button", { name: "로그인 창 열기" }));
    expect(screen.getByText("로그인 창을 열면 세션 2개의 브라우저가 닫힙니다. 계속할까요?")).toBeTruthy();
    expect(api.openLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(api.openLogin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "로그인 창 열기" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "계속" }));
    });
    expect(api.openLogin).toHaveBeenCalledTimes(1);
  });

  it("opens the sign-in window straight away when no session is browsing", async () => {
    const { api } = install();
    render(<BrowserLoginButton label="로그인 창 열기" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "로그인 창 열기" }));
    });
    expect(api.openLogin).toHaveBeenCalledTimes(1);
  });

  it("says the sign-in window is open instead of offering another", async () => {
    const { publish } = install();
    render(<BrowserLoginButton label="로그인 창 열기" />);
    await publish({ loginOpen: true });
    expect(screen.queryByRole("button", { name: "로그인 창 열기" })).toBeNull();
    expect(screen.getByText("로그인 창이 열려 있습니다. 닫으면 세션이 다시 브라우저를 쓸 수 있습니다.")).toBeTruthy();
  });

  it("no longer has a pane that shows the page inside the app", () => {
    expect(Object.keys(agentBrowserModule)).not.toContain("BrowserPane");
    expect(Object.keys(agentBrowserModule)).not.toContain("onBrowserPaneRequested");
  });
});
