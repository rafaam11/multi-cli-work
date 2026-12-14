import type { BasePullResult, BasePullTarget } from "@shared/base-pull-types";
import type { FileExplorerTarget } from "@shared/file-explorer-types";
import { REPO_FAIL_LABELS } from "@shared/repo-sync-types";
import { ArrowDownToLine, LoaderCircle } from "lucide-react";
import type { SyntheticEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "./ipc-error";
import { showToast, type ToastInput } from "./toast";

/** 알림 한 줄에 이름을 적는 파일 수. 나머지는 개수로만 적는다. */
const FILES_SHOWN = 3;

function fileList(files: readonly string[] = []): string {
  const shown = files.slice(0, FILES_SHOWN).join(", ");
  return files.length > FILES_SHOWN ? `${shown} 외 ${files.length - FILES_SHOWN}개` : shown;
}

function refusalDetail(result: BasePullResult, source: string): string {
  switch (result.reason) {
    case "conflict":
      return `${source} 커밋을 합치면 충돌합니다: ${fileList(result.files)}. 파일은 건드리지 않았습니다.`;
    case "overlap":
      return `커밋하지 않은 파일과 겹칩니다: ${fileList(result.files)}. 커밋한 뒤 다시 누르세요.`;
    case "dirty":
      return "커밋하지 않은 변경이 있습니다. 먼저 커밋한 뒤 다시 누르세요.";
    case "in-progress-op":
      return "진행 중인 merge나 rebase를 먼저 끝내세요.";
    case "diverged":
      return `로컬과 원격이 갈라졌습니다(로컬에만 ${result.ahead}개, 원격에만 ${result.behind}개). 세션에서 합친 뒤 push하세요.`;
    case "not-a-repo":
      return "git 레포가 아닙니다.";
    default:
      return "원격에 받을 dev·main 브랜치가 없습니다.";
  }
}

/**
 * 누른 결과를 알림 한 장으로. 거절은 파일이 그대로라는 뜻이라 warning, 실패만 error다. 알림 제목은 한 줄에서
 * 잘리므로 결과만 짧게 적고, 브랜치 이름처럼 길어질 수 있는 것은 설명에 둔다.
 */
export function basePullToast(folder: string, result: BasePullResult): ToastInput {
  const { target } = result;
  const source = target ? `${target.remote}/${target.base}` : "원격";
  const ownBranch = target !== null && target.branch === target.base;
  switch (result.status) {
    case "updated":
    case "merged":
      return {
        tone: "success",
        title: `${folder} · 커밋 ${result.commits}개를 받았습니다`,
        detail: ownBranch ? `이제 ${source} 최신입니다.` : `${target?.branch}에 ${source} 최신 커밋을 합쳤습니다.`,
      };
    case "up-to-date": {
      const unpushed = ownBranch && result.ahead ? ` 아직 push하지 않은 커밋이 ${result.ahead}개 있습니다.` : "";
      return { tone: "success", title: `${folder} · 이미 최신입니다`, detail: `${source}에 새 커밋이 없습니다.${unpushed}` };
    }
    case "skipped":
      return { tone: "warning", title: `${folder} · 받지 않았습니다`, detail: refusalDetail(result, source) };
    case "failed":
      return {
        tone: "error",
        title: `${folder} · 받지 못했습니다`,
        detail: [result.failKind ? REPO_FAIL_LABELS[result.failKind] : null, result.error].filter(Boolean).join(": "),
      };
  }
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * 이 패인의 레포에 원격의 최신 dev·main을 들인다. 무엇을 받을지는 누르기 전에 툴팁이 말하고, 받을 것이 없는
 * 폴더(문서 폴더, 원격 없는 레포, detached HEAD)에서는 버튼이 없다. git은 main 프로세스가 직접 돌린다 —
 * 세션에 글자를 넣지 않으므로 작업 중인 세션에서도 쓸 수 있다.
 */
export function PaneBasePullButton({ target, folder }: { target: FileExplorerTarget; folder: string }) {
  const [plan, setPlan] = useState<BasePullTarget | null>(null);
  const [busy, setBusy] = useState(false);
  /** 늦게 온 답이 다른 폴더의 것이거나 이미 사라진 패인의 것이면 버린다. */
  const request = useRef(0);
  const { kind, id } = target;

  const refresh = useCallback(() => {
    const current = ++request.current;
    const settle = (next: BasePullTarget | null) => {
      if (current === request.current) setPlan(next);
    };
    window.multiCliWork.git.basePullTarget({ kind, id }).then(settle, () => settle(null));
  }, [kind, id]);

  useEffect(() => {
    setPlan(null);
    refresh();
    window.addEventListener("mcw:git-refresh", refresh);
    return () => {
      request.current += 1;
      window.removeEventListener("mcw:git-refresh", refresh);
    };
  }, [refresh]);

  // 숨은 버튼에는 포인터가 올라올 수 없다. rebase가 끝나거나 원격을 붙인 뒤에는 창으로 돌아올 때 다시 본다.
  const hidden = plan === null;
  useEffect(() => {
    if (!hidden) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [hidden, refresh]);

  if (!plan) return null;

  const pull = async () => {
    setBusy(true);
    try {
      showToast(basePullToast(folder, await window.multiCliWork.git.pullBase({ kind, id })));
    } catch (error) {
      showToast({ tone: "error", title: `${folder} · 받지 못했습니다`, detail: errorMessage(error) });
    } finally {
      setBusy(false);
      window.dispatchEvent(new Event("mcw:git-refresh"));
      window.dispatchEvent(new Event("mcw:files-refresh"));
    }
  };

  const source = `${plan.remote}/${plan.base}`;
  return (
    <span
      className="pane-base-pull"
      draggable={false}
      // 세션이 터미널에서 브랜치를 바꿨을 수 있다. 툴팁이 뜨기 전에 다시 읽는다.
      onPointerEnter={refresh}
      onPointerDown={stop}
      onMouseDown={stop}
      onDoubleClick={stop}
      onDragStart={(event) => { event.preventDefault(); event.stopPropagation(); }}
    >
      <button
        type="button"
        className="icon-button"
        aria-label="최신 dev·main 받기"
        title={
          plan.branch === plan.base ? `${source} 최신 커밋 받기` : `${source} 최신 커밋을 ${plan.branch}에 합치기`
        }
        disabled={busy}
        onClick={(event) => { event.stopPropagation(); void pull(); }}
      >
        {busy ? <LoaderCircle size={12} className="spin" /> : <ArrowDownToLine size={12} />}
      </button>
    </span>
  );
}
