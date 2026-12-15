import { describe, expect, it } from "vitest";
import { layoutGitGraph } from "./git-graph-layout";

const commit = (hash: string, ...parents: string[]) => ({ hash, parents });

/** Lanes and colours keyed by hash, which reads better in assertions than positional arrays. */
function nodesByHash(commits: { hash: string; parents: string[] }[]) {
  const layout = layoutGitGraph(commits);
  return {
    layout,
    lane: (hash: string) => layout.nodes.find((node) => node.hash === hash)?.lane,
    color: (hash: string) => layout.nodes.find((node) => node.hash === hash)?.colorIndex,
  };
}

/** A children-first history with merges, side branches and several tips. Same seed, same history. */
function randomHistory(seed: number, size: number) {
  let state = seed;
  const next = (limit: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
  return Array.from({ length: size }, (_unused, row) => {
    const left = size - row - 1;
    if (left === 0 || next(25) === 0) return commit(`c${row}`);
    const first = row + 1 + next(Math.min(left, 6));
    const second = row + 1 + next(Math.min(left, 10));
    return next(4) === 0 && second !== first ? commit(`c${row}`, `c${first}`, `c${second}`) : commit(`c${row}`, `c${first}`);
  });
}

describe("layoutGitGraph", () => {
  it("keeps a linear history in one lane and one colour", () => {
    const layout = layoutGitGraph([commit("c", "b"), commit("b", "a"), commit("a")]);

    expect(layout.nodes.map((node) => node.lane)).toEqual([0, 0, 0]);
    // The regression that made the old graph look wrong: colour must follow the branch, not the column.
    expect(layout.nodes.map((node) => node.colorIndex)).toEqual([0, 0, 0]);
    expect(layout.laneCount).toBe(1);
  });

  it("opens a lane for a merge and rejoins it", () => {
    const layout = layoutGitGraph([commit("m", "l", "r"), commit("l", "b"), commit("r", "b"), commit("b")]);

    expect(layout.nodes.map((node) => node.lane)).toEqual([0, 0, 1, 0]);
    expect(layout.laneCount).toBe(2);
    expect(layout.edges.filter((edge) => edge.isMerge)).toHaveLength(1);
  });

  it("keeps a branch's colour when it changes lane", () => {
    // "r" lives in lane 1 but its parent "b" sits back in lane 0; the join keeps r's colour.
    const { color, layout } = nodesByHash([commit("m", "l", "r"), commit("l", "b"), commit("r", "b"), commit("b")]);
    const join = layout.edges.find((edge) => edge.fromLane === 1 && edge.toLane === 0);

    expect(color("m")).toBe(color("l"));
    expect(color("r")).not.toBe(color("m"));
    expect(join?.colorIndex).toBe(color("r"));
  });

  it("fans an octopus merge into one lane per extra parent", () => {
    const layout = layoutGitGraph([
      commit("o", "a", "b", "c", "d"),
      commit("a", "root"),
      commit("b", "root"),
      commit("c", "root"),
      commit("d", "root"),
      commit("root"),
    ]);

    expect(layout.laneCount).toBe(4);
    expect(layout.edges.filter((edge) => edge.isMerge)).toHaveLength(3);
    expect(layout.nodes.at(-1)?.lane).toBe(0);
  });

  it("gives a root commit a node but no edges", () => {
    const layout = layoutGitGraph([commit("only")]);

    expect(layout.nodes).toEqual([{ hash: "only", row: 0, lane: 0, colorIndex: 0 }]);
    expect(layout.edges).toEqual([]);
  });

  it("marks a parent outside the loaded pages instead of pointing at nothing", () => {
    // The old renderer resolved this to lane -1 and drew the line off the left of the canvas; every
    // commit at a page boundary hit it.
    const layout = layoutGitGraph([commit("tip", "notloaded")]);

    expect(layout.edges).toHaveLength(1);
    expect(layout.edges[0].toRow).toBeNull();
    expect(layout.edges[0].toLane).toBe(0);
  });

  it("reuses a lane once its commit is consumed", () => {
    const layout = layoutGitGraph([
      commit("d", "c"),
      commit("c", "b", "x"),
      commit("b", "a"),
      commit("x", "a"),
      commit("a"),
    ]);

    expect(layout.laneCount).toBe(2);
  });

  it("does not burn a palette entry on a parent that already has a colour", () => {
    // "b" is coloured when "x" claims it, so the merge in "m" must not spend a fresh colour on it —
    // otherwise every later branch is shifted along the palette and colours appear to skip.
    const { color } = nodesByHash([
      commit("x", "b"),
      commit("m", "a", "b"),
      commit("a"),
      commit("y", "b"),
      commit("b"),
    ]);

    expect(color("x")).toBe(0);
    expect(color("m")).toBe(1);
    expect(color("y")).toBe(2);
  });

  it("keeps a side branch's lane until it reaches the parent", () => {
    // "r" joins "b" two rows down. Freeing its lane at "r" let the unrelated tip "t" be drawn on the line.
    const { lane, layout } = nodesByHash([
      commit("m", "l", "r"),
      commit("l", "b"),
      commit("r", "b"),
      commit("t", "u"),
      commit("u"),
      commit("b"),
    ]);

    expect(lane("r")).toBe(1);
    expect(lane("t")).toBe(2);
    expect(layout.edges.find((edge) => edge.fromRow === 2)).toMatchObject({ fromLane: 1, viaLane: 1, toLane: 0 });
  });

  it("turns a merge into the other branch's lane straight away", () => {
    const { layout } = nodesByHash([commit("m", "l", "r"), commit("l", "b"), commit("r", "b"), commit("b")]);

    expect(layout.edges.find((edge) => edge.isMerge)).toMatchObject({ fromLane: 0, viaLane: 1, toLane: 1 });
  });

  it("never runs a line through another commit, nor two unrelated lines down one lane", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const commits = randomHistory(seed, 70);
      const { nodes, edges } = layoutGitGraph(commits);
      for (const edge of edges) {
        const end = edge.toRow ?? commits.length;
        const crossed = nodes.filter((node) => node.row > edge.fromRow && node.row < end && node.lane === edge.viaLane);
        expect(crossed, `seed ${seed}, edge from row ${edge.fromRow}`).toEqual([]);
        for (const other of edges) {
          if (other === edge || other.viaLane !== edge.viaLane || other.toRow === edge.toRow) continue;
          const from = Math.max(edge.fromRow, other.fromRow);
          const to = Math.min(end, other.toRow ?? commits.length);
          // One shared row is a line ending where the next begins; more than that is an overlap.
          expect(to - from, `seed ${seed}, rows ${edge.fromRow} and ${other.fromRow}`).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("leaves the rows above untouched when more commits are loaded", () => {
    const commits = randomHistory(7, 90);
    const short = layoutGitGraph(commits.slice(0, 40));
    const long = layoutGitGraph(commits);

    expect(long.nodes.slice(0, 40)).toEqual(short.nodes);
  });

  it("returns an empty layout for an empty log", () => {
    expect(layoutGitGraph([])).toEqual({ nodes: [], edges: [], laneCount: 0 });
  });
});
