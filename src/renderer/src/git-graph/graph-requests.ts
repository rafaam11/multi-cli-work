import type {
  GitGraphAction,
  GitGraphActionType,
  GitGraphCommit,
  GitGraphOperation,
  GitGraphResetMode,
  GitGraphSnapshot,
} from "@shared/git-graph-types";

/** 물어볼 칸 하나. 값은 글자 아니면 참·거짓이다. */
export type RequestField =
  | { kind: "text"; id: string; label: string; initial: string; placeholder?: string; optional?: boolean; multiline?: boolean }
  | { kind: "check"; id: string; label: string; initial: boolean; hint?: string }
  | { kind: "choice"; id: string; label: string; initial: string; options: { value: string; label: string; hint?: string }[] };

export type RequestValues = Record<string, string | boolean>;

/** 실행하기 전에 띄우는 창의 내용. 다 고르면 `action`이 실제 Git 작업을 만든다. */
export interface ActionRequest {
  title: string;
  /** 무엇이 일어나는지, 위험하면 무엇이 사라지는지. */
  message?: string;
  danger?: boolean;
  confirmLabel: string;
  fields: RequestField[];
  action(values: RequestValues): GitGraphAction;
}

const text = (values: RequestValues, id: string): string => String(values[id] ?? "").trim();
const checked = (values: RequestValues, id: string): boolean => values[id] === true;
export const shortHash = (hash: string): string => hash.slice(0, 8);

/** 확인 창에서 커밋을 부르는 말. 제목이 길면 창이 커밋 제목으로 가득 찬다. */
const named = (commit: GitGraphCommit): string => {
  const subject = commit.subject.length > 60 ? `${commit.subject.slice(0, 60)}…` : commit.subject;
  return `${shortHash(commit.hash)} “${subject}”`;
};

/** 문장에서 HEAD가 있는 곳을 부르는 말. 어느 쪽이든 모음으로 끝나 조사가 어긋나지 않는다. */
export const headPlace = (snapshot: GitGraphSnapshot): string =>
  snapshot.head?.branch ? `${snapshot.head.branch} 브랜치` : "현재 위치(detached HEAD)";

/**
 * 작업 폴더의 파일을 바꾸는 일. 그 폴더에서 세션이 작업 중이면 파일이 발밑에서 바뀌므로, 묻지 않고 하던
 * checkout도 이때는 먼저 묻는다.
 */
const CHANGES_FILES: ReadonlySet<GitGraphActionType> = new Set([
  "checkout-branch",
  "checkout-remote-branch",
  "checkout-commit",
  "merge",
  "rebase",
  "reset",
  "cherry-pick",
  "revert",
  "drop",
  "stash-save",
  "stash-apply",
  "stash-pop",
  "stash-branch",
  "discard-changes",
  "clean-untracked",
  "pull",
  "abort",
]);

export const changesFiles = (action: GitGraphAction): boolean =>
  CHANGES_FILES.has(action.type) || (action.type === "create-branch" && action.checkout);

/** 끝났을 때 알려 줄 말. 그래프에서 바로 보이는 일은 말하지 않는다. */
export function doneMessage(action: GitGraphAction): string | null {
  switch (action.type) {
    case "fetch":
      return "원격의 최신 상태를 가져왔습니다";
    case "pull":
      return "현재 브랜치를 원격 최신으로 맞췄습니다";
    case "push-branch":
      return `${action.branch} 브랜치를 ${action.remote}에 push했습니다`;
    case "push-tag":
      return `${action.tag} 태그를 ${action.remote}에 push했습니다`;
    case "delete-remote-branch":
      return `${action.remote}/${action.branch} 브랜치를 원격에서 지웠습니다`;
    case "merge":
      return action.squash ? "변경을 스테이지에 올렸습니다. 커밋은 아직입니다" : null;
    case "cherry-pick":
      return action.noCommit ? "변경을 스테이지에 올렸습니다. 커밋은 아직입니다" : null;
    default:
      return null;
  }
}

/** merge 커밋은 어느 부모를 기준으로 볼지 골라야 되돌리거나 옮길 수 있다. */
function mainlineField(commit: GitGraphCommit, commits: readonly GitGraphCommit[]): RequestField[] {
  if (commit.parents.length < 2) return [];
  return [
    {
      kind: "choice",
      id: "mainline",
      label: "기준으로 삼을 부모",
      initial: "1",
      options: commit.parents.map((parent, index) => {
        const subject = commits.find((candidate) => candidate.hash === parent)?.subject;
        return {
          value: String(index + 1),
          label: `${index + 1}번 부모 · ${shortHash(parent)}${subject ? ` ${subject}` : ""}`,
        };
      }),
    },
  ];
}

const mainlineOf = (values: RequestValues): number | null =>
  values.mainline === undefined ? null : Number(values.mainline);

export const createBranchRequest = (commit: GitGraphCommit): ActionRequest => ({
  title: "브랜치 만들기",
  message: `${named(commit)}에서 새 브랜치를 시작합니다.`,
  confirmLabel: "만들기",
  fields: [
    { kind: "text", id: "name", label: "브랜치 이름", initial: "", placeholder: "feature/이름" },
    { kind: "check", id: "checkout", label: "만들고 바로 checkout", initial: true },
  ],
  action: (values) => ({
    type: "create-branch",
    hash: commit.hash,
    name: text(values, "name"),
    checkout: checked(values, "checkout"),
  }),
});

export const createTagRequest = (commit: GitGraphCommit): ActionRequest => ({
  title: "태그 만들기",
  message: `${named(commit)}에 태그를 붙입니다.`,
  confirmLabel: "만들기",
  fields: [
    { kind: "text", id: "name", label: "태그 이름", initial: "", placeholder: "v1.0.0" },
    { kind: "text", id: "message", label: "설명 (적으면 만든 사람과 날짜도 남습니다)", initial: "", optional: true, multiline: true },
  ],
  action: (values) => ({
    type: "create-tag",
    hash: commit.hash,
    name: text(values, "name"),
    message: text(values, "message") || null,
  }),
});

export const checkoutCommitRequest = (commit: GitGraphCommit): ActionRequest => ({
  title: "이 커밋으로 checkout할까요?",
  message: `${named(commit)}\n\n브랜치 없이 커밋만 보는 상태(detached HEAD)가 됩니다. 여기서 커밋하려면 브랜치를 먼저 만드세요.`,
  confirmLabel: "Checkout",
  fields: [],
  action: () => ({ type: "checkout-commit", hash: commit.hash }),
});

export const cherryPickRequest = (commit: GitGraphCommit, commits: readonly GitGraphCommit[], place: string): ActionRequest => ({
  title: "Cherry-pick할까요?",
  message: `${named(commit)}의 변경을 ${place}에 새 커밋으로 옮깁니다.`,
  confirmLabel: "Cherry-pick",
  fields: [
    ...mainlineField(commit, commits),
    { kind: "check", id: "noCommit", label: "커밋하지 않고 변경만 가져오기", initial: false },
  ],
  action: (values) => ({
    type: "cherry-pick",
    hash: commit.hash,
    mainline: mainlineOf(values),
    noCommit: checked(values, "noCommit"),
  }),
});

export const revertRequest = (commit: GitGraphCommit, commits: readonly GitGraphCommit[], place: string): ActionRequest => ({
  title: "Revert할까요?",
  message: `${named(commit)}의 변경을 거꾸로 되돌리는 커밋을 ${place}에 만듭니다. 원래 커밋은 남습니다.`,
  confirmLabel: "Revert",
  fields: mainlineField(commit, commits),
  action: (values) => ({ type: "revert", hash: commit.hash, mainline: mainlineOf(values) }),
});

export const mergeRequest = (ref: string, name: string, place: string): ActionRequest => ({
  title: "Merge할까요?",
  message: `${name}의 커밋을 ${place}에 합칩니다.`,
  confirmLabel: "Merge",
  fields: [
    {
      kind: "choice",
      id: "mode",
      label: "합치는 방법",
      initial: "default",
      options: [
        { value: "default", label: "가능하면 그대로 앞으로 (fast-forward)", hint: "갈라졌을 때만 merge 커밋을 만듭니다" },
        { value: "no-ff", label: "늘 merge 커밋 만들기" },
        { value: "squash", label: "변경만 하나로 모아 가져오기 (squash)", hint: "커밋은 직접 해야 합니다" },
      ],
    },
  ],
  action: (values) => ({
    type: "merge",
    ref,
    noFastForward: values.mode === "no-ff",
    squash: values.mode === "squash",
  }),
});

export const rebaseRequest = (onto: string, name: string, place: string): ActionRequest => ({
  title: "Rebase할까요?",
  message: `${place}의 커밋을 ${name} 위로 옮겨 다시 만듭니다. 커밋 해시가 모두 바뀌므로, 이미 push한 브랜치라면 강제 push가 필요합니다.`,
  danger: true,
  confirmLabel: "Rebase",
  fields: [],
  action: () => ({ type: "rebase", onto }),
});

export const resetRequest = (commit: GitGraphCommit, place: string): ActionRequest => ({
  title: "이 커밋으로 reset할까요?",
  message: `${named(commit)}\n\n이 커밋 뒤에 쌓인 커밋은 ${place}에서 빠집니다.`,
  danger: true,
  confirmLabel: "Reset",
  fields: [
    {
      kind: "choice",
      id: "mode",
      label: "파일은 어떻게 할까요",
      initial: "mixed",
      options: [
        { value: "soft", label: "Soft — 파일과 스테이지를 그대로 둠" },
        { value: "mixed", label: "Mixed — 파일은 두고 스테이지만 비움" },
        { value: "hard", label: "Hard — 파일까지 되돌림", hint: "커밋하지 않은 변경이 사라집니다" },
      ],
    },
  ],
  action: (values) => ({ type: "reset", hash: commit.hash, mode: values.mode as GitGraphResetMode }),
});

export const dropRequest = (commit: GitGraphCommit, place: string): ActionRequest => ({
  title: "이 커밋을 지울까요?",
  message: `${named(commit)}\n\n${place}에서 이 커밋의 변경이 사라지고, 뒤의 커밋은 해시가 바뀌어 다시 만들어집니다.`,
  danger: true,
  confirmLabel: "커밋 지우기",
  fields: [],
  action: () => ({ type: "drop", hash: commit.hash }),
});

export const renameBranchRequest = (branch: string): ActionRequest => ({
  title: "브랜치 이름 바꾸기",
  message: "원격 브랜치의 이름은 바뀌지 않습니다.",
  confirmLabel: "바꾸기",
  fields: [{ kind: "text", id: "name", label: "새 이름", initial: branch }],
  action: (values) => ({ type: "rename-branch", branch, name: text(values, "name") }),
});

export const deleteBranchRequest = (branch: string, hash: string): ActionRequest => ({
  title: `${branch} 브랜치를 지울까요?`,
  message: "로컬 브랜치만 지웁니다. 원격 브랜치는 남습니다.",
  danger: true,
  confirmLabel: "브랜치 지우기",
  fields: [
    {
      kind: "check",
      id: "force",
      label: "합치지 않은 커밋이 있어도 지우기",
      initial: false,
      hint: "다른 브랜치에 없는 커밋은 그래프에서 사라집니다",
    },
  ],
  action: (values) => ({ type: "delete-branch", branch, hash, force: checked(values, "force") }),
});

export const deleteRemoteBranchRequest = (remote: string, branch: string): ActionRequest => ({
  title: "원격 브랜치를 지울까요?",
  message: `${remote} 저장소의 ${branch} 브랜치가 모든 사람에게서 사라집니다. 로컬 브랜치는 남습니다.`,
  danger: true,
  confirmLabel: "원격에서 지우기",
  fields: [],
  action: () => ({ type: "delete-remote-branch", remote, branch }),
});

function remoteField(remotes: readonly string[], preferred: string | null): RequestField[] {
  if (remotes.length < 2) return [];
  return [
    {
      kind: "choice",
      id: "remote",
      label: "원격 저장소",
      initial: preferred && remotes.includes(preferred) ? preferred : remotes[0]!,
      options: remotes.map((remote) => ({ value: remote, label: remote })),
    },
  ];
}

const remoteOf = (values: RequestValues, remotes: readonly string[]): string => String(values.remote ?? remotes[0] ?? "");

export const pushBranchRequest = (branch: string, remotes: readonly string[], preferred: string | null): ActionRequest => ({
  title: `${branch} 브랜치를 push할까요?`,
  ...(remotes.length === 1 ? { message: `${remotes[0]} 저장소에 올립니다.` } : {}),
  confirmLabel: "Push",
  fields: [
    ...remoteField(remotes, preferred),
    {
      kind: "check",
      id: "force",
      label: "강제로 덮어쓰기 (force with lease)",
      initial: false,
      hint: "원격에 내가 받지 않은 커밋이 있으면 거절합니다",
    },
  ],
  action: (values) => ({
    type: "push-branch",
    branch,
    remote: remoteOf(values, remotes),
    force: checked(values, "force"),
  }),
});

export const checkoutRemoteRequest = (remote: string, branch: string): ActionRequest => ({
  title: "원격 브랜치 checkout",
  message: `${remote}/${branch} 브랜치를 따라가는 로컬 브랜치를 만들고 그 브랜치로 옮깁니다.`,
  confirmLabel: "Checkout",
  fields: [{ kind: "text", id: "localName", label: "로컬 브랜치 이름", initial: branch }],
  action: (values) => ({ type: "checkout-remote-branch", remote, branch, localName: text(values, "localName") }),
});

export const deleteTagRequest = (tag: string, remotes: readonly string[]): ActionRequest => ({
  title: `${tag} 태그를 지울까요?`,
  danger: true,
  confirmLabel: "태그 지우기",
  fields:
    remotes.length === 0
      ? []
      : [
          {
            kind: "choice",
            id: "remote",
            label: "어디에서",
            initial: "",
            options: [
              { value: "", label: "이 PC에서만" },
              ...remotes.map((remote) => ({ value: remote, label: `${remote} 저장소에서도` })),
            ],
          },
        ],
  action: (values) => ({ type: "delete-tag", tag, remote: text(values, "remote") || null }),
});

export const pushTagRequest = (tag: string, remotes: readonly string[]): ActionRequest => ({
  title: `${tag} 태그를 push할까요?`,
  message: `${remotes.length === 1 ? `${remotes[0]} 저장소에 올립니다. ` : ""}태그로 배포를 시작하는 저장소라면 배포가 시작됩니다.`,
  confirmLabel: "Push",
  fields: remoteField(remotes, null),
  action: (values) => ({ type: "push-tag", tag, remote: remoteOf(values, remotes) }),
});

export const stashSaveRequest = (): ActionRequest => ({
  title: "변경을 stash에 넣어 두기",
  message: "커밋하지 않은 변경을 따로 넣어 두고 작업 폴더를 깨끗하게 만듭니다.",
  confirmLabel: "넣어 두기",
  fields: [
    { kind: "text", id: "message", label: "메모", initial: "", optional: true },
    { kind: "check", id: "includeUntracked", label: "추적하지 않는 새 파일도 넣기", initial: true },
  ],
  action: (values) => ({
    type: "stash-save",
    message: text(values, "message"),
    includeUntracked: checked(values, "includeUntracked"),
  }),
});

export const stashApplyRequest = (stash: GitGraphCommit, pop: boolean): ActionRequest => ({
  title: pop ? "Stash를 꺼낼까요?" : "Stash를 적용할까요?",
  message: `${named(stash)}\n\n${
    pop
      ? "변경을 작업 폴더로 꺼내고 stash에서 지웁니다. 충돌이 나면 지우지 않습니다."
      : "변경을 작업 폴더에 적용하고 stash는 그대로 둡니다."
  }`,
  confirmLabel: pop ? "꺼내기 (pop)" : "적용 (apply)",
  fields: [],
  action: () => ({ type: pop ? "stash-pop" : "stash-apply", hash: stash.hash }),
});

export const stashDropRequest = (stash: GitGraphCommit): ActionRequest => ({
  title: "Stash를 지울까요?",
  message: `${named(stash)}\n\n넣어 둔 변경이 사라집니다.`,
  danger: true,
  confirmLabel: "Stash 지우기",
  fields: [],
  action: () => ({ type: "stash-drop", hash: stash.hash }),
});

export const stashBranchRequest = (stash: GitGraphCommit): ActionRequest => ({
  title: "Stash로 브랜치 만들기",
  message: "Stash를 만들었던 커밋에서 새 브랜치를 시작하고, 넣어 둔 변경을 거기에 꺼냅니다.",
  confirmLabel: "만들기",
  fields: [{ kind: "text", id: "name", label: "브랜치 이름", initial: "" }],
  action: (values) => ({ type: "stash-branch", hash: stash.hash, name: text(values, "name") }),
});

export const discardRequest = (): ActionRequest => ({
  title: "커밋하지 않은 변경을 모두 되돌릴까요?",
  message: "추적하는 파일의 변경이 모두 사라지고, 되살릴 수 없습니다. 새로 만든 파일은 남습니다.",
  danger: true,
  confirmLabel: "모두 되돌리기",
  fields: [],
  action: () => ({ type: "discard-changes" }),
});

export const cleanRequest = (): ActionRequest => ({
  title: "추적하지 않는 파일을 모두 지울까요?",
  message: "Git이 아직 모르는 새 파일과 폴더가 디스크에서 사라지고, 되살릴 수 없습니다. .gitignore에 적힌 파일은 남습니다.",
  danger: true,
  confirmLabel: "새 파일 지우기",
  fields: [],
  action: () => ({ type: "clean-untracked" }),
});

export const abortRequest = (operation: GitGraphOperation): ActionRequest => ({
  title: `${operation} 작업을 중단할까요?`,
  message: "시작하기 전 상태로 돌아갑니다. 충돌을 고치던 내용은 사라집니다.",
  danger: true,
  confirmLabel: "중단",
  fields: [],
  action: () => ({ type: "abort", operation }),
});

/** 묻지 않고 하던 일을, 작업 중인 세션 때문에 한 번 묻는 창. */
export const plainRequest = (title: string, confirmLabel: string, action: GitGraphAction): ActionRequest => ({
  title,
  confirmLabel,
  fields: [],
  action: () => action,
});
