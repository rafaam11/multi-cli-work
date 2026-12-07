// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { CreateTerminalInput, TerminalSessionView } from "../../shared/api-types";
import type { DeliveryRecord, DeliveryRequest } from "./delivery-queue";
import { spawnWithFirstPrompt, type SpawnWithFirstPromptDeps } from "./spawn-first-prompt";

function session(id: string): TerminalSessionView {
  return {
    id,
    projectId: "project-1",
    tool: null,
    title: null,
    name: null,
    kind: "claude",
    cwd: "C:\\Work",
    providerConversationId: null,
    interruptedByShutdown: false,
    status: "starting",
    pid: 100,
    exitCode: null,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
  };
}

function makeDeps(calls: string[]): SpawnWithFirstPromptDeps {
  return {
    create: vi.fn(async (_input: CreateTerminalInput) => {
      calls.push("create");
      return session("session-new");
    }),
    delivery: {
      enqueue: vi.fn(async (request: DeliveryRequest): Promise<DeliveryRecord> => {
        calls.push("enqueue");
        return {
          id: "message-1",
          from: request.from ?? null,
          to: request.to,
          text: request.text,
          state: "held",
          reason: "starting",
          createdAt: 0,
          settledAt: null,
        };
      }),
    },
    board: {
      recordDirect: vi.fn(async () => {
        calls.push("board");
      }),
    },
  };
}

const INPUT: CreateTerminalInput = { projectId: "project-1", kind: "codex", cols: 80, rows: 24 };

describe("spawnWithFirstPrompt", () => {
  it("creates the session, then queues the prompt raw to it, then notes it on the board", async () => {
    const calls: string[] = [];
    const deps = makeDeps(calls);

    const result = await spawnWithFirstPrompt(deps, INPUT, "인계문", "session-caller");

    expect(calls).toEqual(["create", "enqueue", "board"]);
    expect(deps.create).toHaveBeenCalledWith(INPUT);
    expect(deps.delivery.enqueue).toHaveBeenCalledWith({ to: "session-new", text: "인계문", from: "session-caller", raw: true });
    expect(deps.board.recordDirect).toHaveBeenCalledWith(expect.objectContaining({ id: "message-1", to: "session-new" }), "첫 프롬프트");
    expect(result.session.id).toBe("session-new");
    expect(result.delivery?.id).toBe("message-1");
  });

  it("queues nothing when there is no prompt", async () => {
    const calls: string[] = [];
    const deps = makeDeps(calls);

    const result = await spawnWithFirstPrompt(deps, INPUT, null, null);

    expect(calls).toEqual(["create"]);
    expect(result.delivery).toBeNull();
  });

  it("still returns the session when the board write fails", async () => {
    const deps = makeDeps([]);
    deps.board.recordDirect = vi.fn(async () => {
      throw new Error("board down");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await spawnWithFirstPrompt(deps, INPUT, "p", null);

    expect(result.session.id).toBe("session-new");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("rejects without queueing anything when the session cannot be created", async () => {
    const deps = makeDeps([]);
    deps.create = vi.fn(async () => {
      throw new Error("Unknown project: nope");
    });

    await expect(spawnWithFirstPrompt(deps, INPUT, "p", null)).rejects.toThrow("Unknown project: nope");
    expect(deps.delivery.enqueue).not.toHaveBeenCalled();
  });
});
