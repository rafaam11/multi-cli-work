import type { SharedProject } from "@shared/project-types";
import type { SharedWorktree } from "@shared/worktree-types";
import type { Dispatch, SetStateAction } from "react";
import { errorMessage } from "../ipc-error";
import { projectName } from "../session-labels";
import type { DiffViewState } from "./app-model";

export interface DiffContext {
  projects: readonly SharedProject[];
  setDiffView: Dispatch<SetStateAction<DiffViewState | null>>;
  setActionError: Dispatch<SetStateAction<string | null>>;
}

/** 폴더나 워크트리의 커밋하지 않은 변경을 읽기 전용 대화상자로 보인다. */
export function createDiffActions({ projects, setDiffView, setActionError }: DiffContext) {
  const showDiff = async (target: { worktree: SharedWorktree } | { project: SharedProject }) => {
    setActionError(null);
    try {
      if ("worktree" in target) {
        const owner = projects.find((project) => project.id === target.worktree.projectId);
        setDiffView({
          title: owner ? `${projectName(owner)} · ${target.worktree.branch}` : target.worktree.branch,
          result: await window.multiCliWork.worktrees.gitDiff(target.worktree.id),
        });
      } else {
        setDiffView({
          title: projectName(target.project),
          result: await window.multiCliWork.projects.gitDiff(target.project.id),
        });
      }
    } catch (error) {
      setActionError(errorMessage(error));
    }
  };

  return { showDiff };
}
