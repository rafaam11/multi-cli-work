import type { ProcessGroup, ProcessListSnapshot, ProcessRow, SystemMonitorState } from "@shared/system-monitor-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatBytes, SystemGauge, type SystemMonitorApi } from "./SystemGauge";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const MB = 1_048_576;
const state: SystemMonitorState = {
  supported: true,
  totals: { cpuPercent: 23.4, memoryPercent: 87.2, memoryUsedBytes: 14 * 1024 * MB, memoryTotalBytes: 16 * 1024 * MB },
};

const row = (pid: number, name: string, extra: Partial<ProcessRow> = {}): ProcessRow => ({
  pid, name, createdAt: pid * 10, cpuPercent: 1, memoryBytes: 100 * MB, gpuPercent: 0, killable: true, ...extra,
});
const group = (id: string, label: string, processes: ProcessRow[], extra: Partial<ProcessGroup> = {}): ProcessGroup => ({
  id,
  kind: "app",
  label,
  cpuPercent: processes.reduce((sum, item) => sum + item.cpuPercent, 0),
  memoryBytes: processes.reduce((sum, item) => sum + item.memoryBytes, 0),
  gpuPercent: 0,
  orphanCount: processes.filter((item) => item.orphan).length,
  killable: true,
  processes,
  ...extra,
});

const snapshot: ProcessListSnapshot = {
  sampledAt: new Date().toISOString(),
  gpuPercent: 12,
  groups: [
    group("app:chrome.exe", "Chrome", [row(100, "chrome.exe", { role: "본체", cpuPercent: 2 }), row(101, "chrome.exe", { role: "탭·페이지", cpuPercent: 45 })]),
    group("session:s1", "bolt", [row(200, "codex.exe", { role: "세션", killable: false }), row(201, "node.exe", { cpuPercent: 9, memoryBytes: 3_000 * MB })], { kind: "session", detail: "codex" }),
    group("app:node.exe", "node", [row(300, "node.exe", { orphan: { kind: "left", sessionLabel: "bolt" } })]),
    group("self", "멀티 터미널 작업기", [row(400, "mcw.exe", { killable: false })], { kind: "self", killable: false }),
  ],
};

function fakeApi(result = { ok: true, failed: [] as Array<{ pid: number; reason: "denied" | "gone" | "protected" | "failed" }> }) {
  let listener: (next: ProcessListSnapshot) => void = () => undefined;
  const api: SystemMonitorApi = {
    openProcesses: vi.fn(async () => null),
    closeProcesses: vi.fn(async () => undefined),
    onProcesses: vi.fn((next) => {
      listener = next;
      return () => undefined;
    }),
    kill: vi.fn(async () => result),
  };
  return { api, publish: (next: ProcessListSnapshot) => act(() => listener(next)) };
}

const openList = () => fireEvent.click(screen.getByRole("button", { name: /시스템 사용량/ }));

describe("SystemGauge", () => {
  it("shows CPU and memory in use as meters coloured by load, and nothing where unsupported", () => {
    const { api } = fakeApi();
    const { container, rerender } = render(<SystemGauge state={state} api={api} />);
    expect(screen.getByRole("button", { name: "시스템 사용량: CPU 23%, 메모리 87%" })).toBeTruthy();
    expect([...container.querySelectorAll(".usage-figure")].map((figure) => [figure.textContent, figure.getAttribute("data-level")])).toEqual([
      ["CPU23%", "ok"],
      ["RAM87%", "high"],
    ]);
    expect([...container.querySelectorAll<HTMLElement>(".usage-meter-fill")].map((fill) => fill.style.width)).toEqual(["23.4%", "87.2%"]);
    rerender(<SystemGauge state={{ supported: false, totals: null }} api={api} />);
    expect(container.firstChild).toBeNull();
  });

  it("asks for the list only while open, and keeps asking", () => {
    vi.useFakeTimers();
    const { api } = fakeApi();
    render(<SystemGauge state={state} api={api} />);
    expect(api.openProcesses).not.toHaveBeenCalled();
    openList();
    expect(api.openProcesses).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("프로세스를 읽는 중");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(api.openProcesses).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(api.closeProcesses).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(api.openProcesses).toHaveBeenCalledTimes(2);
  });

  it("lists groups busiest first, re-sorts by memory, and opens a group to its processes", () => {
    const { api, publish } = fakeApi();
    render(<SystemGauge state={state} api={api} />);
    openList();
    publish(snapshot);
    const dialog = screen.getByRole("dialog", { name: "시스템 상태" });
    expect(dialog).toHaveTextContent("GPU 12%");
    expect(dialog).toHaveTextContent("14.0GB / 16.0GB");
    const labels = () => [...dialog.querySelectorAll(".system-group > .system-row .system-label")].map((node) => node.textContent);
    expect(labels()).toEqual(["Chrome", "bolt", "node", "멀티 터미널 작업기"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "메모리" }));
    expect(labels()[0]).toBe("bolt");

    expect(within(dialog).getByText("고아 1")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /Chrome/, expanded: false }));
    const processes = [...dialog.querySelectorAll(".system-process .system-label")].map((node) => node.textContent);
    expect(processes).toEqual(["탭·페이지", "본체"]);
    fireEvent.click(within(dialog).getByRole("button", { name: /^node/, expanded: false }));
    expect(dialog).toHaveTextContent("bolt 세션이 남김");
  });

  it("ends a process only on the second press, and offers no button for what must not be ended", () => {
    vi.useFakeTimers();
    const { api, publish } = fakeApi();
    render(<SystemGauge state={state} api={api} />);
    openList();
    publish(snapshot);
    const dialog = screen.getByRole("dialog", { name: "시스템 상태" });
    expect(within(dialog).queryByRole("button", { name: /멀티 터미널 작업기 종료/ })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Chrome 종료" }));
    expect(api.kill).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "Chrome 2개 모두 종료?" })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(3_100));
    expect(within(dialog).getByRole("button", { name: "Chrome 종료" })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Chrome 종료" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Chrome 2개 모두 종료?" }));
    expect(api.kill).toHaveBeenCalledWith({ kind: "group", groupId: "app:chrome.exe" });

    fireEvent.click(within(dialog).getByRole("button", { name: /bolt/, expanded: false }));
    expect(within(dialog).queryByRole("button", { name: "bolt 세션 200 종료" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "bolt node.exe 201 종료" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "bolt node.exe 201 정말 종료?" }));
    expect(api.kill).toHaveBeenLastCalledWith({ kind: "process", pid: 201, createdAt: 2010 });
    expect(within(dialog).getByRole("button", { name: "bolt 세션 종료" })).toBeTruthy();
  });

  it("says why a process could not be ended", async () => {
    const { api, publish } = fakeApi({ ok: false, failed: [{ pid: 300, reason: "denied" }] });
    render(<SystemGauge state={state} api={api} />);
    openList();
    publish(snapshot);
    const dialog = screen.getByRole("dialog", { name: "시스템 상태" });
    fireEvent.click(within(dialog).getByRole("button", { name: "node 종료" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "node 정말 종료?" }));
    expect(await within(dialog).findByText("권한이 없어 끌 수 없습니다")).toBeTruthy();
  });
});

describe("formatBytes", () => {
  it("uses megabytes below a gigabyte", () => {
    expect(formatBytes(512 * MB)).toBe("512MB");
    expect(formatBytes(1536 * MB)).toBe("1.5GB");
  });
});
