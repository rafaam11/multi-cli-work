import {
  WORKING_TREE,
  type GitGraphCommit,
  type GitGraphCommitDetails,
  type GitGraphFile,
  type GitGraphRange,
  type GitGraphSnapshot,
} from "@shared/git-graph-types";
import { ArrowRight, Copy, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { Fragment, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { errorMessage } from "../ipc-error";
import { useResolvedTheme } from "../theme";
import { FileTree } from "./FileTree";
import { graphApi } from "./graph-api";
import { authorColorIndex, authorInitials, laneColor } from "./graph-colors";
import { shortHash } from "./graph-requests";
import { commitDate, isStash, isWorkingTree } from "./graph-rows";

/** 사진 대신 이름 첫 글자. 밖에서 그림을 받아 오지 않는다. */
export function Avatar({ name, email, size = 16 }: { name: string; email: string; size?: number }) {
  const theme = useResolvedTheme();
  return (
    <span
      className="gg-avatar"
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.56), background: laneColor(authorColorIndex(email || name), theme) }}
    >
      {authorInitials(name)}
    </span>
  );
}

/** 커밋 본문의 주소는 눌러서 열 수 있게. 여는 것은 기본 브라우저다. */
function linkified(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}])/).map((part, index) =>
    index % 2 === 0 ? (
      <Fragment key={index}>{part}</Fragment>
    ) : (
      <a
        key={index}
        href={part}
        onClick={(event) => {
          event.preventDefault();
          void graphApi().openExternal(part);
        }}
      >
        {part}
      </a>
    ),
  );
}

export interface CommitDetailsProps {
  commit: GitGraphCommit;
  /** Ctrl+클릭으로 함께 고른 커밋. 있으면 둘을 비교한다. */
  compared: GitGraphCommit | null;
  /** 둘 가운데 위에 있는(더 새로운) 쪽이 `compared`다. */
  comparedIsNewer: boolean;
  snapshot: GitGraphSnapshot;
  openPath: string | null;
  onOpenFile(range: GitGraphRange, files: GitGraphFile[], file: GitGraphFile): void;
  onFileMenu(file: GitGraphFile, event: MouseEvent): void;
  onGoTo(hash: string): void;
  onCopy(text: string): void;
  onClose(): void;
}

type Loaded = { range: GitGraphRange; files: GitGraphFile[]; details: GitGraphCommitDetails | null };

/** 변경을 볼 양 끝. 커밋 하나면 첫 부모와, 작업 폴더면 HEAD와 비교한다. */
async function loadChanges(commit: GitGraphCommit, compared: GitGraphCommit | null, comparedIsNewer: boolean, head: string | null): Promise<Loaded> {
  if (compared) {
    const range = comparedIsNewer ? { from: commit.hash, to: compared.hash } : { from: compared.hash, to: commit.hash };
    return { range, files: await graphApi().changedFiles(range), details: null };
  }
  if (isWorkingTree(commit)) {
    const range = { from: head, to: WORKING_TREE };
    return { range, files: await graphApi().changedFiles(range), details: null };
  }
  const details = await graphApi().commitDetails(commit.hash);
  return { range: { from: details.parents[0] ?? null, to: commit.hash }, files: details.files, details };
}

export function CommitDetails({
  commit,
  compared,
  comparedIsNewer,
  snapshot,
  openPath,
  onOpenFile,
  onFileMenu,
  onGoTo,
  onCopy,
  onClose,
}: CommitDetailsProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const head = snapshot.head?.hash ?? null;
  const withWorkingTree = isWorkingTree(commit) || (compared !== null && isWorkingTree(compared));
  // 커밋은 바뀌지 않지만 작업 폴더는 바뀐다. 저장소를 다시 읽을 때마다 파일 목록도 다시 읽는다.
  const version = withWorkingTree ? snapshot : null;

  useEffect(() => {
    setLoaded(null);
    setError(null);
  }, [commit.hash, compared?.hash]);

  useEffect(() => {
    let stale = false;
    loadChanges(commit, compared, comparedIsNewer, head).then(
      (next) => {
        if (stale) return;
        setLoaded(next);
        setError(null);
      },
      (cause: unknown) => {
        if (!stale) setError(errorMessage(cause));
      },
    );
    return () => {
      stale = true;
    };
    // 커밋은 해시가 같으면 같은 커밋이다. 목록을 다시 읽어 객체가 바뀐 것은 다시 볼 까닭이 아니다.
  }, [commit.hash, compared?.hash, comparedIsNewer, withWorkingTree ? head : null, version]);

  const details = loaded?.details ?? null;
  return (
    <>
      <div className="gg-details-info">
        {compared ? (
          <ComparisonInfo older={comparedIsNewer ? commit : compared} newer={comparedIsNewer ? compared : commit} onGoTo={onGoTo} />
        ) : isWorkingTree(commit) ? (
          <WorkingTreeInfo snapshot={snapshot} onGoTo={onGoTo} />
        ) : details ? (
          <CommitInfo details={details} stash={isStash(commit)} onGoTo={onGoTo} onCopy={onCopy} />
        ) : null}
      </div>
      <div className="gg-details-files">
        {error ? (
          <p className="gg-state" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            {error}
          </p>
        ) : loaded ? (
          <FileTree
            files={loaded.files}
            openPath={openPath}
            onOpen={(file) => onOpenFile(loaded.range, loaded.files, file)}
            onMenu={onFileMenu}
          />
        ) : (
          <p className="gg-state">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            불러오는 중
          </p>
        )}
      </div>
      <button type="button" className="icon-button gg-details-close" aria-label="상세 닫기" title="닫기 (Esc)" onClick={onClose}>
        <X size={14} />
      </button>
    </>
  );
}

function HashLink({ hash, onGoTo }: { hash: string; onGoTo(hash: string): void }) {
  return (
    <button type="button" className="text-button link gg-hash" title="이 커밋으로 가기" onClick={() => onGoTo(hash)}>
      {hash === WORKING_TREE ? "작업 폴더" : shortHash(hash)}
    </button>
  );
}

function CommitInfo({ details, stash, onGoTo, onCopy }: {
  details: GitGraphCommitDetails;
  stash: boolean;
  onGoTo(hash: string): void;
  onCopy(text: string): void;
}) {
  const sameCommitter = details.committerName === details.authorName && details.committerEmail === details.authorEmail;
  // stash의 둘째·셋째 부모는 Git이 내부에서 쓰는 커밋이라 그래프에 없다.
  const parents = stash ? details.parents.slice(0, 1) : details.parents;
  return (
    <>
      <div className="gg-details-author">
        <Avatar name={details.authorName} email={details.authorEmail} size={32} />
        <div>
          <strong title={details.authorName}>{details.authorName}</strong>
          <span title={details.authorEmail}>{details.authorEmail}</span>
        </div>
      </div>
      <dl>
        <dt>커밋</dt>
        <dd>
          <code>{details.hash}</code>
          <button
            type="button"
            className="icon-button gg-copy"
            aria-label="커밋 해시 복사"
            title="커밋 해시 복사"
            onClick={() => onCopy(details.hash)}
          >
            <Copy size={12} />
          </button>
        </dd>
        {parents.length > 0 ? (
          <>
            <dt>부모</dt>
            <dd>
              {parents.map((parent) => (
                <HashLink key={parent} hash={parent} onGoTo={onGoTo} />
              ))}
            </dd>
          </>
        ) : null}
        <dt>날짜</dt>
        <dd>{commitDate(details.authoredAt)}</dd>
        {sameCommitter ? null : (
          <>
            <dt>커밋한 사람</dt>
            <dd>
              {details.committerName} · {commitDate(details.committedAt)}
            </dd>
          </>
        )}
      </dl>
      <p className="gg-details-message">{linkified(details.message || details.subject)}</p>
      {stash && details.parents.length > 2 ? (
        <p className="gg-details-note">추적하지 않던 새 파일도 함께 들어 있습니다. 파일 목록에는 추적하던 파일만 보입니다.</p>
      ) : null}
    </>
  );
}

function WorkingTreeInfo({ snapshot, onGoTo }: { snapshot: GitGraphSnapshot; onGoTo(hash: string): void }) {
  return (
    <>
      <strong className="gg-details-title">커밋하지 않은 변경</strong>
      <p className="gg-details-note">
        {snapshot.head ? (
          <>
            <HashLink hash={snapshot.head.hash} onGoTo={onGoTo} /> {snapshot.head.branch ? `(${snapshot.head.branch})` : ""} 커밋과 작업 폴더를 비교합니다.
          </>
        ) : (
          "아직 첫 커밋이 없습니다."
        )}
      </p>
    </>
  );
}

function ComparisonInfo({ older, newer, onGoTo }: { older: GitGraphCommit; newer: GitGraphCommit; onGoTo(hash: string): void }) {
  return (
    <>
      <strong className="gg-details-title">두 커밋 비교</strong>
      <div className="gg-comparison">
        {[older, newer].map((commit, index) => (
          <Fragment key={commit.hash}>
            {index === 1 ? <ArrowRight size={14} aria-hidden="true" /> : null}
            <div>
              <HashLink hash={commit.hash} onGoTo={onGoTo} />
              <span title={commit.subject}>{commit.subject}</span>
            </div>
          </Fragment>
        ))}
      </div>
      <p className="gg-details-note">위에 있는 커밋이 나중 것입니다. 파일을 누르면 둘 사이에 바뀐 내용을 봅니다.</p>
    </>
  );
}
