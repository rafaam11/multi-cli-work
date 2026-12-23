import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { encodeComposerInput, phoneQuickKeys } from "../terminal-input";

export interface ComposerPanelProps {
  /** 다른 쪽이 제어 중이다. 쓰던 글은 두고 보내기와 키만 끈다. */
  disabled?: boolean;
  /** 키 줄의 키나 입력창 내용 — TerminalViewHandle.send로 간다(양보 중이면 크기를 먼저 가져온다). */
  onSend(data: string): void;
  onClose(): void;
}

/** 키보드 조합(IME) 중의 키는 keyCode가 229다. */
const IME_KEY_CODE = 229;

/** 단추를 눌러도 포커스는 입력창에 둔다 — 포커스가 옮겨 가면 키보드가 내려갔다 올라오며 화면이 흔들린다. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * ⌨로 여는 입력 패널. 아래 막대 바로 위에 빠른 키 줄, 그 아래 입력창이 선다. 열려 있는 동안 터미널은 재지
 * 않는다(PhoneApp이 TerminalView를 얼린다) — 패널과 키보드가 가린 높이로 PTY를 줄이지 않게.
 * Enter는 보내기, Shift+Enter는 줄바꿈이고, 여러 줄은 bracketed paste로 한 번에 간다(encodeComposerInput).
 */
export function ComposerPanel({ disabled = false, onSend, onClose }: ComposerPanelProps) {
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // 열면 바로 쓴다 — 입력창이 포커스를 받아 키보드가 올라온다.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const fitHeight = (area: HTMLTextAreaElement) => {
    // 여러 줄이면 몇 줄까지 늘린다(최대 높이는 phone.css).
    area.style.height = "";
    // scrollHeight에는 테두리가 없다(box-sizing: border-box) — 더해야 한 줄일 때 스크롤이 생기지 않는다.
    if (area.value) area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
  };

  const submit = () => {
    // 빈 Enter는 보내지 않는다 — 승인 프롬프트의 기본 선택을 고를 수 있다. Enter 키는 키 줄에 있다.
    if (!draft || disabled) return;
    onSend(encodeComposerInput(draft));
    setDraft("");
    if (inputRef.current) inputRef.current.style.height = "";
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글 조합을 끝내는 Enter는 조합만 끝낸다.
    if (event.nativeEvent.isComposing || event.keyCode === IME_KEY_CODE) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className="p-composer">
      <div className="p-keys" role="group" aria-label="빠른 키">
        {phoneQuickKeys(false).map((key) => (
          <button
            type="button"
            key={key.ariaLabel}
            className="p-quick"
            aria-label={key.ariaLabel}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => onSend(key.data)}
          >
            {key.label}
          </button>
        ))}
      </div>
      <form
        className="p-compose"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <textarea
          ref={inputRef}
          aria-label="입력"
          rows={1}
          placeholder="메시지 또는 명령"
          enterKeyHint="send"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            fitHeight(event.target);
          }}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="p-send" disabled={disabled} onMouseDown={keepFocus}>
          전송
        </button>
      </form>
    </div>
  );
}
