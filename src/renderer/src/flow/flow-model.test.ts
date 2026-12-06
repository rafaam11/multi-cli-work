import { describe, expect, it } from "vitest";
import {
  LINEAR_NODE_ID,
  MCW_NODE_ID,
  USER_NODE_ID,
  buildFlowGraph,
  folderNodeId,
  latestJkMessageBySession,
  pcNodeId,
  replyExcerpt,
  sessionNodeId,
  signalsFromBoardMessage,
  toneOfStatus,
} from "./flow-model";
import {
  boardMessage,
  docsFolder,
  graphInput,
  linearSummary,
  mcwRepo,
  pcFixture,
  sessionFixture,
  workProject,
} from "./flow-test-fixtures";

const edge = (graph: ReturnType<typeof buildFlowGraph>, id: string) => graph.edges.find((candidate) => candidate.id === id);
const node = (graph: ReturnType<typeof buildFlowGraph>, id: string) => graph.nodes.find((candidate) => candidate.id === id);

describe("toneOfStatus", () => {
  it("keeps the attention states and folds the quiet ones", () => {
    expect(toneOfStatus("working")).toBe("working");
    expect(toneOfStatus("awaiting-input")).toBe("awaiting-input");
    expect(toneOfStatus("awaiting-approval")).toBe("awaiting-approval");
    expect(toneOfStatus("error")).toBe("error");
    expect(toneOfStatus("starting")).toBe("idle");
    expect(toneOfStatus("idle")).toBe("idle");
    expect(toneOfStatus("exited")).toBe("off");
  });
});

describe("buildFlowGraph", () => {
  it("draws only you and MCW, plus the Linear node, when there are no sessions", () => {
    const graph = buildFlowGraph(graphInput());
    expect(graph.nodes.map((entry) => entry.id)).toEqual([USER_NODE_ID, MCW_NODE_ID, LINEAR_NODE_ID]);
    expect(graph.edges.map((entry) => entry.id)).toEqual(["user-mcw"]);
  });

  it("groups sessions by folder name and puts folderless tool sessions last", () => {
    const graph = buildFlowGraph(
      graphInput({
        sessions: [
          sessionFixture({ id: "tool", projectId: null, tool: "claude-update", createdAt: "2026-12-06T00:00:00.000Z" }),
          sessionFixture({ id: "b", projectId: mcwRepo.id, createdAt: "2026-12-06T02:00:00.000Z" }),
          sessionFixture({ id: "docs", projectId: docsFolder.id, kind: "codex" }),
          sessionFixture({ id: "a", projectId: mcwRepo.id, createdAt: "2026-12-06T01:00:00.000Z" }),
        ],
      }),
    );
    const order = graph.nodes.filter((entry) => entry.kind === "session").map((entry) => entry.sessionId);
    // "R_바이브코딩" sorts before "multi-cli-work" by localeCompare? Compare explicitly instead of guessing.
    const docsFirst = "R_바이브코딩".localeCompare("multi-cli-work") < 0;
    expect(order).toEqual(docsFirst ? ["docs", "a", "b", "tool"] : ["a", "b", "docs", "tool"]);
    expect(edge(graph, `${sessionNodeId("tool")}-folder`)).toBeUndefined();
    expect(edge(graph, `mcw-${sessionNodeId("tool")}`)).toBeDefined();
  });

  it("flows the target edge only while working and pulses waiting towards you", () => {
    const graph = buildFlowGraph(
      graphInput({
        sessions: [
          sessionFixture({ id: "w", status: "working" }),
          sessionFixture({ id: "i", status: "awaiting-input" }),
          sessionFixture({ id: "x", status: "exited" }),
        ],
      }),
    );
    expect(edge(graph, `mcw-${sessionNodeId("w")}`)?.tone).toBe("working");
    expect(edge(graph, `${sessionNodeId("w")}-folder`)?.tone).toBe("working");
    expect(edge(graph, `mcw-${sessionNodeId("i")}`)?.tone).toBe("awaiting-input");
    expect(edge(graph, `${sessionNodeId("i")}-folder`)?.tone).toBe("idle");
    expect(edge(graph, `${sessionNodeId("x")}-folder`)?.tone).toBe("off");
    expect(edge(graph, "user-mcw")?.tone).toBe("awaiting-input");
    expect(node(graph, USER_NODE_ID)?.sublabel).toBe("응답 대기 1");
    expect(node(graph, folderNodeId(mcwRepo.id))?.tone).toBe("working");
  });

  it("ranks approval over input over error for the you-and-MCW tone", () => {
    const tones = (statuses: Parameters<typeof sessionFixture>[0]["status"][]) =>
      buildFlowGraph(graphInput({ sessions: statuses.map((status, index) => sessionFixture({ id: `s${index}`, status })) })).nodes.find(
        (entry) => entry.id === USER_NODE_ID,
      )?.tone;
    expect(tones(["error", "awaiting-input", "awaiting-approval"])).toBe("awaiting-approval");
    expect(tones(["error", "awaiting-input"])).toBe("awaiting-input");
    expect(tones(["error", "working"])).toBe("error");
    expect(tones(["working"])).toBe("idle");
  });

  it("draws a docs member as a Drive folder and marks a work project kept off Drive", () => {
    const graph = buildFlowGraph(
      graphInput({
        sessions: [sessionFixture({ id: "d", projectId: docsFolder.id })],
        excludedWorkProjects: [workProject.id],
      }),
    );
    const folder = node(graph, folderNodeId(docsFolder.id));
    expect(folder?.folderRole).toBe("docs");
    expect(folder?.sublabel).toBe("Drive 과제폴더 · 바이브코딩");
    expect(folder?.excluded).toBe(true);
    expect(node(graph, sessionNodeId("d"))?.excluded).toBe(true);
  });

  it("links sessions to Linear only for a configured key and a PRJ with a Linear project", () => {
    const sessions = [sessionFixture({ id: "m", status: "working" }), sessionFixture({ id: "d", projectId: docsFolder.id })];
    expect(node(buildFlowGraph(graphInput({ sessions })), LINEAR_NODE_ID)?.sublabel).toBe("확인 중");

    const off = buildFlowGraph(graphInput({ sessions, linear: { ...linearSummary, configured: false, projects: [] } }));
    expect(node(off, LINEAR_NODE_ID)).toMatchObject({ sublabel: "연결 안 됨", tone: "off" });
    expect(off.edges.some((entry) => entry.kind === "session-linear")).toBe(false);

    const on = buildFlowGraph(graphInput({ sessions, linear: linearSummary }));
    expect(node(on, LINEAR_NODE_ID)).toMatchObject({ sublabel: "열린 이슈 12", tone: "working" });
    expect(edge(on, `${sessionNodeId("m")}-linear`)?.tone).toBe("working");
    expect(edge(on, `${sessionNodeId("d")}-linear`)).toBeUndefined();

    const capped = buildFlowGraph(
      graphInput({ sessions, linear: { ...linearSummary, projects: [{ ...linearSummary.projects[0], openCount: 50, capped: true }] } }),
    );
    expect(node(capped, LINEAR_NODE_ID)?.sublabel).toBe("열린 이슈 50+");
  });

  it("adds other PCs as dashed peers of MCW", () => {
    const graph = buildFlowGraph(graphInput({ pcs: [pcFixture("home"), pcFixture("lab", "off")] }));
    expect(node(graph, pcNodeId("home"))).toMatchObject({ kind: "pc", tone: "idle", label: "PC-home" });
    expect(edge(graph, `mcw-${pcNodeId("lab")}`)?.tone).toBe("off");
  });

  it("puts the progress suffix in the session sublabel", () => {
    const graph = buildFlowGraph(
      graphInput({ sessions: [sessionFixture({ id: "p", status: "working" })], progressSuffix: () => " · 40%" }),
    );
    expect(node(graph, sessionNodeId("p"))?.sublabel).toBe("작업 중 · 40%");
  });
});

describe("signalsFromBoardMessage", () => {
  it("sends a jk message from one session to each recipient", () => {
    expect(signalsFromBoardMessage(boardMessage({}))).toEqual([
      { from: sessionNodeId("s1"), to: sessionNodeId("s2"), tone: "message", key: `m1>${sessionNodeId("s2")}` },
    ]);
  });

  it("sends your handoff from you to the target", () => {
    const message = boardMessage({ kind: "post", author: { kind: "user" } });
    expect(signalsFromBoardMessage(message)).toMatchObject([{ from: USER_NODE_ID, to: sessionNodeId("s2"), tone: "handoff" }]);
  });

  it("sends a post without recipients to MCW and skips events", () => {
    expect(signalsFromBoardMessage(boardMessage({ kind: "post", to: [] }))).toMatchObject([
      { from: sessionNodeId("s1"), to: MCW_NODE_ID, tone: "message" },
    ]);
    expect(signalsFromBoardMessage(boardMessage({ kind: "event", author: { kind: "system" } }))).toEqual([]);
  });

  it("does not send a session a signal to itself", () => {
    const message = boardMessage({ to: [{ sessionId: "s1", name: "Claude Code", agent: "claude" }] });
    expect(signalsFromBoardMessage(message)).toMatchObject([{ from: sessionNodeId("s1"), to: MCW_NODE_ID, tone: "message" }]);
  });

  it("keys a jk send by its delivery, so the copy on the other folder's board shares the key", () => {
    const recipient = { sessionId: "s2", name: "Codex", agent: "codex", deliveryId: "d-7" };
    const first = signalsFromBoardMessage(boardMessage({ id: "on-sender-board", to: [recipient] }));
    const second = signalsFromBoardMessage(boardMessage({ id: "on-target-board", to: [recipient] }));
    expect(first[0].key).toBe("delivery:d-7");
    expect(second[0].key).toBe(first[0].key);
  });
});

describe("latestJkMessageBySession", () => {
  it("keeps the newest message each session sent or received, ignoring events", () => {
    const older = boardMessage({ id: "old", createdAt: "2026-12-06T01:00:00.000Z" });
    const newer = boardMessage({ id: "new", createdAt: "2026-12-06T02:00:00.000Z", to: [] });
    const event = boardMessage({ id: "event", kind: "event", createdAt: "2026-12-06T03:00:00.000Z" });
    const latest = latestJkMessageBySession([older, newer, event]);
    expect(latest.s1.id).toBe("new");
    expect(latest.s2.id).toBe("old");
  });
});

describe("replyExcerpt", () => {
  it("returns null for nothing and keeps the first lines", () => {
    expect(replyExcerpt(null)).toBeNull();
    expect(replyExcerpt("  \n ")).toBeNull();
    expect(replyExcerpt("a\n\n\n\nb", 6)).toBe("a\n\nb");
    expect(replyExcerpt("1\n2\n3\n4", 2)).toBe("1\n2\n…");
  });

  it("cuts long text by code point", () => {
    expect(replyExcerpt("가".repeat(10), 6, 4)).toBe("가가가가…");
  });
});
