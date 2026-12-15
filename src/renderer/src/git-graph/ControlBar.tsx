import type { GitGraphActionType, GitGraphBranch, GitGraphSnapshot } from "@shared/git-graph-types";
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, Cloud, CloudDownload, GitBranch, LocateFixed, RefreshCw, Search } from "lucide-react";
import { useCallback, useState } from "react";
import { useDismissable } from "../use-dismissable";

const ALL = "모든 브랜치";

function pickerLabel(chosen: readonly string[] | null, branches: readonly GitGraphBranch[]): string {
  const found = branches.filter((branch) => chosen?.includes(branch.fullName));
  if (found.length === 0) return ALL;
  return found.length === 1 ? found[0]!.name : `${found[0]!.name} 외 ${found.length - 1}개`;
}

function BranchPicker({ branches, chosen, includeRemotes, onChoose }: {
  branches: readonly GitGraphBranch[];
  chosen: readonly string[] | null;
  includeRemotes: boolean;
  onChoose(branches: string[] | null): void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const close = useCallback(() => setOpen(false), []);
  const anchor = useDismissable(close);
  const needle = filter.trim().toLowerCase();
  const listed = branches.filter((branch) => (includeRemotes || branch.remote === undefined) && branch.name.toLowerCase().includes(needle));

  const toggle = (fullName: string) => {
    const next = chosen?.includes(fullName) ? chosen.filter((name) => name !== fullName) : [...(chosen ?? []), fullName];
    onChoose(next.length === 0 ? null : next);
  };

  return (
    <div
      className="gg-picker"
      ref={anchor}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
      }}
    >
      <button
        type="button"
        className="text-button compact gg-picker-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="보일 브랜치 고르기"
        onClick={() => {
          setOpen((value) => !value);
          setFilter("");
        }}
      >
        <GitBranch size={13} aria-hidden="true" />
        <span>{pickerLabel(chosen, branches)}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open ? (
        <div className="gg-picker-panel" role="dialog" aria-label="보일 브랜치">
          <input
            className="text-field"
            type="text"
            placeholder="브랜치 이름으로 거르기"
            aria-label="브랜치 이름으로 거르기"
            autoFocus
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <div className="gg-picker-list">
            <label className="gg-check">
              <input type="checkbox" checked={chosen === null} onChange={() => onChoose(null)} />
              <span>{ALL}</span>
            </label>
            {listed.map((branch) => (
              <label key={branch.fullName} className="gg-check" title={branch.name}>
                <input type="checkbox" checked={chosen?.includes(branch.fullName) ?? false} onChange={() => toggle(branch.fullName)} />
                {branch.remote === undefined ? <GitBranch size={12} aria-hidden="true" /> : <Cloud size={12} aria-hidden="true" />}
                <span>{branch.name}</span>
              </label>
            ))}
            {listed.length === 0 ? <p className="gg-picker-empty">맞는 브랜치가 없습니다</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface ControlBarProps {
  snapshot: GitGraphSnapshot | null;
  chosenBranches: readonly string[] | null;
  includeRemotes: boolean;
  loading: boolean;
  /** 지금 돌고 있는 Git 작업. */
  running: GitGraphActionType | null;
  onChooseBranches(branches: string[] | null): void;
  onIncludeRemotes(include: boolean): void;
  onPull(): void;
  onPush(): void;
  onFetch(): void;
  onFind(): void;
  onRefresh(): void;
  onGoToHead(): void;
}

export function ControlBar({
  snapshot,
  chosenBranches,
  includeRemotes,
  loading,
  running,
  onChooseBranches,
  onIncludeRemotes,
  onPull,
  onPush,
  onFetch,
  onFind,
  onRefresh,
  onGoToHead,
}: ControlBarProps) {
  const branch = snapshot?.head?.branch ?? null;
  const hasRemote = (snapshot?.remotes.length ?? 0) > 0;
  const busy = running !== null;
  return (
    <div className="gg-controls">
      <BranchPicker branches={snapshot?.branches ?? []} chosen={chosenBranches} includeRemotes={includeRemotes} onChoose={onChooseBranches} />
      <label className="gg-check gg-controls-remotes">
        <input type="checkbox" checked={includeRemotes} onChange={(event) => onIncludeRemotes(event.target.checked)} />
        <span>원격 브랜치</span>
      </label>
      {snapshot?.head ? (
        <div className="gg-current" title={snapshot.upstream ? `원격: ${snapshot.upstream}` : "따라가는 원격 브랜치가 없습니다"}>
          <span className="gg-current-name">{branch ?? "detached HEAD"}</span>
          {branch && hasRemote ? (
            <>
              <button
                type="button"
                className="text-button compact"
                aria-label={`Pull (받을 커밋 ${snapshot.behind ?? 0}개)`}
                title={snapshot.upstream ? "원격의 새 커밋 받기 (fast-forward만)" : "따라가는 원격 브랜치가 없습니다"}
                disabled={busy || !snapshot.upstream}
                onClick={onPull}
              >
                <ArrowDownToLine size={13} className={running === "pull" ? "gg-busy" : undefined} />
                <span>{snapshot.behind ?? 0}</span>
              </button>
              <button
                type="button"
                className="text-button compact"
                aria-label={`Push (올릴 커밋 ${snapshot.ahead ?? 0}개)`}
                title="현재 브랜치를 원격에 올리기"
                disabled={busy}
                onClick={onPush}
              >
                <ArrowUpFromLine size={13} className={running === "push-branch" ? "gg-busy" : undefined} />
                <span>{snapshot.ahead ?? 0}</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <span className="gg-controls-space" />
      <button type="button" className="icon-button" aria-label="커밋 찾기" title="찾기 (Ctrl+F)" onClick={onFind}>
        <Search size={15} />
      </button>
      <button type="button" className="icon-button" aria-label="HEAD로 가기" title="HEAD로 가기 (Ctrl+H)" disabled={!snapshot?.head} onClick={onGoToHead}>
        <LocateFixed size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Fetch"
        title={hasRemote ? "원격의 최신 상태 가져오기 (fetch --prune)" : "원격 저장소가 없습니다"}
        disabled={busy || !hasRemote}
        onClick={onFetch}
      >
        <CloudDownload size={15} className={running === "fetch" ? "gg-busy" : undefined} />
      </button>
      <button type="button" className="icon-button" aria-label="새로고침" title="새로고침 (Ctrl+R)" onClick={onRefresh}>
        <RefreshCw size={14} className={loading ? "spin" : undefined} />
      </button>
    </div>
  );
}
