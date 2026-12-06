import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeComposerInput, QUICK_KEYS } from "../terminal-input";
import { ComposerPanel } from "./ComposerPanel";

afterEach(cleanup);

function panel() {
  const onSend = vi.fn();
  const onClose = vi.fn();
  const view = render(<ComposerPanel onSend={onSend} onClose={onClose} />);
  const input = screen.getByRole("textbox", { name: "입력" });
  return { ...view, onSend, onClose, input };
}

describe("ComposerPanel", () => {
  it("sends the text with Enter as one input and clears it", () => {
    const { onSend, input } = panel();
    // 열리면 바로 입력창에 쓴다.
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "ls -la" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend.mock.calls).toEqual([[encodeComposerInput("ls -la")]]);
    expect(input).toHaveValue("");

    // Shift+Enter는 줄바꿈이고, 여러 줄은 전송 단추로 한 번에 간다.
    fireEvent.change(input, { target: { value: "첫 줄" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "첫 줄\n둘째 줄" } });
    fireEvent.click(screen.getByRole("button", { name: "전송" }));
    expect(onSend).toHaveBeenLastCalledWith(encodeComposerInput("첫 줄\n둘째 줄"));
    expect(input).toHaveValue("");
  });

  it("does not send an empty input or an Enter that ends a composition", () => {
    const { onSend, input } = panel();
    // 빈 Enter는 승인 프롬프트의 기본값을 고를 수 있다 — Enter 키는 빠른 키 줄에 있다.
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "전송" }));
    expect(onSend).not.toHaveBeenCalled();
    // 한글을 조합하는 중의 Enter는 조합을 끝낼 뿐이다.
    fireEvent.change(input, { target: { value: "안녕" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue("안녕");
  });

  it("has the quick key row above the input", () => {
    const { onSend, input } = panel();
    const row = screen.getByRole("group", { name: "빠른 키" });
    const names = within(row)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect([...names].sort()).toEqual(QUICK_KEYS.map((key) => key.ariaLabel).sort());
    // 키 줄이 입력창보다 위(앞)에 있다.
    expect(row.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(within(row).getByRole("button", { name: "Esc" }));
    fireEvent.click(within(row).getByRole("button", { name: "위 화살표" }));
    expect(onSend.mock.calls).toEqual([["\x1b"], ["\x1b[A"]]);
  });

  it("closes with Escape from the input", () => {
    const { onClose, onSend, input } = panel();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });
});
