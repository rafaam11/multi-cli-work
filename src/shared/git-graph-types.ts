import type { AppearanceSettings } from "./settings-types";

export type GitGraphRefKind = "head" | "local" | "remote" | "tag" | "stash";

export interface GitGraphRef {
  /** 화면에 보이는 이름. 원격 브랜치는 `origin/main`, stash는 `stash@{0}`. */
  name: string;
  fullName: string;
  kind: GitGraphRefKind;
  /** 원격 브랜치만: 원격의 이름(`origin`). 원격 이름에 `/`가 들어갈 수 있어 main이 나눠 준다. */
  remote?: string;
}

export interface GitGraphCommit {
  hash: string;
  parents: string[];
  subject: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  committedAt: string;
  refs: GitGraphRef[];
}

export interface GitGraphBranch {
  fullName: string;
  name: string;
  hash: string;
  remote?: string;
  /** 로컬 브랜치만: 추적하는 원격 브랜치의 짧은 이름. */
  upstream?: string;
}

/** 멈춰 있는 작업. 터미널에서 이어 가거나 이 창에서 중단한다. */
export type GitGraphOperation = "merge" | "rebase" | "cherry-pick" | "revert";

export interface GitGraphQuery {
  /** 맨 위부터 몇 개. 더 볼 때는 이 값을 늘려 처음부터 다시 읽는다. */
  count: number;
  /** 보일 브랜치의 전체 ref 이름. null이면 모두. */
  branches: string[] | null;
  includeRemotes: boolean;
}

export interface GitGraphHead {
  hash: string;
  branch: string | null;
}

export interface GitGraphSnapshot {
  commits: GitGraphCommit[];
  hasMore: boolean;
  /** 커밋이 하나도 없는 저장소는 null. `branch`가 null이면 detached HEAD다. */
  head: GitGraphHead | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  branches: GitGraphBranch[];
  remotes: string[];
  /** 커밋하지 않은 파일 수(추적 안 된 파일 포함). */
  changeCount: number;
  operation: GitGraphOperation | null;
}

/** `?`는 아직 추적하지 않는 파일, `U`는 충돌. */
export type GitGraphFileStatus = "M" | "A" | "D" | "R" | "U" | "?";

export interface GitGraphFile {
  path: string;
  oldPath?: string;
  status: GitGraphFileStatus;
  /** 바이너리와 추적 안 된 파일은 null. */
  additions: number | null;
  deletions: number | null;
}

export interface GitGraphCommitDetails {
  hash: string;
  parents: string[];
  subject: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  committerName: string;
  committerEmail: string;
  committedAt: string;
  files: GitGraphFile[];
}

/** 커밋하지 않은 변경을 커밋 해시 자리에 쓸 때의 이름. */
export const WORKING_TREE = "*";

/** 비교의 양 끝. `from`이 null이면 빈 트리(최초 커밋), `to`가 `*`이면 작업 폴더. */
export interface GitGraphRange {
  from: string | null;
  to: string;
}

export interface GitGraphDiffRequest extends GitGraphRange {
  path: string;
  oldPath?: string;
}

export interface GitGraphFileDiff {
  original: string;
  modified: string;
  binary: boolean;
  truncated: boolean;
}

export interface GitGraphTagDetails {
  name: string;
  hash: string;
  /** 주석 없는 태그는 아래가 모두 null. */
  taggerName: string | null;
  taggerEmail: string | null;
  taggedAt: string | null;
  message: string | null;
}

export type GitGraphResetMode = "soft" | "mixed" | "hard";

export type GitGraphAction =
  | { type: "checkout-branch"; branch: string }
  | { type: "checkout-remote-branch"; remote: string; branch: string; localName: string }
  | { type: "checkout-commit"; hash: string }
  | { type: "create-branch"; hash: string; name: string; checkout: boolean }
  | { type: "rename-branch"; branch: string; name: string }
  /** `hash`는 화면이 본 브랜치 끝. 그새 움직였으면 지우지 않는다. */
  | { type: "delete-branch"; branch: string; hash: string; force: boolean }
  | { type: "delete-remote-branch"; remote: string; branch: string }
  | { type: "push-branch"; branch: string; remote: string; force: boolean }
  /** `ref`는 전체 ref 이름이나 커밋 해시. */
  | { type: "merge"; ref: string; noFastForward: boolean; squash: boolean }
  | { type: "rebase"; onto: string }
  | { type: "reset"; hash: string; mode: GitGraphResetMode }
  /** `mainline`은 merge 커밋일 때 기준으로 삼을 부모의 번호(1부터). */
  | { type: "cherry-pick"; hash: string; mainline: number | null; noCommit: boolean }
  | { type: "revert"; hash: string; mainline: number | null }
  | { type: "drop"; hash: string }
  | { type: "create-tag"; hash: string; name: string; message: string | null }
  | { type: "delete-tag"; tag: string; remote: string | null }
  | { type: "push-tag"; tag: string; remote: string }
  | { type: "stash-save"; message: string; includeUntracked: boolean }
  | { type: "stash-apply"; hash: string }
  | { type: "stash-pop"; hash: string }
  | { type: "stash-drop"; hash: string }
  | { type: "stash-branch"; hash: string; name: string }
  | { type: "discard-changes" }
  | { type: "clean-untracked" }
  | { type: "fetch" }
  | { type: "pull" }
  | { type: "abort"; operation: GitGraphOperation };

export type GitGraphActionType = GitGraphAction["type"];

/** 이 창이 보고 있는 저장소. 같은 저장소의 다른 워크트리에서 열면 바뀐다. */
export interface GitGraphContext {
  /** 같은 저장소면 같은 값. 화면이 열 폭 같은 것을 기억하는 열쇠로만 쓴다. */
  repository: string;
  root: string;
  label: string;
}

export interface GitGraphAppearance extends Pick<AppearanceSettings, "theme" | "effects"> {
  reduceMotion: boolean;
}

export interface GitGraphWindowState {
  maximized: boolean;
}

/** Git Graph 창의 preload가 `window.gitGraph`로 내놓는 전부. 어느 저장소인지는 main이 창을 보고 안다. */
export interface GitGraphWindowApi {
  context(): Promise<GitGraphContext>;
  onContextChange(listener: (context: GitGraphContext) => void): () => void;
  appearance(): Promise<GitGraphAppearance>;
  onAppearanceChange(listener: (appearance: GitGraphAppearance) => void): () => void;
  load(query: GitGraphQuery): Promise<GitGraphSnapshot>;
  /** 저장소가 이 창 밖에서 바뀌었다(세션의 커밋, 다른 앱의 checkout). */
  onRepositoryChange(listener: () => void): () => void;
  commitDetails(hash: string): Promise<GitGraphCommitDetails>;
  changedFiles(range: GitGraphRange): Promise<GitGraphFile[]>;
  fileDiff(request: GitGraphDiffRequest): Promise<GitGraphFileDiff>;
  tagDetails(name: string): Promise<GitGraphTagDetails>;
  /** `seenHead`는 화면이 보던 HEAD. HEAD를 바꾸는 작업은 그새 커밋이나 브랜치가 달라졌으면 거절한다. */
  run(action: GitGraphAction, seenHead: GitGraphHead | null): Promise<void>;
  /** 지금 이 폴더에서 작업 중인 세션의 이름들. 위험한 작업 전에 묻는다. */
  workingSessions(): Promise<string[]>;
  copyText(text: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  windowState(): Promise<GitGraphWindowState>;
  onWindowState(listener: (state: GitGraphWindowState) => void): () => void;
}
