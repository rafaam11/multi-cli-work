import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AgentView } from "@shared/agent-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewSessionMenuItems } from "./NewSessionMenuItems";

afterEach(cleanup);

const agents = [
  { id: "claude", label: "Claude Code", icon: "claude", available: true },
  { id: "codex", label: "Codex", icon: "codex", available: false },
] as AgentView[];

describe("NewSessionMenuItems", () => {
  it("lists every agent and disables the one whose CLI is missing", () => {
    const onStart = vi.fn();
    render(<NewSessionMenuItems agents={agents} disabledReason={null} onStart={onStart} />);
    expect(screen.getByRole("menuitem", { name: /Codex/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: /Claude Code/ }));
    expect(onStart).toHaveBeenCalledWith("claude");
  });

  it("has no 프리셋으로 시작 block", () => {
    const presets = [{ id: "solo", name: "혼자", members: [{ agentId: "claude", name: "A" }] }];
    const props = { agents, disabledReason: null, onStart: vi.fn(), presets, onStartPreset: vi.fn() };
    render(<NewSessionMenuItems {...props} />);
    expect(screen.queryByText("프리셋으로 시작")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /혼자/ })).toBeNull();
  });
});
