import type { GitGraphFile } from "@shared/git-graph-types";

export type FileTreeRow =
  | { kind: "folder"; key: string; name: string; depth: number; open: boolean }
  | { kind: "file"; key: string; name: string; depth: number; file: GitGraphFile };

interface Folder {
  folders: Map<string, Folder>;
  files: GitGraphFile[];
}

const collator = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });

/** 폴더 안에 폴더 하나뿐이면 한 줄로 합친다(`src/main/git-graph`). VS Code 트리와 같다. */
export function fileTreeRows(files: readonly GitGraphFile[], closed: ReadonlySet<string>): FileTreeRow[] {
  const root: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    let folder = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      let next = folder.folders.get(part);
      if (!next) folder.folders.set(part, (next = { folders: new Map(), files: [] }));
      folder = next;
    }
    folder.files.push(file);
  }
  const rows: FileTreeRow[] = [];
  const walk = (folder: Folder, prefix: string, depth: number) => {
    for (const [first, start] of [...folder.folders].sort(([a], [b]) => collator.compare(a, b))) {
      let name = first;
      let current = start;
      while (current.files.length === 0 && current.folders.size === 1) {
        const [[childName, child]] = current.folders as unknown as [[string, Folder]];
        name += `/${childName}`;
        current = child;
      }
      const key = `${prefix}${name}`;
      const open = !closed.has(key);
      rows.push({ kind: "folder", key, name, depth, open });
      if (open) walk(current, `${key}/`, depth + 1);
    }
    for (const file of [...folder.files].sort((a, b) => collator.compare(a.path, b.path))) {
      rows.push({ kind: "file", key: file.path, name: file.path.split("/").at(-1)!, depth, file });
    }
  };
  walk(root, "", 0);
  return rows;
}

/** 이전·다음 파일로 넘길 순서. 트리에서 위에서 아래로 보이는 순서와 같다. */
export function filesInTreeOrder(files: readonly GitGraphFile[]): GitGraphFile[] {
  return fileTreeRows(files, new Set()).flatMap((row) => (row.kind === "file" ? [row.file] : []));
}

export function totalStat(files: readonly GitGraphFile[]): { additions: number; deletions: number } {
  return files.reduce(
    (sum, file) => ({ additions: sum.additions + (file.additions ?? 0), deletions: sum.deletions + (file.deletions ?? 0) }),
    { additions: 0, deletions: 0 },
  );
}
