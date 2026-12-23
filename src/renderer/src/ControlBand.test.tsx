import type { SessionControlHolder } from "@shared/session-control";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlBand } from "./ControlBand";

afterEach(cleanup);

const LOCAL = { kind: "local" } as const;
const PHONE = { kind: "remote", deviceId: "phone" } as const;
const phoneHolder: SessionControlHolder = { ...PHONE, name: "폰" };

describe("ControlBand", () => {
  it.each([
    ["아무도 없음", null, LOCAL],
    ["이 PC", { kind: "local" }, LOCAL],
    ["같은 기기", phoneHolder, PHONE],
  ] as const)("shows nothing for %s", (_label, holder, self) => {
    const { container } = render(<ControlBand holder={holder} self={self} onClaim={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    [phoneHolder, LOCAL, "원격(폰)이 제어 중"],
    [phoneHolder, { kind: "remote", deviceId: "tablet" }, "원격(폰)이 제어 중"],
    [{ kind: "local" }, PHONE, "PC에서 제어 중"],
    [{ kind: "assistant", jobId: "job-1" }, LOCAL, "비서가 작업 중"],
  ] as const)("names the other controller and offers to take over: %o", (holder, self, text) => {
    const onClaim = vi.fn();
    render(<ControlBand holder={holder} self={self} onClaim={onClaim} />);
    expect(screen.getByRole("status")).toHaveTextContent(text);
    fireEvent.click(screen.getByRole("button", { name: "가져오기" }));
    expect(onClaim).toHaveBeenCalledTimes(1);
  });

  it.each([null, { kind: "local" }] as const)("tells a view-only device so, without a button: %o", (holder) => {
    render(<ControlBand holder={holder} self={PHONE} viewOnly onClaim={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("보기 전용");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
