import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBrowserState } from "@shared/agent-browser-types";
import { BrowserApprovalStrip, BrowserPane, PaneBrowserButton, onBrowserPaneRequested } from "./agent-browser";

function install(initial: AgentBrowserState) {
  let publish: (state: AgentBrowserState) => void = () => undefined;
  const api = {
    state: vi.fn(async () => initial),
    onChanged: vi.fn((listener: (state: AgentBrowserState) => void) => {
      publish = listener;
      return () => undefined;
    }),
    attach: vi.fn(async () => undefined),
    setBounds: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    navigate: vi.fn(async () => undefined),
    back: vi.fn(async () => undefined),
    forward: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    answerApproval: vi.fn(async () => undefined),
    clearData: vi.fn(async () => undefined),
  };
  window.multiCliWork = { agentBrowser: api } as unknown as typeof window.multiCliWork;
  return { api, publish: (state: AgentBrowserState) => act(() => publish(state)) };
}

const page = (overrides: Partial<AgentBrowserState["pages"][number]> = {}) => ({
  sessionId: "s1",
  url: "http://localhost:3000/",
  title: "Dev page",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  showReason: null,
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.stubGlobal("ResizeObserver", undefined);
});

describe("session browser in the window", () => {
  it("shows the globe only for a session that has a browser, and asks App to open its pane", async () => {
    const { publish } = install({ pages: [], approvals: [] });
    const requested = vi.fn();
    const stop = onBrowserPaneRequested(requested);
    render(
      <>
        <PaneBrowserButton sessionId="s1" />
        <PaneBrowserButton sessionId="s2" />
      </>,
    );
    expect(screen.queryByRole("button", { name: "이 세션의 브라우저 보기" })).toBeNull();
    await publish({ pages: [page({ showReason: "로그인 필요" })], approvals: [] });
    const button = screen.getByRole("button", { name: "이 세션의 브라우저 보기" });
    expect(button.title).toContain("로그인 필요");
    fireEvent.click(button);
    expect(requested).toHaveBeenCalledWith("s1");
    stop();
  });

  it("asks about a site under the session that wants it, and passes the answer on", async () => {
    const { api, publish } = install({ pages: [], approvals: [] });
    render(<BrowserApprovalStrip sessionId="s1" />);
    await publish({ pages: [page()], approvals: [{ id: "a1", sessionId: "s1", site: "example.com" }, { id: "a2", sessionId: "s2", site: "other.test" }] });
    expect(screen.getByRole("alert").textContent).toContain("example.com");
    expect(screen.queryByText("other.test")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "이번만" }));
    expect(api.answerApproval).toHaveBeenCalledWith("a1", "once");
    fireEvent.click(screen.getByRole("button", { name: "거절" }));
    expect(api.answerApproval).toHaveBeenCalledWith("a1", "deny");
  });

  it("brings the page into the pane, follows its address, and hides it again on leaving", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const { api, publish } = install({ pages: [], approvals: [] });
    const { unmount } = render(<BrowserPane sessionId="s1" onClose={() => undefined} />);
    expect(api.attach).not.toHaveBeenCalled();
    await publish({ pages: [page({ canGoBack: true })], approvals: [] });
    expect(api.attach).toHaveBeenCalledWith("s1", expect.objectContaining({ width: expect.any(Number) }));
    const address = screen.getByRole("textbox", { name: "주소" }) as HTMLInputElement;
    expect(address.value).toBe("http://localhost:3000/");
    fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
    expect(api.back).toHaveBeenCalledWith("s1");
    expect((screen.getByRole("button", { name: "앞으로" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.focus(address);
    fireEvent.change(address, { target: { value: "example.com" } });
    fireEvent.submit(address.closest("form")!);
    expect(api.navigate).toHaveBeenCalledWith("s1", "example.com");
    unmount();
    expect(api.detach).toHaveBeenCalledWith("s1");
  });
});
