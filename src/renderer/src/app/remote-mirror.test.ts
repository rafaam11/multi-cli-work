import { describe, expect, it } from "vitest";
import type { TerminalSessionView } from "@shared/api-types";
import { buildRemoteMirror, type RemoteMirrorSources } from "./remote-mirror";

const session = (id: string, projectId: string | null, createdAt: string, extra: Partial<TerminalSessionView> = {}) =>
  ({ id, projectId, createdAt, kind: "shell", ...extra }) as TerminalSessionView;

function sources(overrides: Partial<RemoteMirrorSources> = {}): RemoteMirrorSources {
  return {
    sessions: [
      session("s1", "p1", "2026-01-01"),
      session("s2", "p1", "2026-01-02"),
      session("s3", "p1", "2026-01-03", { name: "빌드" }),
      session("s4", "p2", "2026-01-04"),
    ],
    agents: [{ id: "shell", label: "PowerShell" }] as unknown as RemoteMirrorSources["agents"],
    theme: "dark",
    ...overrides,
  };
}

describe("buildRemoteMirror", () => {
  it("carries only the theme and the host's session names", () => {
    const mirror = buildRemoteMirror(sources({ theme: "light" }));
    expect(Object.keys(mirror).sort()).toEqual(["labels", "theme"]);
    expect(mirror.theme).toBe("light");
  });

  it("numbers default names within each folder, as the host sidebar does", () => {
    expect(buildRemoteMirror(sources()).labels).toEqual({
      s1: "PowerShell 1",
      s2: "PowerShell 2",
      s3: "빌드",
      s4: "PowerShell",
    });
  });

  it("sends empty labels when there are no sessions", () => {
    expect(buildRemoteMirror(sources({ sessions: [] }))).toEqual({ theme: "dark", labels: {} });
  });
});
