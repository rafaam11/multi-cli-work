import { CaseSensitive, ChevronDown, ChevronUp, Regex, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { isImeComposing } from "../ime";
import type { FindOptions } from "./graph-find";

interface FindWidgetProps {
  options: FindOptions;
  onChange(options: FindOptions): void;
  /** 정규식이 틀렸다. */
  invalid: boolean;
  count: number;
  /** 지금 보고 있는 것의 순서(0부터). */
  current: number;
  /** 아직 안 불러온 커밋이 있다 — 찾은 것이 전부가 아닐 수 있다. */
  partial: boolean;
  /** Ctrl+F를 다시 누를 때마다 바뀐다. */
  focusRequest: number;
  onStep(delta: 1 | -1): void;
  onClose(): void;
}

export function FindWidget({ options, onChange, invalid, count, current, partial, focusRequest, onStep, onClose }: FindWidgetProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);

  const status = invalid ? "잘못된 식" : !options.text ? "" : count === 0 ? "결과 없음" : `${current + 1} / ${count}${partial ? "+" : ""}`;
  return (
    <div
      className="gg-find"
      role="search"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        } else if (event.key === "Enter" && event.target === input.current && !isImeComposing(event)) {
          event.preventDefault();
          onStep(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <input
        ref={input}
        className={`text-field${invalid ? " gg-invalid" : ""}`}
        type="text"
        spellCheck={false}
        placeholder="제목·작성자·해시·이름표 찾기"
        aria-label="커밋 찾기"
        aria-invalid={invalid}
        value={options.text}
        onChange={(event) => onChange({ ...options, text: event.target.value })}
      />
      <button
        type="button"
        className="icon-button"
        aria-label="대소문자 구분"
        title="대소문자 구분"
        aria-pressed={options.matchCase}
        onClick={() => onChange({ ...options, matchCase: !options.matchCase })}
      >
        <CaseSensitive size={15} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="정규식"
        title="정규식"
        aria-pressed={options.regex}
        onClick={() => onChange({ ...options, regex: !options.regex })}
      >
        <Regex size={14} />
      </button>
      <span className="gg-find-status" role="status" title={partial ? "불러온 커밋 안에서만 찾았습니다" : undefined}>
        {status}
      </span>
      <button type="button" className="icon-button" aria-label="이전 결과" title="이전 결과 (Shift+Enter)" disabled={count === 0} onClick={() => onStep(-1)}>
        <ChevronUp size={15} />
      </button>
      <button type="button" className="icon-button" aria-label="다음 결과" title="다음 결과 (Enter)" disabled={count === 0} onClick={() => onStep(1)}>
        <ChevronDown size={15} />
      </button>
      <button type="button" className="icon-button" aria-label="찾기 닫기" title="닫기 (Esc)" onClick={onClose}>
        <X size={14} />
      </button>
    </div>
  );
}
