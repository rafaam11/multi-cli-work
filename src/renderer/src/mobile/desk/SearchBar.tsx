import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { isImeComposing } from "../../ime";

interface SearchBarProps {
  /** Ctrl+F를 다시 누를 때마다 늘어난다 — 이미 열려 있으면 입력 칸으로 돌아간다. */
  focusRequest: number;
  findNext(term: string): boolean;
  findPrevious(term: string): boolean;
  /** 닫기: 찾은 표시를 지우고 키보드를 터미널로 돌려준다. */
  onClose(): void;
}

/**
 * 터미널 찾기(Ctrl+F). 터미널 위에 떠서 터미널 자리를 줄이지 않는다 — 열고 닫아도 PTY 크기가 그대로다.
 * Enter 다음, Shift+Enter 이전, Escape 닫기.
 */
export function SearchBar({ focusRequest, findNext, findPrevious, onClose }: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [term, setTerm] = useState("");
  const [missed, setMissed] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  const find = (backward: boolean) => {
    if (!term) return;
    setMissed(!(backward ? findPrevious(term) : findNext(term)));
  };

  return (
    <div className="d-search" role="search">
      <input
        ref={inputRef}
        type="search"
        aria-label="찾기"
        placeholder="찾기"
        value={term}
        onChange={(event) => {
          setTerm(event.target.value);
          setMissed(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isImeComposing(event)) {
            event.preventDefault();
            find(event.shiftKey);
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      />
      {missed ? (
        <span className="d-search-miss" role="status">
          없음
        </span>
      ) : null}
      <button type="button" className="d-icon" aria-label="이전 찾기" title="이전 (Shift+Enter)" onClick={() => find(true)}>
        <ChevronUp size={14} aria-hidden="true" />
      </button>
      <button type="button" className="d-icon" aria-label="다음 찾기" title="다음 (Enter)" onClick={() => find(false)}>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <button type="button" className="d-icon" aria-label="찾기 닫기" title="닫기 (Esc)" onClick={onClose}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
