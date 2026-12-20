import type { GitPanelData } from "@shared/api-types";
import type { FileExplorerTarget, FileTreeEntry, WorkspaceChangedPaths } from "@shared/file-explorer-types";
import { ChevronDown, ChevronRight, Eraser, FolderOpen, RefreshCw, Search, TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { FileIcon, FolderIcon } from "./file-icons";
import { fileExtensionOf } from "./file-tabs";
import { resolveCompactFolder } from "./file-tree-compact";
import { isImeComposing } from "./ime";
import {
  buildChangeOverlay,
  changeOriginLabel,
  changeRowClass,
  freshAgentPaths,
  freshRowClass,
  withFreshPaths,
  type FileTreeChangeOverlay,
} from "./file-tree-changes";
import { useTransientSet } from "./use-transient-set";
import { buildGitOverlay, gitRowClass, type FileTreeGitOverlay } from "./file-tree-git";
import { FileTreeContextMenu, type FileTreeCopyKind } from "./FileTreeContextMenu";
import { errorMessage } from "./ipc-error";

export interface FileExplorerProps {
  /** True while another right-sidebar tab is active or the sidebar is collapsed to its rail. */
  hidden: boolean;
  target: FileExplorerTarget | null;
  targetLabel: string | null;
  /**
   * Why the target cannot be listed (its folder is gone). The tree then says so instead of asking
   * main for a directory that is not there — which failed and logged an ENOENT stack every time.
   */
  unavailableReason?: string | null;
  selectedRelativePath: string | null;
  /** Greys out "VS Code로 열기" when no editor was found, exactly as the folder menu does. */
  vscodeAvailable: boolean;
  /** Folds chains of single-child directories into one row (`a/b/c`). */
  compactFolders?: boolean;
  /** A double-click or Enter on a file: the settings decide where it opens. */
  onOpenFile(entry: FileTreeEntry): void;
  /** Opens the entry in an in-app document pane, whatever the settings' default is. */
  onOpenFileInApp(entry: FileTreeEntry): void;
  /** Opens the entry with its OS-associated program, same as a double-click in the file explorer. */
  onOpenFileExternal(entry: FileTreeEntry): void;
  /** A folder reports its own path; every open tab at or below it belongs to the deleted subtree. */
  onEntryDeleted(relativePath: string, kind: FileTreeEntry["kind"]): void;
  onEntryRenamed(relativePath: string, nextRelativePath: string, kind: FileTreeEntry["kind"]): void;
}

type DirectoryState = FileTreeEntry[] | "loading" | "error";

function sameEntries(previous: DirectoryState | undefined, entries: FileTreeEntry[]): boolean {
  return Array.isArray(previous) && previous.length === entries.length && previous.every((entry, index) => {
    const next = entries[index];
    return entry.relativePath === next.relativePath && entry.name === next.name && entry.kind === next.kind
      && entry.extension === next.extension && entry.executable === next.executable && entry.mtimeMs === next.mtimeMs;
  });
}

/** The one inline field the tree shows at a time — a new entry being named, or an old one renamed. */
type EditingState =
  | { mode: "create"; parentRelativePath: string; kind: FileTreeEntry["kind"] }
  | { mode: "rename"; entry: FileTreeEntry };

interface MenuState {
  /** Null for a right-click on empty space, which targets the root folder. */
  entry: FileTreeEntry | null;
  x: number;
  y: number;
}

interface DeleteRequest {
  entry: FileTreeEntry;
  /** How many entries a folder holds, once the listing answers; null while it is unknown. */
  childCount: number | null;
  busy: boolean;
}

function targetKey(target: FileExplorerTarget | null): string {
  return target ? `${target.kind}:${target.id}` : "";
}

function parentRelativePathOf(relativePath: string): string {
  const cut = relativePath.lastIndexOf("/");
  return cut < 0 ? "" : relativePath.slice(0, cut);
}

/** True for the entry itself and, when it is a folder, for everything below it. */
function isAtOrBelow(relativePath: string, root: string): boolean {
  return relativePath === root || relativePath.startsWith(`${root}/`);
}

/** Pixels one level of nesting adds. Rows read it as padding, the guide line as its x position. */
const INDENT_STEP = 14;
/** How long a just-edited row stays marked; the wash itself fades over --motion-duration-signal. */
const FRESH_EDIT_MS = 2500;

/**
 * The inline field used for both renaming and creating. It wears the row's own class so the caret
 * lines up with the names above and below it, and it cancels on blur like every other inline rename
 * in the app — a half-typed name is never worth a file on disk.
 */
function FileTreeNameInput({
  kind,
  initialName,
  onSubmit,
  onCancel,
}: {
  kind: FileTreeEntry["kind"];
  initialName: string;
  onSubmit(name: string): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(initialName);
  const label = kind === "directory" ? "폴더 이름" : "파일 이름";
  // Renaming `report.md` puts the caret over `report`: the extension is rarely what changes.
  const stemEnd = initialName.lastIndexOf(".") > 0 ? initialName.lastIndexOf(".") : initialName.length;
  return (
    <form
      className="file-tree-row file-tree-edit"
      onSubmit={(event) => {
        event.preventDefault();
        const name = value.trim();
        if (name) onSubmit(name);
        else onCancel();
      }}
    >
      <span className="file-tree-toggle" aria-hidden="true" />
      {kind === "directory" ? (
        <FolderIcon name={value} open={false} size={16} />
      ) : (
        <FileIcon name={value} extension={fileExtensionOf(value)} size={16} />
      )}
      <input
        type="text"
        aria-label={label}
        value={value}
        autoFocus
        onFocus={(event) => event.currentTarget.setSelectionRange(0, stemEnd)}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
        onBlur={onCancel}
      />
    </form>
  );
}

function DirectoryChildren({
  state,
  depth,
  dirPath,
  ...rest
}: {
  state: DirectoryState | undefined;
  depth: number;
  /** The folder this listing belongs to; "" for the root group. */
  dirPath: string;
} & TreeNodeSharedProps) {
  // The rows read their padding off this variable; a state row is not inside the group's own <ul>,
  // so it carries the same value inline.
  const indent = { paddingLeft: `${depth * INDENT_STEP + 8}px` } as CSSProperties;
  const editing = rest.editing;
  const creating = editing?.mode === "create" && editing.parentRelativePath === dirPath ? editing : null;
  if (state === "loading") {
    return (
      <div className="file-tree-state" style={indent}>
        <RefreshCw className="spin" size={12} />
        <span>불러오는 중</span>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className="file-tree-state file-tree-error" style={indent}>
        <TriangleAlert size={12} />
        <span>불러오지 못했습니다</span>
      </div>
    );
  }
  if (!state && !creating) return null;
  const entries = state === undefined ? [] : state;
  if (entries.length === 0 && !creating) {
    return (
      <div className="file-tree-state" style={indent}>
        <span>비어 있음</span>
      </div>
    );
  }
  return (
    <ul
      role="group"
      data-depth={depth}
      style={{ "--file-tree-indent": `${depth * INDENT_STEP + 8}px` } as CSSProperties}
    >
      {creating ? (
        <li>
          <FileTreeNameInput
            kind={creating.kind}
            initialName=""
            onSubmit={rest.onSubmitEdit}
            onCancel={rest.onCancelEdit}
          />
        </li>
      ) : null}
      {entries.map((entry) => (
        <TreeNode key={entry.relativePath} entry={entry} depth={depth} {...rest} />
      ))}
    </ul>
  );
}

interface TreeNodeSharedProps {
  expandedDirs: Set<string>;
  childrenByDir: Record<string, DirectoryState>;
  compactFolders: boolean;
  selectedRelativePath: string | null;
  git: FileTreeGitOverlay;
  changes: FileTreeChangeOverlay;
  editing: EditingState | null;
  menuTargetPath: string | null;
  onToggleDir(relativePath: string): void;
  onSelectFile(relativePath: string): void;
  onOpenFile(entry: FileTreeEntry): void;
  onRequestDelete(entry: FileTreeEntry): void;
  onOpenMenu(event: ReactMouseEvent, entry: FileTreeEntry): void;
  onSubmitEdit(name: string): void;
  onCancelEdit(): void;
}

function TreeNode({
  entry,
  depth,
  expandedDirs,
  childrenByDir,
  compactFolders,
  selectedRelativePath,
  git,
  changes,
  editing,
  menuTargetPath,
  onToggleDir,
  onSelectFile,
  onOpenFile,
  onRequestDelete,
  onOpenMenu,
  onSubmitEdit,
  onCancelEdit,
}: TreeNodeSharedProps & { entry: FileTreeEntry; depth: number }) {
  const editingGuard = editing
    ? { mode: editing.mode, targetPath: editing.mode === "create" ? editing.parentRelativePath : editing.entry.relativePath }
    : null;
  const compact = resolveCompactFolder(entry, childrenByDir, compactFolders, editingGuard);
  const targetEntry = compact.leaf;
  const isDirectory = targetEntry.kind === "directory";
  const expanded = isDirectory && expandedDirs.has(targetEntry.relativePath);
  const selected = !isDirectory && selectedRelativePath === targetEntry.relativePath;
  const renaming = editing?.mode === "rename" && editing.entry.relativePath === targetEntry.relativePath;
  const rowClass = [
    "file-tree-row",
    selected ? "selected" : "",
    menuTargetPath === targetEntry.relativePath ? "menu-target" : "",
    gitRowClass(git, targetEntry.relativePath, targetEntry.kind) ?? "",
    changeRowClass(changes, targetEntry.relativePath, targetEntry.kind) ?? "",
    freshRowClass(changes, targetEntry.relativePath, targetEntry.kind, expanded) ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  // Color alone never carries the meaning — the exact-match origin (not the folder rollup) also
  // goes into the row's title, alongside the plain file name.
  const changeOrigin = changes.originByPath.get(targetEntry.relativePath);
  const rowTitle = changeOrigin ? `${compact.displayName} · ${changeOriginLabel(changeOrigin)}` : compact.displayName;
  return (
    <li>
      {renaming ? (
        <FileTreeNameInput kind={targetEntry.kind} initialName={targetEntry.name} onSubmit={onSubmitEdit} onCancel={onCancelEdit} />
      ) : (
        <button
          type="button"
          className={rowClass}
          // A folder opens on one click, as in VS Code; a file only gets selected, and opens on a
          // double-click or Enter, as in the Windows file explorer.
          onClick={() => (isDirectory ? onToggleDir(targetEntry.relativePath) : onSelectFile(targetEntry.relativePath))}
          onDoubleClick={isDirectory ? undefined : () => onOpenFile(targetEntry)}
          onKeyDown={(event) => {
            if (event.key === "Delete" && !editing) {
              event.preventDefault();
              onRequestDelete(targetEntry);
              return;
            }
            if (!isDirectory && event.key === "Enter" && !isImeComposing(event)) {
              // Without this the button's own Enter would also fire the select-only click.
              event.preventDefault();
              onOpenFile(targetEntry);
            }
          }}
          onContextMenu={(event) => onOpenMenu(event, targetEntry)}
          title={rowTitle}
        >
          {isDirectory ? (
            <span className="file-tree-toggle" aria-hidden="true">
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </span>
          ) : (
            <span className="file-tree-toggle" aria-hidden="true" />
          )}
          {isDirectory ? (
            <FolderIcon name={targetEntry.name} open={expanded} size={16} />
          ) : (
            <FileIcon name={targetEntry.name} extension={targetEntry.extension} size={16} />
          )}
          <span className="file-tree-name">{compact.displayName}</span>
        </button>
      )}
      {isDirectory && expanded ? (
        <DirectoryChildren
          state={childrenByDir[targetEntry.relativePath]}
          depth={depth + 1}
          dirPath={targetEntry.relativePath}
          expandedDirs={expandedDirs}
          childrenByDir={childrenByDir}
          compactFolders={compactFolders}
          selectedRelativePath={selectedRelativePath}
          git={git}
          changes={changes}
          editing={editing}
          menuTargetPath={menuTargetPath}
          onToggleDir={onToggleDir}
          onSelectFile={onSelectFile}
          onOpenFile={onOpenFile}
          onRequestDelete={onRequestDelete}
          onOpenMenu={onOpenMenu}
          onSubmitEdit={onSubmitEdit}
          onCancelEdit={onCancelEdit}
        />
      ) : null}
    </li>
  );
}

export function FileExplorer({
  hidden,
  target: requestedTarget,
  targetLabel,
  unavailableReason = null,
  selectedRelativePath,
  vscodeAvailable,
  compactFolders = true,
  onOpenFile,
  onOpenFileInApp,
  onOpenFileExternal,
  onEntryDeleted,
  onEntryRenamed,
}: FileExplorerProps) {
  const target = unavailableReason ? null : requestedTarget;
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [childrenByDir, setChildrenByDir] = useState<Record<string, DirectoryState>>({});
  const [gitData, setGitData] = useState<GitPanelData | null>(null);
  const [changedPaths, setChangedPaths] = useState<WorkspaceChangedPaths | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<FileTreeEntry[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchGeneration = useRef(0);
  /** The file a single click selected; it outranks the open tab until another target is shown. */
  const [clicked, setClicked] = useState<{ targetKey: string; relativePath: string } | null>(null);
  const directoryRequestGenerations = useRef(new Map<string, number>());
  const directoryCache = useRef(childrenByDir);
  directoryCache.current = childrenByDir;
  const gitRequestGeneration = useRef(0);
  const changesRequestGeneration = useRef(0);
  const activeTargetKey = useRef(targetKey(target));
  const targetGeneration = useRef(0);
  const renderedTargetKey = targetKey(target);
  if (activeTargetKey.current !== renderedTargetKey) {
    activeTargetKey.current = renderedTargetKey;
    targetGeneration.current += 1;
    directoryRequestGenerations.current.clear();
  }
  const git = useMemo(() => buildGitOverlay(gitData), [gitData]);
  // `local` status is read straight off `childrenByDir`'s own mtimeMs, so it recomputes for free
  // whenever a directory listing reloads — only `changedPaths` (agentPaths/baselineMs) needs its own fetch.
  /** Agent edits that landed since the previous read; their rows wash once and settle. */
  const freshEdits = useTransientSet<string, true>(FRESH_EDIT_MS);
  /** The read `freshEdits` is measured against. Cleared with the target, so a switch flashes nothing. */
  const lastChangedPaths = useRef<WorkspaceChangedPaths | null>(null);
  const changes = useMemo(
    () => withFreshPaths(buildChangeOverlay(changedPaths, childrenByDir), freshEdits.map.keys()),
    [changedPaths, childrenByDir, freshEdits.map],
  );

  const loadDirectory = async (loadTarget: FileExplorerTarget, relativePath: string, background = false): Promise<boolean> => {
    const loadTargetKey = targetKey(loadTarget);
    // A mutation may finish after its project/worktree is no longer selected. Reject it before it
    // can mark the current tree loading or advance the current target's directory generation.
    if (activeTargetKey.current !== loadTargetKey) return false;
    const loadTargetGeneration = targetGeneration.current;
    const requestKey = relativePath;
    const generation = (directoryRequestGenerations.current.get(requestKey) ?? 0) + 1;
    directoryRequestGenerations.current.set(requestKey, generation);
    const isCurrent = () => activeTargetKey.current === loadTargetKey
      && targetGeneration.current === loadTargetGeneration && directoryRequestGenerations.current.get(requestKey) === generation;
    if (!background || !Array.isArray(directoryCache.current[relativePath])) {
      setChildrenByDir((current) => ({ ...current, [relativePath]: "loading" }));
    }
    try {
      const entries = await window.multiCliWork.workspaceFiles.listDirectory(loadTarget, relativePath);
      if (!isCurrent()) return false;
      const changed = !sameEntries(directoryCache.current[relativePath], entries);
      if (changed || !background) {
        directoryCache.current = { ...directoryCache.current, [relativePath]: entries };
        setChildrenByDir((current) => ({ ...current, [relativePath]: entries }));
      }
      if (compactFolders && relativePath !== "" && entries.length === 1 && entries[0].kind === "directory") {
        const only = entries[0];
        const depth = only.relativePath.split("/").length;
        if (depth <= 12 && !directoryCache.current[only.relativePath]) {
          setExpandedDirs((current) => {
            if (current.has(only.relativePath)) return current;
            const next = new Set(current);
            next.add(only.relativePath);
            return next;
          });
          void loadDirectory(loadTarget, only.relativePath, background);
        }
      }
      return changed;
    } catch (error) {
      if (isCurrent()) {
        if (background && Array.isArray(directoryCache.current[relativePath])) {
          setActionError(`파일 목록을 새로고침하지 못했습니다: ${errorMessage(error)}`);
        } else {
          setChildrenByDir((current) => ({ ...current, [relativePath]: "error" }));
        }
      }
      return false;
    }
  };

  /**
   * The same read the git tab makes. The two tabs are exclusive, so this never duplicates work
   * that is on screen, and a repository that cannot be read just leaves the tree unmarked.
   */
  const loadGit = (loadTarget: FileExplorerTarget) => {
    const owner = targetGeneration.current;
    if (activeTargetKey.current !== targetKey(loadTarget)) return Promise.resolve();
    const request = ++gitRequestGeneration.current;
    const isCurrent = () => owner === targetGeneration.current && request === gitRequestGeneration.current;
    return window.multiCliWork.git
      .panelData(loadTarget)
      .then((data) => { if (isCurrent()) setGitData(data); })
      .catch(() => { if (isCurrent()) setGitData(null); });
  };

  /** Just the agent-edit index + baseline for this root — never a directory re-listing. */
  const loadChanges = (loadTarget: FileExplorerTarget) => {
    const owner = targetGeneration.current;
    if (activeTargetKey.current !== targetKey(loadTarget)) return Promise.resolve();
    const request = ++changesRequestGeneration.current;
    const isCurrent = () => owner === targetGeneration.current && request === changesRequestGeneration.current;
    return window.multiCliWork.workspaceFiles
      .changedPaths(loadTarget)
      .then((next) => {
        if (!isCurrent()) return;
        for (const relativePath of freshAgentPaths(lastChangedPaths.current, next)) freshEdits.flash(relativePath, true);
        lastChangedPaths.current = next;
        setChangedPaths(next);
      })
      .catch(() => {
        if (!isCurrent()) return;
        lastChangedPaths.current = null;
        setChangedPaths(null);
      });
  };

  const loadTree = (loadTarget: FileExplorerTarget) => {
    loadDirectory(loadTarget, "");
    loadGit(loadTarget);
    loadChanges(loadTarget);
  };

  // A different project/worktree invalidates every cached listing — relative paths are not
  // comparable across targets.
  useEffect(() => {
    setExpandedDirs(new Set());
    setChildrenByDir({});
    directoryCache.current = {};
    setGitData(null);
    setChangedPaths(null);
    lastChangedPaths.current = null;
    setMenu(null);
    setEditing(null);
    setDeleteRequest(null);
    setActionError(null);
    if (target && !hidden) loadTree(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey(target)]);

  useEffect(() => () => {
    targetGeneration.current += 1;
    directoryRequestGenerations.current.clear();
  }, []);

  useEffect(() => {
    if (target && !hidden && !childrenByDir[""]) loadTree(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);

  // Agent notifications update attribution only; directory reads remain user-triggered.
  useEffect(() => {
    if (!target || hidden) return;
    const handler = () => { void loadChanges(target); };
    window.addEventListener("mcw:agent-edits", handler);
    return () => window.removeEventListener("mcw:agent-edits", handler);
  }, [targetKey(target), hidden]);

  const refresh = () => {
    if (!target) return;
    setActionError(null);
    // Refresh visible directories in place; keep expansion, selection and inline drafts intact.
    const visible = ["", ...[...expandedDirs].filter((dir) => {
      const siblings = directoryCache.current[parentRelativePathOf(dir)];
      if (!Array.isArray(siblings) || !siblings.some((entry) => entry.relativePath === dir && entry.kind === "directory")) return false;
      for (let parent = parentRelativePathOf(dir); parent; parent = parentRelativePathOf(parent)) {
        if (!expandedDirs.has(parent)) return false;
        const ancestors = directoryCache.current[parentRelativePathOf(parent)];
        if (!Array.isArray(ancestors) || !ancestors.some((entry) => entry.relativePath === parent && entry.kind === "directory")) return false;
      }
      return true;
    })];
    for (const dir of visible) void loadDirectory(target, dir, true);
    void loadGit(target);
    void loadChanges(target);
  };

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const handler = () => refreshRef.current();
    window.addEventListener("mcw:files-refresh", handler);
    return () => window.removeEventListener("mcw:files-refresh", handler);
  }, []);

  const toggleDir = (relativePath: string) => {
    if (!target) return;
    const owner = targetGeneration.current;
    setExpandedDirs((current) => {
      const next = new Set(current);
      if (next.has(relativePath)) {
        next.delete(relativePath);
      } else {
        next.add(relativePath);
        void loadDirectory(target, relativePath, true).then((changed) => {
          if (changed && targetGeneration.current === owner) {
            void loadGit(target);
            void loadChanges(target);
          }
        });
      }
      return next;
    });
  };

  /** "변경 표시 지우기" — resets this root's highlights. Nothing here was ever written to disk. */
  const clearChangeHighlights = () => {
    if (!target) return;
    const activeTarget = target;
    window.multiCliWork.workspaceFiles
      .clearChanges(activeTarget)
      .then(() => loadChanges(activeTarget))
      .catch((error) => setActionError(errorMessage(error)));
  };

  /**
   * A renamed or trashed folder invalidates every cached path under it. Rather than rewriting those
   * listings, the subtree is forgotten and collapsed; reopening the folder reads it fresh.
   */
  const forgetSubtree = (relativePath: string) => {
    setExpandedDirs((current) => new Set([...current].filter((path) => !isAtOrBelow(path, relativePath))));
    setChildrenByDir((current) =>
      Object.fromEntries(Object.entries(current).filter(([path]) => !isAtOrBelow(path, relativePath))),
    );
  };

  /** Every file operation reports failure the same way and re-reads what it may have changed. */
  const runAction = (action: (activeTarget: FileExplorerTarget) => Promise<void>) => {
    if (!target) return;
    const activeTarget = target;
    setActionError(null);
    action(activeTarget).catch((error) => setActionError(errorMessage(error)));
  };

  const reloadAfterChange = (activeTarget: FileExplorerTarget, parentRelativePath: string) => {
    loadDirectory(activeTarget, parentRelativePath);
    loadGit(activeTarget);
  };

  const openMenu = (event: ReactMouseEvent, entry: FileTreeEntry | null) => {
    event.preventDefault();
    event.stopPropagation();
    setEditing(null);
    setMenu({ entry, x: event.clientX, y: event.clientY });
  };

  const startCreate = (parentRelativePath: string, kind: FileTreeEntry["kind"]) => {
    if (!target) return;
    // The field lives inside the folder's own group, so a collapsed folder has to open first.
    if (parentRelativePath !== "" && !expandedDirs.has(parentRelativePath)) {
      setExpandedDirs((current) => new Set(current).add(parentRelativePath));
      if (!childrenByDir[parentRelativePath]) loadDirectory(target, parentRelativePath);
    }
    setEditing({ mode: "create", parentRelativePath, kind });
  };

  const submitEdit = (name: string) => {
    const active = editing;
    setEditing(null);
    if (!active) return;
    runAction(async (activeTarget) => {
      if (active.mode === "create") {
        await window.multiCliWork.workspaceFiles.create(activeTarget, active.parentRelativePath, name, active.kind);
        reloadAfterChange(activeTarget, active.parentRelativePath);
        return;
      }
      const { entry } = active;
      if (entry.name === name) return;
      const nextRelativePath = await window.multiCliWork.workspaceFiles.rename(activeTarget, entry.relativePath, name);
      if (entry.kind === "directory") forgetSubtree(entry.relativePath);
      onEntryRenamed(entry.relativePath, nextRelativePath, entry.kind);
      reloadAfterChange(activeTarget, parentRelativePathOf(entry.relativePath));
    });
  };

  const copyEntry = (entry: FileTreeEntry | null, kind: FileTreeCopyKind) => {
    runAction(async (activeTarget) => {
      const relativePath = entry?.relativePath ?? "";
      const text =
        kind === "absolute"
          ? await window.multiCliWork.workspaceFiles.absolutePath(activeTarget, relativePath)
          : kind === "relative"
            ? relativePath
            : (entry?.name ?? "");
      await window.multiCliWork.clipboard.writeText(text);
    });
  };

  const duplicateEntry = (entry: FileTreeEntry) => {
    runAction(async (activeTarget) => {
      await window.multiCliWork.workspaceFiles.duplicate(activeTarget, entry.relativePath);
      reloadAfterChange(activeTarget, parentRelativePathOf(entry.relativePath));
    });
  };

  const requestDelete = (entry: FileTreeEntry) => {
    setDeleteRequest({ entry, childCount: null, busy: false });
    if (entry.kind !== "directory" || !target) return;
    // A count the user can see before agreeing; a folder that cannot be read just shows none.
    void window.multiCliWork.workspaceFiles
      .listDirectory(target, entry.relativePath)
      .then((entries) =>
        setDeleteRequest((current) =>
          current && current.entry.relativePath === entry.relativePath ? { ...current, childCount: entries.length } : current,
        ),
      )
      .catch(() => undefined);
  };

  const confirmDelete = () => {
    const request = deleteRequest;
    if (!request || !target) return;
    const activeTarget = target;
    const { entry } = request;
    setDeleteRequest({ ...request, busy: true });
    setActionError(null);
    window.multiCliWork.workspaceFiles
      .trash(activeTarget, entry.relativePath)
      .then(() => {
        setDeleteRequest(null);
        if (entry.kind === "directory") forgetSubtree(entry.relativePath);
        onEntryDeleted(entry.relativePath, entry.kind);
        reloadAfterChange(activeTarget, parentRelativePathOf(entry.relativePath));
      })
      .catch((error) => {
        setDeleteRequest(null);
        setActionError(errorMessage(error));
      });
  };

  useEffect(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setSearchLoading(false);
    searchGeneration.current += 1;
  }, [renderedTargetKey]);

  useEffect(() => {
    if (!searchOpen || !target) return;
    const trimmed = searchQuery.trim();
    const generation = ++searchGeneration.current;
    if (!trimmed) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      window.multiCliWork.workspaceFiles
        .search(target, trimmed)
        .then((results) => {
          if (searchGeneration.current === generation) {
            setSearchResults(results);
            setSearchLoading(false);
          }
        })
        .catch(() => {
          if (searchGeneration.current === generation) {
            setSearchResults([]);
            setSearchLoading(false);
          }
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQuery, target]);

  const openSearch = () => {
    if (!target) return;
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setSearchLoading(false);
    searchGeneration.current += 1;
  };

  if (hidden) return null;

  return (
    <div
      className="file-explorer-body"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          event.stopPropagation();
          openSearch();
        }
      }}
    >
      <div className="section-heading">
        <span>{targetLabel ?? "파일 탐색기"}</span>
        <button
          className="icon-button"
          type="button"
          onClick={() => (searchOpen ? closeSearch() : openSearch())}
          disabled={!target}
          aria-label="파일 검색"
          aria-pressed={searchOpen}
          title="파일 검색 (Ctrl+F)"
        >
          <Search size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          onClick={clearChangeHighlights}
          disabled={!target || changes.originByPath.size === 0}
          aria-label="변경 표시 지우기"
          title="변경 표시 지우기"
        >
          <Eraser size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          onClick={() =>
            runAction((activeTarget) =>
              activeTarget.kind === "worktree"
                ? window.multiCliWork.worktrees.reveal(activeTarget.id)
                : window.multiCliWork.projects.reveal(activeTarget.id),
            )
          }
          disabled={!target}
          aria-label="파일 탐색기에서 열기"
          title="파일 탐색기에서 열기"
        >
          <FolderOpen size={16} />
        </button>
        <button
          className="icon-button"
          type="button"
          onClick={refresh}
          disabled={!target}
          aria-label="파일 목록 새로고침"
          title="파일 목록 새로고침"
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {actionError ? (
        <div className="action-error" role="alert">
          <TriangleAlert size={14} />
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} aria-label="오류 닫기">
            닫기
          </button>
        </div>
      ) : null}
      {searchOpen && target ? (
        <div className="file-search-bar" role="search" aria-label="파일 이름 검색">
          <input
            ref={searchInputRef}
            type="search"
            className="text-field"
            aria-label="파일 이름 검색"
            placeholder="파일 이름 검색…"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSearch();
              } else if (event.key === "Enter" && !isImeComposing(event) && searchResults[0]) {
                event.preventDefault();
                onOpenFile(searchResults[0]);
              }
            }}
          />
          <button type="button" className="icon-button" onClick={closeSearch} aria-label="파일 검색 닫기" title="닫기 (Esc)">
            <X size={14} />
          </button>
        </div>
      ) : null}
      {!target ? (
        <div className="sidebar-empty">
          <span>{unavailableReason ?? "폴더를 선택하면 파일을 볼 수 있습니다"}</span>
        </div>
      ) : searchOpen && searchQuery.trim() ? (
        <div className="file-tree file-search-results" role="listbox" aria-label="파일 검색 결과">
          {searchLoading ? (
            <div className="sidebar-state">
              <RefreshCw className="spin" size={14} />
              <span>검색 중</span>
            </div>
          ) : searchResults.length === 0 ? (
            <div className="sidebar-empty">
              <span>일치하는 파일이 없습니다</span>
            </div>
          ) : (
            <ul className="file-tree-list">
              {searchResults.map((entry) => {
                const parent = parentRelativePathOf(entry.relativePath);
                return (
                  <li key={entry.relativePath}>
                    <button
                      type="button"
                      className="file-tree-row file-search-row"
                      onClick={() => onOpenFile(entry)}
                      title={entry.relativePath}
                    >
                      <FileIcon name={entry.name} extension={entry.extension} size={16} />
                      <span className="file-tree-name">{entry.name}</span>
                      {parent ? <span className="file-search-path">{parent}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div
          className="file-tree"
          role="tree"
          aria-label="파일 탐색기"
          onContextMenu={(event) => openMenu(event, null)}
        >
          <DirectoryChildren
            state={childrenByDir[""]}
            depth={0}
            dirPath=""
            expandedDirs={expandedDirs}
            childrenByDir={childrenByDir}
            compactFolders={compactFolders}
            selectedRelativePath={
              clicked && clicked.targetKey === renderedTargetKey ? clicked.relativePath : selectedRelativePath
            }
            git={git}
            changes={changes}
            editing={editing}
            menuTargetPath={menu?.entry?.relativePath ?? null}
            onToggleDir={toggleDir}
            onSelectFile={(relativePath) => setClicked({ targetKey: renderedTargetKey, relativePath })}
            onOpenFile={onOpenFile}
            onRequestDelete={requestDelete}
            onOpenMenu={openMenu}
            onSubmitEdit={submitEdit}
            onCancelEdit={() => setEditing(null)}
          />
        </div>
      )}
      {menu && target ? (
        <FileTreeContextMenu
          entry={menu.entry}
          expanded={menu.entry ? expandedDirs.has(menu.entry.relativePath) : true}
          x={menu.x}
          y={menu.y}
          vscodeAvailable={vscodeAvailable}
          onOpen={() => menu.entry && onOpenFile(menu.entry)}
          onOpenInApp={() => menu.entry && onOpenFileInApp(menu.entry)}
          onOpenExternal={() => menu.entry && onOpenFileExternal(menu.entry)}
          onToggle={() => menu.entry && toggleDir(menu.entry.relativePath)}
          onCreate={(kind) =>
            startCreate(
              menu.entry && menu.entry.kind === "directory" ? menu.entry.relativePath : "",
              kind,
            )
          }
          onCopy={(kind) => copyEntry(menu.entry, kind)}
          onReveal={() =>
            runAction((activeTarget) =>
              window.multiCliWork.workspaceFiles.reveal(activeTarget, menu.entry?.relativePath ?? ""),
            )
          }
          onOpenInEditor={() =>
            runAction((activeTarget) =>
              window.multiCliWork.workspaceFiles.openInEditor(activeTarget, menu.entry?.relativePath ?? ""),
            )
          }
          onRename={() => menu.entry && setEditing({ mode: "rename", entry: menu.entry })}
          onDuplicate={() => menu.entry && duplicateEntry(menu.entry)}
          onDelete={() => menu.entry && requestDelete(menu.entry)}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {deleteRequest ? (
        <div className="modal-backdrop" role="presentation">
          <div className="confirm-dialog" role="dialog" aria-modal="true" aria-label="휴지통으로 이동">
            <h2>{deleteRequest.entry.name}을(를) 휴지통으로 보낼까요?</h2>
            <p>
              {deleteRequest.entry.relativePath}
              {deleteRequest.entry.kind === "directory" && deleteRequest.childCount !== null
                ? ` · 항목 ${deleteRequest.childCount}개`
                : ""}
            </p>
            <footer className="confirm-dialog-actions">
              <button type="button" className="text-button" disabled={deleteRequest.busy} onClick={() => setDeleteRequest(null)}>
                취소
              </button>
              <button type="button" className="text-button danger" disabled={deleteRequest.busy} onClick={confirmDelete}>
                {deleteRequest.busy ? "이동 중" : "휴지통으로 이동"}
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  );
}
