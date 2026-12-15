import type { GitGraphWindowApi } from "@shared/git-graph-types";

declare global {
  interface Window {
    /** Git Graph 창의 preload(src/preload/git-graph.ts)만 내놓는다. 메인 창에는 없다. */
    gitGraph: GitGraphWindowApi;
  }
}

export const graphApi = (): GitGraphWindowApi => window.gitGraph;
