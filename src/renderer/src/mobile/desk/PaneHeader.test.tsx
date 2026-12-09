import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { PaneHeader } from "./PaneHeader";

afterEach(cleanup);

const SESSION: RemoteSessionSummary = {
  id: "s1",
  projectId: "p",
  projectName: "multi-cli-work",
  kind: "claude",
  label: "claude-2",
  status: "working",
  updatedAt: "",
};

function header(session: RemoteSessionSummary) {
  return (
    <PaneHeader
      session={session}
      mode="own"
      owner={null}
      pinned={false}
      onClaim={vi.fn()}
      onPinned={vi.fn()}
      onRename={vi.fn()}
      onStop={vi.fn()}
      onResume={vi.fn()}
      onRemove={vi.fn()}
      onDone={vi.fn()}
    />
  );
}

describe("PaneHeader", () => {
  it("shows the session's mark beside its name", () => {
    const { container, rerender } = render(header({ ...SESSION, followUp: "continue" }));
    expect(container.querySelector("[title='이어서 할 세션']")).not.toBeNull();
    rerender(header(SESSION));
    expect(container.querySelector("[title='이어서 할 세션']")).toBeNull();
  });
});
