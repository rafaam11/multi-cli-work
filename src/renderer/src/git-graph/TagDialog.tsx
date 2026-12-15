import type { GitGraphTagDetails } from "@shared/git-graph-types";
import { Tag } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../ipc-error";
import { graphApi } from "./graph-api";
import { commitDate } from "./graph-rows";

export function TagDialog({ tag, onClose }: { tag: string; onClose(): void }) {
  const [details, setDetails] = useState<GitGraphTagDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    graphApi()
      .tagDetails(tag)
      .then(
        (value) => !stale && setDetails(value),
        (cause: unknown) => !stale && setError(errorMessage(cause)),
      );
    return () => {
      stale = true;
    };
  }, [tag]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}
    >
      <div className="confirm-dialog gg-dialog gg-tag-dialog" role="dialog" aria-modal="true" aria-label={`${tag} 태그 정보`}>
        <h2>
          <Tag size={14} aria-hidden="true" /> {tag}
        </h2>
        {error ? <p role="alert">{error}</p> : null}
        {details ? (
          <>
            <dl>
              <dt>커밋</dt>
              <dd>
                <code>{details.hash}</code>
              </dd>
              {details.taggerName ? (
                <>
                  <dt>만든 사람</dt>
                  <dd>
                    {details.taggerName} {details.taggerEmail ? `<${details.taggerEmail}>` : ""}
                  </dd>
                </>
              ) : null}
              {details.taggedAt ? (
                <>
                  <dt>날짜</dt>
                  <dd>{commitDate(details.taggedAt)}</dd>
                </>
              ) : null}
            </dl>
            <p className="gg-details-message">{details.message ?? "설명 없이 이름만 붙인 태그입니다."}</p>
          </>
        ) : null}
        <footer className="confirm-dialog-actions">
          <button type="button" className="text-button" autoFocus onClick={onClose}>
            닫기
          </button>
        </footer>
      </div>
    </div>
  );
}
