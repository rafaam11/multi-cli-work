import { describe, expect, it } from "vitest";
import { FLOW_NARROW_BREAKPOINT, layoutFlow, signalPath } from "./flow-layout";
import { LINEAR_NODE_ID, MCW_NODE_ID, USER_NODE_ID, buildFlowGraph, folderNodeId, pcNodeId, sessionNodeId } from "./flow-model";
import { docsFolder, graphInput, linearSummary, mcwRepo, pcFixture, sessionFixture } from "./flow-test-fixtures";

function sampleGraph() {
  return buildFlowGraph(
    graphInput({
      sessions: [
        sessionFixture({ id: "a", projectId: mcwRepo.id, status: "working" }),
        sessionFixture({ id: "b", projectId: mcwRepo.id, createdAt: "2026-12-06T01:00:00.000Z" }),
        sessionFixture({ id: "c", projectId: docsFolder.id }),
      ],
      linear: linearSummary,
      pcs: [pcFixture("home")],
    }),
  );
}

const bottomOf = (rect: { y: number; height: number }) => rect.y + rect.height;

describe("layoutFlow", () => {
  it("lays out four columns left to right on a wide canvas", () => {
    const layout = layoutFlow(sampleGraph(), 1200);
    const { rects } = layout;
    expect(layout.narrow).toBe(false);
    expect(rects[USER_NODE_ID].x).toBeLessThan(rects[MCW_NODE_ID].x);
    expect(rects[MCW_NODE_ID].x + rects[MCW_NODE_ID].width).toBeLessThan(rects[sessionNodeId("a")].x);
    expect(rects[sessionNodeId("a")].x + rects[sessionNodeId("a")].width).toBeLessThan(rects[folderNodeId(mcwRepo.id)].x);
    expect(rects[folderNodeId(mcwRepo.id)].x + rects[folderNodeId(mcwRepo.id)].width).toBeLessThanOrEqual(1200);
  });

  it("never overlaps two nodes in the same column", () => {
    const { rects } = layoutFlow(sampleGraph(), 1200);
    const columns = new Map<number, { y: number; height: number }[]>();
    for (const rect of Object.values(rects)) columns.set(rect.x, [...(columns.get(rect.x) ?? []), rect]);
    for (const column of columns.values()) {
      const sorted = [...column].sort((left, right) => left.y - right.y);
      for (let index = 1; index < sorted.length; index++) {
        expect(sorted[index].y).toBeGreaterThanOrEqual(bottomOf(sorted[index - 1]));
      }
    }
  });

  it("gives every edge a path and covers every node in the canvas height", () => {
    const graph = sampleGraph();
    const layout = layoutFlow(graph, 1200);
    for (const entry of graph.edges) expect(layout.paths[entry.id]).toMatch(/^M /);
    for (const rect of Object.values(layout.rects)) expect(bottomOf(rect)).toBeLessThanOrEqual(layout.height);
  });

  it("puts other PCs below every session so their wire runs under the sessions", () => {
    const { rects } = layoutFlow(sampleGraph(), 1200);
    const lowestSession = Math.max(...["a", "b", "c"].map((id) => bottomOf(rects[sessionNodeId(id)])));
    expect(rects[pcNodeId("home")].y).toBeGreaterThan(lowestSession);
  });

  it("keeps a resource near the sessions that use it", () => {
    const { rects } = layoutFlow(sampleGraph(), 1200);
    const docsSession = rects[sessionNodeId("c")];
    const docsTarget = rects[folderNodeId(docsFolder.id)];
    const repoTarget = rects[folderNodeId(mcwRepo.id)];
    const sessionAbove = rects[sessionNodeId("a")].y < docsSession.y;
    expect(repoTarget.y < docsTarget.y).toBe(sessionAbove);
    expect(rects[LINEAR_NODE_ID]).toBeDefined();
  });

  it("stacks you over MCW in one narrow column below the breakpoint", () => {
    const layout = layoutFlow(sampleGraph(), FLOW_NARROW_BREAKPOINT - 1);
    expect(layout.narrow).toBe(true);
    expect(layout.rects[USER_NODE_ID].x).toBe(layout.rects[MCW_NODE_ID].x);
    expect(layout.rects[MCW_NODE_ID].y).toBeGreaterThan(bottomOf(layout.rects[USER_NODE_ID]));
    // The wire leaves from your bottom edge and goes straight down into MCW.
    const user = layout.rects[USER_NODE_ID];
    expect(layout.paths["user-mcw"].startsWith(`M ${user.x + user.width / 2} ${user.y + user.height} `)).toBe(true);
    expect(layout.width).toBe(FLOW_NARROW_BREAKPOINT - 1);
  });

  it("is deterministic for the same graph and width", () => {
    expect(layoutFlow(sampleGraph(), 900)).toEqual(layoutFlow(sampleGraph(), 900));
  });
});

describe("signalPath", () => {
  const layout = layoutFlow(sampleGraph(), 1200);

  it("bends a session-to-session message out to the left of the sessions", () => {
    const path = signalPath(layout, sessionNodeId("a"), sessionNodeId("c"));
    const start = layout.rects[sessionNodeId("a")];
    expect(path).toMatch(new RegExp(`^M ${start.x} `));
    expect(path).toContain(" C ");
  });

  it("routes your handoff through MCW", () => {
    const path = signalPath(layout, USER_NODE_ID, sessionNodeId("b"));
    expect(path).toContain(" L ");
  });

  it("brings another PC's record up into MCW and sends a publish down", () => {
    expect(signalPath(layout, pcNodeId("home"), MCW_NODE_ID)).toMatch(/^M .* L .* C /);
    expect(signalPath(layout, MCW_NODE_ID, pcNodeId("home"))).toMatch(/^M .* C .* L /);
  });

  it("returns null for a node that is not on screen", () => {
    expect(signalPath(layout, sessionNodeId("gone"), MCW_NODE_ID)).toBeNull();
  });
});
