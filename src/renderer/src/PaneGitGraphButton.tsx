import type { FileExplorerTarget } from "@shared/file-explorer-types";
import { GitGraph } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "./ipc-error";
import { showToast } from "./toast";

/** 저장소마다 하나뿐인 Git Graph 창을 연다. 이미 떠 있으면 그 창이 앞으로 나온다. */
export async function openGitGraphWindow(target: FileExplorerTarget): Promise<void> {
  try {
    await window.multiCliWork.gitGraph.open(target);
  } catch (error) {
    showToast({ tone: "error", title: "Git Graph를 열지 못했습니다", detail: errorMessage(error) });
  }
}

/** 이 패인이 일하는 저장소의 Git Graph 창을 여는 버튼. Git 저장소가 아닌 폴더(문서 폴더)에서는 보이지 않는다. */
export function PaneGitGraphButton({ target }: { target: FileExplorerTarget }) {
  const { kind, id } = target;
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let stale = false;
    setAvailable(false);
    const check = () =>
      window.multiCliWork.gitGraph.available({ kind, id }).then(
        (value) => !stale && setAvailable(value),
        () => !stale && setAvailable(false),
      );
    void check();
    return () => {
      stale = true;
    };
  }, [kind, id]);

  // `git init`은 앱 밖에서 일어난다. 숨어 있을 때만, 창으로 돌아온 김에 다시 본다.
  useEffect(() => {
    if (available) return;
    let stale = false;
    const check = () =>
      window.multiCliWork.gitGraph.available({ kind, id }).then((value) => !stale && setAvailable(value), () => undefined);
    window.addEventListener("focus", check);
    return () => {
      stale = true;
      window.removeEventListener("focus", check);
    };
  }, [available, kind, id]);

  if (!available) return null;
  return (
    <button
      className="icon-button pane-git-graph"
      type="button"
      onClick={() => void openGitGraphWindow({ kind, id })}
      aria-label="Git Graph 열기"
      title="Git Graph 열기 (별도 창)"
    >
      <GitGraph size={13} />
    </button>
  );
}
