import { useEffect, useRef } from "react";
import type { RemoteCatalog } from "@shared/remote-types";
import { NewSessionForm } from "../NewSessionForm";
import { useModalFocus } from "../use-modal-focus";

interface NewSessionDialogProps {
  /** 호스트에 물어 둔 폴더·워크트리·에이전트. 아직 답이 없으면 null. */
  catalog: RemoteCatalog | null;
  onStart(projectId: string, kind: string, worktreeId: string | null): void;
  onClose(): void;
}

/**
 * 머리줄 +로 여는 작은 대화상자. 고르는 것은 폰과 같은 NewSessionForm이다(폴더, 작업 위치, 에이전트).
 * Escape·바깥 누르기로 닫히고, 열려 있는 동안 키보드는 이 안에 머문다.
 */
export function NewSessionDialog({ catalog, onStart, onClose }: NewSessionDialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, onClose);
  // 목록이 오면 폼이 다시 그려진다 — 불러오는 동안 잡았던 취소 버튼 대신 첫 선택 칸으로 옮긴다.
  const loaded = catalog !== null;
  useEffect(() => {
    if (loaded) panel.current?.querySelector<HTMLElement>("select, button[type=submit]")?.focus();
  }, [loaded]);
  return (
    <div className="d-dialog-overlay">
      <button type="button" className="d-dialog-backdrop" aria-label="새 세션 닫기" tabIndex={-1} onClick={onClose} />
      <div className="d-dialog" role="dialog" aria-modal="true" aria-label="새 세션" ref={panel}>
        <h2 className="d-dialog-title">새 세션</h2>
        <NewSessionForm catalog={catalog} onStart={onStart} onCancel={onClose} />
      </div>
    </div>
  );
}
