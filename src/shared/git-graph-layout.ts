/** The topology-bearing subset of a commit. `GitGraphCommit` satisfies it structurally. */
export interface GitGraphTopology {
  hash: string;
  parents: string[];
}

export interface GitGraphNode {
  hash: string;
  row: number;
  lane: number;
  colorIndex: number;
}

/**
 * A line from a commit to one of its parents. It leaves `fromLane`, runs down `viaLane`, and lands in
 * `toLane`, so it bends at most twice: just below the commit and just above the parent.
 */
export interface GitGraphEdge {
  fromRow: number;
  /** The parent's row, or null when the parent has not been loaded yet. */
  toRow: number | null;
  fromLane: number;
  viaLane: number;
  toLane: number;
  colorIndex: number;
  /** True for a merge's second and later parents. */
  isMerge: boolean;
}

export interface GitGraphLayout {
  nodes: GitGraphNode[];
  edges: GitGraphEdge[];
  laneCount: number;
}

/**
 * Assigns every commit a lane and a colour in one pass over the children-first log.
 *
 * The first child to name a parent decides where that parent goes: a first parent continues its
 * child's lane and colour, which keeps a branch one straight, single-coloured column, while the extra
 * parents of a merge open lanes of their own. A lane slot holds the hash its line is heading for and
 * stays taken until that commit's row, so a side branch on its way back to the mainline can never have
 * another commit drawn on top of it.
 *
 * Nothing here looks ahead, so loading more commits leaves the rows above untouched.
 */
export function layoutGitGraph(commits: readonly GitGraphTopology[]): GitGraphLayout {
  const rowOf = new Map<string, number>();
  commits.forEach((commit, row) => rowOf.set(commit.hash, row));

  const lanes: (string | null)[] = [];
  const placeOf = new Map<string, { lane: number; colorIndex: number }>();
  const nodes: GitGraphNode[] = [];
  const edges: GitGraphEdge[] = [];
  let nextColor = 0;
  let laneCount = 0;

  const firstFreeLane = (): number => {
    const free = lanes.indexOf(null);
    return free === -1 ? lanes.length : free;
  };

  const reserve = (lane: number, hash: string): void => {
    lanes[lane] = hash;
    laneCount = Math.max(laneCount, lane + 1);
  };

  commits.forEach((commit, row) => {
    // A branch tip no loaded child pointed at opens its own lane and colour.
    const place = placeOf.get(commit.hash) ?? { lane: firstFreeLane(), colorIndex: nextColor++ };
    laneCount = Math.max(laneCount, place.lane + 1);
    nodes.push({ hash: commit.hash, row, ...place });
    // Every line that was heading here has arrived.
    lanes.forEach((waiting, lane) => {
      if (waiting === commit.hash) lanes[lane] = null;
    });
    if (lanes.length <= place.lane) lanes[place.lane] = null;

    commit.parents.forEach((parent, index) => {
      const isMerge = index > 0;
      const claimed = placeOf.get(parent);
      let target = claimed;
      if (!target) {
        target = isMerge
          ? { lane: firstFreeLane(), colorIndex: nextColor++ }
          : { lane: place.lane, colorIndex: place.colorIndex };
        placeOf.set(parent, target);
      }
      // A first parent is reached down this commit's own lane, a merged one down the parent's.
      const viaLane = isMerge ? target.lane : place.lane;
      reserve(viaLane, parent);
      edges.push({
        fromRow: row,
        toRow: rowOf.get(parent) ?? null,
        fromLane: place.lane,
        viaLane,
        toLane: target.lane,
        colorIndex: isMerge ? target.colorIndex : place.colorIndex,
        isMerge,
      });
    });
  });

  return { nodes, edges, laneCount };
}
