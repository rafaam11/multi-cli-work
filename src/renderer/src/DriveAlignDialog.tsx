import { alignCategories, driveAlignConflicts } from "@shared/drive-align";
import type { DriveAlignChoices, DriveAlignFolder, DriveAlignPlan, DriveAlignProject, DriveAlignRequest } from "@shared/drive-types";
import { driveKindLabel } from "@shared/drive-kind";
import { MAX_CATEGORY_NAME_LENGTH, type ProjectCategorySetting } from "@shared/settings-types";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDriveRoot } from "./drive-root-context";
import { errorMessage } from "./ipc-error";

interface DriveAlignDialogProps {
  categories: readonly ProjectCategorySetting[];
  defaultCategory: string;
  /** 적용하고 바뀐 목록을 다시 읽는다. 실패하면 던진다 — 창은 이유를 보여 주고 열린 채로 남는다. */
  onApply(request: DriveAlignRequest): Promise<void>;
  onClose(): void;
}

/** 칸이 좁으면 뒤가 잘리므로 폴더 이름을 앞에 둔다. */
function folderLabel(folder: DriveAlignFolder): string {
  return folder.parent === undefined ? folder.name : `${folder.name} (${folder.parent})`;
}

/** 드라이브 루트 아래의 경로만 남긴다 — 표에는 어느 폴더인지만 있으면 된다. */
function insideRoot(root: string | null, target: string): string {
  return root !== null && target.startsWith(root) ? target.slice(root.length).replace(/^[\\/]/, "") : target;
}

/**
 * 드라이브 폴더 체계(접두어)를 고친 뒤, 업무 프로젝트의 이름·구분·폴더 경로를 드라이브에 맞춘다. 무엇이
 * 바뀌는지 표로 먼저 보여 주고, 폴더를 찾지 못한 것은 직접 고르게 한다. 드라이브의 파일은 건드리지 않는다.
 */
export function DriveAlignDialog({ categories, defaultCategory, onApply, onClose }: DriveAlignDialogProps) {
  const driveLabel = driveKindLabel(useDriveRoot().kind);
  const [plan, setPlan] = useState<DriveAlignPlan | null>(null);
  const [choices, setChoices] = useState<DriveAlignChoices>({});
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [editedNames, setEditedNames] = useState<Readonly<Record<string, string>>>({});
  const [removeUnused, setRemoveUnused] = useState(true);
  const [planning, setPlanning] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestPlan = useRef(0);

  const loadPlan = useCallback(async (nextChoices: DriveAlignChoices) => {
    const request = ++latestPlan.current;
    setPlanning(true);
    try {
      const next = await window.multiCliWork.drive.alignPlan(nextChoices);
      if (request === latestPlan.current) setPlan(next);
    } catch (cause) {
      if (request === latestPlan.current) setError(errorMessage(cause));
    } finally {
      if (request === latestPlan.current) setPlanning(false);
    }
  }, []);

  useEffect(() => {
    void loadPlan({});
    return () => {
      latestPlan.current += 1;
    };
  }, [loadPlan]);

  const projects = plan?.projects ?? [];
  const rows = projects.filter((project) => !project.aligned);
  const selected = rows.filter((project) => project.folder !== null && !skipped.has(project.workProjectId));
  const selectedIds = new Set(selected.map((project) => project.workProjectId));
  const alignedFolders = new Set(projects.filter((project) => project.aligned).map((project) => project.folder?.name));
  const folders = (plan?.folders ?? []).filter((folder) => !alignedFolders.has(folder.name));

  const names = (plan?.categories ?? []).map(({ code, name }) => ({ code, name: editedNames[code] ?? name }));
  const trimmed = names.map(({ code, name }) => ({ code, name: name.trim() }));
  const nameOf = (code: string | undefined) => trimmed.find((entry) => entry.code === code)?.name ?? "";
  const preview = alignCategories({
    categories,
    defaultCategory,
    names: trimmed,
    workProjects: projects.map((project) => ({ id: project.workProjectId, category: project.category })),
    codes: Object.fromEntries(selected.map((project) => [project.workProjectId, project.folder!.code])),
    removeUnused,
  });

  const unnamed = selected.find((project) => nameOf(project.folder!.code) === "");
  const repeated = trimmed.find(({ name }, index) => name !== "" && trimmed.findIndex((entry) => entry.name === name) !== index);
  const conflicts = driveAlignConflicts(projects, selectedIds);
  const problem =
    unnamed !== undefined
      ? `${unnamed.folder!.code}_ 폴더의 구분 이름을 정해 주세요`
      : repeated !== undefined
        ? `구분 이름이 겹칩니다: ${repeated.name}`
        : conflicts.length > 0
          ? `업무 프로젝트 이름이 겹칩니다: ${conflicts.join(", ")}`
          : null;
  const changesSomething = selected.length > 0 || JSON.stringify(preview.categories) !== JSON.stringify(categories);
  const ready = plan?.available === true && !planning && !applying && problem === null && changesSomething;

  const chooseFolder = (workProjectId: string, name: string) => {
    const next = { ...choices, [workProjectId]: name === "" ? null : name };
    setChoices(next);
    setError(null);
    setSkipped((current) => new Set([...current].filter((id) => id !== workProjectId)));
    void loadPlan(next);
  };

  const toggle = (workProjectId: string) =>
    setSkipped((current) => {
      const next = new Set(current);
      if (!next.delete(workProjectId)) next.add(workProjectId);
      return next;
    });

  const apply = async () => {
    setApplying(true);
    setError(null);
    try {
      await onApply({
        projects: selected.map((project) => ({ workProjectId: project.workProjectId, folder: project.folder!.name })),
        categories: trimmed,
        removeUnusedCategories: removeUnused,
      });
    } catch (cause) {
      setError(errorMessage(cause));
      setApplying(false);
      // 일부만 적용됐을 수 있으니 남은 것을 다시 계산한다.
      void loadPlan(choices);
    }
  };

  /** 이 접두어로 모이는 지금 구분들. */
  const currentCategories = (code: string) => [
    ...new Set(
      projects
        .filter((project) => project.folder?.code === code && (project.aligned || selectedIds.has(project.workProjectId)))
        .map((project) => project.category),
    ),
  ];

  const renderRow = (project: DriveAlignProject) => {
    const { workProjectId, name, folder } = project;
    const choice = choices[workProjectId];
    return (
      <tr key={workProjectId}>
        <td>
          <input
            type="checkbox"
            aria-label={`${name} 맞추기`}
            checked={selectedIds.has(workProjectId)}
            disabled={folder === null}
            onChange={() => toggle(workProjectId)}
          />
        </td>
        <td>{name}</td>
        <td>
          <select
            className="text-field"
            aria-label={`${name} 드라이브 폴더`}
            value={choice === undefined ? (folder?.name ?? "") : (choice ?? "")}
            onChange={(event) => chooseFolder(workProjectId, event.target.value)}
          >
            <option value="">직접 선택</option>
            {folders.map((option) => (
              <option key={option.name} value={option.name}>
                {folderLabel(option)}
              </option>
            ))}
          </select>
        </td>
        <td>{project.category}</td>
        <td>{folder === null ? "—" : nameOf(folder.code) || "—"}</td>
        <td>
          {project.relinks.map((change) => (
            <div key={change.projectId} title={`${change.from} → ${change.to}`}>
              다시 연결: {insideRoot(plan!.root, change.to)}
            </div>
          ))}
          {project.displayNames.map((change) => (
            <div key={change.projectId} title={`${change.from} → ${change.to}`}>
              표시 이름: {change.to}
            </div>
          ))}
          {project.missing.map((missing) => (
            <div key={missing} className="drive-align-missing" title={missing}>
              못 찾음: {insideRoot(plan!.root, missing)}
            </div>
          ))}
        </td>
      </tr>
    );
  };

  const alignedCount = projects.length - rows.length;
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="confirm-dialog drive-align-dialog" role="dialog" aria-modal="true" aria-label={`${driveLabel} 이름에 맞추기`}>
        <h2>{driveLabel} 이름에 맞추기</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void apply();
          }}
        >
          {plan === null ? (
            error === null ? <p className="detail-empty">드라이브를 읽는 중…</p> : null
          ) : !plan.available ? (
            <p className="detail-empty">이 PC의 {driveLabel} 폴더를 찾지 못했습니다. 설정 › PC · 프로필에서 지정하세요.</p>
          ) : (
            <div className="drive-align-body">
              {rows.length === 0 ? (
                <p>모든 업무 프로젝트가 드라이브 이름과 맞습니다.</p>
              ) : (
                <>
                  <p>
                    고른 업무 프로젝트의 이름·구분·폴더 경로를 드라이브 폴더에 맞춥니다. 드라이브의 파일은 바뀌지 않습니다.
                    {alignedCount > 0 ? ` 이미 맞은 업무 프로젝트 ${alignedCount}개는 뺐습니다.` : null}
                  </p>
                  <table className="drive-align-table" aria-label="맞출 업무 프로젝트">
                    <thead>
                      <tr>
                        <th aria-label="선택" />
                        <th>업무 프로젝트</th>
                        <th>드라이브 폴더</th>
                        <th>지금 구분</th>
                        <th>새 구분</th>
                        <th>폴더 경로</th>
                      </tr>
                    </thead>
                    <tbody>{rows.map(renderRow)}</tbody>
                  </table>
                </>
              )}
              <table className="drive-align-table" aria-label="접두어별 구분">
                <thead>
                  <tr>
                    <th>접두어</th>
                    <th>구분 이름</th>
                    <th>모이는 구분</th>
                  </tr>
                </thead>
                <tbody>
                  {names.map(({ code, name }) => (
                    <tr key={code}>
                      <td>{code}_</td>
                      <td>
                        <input
                          className="text-field"
                          aria-label={`${code}_ 구분 이름`}
                          maxLength={MAX_CATEGORY_NAME_LENGTH}
                          value={name}
                          onChange={(event) => setEditedNames((current) => ({ ...current, [code]: event.target.value }))}
                        />
                      </td>
                      <td>{currentCategories(code).join(", ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.unused.length > 0 ? (
                <label className="drive-align-check">
                  <input type="checkbox" checked={removeUnused} onChange={(event) => setRemoveUnused(event.target.checked)} />
                  <span>쓰지 않게 되는 구분 정리: {preview.unused.join(", ")}</span>
                </label>
              ) : null}
            </div>
          )}
          {problem ?? error ? (
            <p className="detail-save-error" role="alert">
              {problem ?? error}
            </p>
          ) : null}
          <footer className="confirm-dialog-actions">
            <button type="button" className="text-button" disabled={applying} onClick={onClose}>
              취소
            </button>
            <button type="submit" className="text-button primary" disabled={!ready}>
              {applying ? "맞추는 중…" : selected.length > 0 ? `${selected.length}개 맞추기` : "구분 맞추기"}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
