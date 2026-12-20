import type { FileTreeEntry } from "@shared/file-explorer-types";

export interface CompactFolderResult {
  /** Joined display name, e.g. `src/main/remote`. */
  displayName: string;
  /** The deepest folded directory entry — toggles, context menu, and child listing act on this leaf. */
  leaf: FileTreeEntry;
  /** All folded relative paths from top segment to leaf, inclusive. */
  segments: string[];
}

export interface CompactEditingGuard {
  mode: "create" | "rename";
  targetPath: string;
}

/**
 * Folds a chain of single-child directories into one display row (`a/b/c`), stopping before any
 * folder that is currently being renamed or receiving a new child inline, or before any directory
 * whose children are unloaded, empty, or have more than one child.
 */
export function resolveCompactFolder(
  entry: FileTreeEntry,
  childrenByDir: Readonly<Record<string, FileTreeEntry[] | "loading" | "error" | undefined>>,
  compact: boolean,
  editing: CompactEditingGuard | null = null,
  maxDepth = 12,
): CompactFolderResult {
  if (!compact || entry.kind !== "directory") {
    return { displayName: entry.name, leaf: entry, segments: [entry.relativePath] };
  }
  const names = [entry.name];
  const segments = [entry.relativePath];
  const visited = new Set<string>([entry.relativePath]);
  let current = entry;
  while (segments.length < maxDepth) {
    if (editing && editing.targetPath === current.relativePath) break;
    const children = childrenByDir[current.relativePath];
    if (!Array.isArray(children) || children.length !== 1) break;
    const only = children[0];
    if (only.kind !== "directory" || visited.has(only.relativePath)) break;
    if (editing && editing.mode === "rename" && editing.targetPath === only.relativePath) break;
    visited.add(only.relativePath);
    names.push(only.name);
    segments.push(only.relativePath);
    current = only;
  }
  return { displayName: names.join("/"), leaf: current, segments };
}
