import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteMirror, RemoteSessionSummary } from "@shared/remote-types";
import { setHostTheme } from "../color-scheme";
import { RemoteRoot, type RemoteConnection } from "./RemoteRoot";

vi.mock("../color-scheme", () => ({ setHostTheme: vi.fn(), startColorScheme: vi.fn() }));

class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  sent: Array<{ type: string; [key: string]: unknown }> = [];
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { type: string });
  }
  close(): void {}
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const SESSIONS: RemoteSessionSummary[] = [
  { id: "s1", projectId: "p", projectName: "A", kind: "claude", label: "리팩터", status: "working", updatedAt: "2" },
  { id: "s2", projectId: "p", projectName: "A", kind: "codex", label: "테스트", status: "idle", updatedAt: "1" },
];

let latest: RemoteConnection | null = null;

function Probe({ connection }: { connection: RemoteConnection }) {
  latest = connection;
  return (
    <div>
      <span data-testid="state">{connection.state}</span>
      <span data-testid="labels">{connection.sessions.map((session) => session.label).join(",")}</span>
      <span data-testid="refusal">{connection.refusal ?? ""}</span>
      <span data-testid="leave-label">{connection.leaveLabel}</span>
      <button type="button" onClick={connection.leave}>떠나기</button>
    </div>
  );
}

function renderRoot() {
  return render(<RemoteRoot>{(connection) => <Probe connection={connection} />}</RemoteRoot>);
}

function useShell(bridge: { unpaired: () => void; backToHosts: () => void } | null) {
  if (!bridge) {
    delete (window as unknown as { McwShell?: unknown }).McwShell;
    return;
  }
  (window as unknown as { McwShell: unknown }).McwShell = {
    bridgeVersion: () => 1,
    pairingJson: () => JSON.stringify({ token: "t", deviceId: "d", hostName: "회사PC" }),
    ...bridge,
  };
}

function connect() {
  act(() => {
    FakeSocket.last!.onopen?.();
    FakeSocket.last!.receive({ type: "welcome", hostId: "h", hostName: "회사PC", deviceId: "d", protocolVersion: 1, shellLatest: null });
    FakeSocket.last!.receive({ type: "sessions", sessions: SESSIONS });
  });
}

const MIRROR: RemoteMirror = { labels: { s1: "claude-2" }, theme: "light" };

beforeEach(() => {
  window.localStorage.clear();
  latest = null;
  FakeSocket.last = null;
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.mocked(setHostTheme).mockClear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { McwShell?: unknown }).McwShell;
});

describe("RemoteRoot", () => {
  it("shows the pairing screen without a stored pairing and connects after pairing", async () => {
    useShell(null);
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ token: "tok", deviceId: "dev", hostName: "회사PC" }),
    })));
    renderRoot();
    expect(screen.getByText("PC와 연결")).toBeTruthy();
    expect(FakeSocket.last).toBeNull();
    fireEvent.change(screen.getByLabelText("페어링 코드"), { target: { value: "ABC123" } });
    fireEvent.click(screen.getByRole("button", { name: "연결" }));
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    connect();
    expect(screen.getByTestId("state").textContent).toBe("open");
    expect(latest?.pairing.token).toBe("tok");
    expect(latest?.hostId).toBe("h");
    expect(window.localStorage.getItem("mcw.remote.pairing")).toContain("tok");
  });

  it("uses the shell's pairing and skips the pairing screen", () => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    expect(screen.queryByText("PC와 연결")).toBeNull();
    expect(FakeSocket.last).not.toBeNull();
    connect();
    expect(latest?.pairing.deviceId).toBe("d");
    expect(latest?.bridge).not.toBeNull();
    expect(screen.getByTestId("leave-label").textContent).toBe("호스트 목록");
  });

  it("tells the shell when the host refuses the device, and clears a browser pairing", () => {
    const unpaired = vi.fn();
    useShell({ unpaired, backToHosts: vi.fn() });
    renderRoot();
    act(() => FakeSocket.last!.receive({ type: "error", code: "unauthorized", message: "no" }));
    act(() => FakeSocket.last!.onclose?.({ code: 4401 }));
    expect(unpaired).toHaveBeenCalled();
    cleanup();

    useShell(null);
    window.localStorage.setItem("mcw.remote.pairing", JSON.stringify({ token: "t", deviceId: "d", hostName: "회사PC" }));
    renderRoot();
    act(() => FakeSocket.last!.receive({ type: "error", code: "unauthorized", message: "no" }));
    act(() => FakeSocket.last!.onclose?.({ code: 4401 }));
    expect(screen.getByText("이 기기의 연결이 해제되었습니다. 다시 페어링하세요.")).toBeTruthy();
    expect(window.localStorage.getItem("mcw.remote.pairing")).toBeNull();
  });

  it("names sessions with the host's numbered labels and follows the host theme", () => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    connect();
    act(() => FakeSocket.last!.receive({ type: "mirror", mirror: MIRROR }));
    expect(latest?.sessions[0].label).toBe("claude-2");
    expect(latest?.sessions[1].label).toBe("테스트");
    expect(setHostTheme).toHaveBeenLastCalledWith("light");
  });

  it("falls back to the session's own name and the device theme without a host window", () => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    connect();
    act(() => FakeSocket.last!.receive({ type: "mirror", mirror: MIRROR }));
    act(() => FakeSocket.last!.receive({ type: "mirror", mirror: null }));
    expect(latest?.sessions[0].label).toBe("리팩터");
    expect(setHostTheme).toHaveBeenLastCalledWith(null);
  });

  it("drops removed sessions and surfaces a refusal", () => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    connect();
    act(() => FakeSocket.last!.receive({ type: "removed", sessionId: "s1" }));
    expect(screen.getByTestId("labels").textContent).toBe("테스트");
    act(() => FakeSocket.last!.receive({ type: "error", code: "failed", message: "이미 끝난 세션입니다" }));
    expect(screen.getByTestId("refusal").textContent).toBe("이미 끝난 세션입니다");
    act(() => latest!.clearRefusal());
    expect(screen.getByTestId("refusal").textContent).toBe("");
  });

  it("sets the viewing-v2 flag for the shell", () => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    expect((window as unknown as { __mcwSessionViewingV2?: boolean }).__mcwSessionViewingV2).toBe(true);
  });

  it("tracks the session-seen capability, started listeners and the catalog", () => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    connect();
    expect(latest?.seenCapable).toBe(false);
    expect(latest?.flowCapable).toBe(false);
    expect(latest?.assistantsCapable).toBe(false);
    act(() => FakeSocket.last!.receive({ type: "welcome", hostId: "h", hostName: "PC", deviceId: "d", protocolVersion: 1, capabilities: ["session-seen-v1"] }));
    expect(latest?.seenCapable).toBe(true);
    expect(latest?.flowCapable).toBe(false);
    act(() => FakeSocket.last!.receive({ type: "welcome", hostId: "h", hostName: "PC", deviceId: "d", protocolVersion: 1, capabilities: ["session-seen-v1", "flow-v1"] }));
    expect(latest?.flowCapable).toBe(true);
    expect(latest?.assistantsCapable).toBe(false);
    act(() => FakeSocket.last!.receive({ type: "welcome", hostId: "h", hostName: "PC", deviceId: "d", protocolVersion: 1, capabilities: ["assistants-v1"] }));
    expect(latest?.assistantsCapable).toBe(true);
    const listener = vi.fn();
    let off = () => {};
    act(() => { off = latest!.onStarted(listener); });
    act(() => FakeSocket.last!.receive({ type: "started", sessionId: "s2" }));
    expect(listener).toHaveBeenCalledWith("s2");
    off();
    act(() => FakeSocket.last!.receive({ type: "started", sessionId: "s1" }));
    expect(listener).toHaveBeenCalledTimes(1);
    act(() => latest!.requestCatalog());
    expect(FakeSocket.last!.sent.some((message) => message.type === "catalog")).toBe(true);
    expect(latest?.catalog).toBeNull();
    act(() => FakeSocket.last!.receive({ type: "catalog", projects: [], agents: [] }));
    expect(latest?.catalog).toEqual({ projects: [], agents: [] });
  });

  it("leaves through the shell, or disconnects and shows the pairing screen in a browser", () => {
    const backToHosts = vi.fn();
    useShell({ unpaired: vi.fn(), backToHosts });
    renderRoot();
    fireEvent.click(screen.getByRole("button", { name: "떠나기" }));
    expect(backToHosts).toHaveBeenCalled();
    cleanup();

    useShell(null);
    window.localStorage.setItem("mcw.remote.pairing", JSON.stringify({ token: "t", deviceId: "d", hostName: "회사PC" }));
    renderRoot();
    expect(screen.getByTestId("leave-label").textContent).toBe("연결 해제");
    fireEvent.click(screen.getByRole("button", { name: "떠나기" }));
    expect(screen.getByText("PC와 연결")).toBeTruthy();
    expect(window.localStorage.getItem("mcw.remote.pairing")).toBeNull();
  });
});

describe("RemoteRoot control", () => {
  const WELCOME = { type: "welcome", hostId: "h", hostName: "회사PC", deviceId: "d", protocolVersion: 1, shellLatest: null };
  const receive = (message: unknown) => act(() => FakeSocket.last!.receive(message));

  beforeEach(() => {
    useShell({ unpaired: vi.fn(), backToHosts: vi.fn() });
    renderRoot();
    connect();
  });

  it("updates only the session named in a control message", () => {
    receive({ type: "control", sessionId: "s1", holder: { kind: "local" } });
    expect(latest!.sessions.map((session) => session.control ?? null)).toEqual([{ kind: "local" }, null]);
    receive({ type: "control", sessionId: "s1", holder: null });
    expect(latest!.sessions[0].control).toBeNull();
  });

  it("follows the role from welcome and role messages", () => {
    expect(latest!.role).toBe("control");
    receive({ ...WELCOME, role: "view" });
    expect(latest!.role).toBe("view");
    receive({ type: "role", role: "control" });
    expect(latest!.role).toBe("control");
  });

  it("knows whether the host supports control", () => {
    expect(latest!.controlCapable).toBe(false);
    receive({ ...WELCOME, capabilities: ["control-v1"] });
    expect(latest!.controlCapable).toBe(true);
  });

  it("does not raise a notice for a controlled refusal", () => {
    receive({ type: "error", code: "controlled", message: "다른 곳에서 제어 중입니다." });
    expect(screen.getByTestId("refusal").textContent).toBe("");
  });
});
