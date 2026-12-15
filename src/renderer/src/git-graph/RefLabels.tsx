import { Archive, CircleDot, Cloud, GitBranch, Tag } from "lucide-react";
import type { MouseEvent } from "react";
import { fitLabels, type RefLabel } from "./ref-labels";

const ICONS = { head: CircleDot, branch: GitBranch, remote: Cloud, tag: Tag, stash: Archive };

function labelTitle(label: RefLabel): string {
  switch (label.kind) {
    case "head":
      return "HEAD — 브랜치 없이 이 커밋에 있습니다";
    case "branch": {
      const place = label.remotes.length > 0 ? ` (${label.remotes.join(", ")}에도 있음)` : "";
      return label.current ? `${label.text}${place} — 현재 브랜치` : `${label.text}${place} — 두 번 누르면 checkout`;
    }
    case "remote":
      return `${label.text} — 두 번 누르면 checkout`;
    case "tag":
      return `${label.text} 태그`;
    case "stash":
      return `${label.text} — 넣어 둔 변경`;
  }
}

export interface LabelHandlers {
  onMenu(label: RefLabel, event: MouseEvent): void;
  onDoubleClick(label: RefLabel): void;
}

export function RefLabelChip({ label, onMenu, onDoubleClick }: { label: RefLabel } & LabelHandlers) {
  const Icon = ICONS[label.kind];
  const current = label.kind === "branch" && label.current;
  return (
    <span
      className={`gg-ref gg-ref-${label.kind}${current ? " gg-ref-current" : ""}`}
      title={labelTitle(label)}
      // 두 번 누르는 동안 행이 펼쳐졌다 접히지 않게, 이름표를 누른 것은 행을 누른 것이 아니다.
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onDoubleClick(label);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onMenu(label, event);
      }}
    >
      <Icon size={11} aria-hidden="true" />
      <span className="gg-ref-name">{label.text}</span>
      {label.kind === "branch"
        ? label.remotes.map((remote) => (
            <span key={remote} className="gg-ref-remote-name">
              {remote}
            </span>
          ))
        : null}
    </span>
  );
}

/** 한 커밋의 이름표들. 설명 열의 절반을 넘으면 `+N`으로 접는다. */
export function RefLabels({
  labels,
  descriptionWidth,
  onMore,
  ...handlers
}: LabelHandlers & { labels: readonly RefLabel[]; descriptionWidth: number; onMore(event: MouseEvent): void }) {
  if (labels.length === 0) return null;
  const { shown, hidden } = fitLabels(labels, descriptionWidth);
  return (
    <span className="gg-refs">
      {shown.map((label) => (
        <RefLabelChip key={label.key} label={label} {...handlers} />
      ))}
      {hidden.length > 0 ? (
        <button
          type="button"
          className="gg-ref-more"
          title={hidden.map((label) => label.text).join("\n")}
          aria-label={`이름표 ${hidden.length}개 더 보기`}
          onClick={(event) => {
            event.stopPropagation();
            onMore(event);
          }}
        >
          +{hidden.length}
        </button>
      ) : null}
    </span>
  );
}
