import type { FileTreeEntry } from "@shared/file-explorer-types";
import { describe, expect, it } from "vitest";
import { resolveCompactFolder } from "./file-tree-compact";

function dir(relativePath: string): FileTreeEntry {
  const name = relativePath.split("/").at(-1) ?? relativePath;
  return { name, relativePath, kind: "directory", extension: null, executable: false, mtimeMs: 0 };
}

function file(relativePath: string): FileTreeEntry {
  const name = relativePath.split("/").at(-1) ?? relativePath;
  return { name, relativePath, kind: "file", extension: "ts", executable: false, mtimeMs: 1 };
}

describe("resolveCompactFolder", () => {
  it("folds a chain of single-child directories into one display label and returns the leaf", () => {
    const root = dir("src");
    const main = dir("src/main");
    const remote = dir("src/main/remote");
    const children = {
      src: [main],
      "src/main": [remote],
      "src/main/remote": [file("src/main/remote/hub.ts"), file("src/main/remote/server.ts")],
    };
    const result = resolveCompactFolder(root, children, true);
    expect(result.displayName).toBe("src/main/remote");
    expect(result.leaf).toBe(remote);
    expect(result.segments).toEqual(["src", "src/main", "src/main/remote"]);
  });

  it("does not fold when compact is disabled or when a directory has a single file", () => {
    const root = dir("src");
    const children = { src: [file("src/index.ts")] };
    expect(resolveCompactFolder(root, children, true).displayName).toBe("src");
    expect(resolveCompactFolder(root, { src: [dir("src/sub")] }, false).displayName).toBe("src");
  });

  it("stops folding before a directory that has an active inline edit", () => {
    const root = dir("src");
    const main = dir("src/main");
    const children = { src: [main], "src/main": [dir("src/main/sub")] };
    const result = resolveCompactFolder(root, children, true, { mode: "create", targetPath: "src/main" });
    expect(result.displayName).toBe("src/main");
    expect(result.leaf).toBe(main);
  });
});
