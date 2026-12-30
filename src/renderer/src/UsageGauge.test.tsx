import type { UsageSnapshot } from "@shared/usage-types";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsageGauge } from "./UsageGauge";

afterEach(cleanup);

const handlers = () => ({ onOpen: vi.fn(), onRefresh: vi.fn() });

const snapshot: UsageSnapshot = {
  claude: {
    windows: [
      { kind: "5h", usedPercent: 42.4, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() },
      { kind: "weekly", usedPercent: 88, resetsAt: null },
    ],
    plan: "max",
    updatedAt: new Date().toISOString(),
  },
  codex: {
    windows: [{ kind: "weekly", usedPercent: 54, resetsAt: null }],
    plan: "prolite",
    updatedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  },
  agy: null,
};

describe("UsageGauge", () => {
  it("shows what is left of each window as a filled meter with its number, coloured by how little that is", () => {
    const { container } = render(<UsageGauge usage={snapshot} {...handlers()} />);
    const button = screen.getByRole("button", { name: /구독 사용량/ });
    expect(button.getAttribute("aria-label")).toBe("구독 사용량 남은 한도: Claude 5시간 58% · 주간 12%, Codex 주간 46%");
    const figures = [...container.querySelectorAll(".usage-figure")];
    expect(figures.map((figure) => figure.textContent)).toEqual(["5시간 58%", "주간 12%", "주간 46%"]);
    expect(figures.map((figure) => figure.getAttribute("data-level"))).toEqual(["ok", "high", "ok"]);
    const fills = [...container.querySelectorAll<HTMLElement>(".usage-meter-fill")];
    expect(fills.map((fill) => fill.style.width)).toEqual(["57.6%", "12%", "46%"]);
  });

  it("keeps a calm week out of the bar but still says it aloud and lists it in the popover", () => {
    const calm: UsageSnapshot = {
      ...snapshot,
      claude: { ...snapshot.claude!, windows: [{ kind: "5h", usedPercent: 42.4, resetsAt: null }, { kind: "weekly", usedPercent: 30, resetsAt: null }] },
      codex: null,
    };
    const { container } = render(<UsageGauge usage={calm} {...handlers()} />);
    expect([...container.querySelectorAll(".usage-figure")].map((figure) => figure.textContent)).toEqual(["5시간 58%"]);
    const button = screen.getByRole("button", { name: /구독 사용량/ });
    expect(button.getAttribute("aria-label")).toBe("구독 사용량 남은 한도: Claude 5시간 58% · 주간 70%");
    fireEvent.click(button);
    expect(screen.getByRole("region", { name: "Claude 사용량" })).toHaveTextContent("70% 남음");
  });

  it("opens a popover with bars, reset times and freshness, asking for fresh figures", () => {
    const { onOpen, onRefresh } = handlers();
    render(<UsageGauge usage={snapshot} onOpen={onOpen} onRefresh={onRefresh} />);
    fireEvent.click(screen.getByRole("button", { name: /구독 사용량/ }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onRefresh).not.toHaveBeenCalled();

    const popover = screen.getByRole("dialog", { name: "구독 사용량" });
    const claude = within(popover).getByRole("region", { name: "Claude 사용량" });
    expect(claude).toHaveTextContent("max");
    expect(claude).toHaveTextContent("5시간");
    expect(claude).toHaveTextContent("58% 남음");
    expect(claude.querySelector<HTMLElement>(".usage-bar-fill")?.style.width).toBe("57.6%");
    expect(claude).toHaveTextContent(/2시간( \d+분)? 후 초기화|1시간 59분 후 초기화/);
    expect(within(popover).getByRole("region", { name: "Codex 사용량" })).toHaveTextContent("12분 전 갱신");

    fireEvent.keyDown(popover, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "구독 사용량" })).toBeNull();
  });

  it("reads again on its own button and shows that it is reading", () => {
    const { onOpen, onRefresh } = handlers();
    const { rerender } = render(<UsageGauge usage={snapshot} onOpen={onOpen} onRefresh={onRefresh} />);
    fireEvent.click(screen.getByRole("button", { name: /구독 사용량/ }));
    fireEvent.click(screen.getByRole("button", { name: "새로 읽기" }));
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();

    rerender(<UsageGauge usage={snapshot} onOpen={onOpen} onRefresh={onRefresh} refreshing />);
    const busy = screen.getByRole("button", { name: "읽는 중…" });
    expect(busy).toBeDisabled();
    expect(busy.querySelector(".spinning")).not.toBeNull();
  });

  it("says which provider could not be read, and why", () => {
    const usage: UsageSnapshot = { ...snapshot, agy: { windows: [{ kind: "5h", usedPercent: 1, resetsAt: null }], plan: null, updatedAt: new Date().toISOString() } };
    const retryAt = new Date(Date.now() + 150_000).toISOString();
    const { rerender } = render(<UsageGauge usage={usage} {...handlers()} issues={{ claude: { kind: "waiting", retryAt }, agy: { kind: "failed" } }} />);
    fireEvent.click(screen.getByRole("button", { name: /구독 사용량/ }));
    expect(screen.getByRole("status")).toHaveTextContent("Claude 서버가 대기를 요청했습니다. 3분 뒤 다시 시도할 수 있습니다.");
    expect(screen.getByRole("status")).toHaveTextContent("Antigravity 사용량을 읽지 못했습니다. 이전 값을 표시합니다.");

    rerender(<UsageGauge usage={{ ...usage, claude: null }} {...handlers()} issues={{ claude: { kind: "expired" } }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Claude 로그인이 만료되었습니다. Claude Code를 실행하면 갱신됩니다.");
  });

  it("notes that Codex figures only move with its last recorded turn", () => {
    render(<UsageGauge usage={snapshot} {...handlers()} />);
    fireEvent.click(screen.getByRole("button", { name: /구독 사용량/ }));
    expect(screen.getByRole("region", { name: "Codex 사용량" })).toHaveTextContent("마지막 사용 기록에서 읽으므로 새로 읽어도 값이 그대로일 수 있습니다.");
    expect(screen.getByRole("region", { name: "Claude 사용량" })).not.toHaveTextContent("마지막 사용 기록");
  });

  it("shows Antigravity by its tightest group per window and lists every group, five hours first", () => {
    const usage: UsageSnapshot = {
      claude: null,
      codex: null,
      agy: {
        windows: [
          { kind: "weekly", usedPercent: 25, resetsAt: null, group: "Gemini" },
          { kind: "5h", usedPercent: 61, resetsAt: null, group: "Gemini" },
          { kind: "weekly", usedPercent: 40, resetsAt: null, group: "Claude·GPT" },
          { kind: "5h", usedPercent: 10, resetsAt: null, group: "Claude·GPT" },
        ],
        plan: null,
        updatedAt: new Date().toISOString(),
      },
    };
    render(<UsageGauge usage={usage} {...handlers()} />);
    const button = screen.getByRole("button", { name: /구독 사용량/ });
    expect(button.getAttribute("aria-label")).toBe("구독 사용량 남은 한도: Antigravity 5시간 39% · 주간 60%");
    fireEvent.click(button);
    const section = within(screen.getByRole("dialog", { name: "구독 사용량" })).getByRole("region", { name: "Antigravity 사용량" });
    expect([...section.querySelectorAll(".usage-row-label")].map((label) => label.textContent)).toEqual([
      "Gemini 5시간", "Gemini 주간", "Claude·GPT 5시간", "Claude·GPT 주간",
    ]);
  });

  it("draws nothing when no provider has figures", () => {
    const { container } = render(<UsageGauge usage={{ claude: null, codex: null, agy: null }} {...handlers()} />);
    expect(container.firstChild).toBeNull();
  });

  it("shows a handoff button only for eligible providers and closes the popover on click", () => {
    const onHandoff = vi.fn();
    render(
      <UsageGauge
        usage={snapshot}
        {...handlers()}
        handoffProviders={new Set(["claude"])}
        onHandoff={onHandoff}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /구독 사용량/ }));
    const popover = screen.getByRole("dialog", { name: "구독 사용량" });
    const claude = within(popover).getByRole("region", { name: "Claude 사용량" });
    const codex = within(popover).getByRole("region", { name: "Codex 사용량" });
    expect(within(codex).queryByRole("button", { name: "다른 에이전트로 인계…" })).toBeNull();

    fireEvent.click(within(claude).getByRole("button", { name: "다른 에이전트로 인계…" }));
    expect(onHandoff).toHaveBeenCalledWith("claude");
    expect(screen.queryByRole("dialog", { name: "구독 사용량" })).toBeNull();
  });
});
