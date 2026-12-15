import { layoutGitGraph, type GitGraphLayout } from "@shared/git-graph-layout";
import type { GitGraphCommit, GitGraphContext, GitGraphQuery, GitGraphSnapshot } from "@shared/git-graph-types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../ipc-error";
import { graphApi } from "./graph-api";
import { readStored, writeStored } from "./graph-columns";
import { freshCommits, graphRows } from "./graph-rows";

const PAGE_SIZE = 300;
const REMOTES_KEY = "multi-cli-work.git-graph.remotes.v1";
/** 새 커밋이 미끄러져 들어오는 움직임이 끝난 뒤. 남겨 두면 스크롤로 다시 그려질 때마다 또 움직인다. */
const FRESH_MS = 1_200;
const NONE: ReadonlySet<string> = new Set();

interface Loaded {
  query: GitGraphQuery;
  snapshot: GitGraphSnapshot;
}

export interface GraphData {
  context: GitGraphContext | null;
  snapshot: GitGraphSnapshot | null;
  rows: GitGraphCommit[];
  layout: GitGraphLayout;
  fresh: ReadonlySet<string>;
  loading: boolean;
  error: string | null;
  query: GitGraphQuery;
  setBranches(branches: string[] | null): void;
  setIncludeRemotes(include: boolean): void;
  loadMore(): void;
  refresh(): Promise<GitGraphSnapshot | null>;
}

const sameFilter = (a: GitGraphQuery, b: GitGraphQuery) => a.branches === b.branches && a.includeRemotes === b.includeRemotes;

export function useGraphData(): GraphData {
  const [context, setContext] = useState<GitGraphContext | null>(null);
  const [query, setQuery] = useState<GitGraphQuery>(() => ({
    count: PAGE_SIZE,
    branches: null,
    includeRemotes: readStored(REMOTES_KEY) !== "0",
  }));
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(NONE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /** 늦게 끝난 읽기가 새 화면을 덮지 않게 한다. */
  const generation = useRef(0);
  const latestQuery = useRef(query);
  latestQuery.current = query;
  const latestLoaded = useRef(loaded);
  latestLoaded.current = loaded;

  const refresh = useCallback(async (): Promise<GitGraphSnapshot | null> => {
    const current = ++generation.current;
    const asked = latestQuery.current;
    setLoading(true);
    try {
      const snapshot = await graphApi().load(asked);
      if (current !== generation.current) return snapshot;
      const before = latestLoaded.current;
      if (before && sameFilter(before.query, asked)) setFresh(freshCommits(before.snapshot.commits, snapshot.commits));
      setLoaded({ query: asked, snapshot });
      setError(null);
      setLoading(false);
      return snapshot;
    } catch (cause) {
      if (current === generation.current) {
        setError(errorMessage(cause));
        setLoading(false);
      }
      return null;
    }
  }, []);

  useEffect(() => void refresh(), [refresh, query]);

  useEffect(() => {
    let stale = false;
    const api = graphApi();
    const show = (next: GitGraphContext) => {
      if (!stale) setContext(next);
    };
    void api.context().then(show, () => undefined);
    const stopContext = api.onContextChange((next) => {
      show(next);
      // 다른 워크트리다. 앞의 화면을 남겨 두면 잠깐이라도 다른 폴더의 HEAD를 이 폴더 것으로 보게 된다.
      setLoaded(null);
      latestLoaded.current = null;
      setQuery((previous) => ({ ...previous, count: PAGE_SIZE }));
    });
    const stopChanges = api.onRepositoryChange(() => void refresh());
    return () => {
      stale = true;
      stopContext();
      stopChanges();
    };
  }, [refresh]);

  useEffect(() => {
    if (fresh.size === 0) return;
    const timer = setTimeout(() => setFresh(NONE), FRESH_MS);
    return () => clearTimeout(timer);
  }, [fresh]);

  const snapshot = loaded?.snapshot ?? null;
  const rows = useMemo(() => (snapshot ? graphRows(snapshot) : []), [snapshot]);
  const layout = useMemo(() => layoutGitGraph(rows), [rows]);

  const loadMore = useCallback(() => {
    const current = latestLoaded.current;
    // 이미 더 달라고 한 뒤면(요청이 목록보다 앞서 있으면) 기다린다.
    if (!current?.snapshot.hasMore || current.query.count < latestQuery.current.count) return;
    setQuery((previous) => ({ ...previous, count: current.query.count + PAGE_SIZE }));
  }, []);

  return {
    context,
    snapshot,
    rows,
    layout,
    fresh,
    loading,
    error,
    query,
    setBranches: (branches) => setQuery((previous) => ({ ...previous, branches, count: PAGE_SIZE })),
    setIncludeRemotes: (includeRemotes) => {
      writeStored(REMOTES_KEY, includeRemotes ? null : "0");
      setQuery((previous) => ({ ...previous, includeRemotes, count: PAGE_SIZE }));
    },
    loadMore,
    refresh,
  };
}
