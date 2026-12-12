import type { AgentView } from "@shared/agent-types";
import type { GitStatusResult, TerminalSessionView } from "@shared/api-types";
import type { BoardMessage } from "@shared/board-types";
import type { DriveStatus } from "@shared/cross-pc-types";
import type { DuetSnapshot } from "@shared/duet-types";
import type { LocalSessionRecord } from "@shared/handoff-types";
import type { SharedProject } from "@shared/project-types";
import type { SessionIndicators } from "@shared/terminal-types";
import type { WorkProject } from "@shared/work-project-types";
import { ArrowRight, ExternalLink, FolderOpen, Lock, RefreshCw, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { boardRelativeTime } from "../board-model";
import type { CrossPcPcView } from "../cross-pc-model";
import { projectName, relativeTime, sessionLabel, statusLabels } from "../session-labels";
import { replyExcerpt, type FlowNode } from "./flow-model";
import type { FlowLinearState } from "./use-flow-data";

export interface FlowDetailContext {
  sessions: readonly TerminalSessionView[];
  projects: readonly SharedProject[];
  workProjects: readonly WorkProject[];
  agents: readonly AgentView[];
  records: Readonly<Record<string, LocalSessionRecord>>;
  latestJk: Readonly<Record<string, BoardMessage>>;
  indicators?: Readonly<Record<string, SessionIndicators>>;
  linear: FlowLinearState;
  pcs: readonly CrossPcPcView[];
  drive: DriveStatus;
  excludedWorkProjects: readonly string[];
  appVersion: string;
  /** Duet 커밋 수신 스냅샷. 없으면 Duet 상세는 빈 안내만 보인다. */
  duet?: DuetSnapshot | null;
}

interface FlowDetailPanelProps extends FlowDetailContext {
  node: FlowNode;
  mode: "side" | "sheet";
  onSelectSession(session: TerminalSessionView): void;
  onClose(): void;
}

const DRIVE_STATE_LABELS: Record<DriveStatus["state"], string> = {
  ok: "발행 중",
  off: "꺼짐",
  "drive-missing": "Drive를 찾을 수 없음",
  "write-failed": "쓰기 실패",
};

const KIND_TITLES: Record<FlowNode["kind"], string> = {
  user: "나",
  mcw: "멀티 터미널 작업기",
  session: "세션",
  folder: "작업 대상",
  linear: "Linear",
  pc: "다른 PC",
  duet: "클라우드 Claude 커밋",
};

function cut(text: string, limit: number): string {
  const points = Array.from(text.replace(/\s+/g, " ").trim());
  return points.length > limit ? `${points.slice(0, limit).join("")}…` : points.join("");
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flow-detail-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Block({ title, meta, children }: { title: string; meta?: string | null; children: ReactNode }) {
  return (
    <section className="flow-detail-block">
      <h4>
        <span>{title}</span>
        {meta ? <time>{meta}</time> : null}
      </h4>
      {children}
    </section>
  );
}

function ExcludedNote() {
  return (
    <p className="flow-detail-excluded">
      <Lock size={12} aria-hidden="true" />
      <span>이 프로젝트 세션은 Drive에 발행하지 않습니다</span>
    </p>
  );
}

/** 폴더나 워크트리의 지금 Git 상태. 기록에 git이 없을 때만 묻는다. */
function useGitStatus(target: { projectId: string | null; worktreeId?: string } | null): GitStatusResult | null | "loading" {
  const [status, setStatus] = useState<GitStatusResult | null | "loading">(target ? "loading" : null);
  const projectId = target?.projectId ?? null;
  const worktreeId = target?.worktreeId;
  useEffect(() => {
    if (!projectId) {
      setStatus(null);
      return undefined;
    }
    let active = true;
    setStatus("loading");
    const api = window.multiCliWork;
    const read = worktreeId ? api?.worktrees?.gitStatus?.(worktreeId) : api?.projects?.gitStatus?.(projectId);
    if (!read) {
      setStatus(null);
      return undefined;
    }
    void read
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => {
        if (active) setStatus(null);
      });
    return () => {
      active = false;
    };
  }, [projectId, worktreeId]);
  return status;
}

function JkMessage({ message, context }: { message: BoardMessage | undefined; context: FlowDetailContext }) {
  if (!message) return <p className="flow-detail-empty">아직 주고받은 jk 메시지가 없습니다</p>;
  // 보드는 세션을 짧은 핸들로 적는다. 화면에 있는 세션이면 그래프와 같은 이름으로 보인다.
  const nameOf = (sessionId: string, fallback: string): string => {
    const session = context.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) return fallback;
    return sessionLabel(
      session,
      context.sessions.filter((candidate) => candidate.projectId === session.projectId),
      context.agents,
    );
  };
  const author =
    message.author.kind === "session"
      ? nameOf(message.author.sessionId, message.author.name)
      : message.author.kind === "user"
        ? "나"
        : "MCW";
  const recipients = message.to.map((recipient) => nameOf(recipient.sessionId, recipient.name)).join(", ");
  return (
    <p className="flow-detail-message">
      <span className="flow-detail-message-route">
        {author}
        {recipients ? ` → ${recipients}` : " → 팀 보드"}
      </span>
      <span className="flow-detail-quote">{cut(message.text, 220)}</span>
    </p>
  );
}

function SessionDetail({ node, context, onSelectSession }: { node: FlowNode; context: FlowDetailContext; onSelectSession(session: TerminalSessionView): void }) {
  const session = context.sessions.find((candidate) => candidate.id === node.sessionId);
  const record = node.sessionId ? context.records[node.sessionId] : undefined;
  const fallback = useGitStatus(session && !record?.git ? { projectId: session.projectId, worktreeId: session.worktreeId } : null);
  if (!session) return <p className="flow-detail-empty">세션이 닫혔습니다</p>;
  const project = context.projects.find((candidate) => candidate.id === session.projectId);
  const indicators = context.indicators?.[session.id];
  const git = record?.git ?? null;
  const read = fallback && fallback !== "loading" ? fallback : null;
  const notRepo = !git && read !== null && !read.isRepo;
  const branch = git?.branch ?? (notRepo ? "Git 저장소 아님" : (read?.branch ?? null));
  const changed = git ? git.changedCount : read && read.isRepo ? read.changedFileCount : null;
  const sync = git && (git.ahead || git.behind) ? ` · ↑${git.ahead ?? 0} ↓${git.behind ?? 0}` : "";
  const reply = replyExcerpt(record?.lastReply?.text);
  return (
    <>
      <dl className="flow-detail-list">
        <Row label="상태">
          <span className={`flow-tone-pill tone-${node.tone}`}>{statusLabels[session.status]}</span>
          {indicators?.progress?.value != null ? ` ${indicators.progress.value}%` : ""}
        </Row>
        <Row label="폴더">{project ? projectName(project) : "도구"}</Row>
        <Row label="브랜치">{fallback === "loading" && !git ? "확인 중…" : (branch ?? "—")}</Row>
        <Row label="변경 파일">{changed === null ? "—" : `${changed}개${sync}`}</Row>
        {indicators && indicators.chips.length > 0 ? (
          <Row label="칩">{indicators.chips.map((chip) => chip.text).join(" · ")}</Row>
        ) : null}
      </dl>
      {node.excluded ? <ExcludedNote /> : null}
      <Block title="마지막 요청" meta={record?.lastPrompt ? relativeTime(record.lastPrompt.at) : null}>
        {record?.lastPrompt ? (
          <p className="flow-detail-quote">{cut(record.lastPrompt.text, 300)}</p>
        ) : (
          <p className="flow-detail-empty">기록된 요청이 없습니다</p>
        )}
      </Block>
      <Block title="최근 출력 요약" meta={record?.lastReply ? relativeTime(record.lastReply.at) : null}>
        {reply ? <pre className="flow-detail-reply">{reply}</pre> : <p className="flow-detail-empty">기록된 답변이 없습니다</p>}
      </Block>
      <Block
        title="마지막 jk 메시지"
        meta={context.latestJk[session.id] ? boardRelativeTime(context.latestJk[session.id].createdAt, Date.now()) : null}
      >
        <JkMessage message={context.latestJk[session.id]} context={context} />
      </Block>
      <button type="button" className="flow-detail-action primary" onClick={() => onSelectSession(session)}>
        <span>세션으로 이동</span>
        <ArrowRight size={13} aria-hidden="true" />
      </button>
    </>
  );
}

function SessionLinks({ sessions, context, onSelectSession }: { sessions: readonly TerminalSessionView[]; context: FlowDetailContext; onSelectSession(session: TerminalSessionView): void }) {
  if (sessions.length === 0) return <p className="flow-detail-empty">해당 세션이 없습니다</p>;
  return (
    <ul className="flow-detail-sessions">
      {sessions.map((session) => (
        <li key={session.id}>
          <button type="button" onClick={() => onSelectSession(session)}>
            <span className={`status-dot status-${session.status}`} aria-hidden="true" />
            <span className="flow-detail-session-name">
              {sessionLabel(
                session,
                context.sessions.filter((candidate) => candidate.projectId === session.projectId),
                context.agents,
              )}
            </span>
            <span className="flow-detail-session-status">{statusLabels[session.status]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function FolderDetail({ node, context, onSelectSession }: { node: FlowNode; context: FlowDetailContext; onSelectSession(session: TerminalSessionView): void }) {
  const project = context.projects.find((candidate) => candidate.id === node.projectId);
  const git = useGitStatus(node.projectId ? { projectId: node.projectId } : null);
  const workProject = context.workProjects.find((candidate) => candidate.id === node.workProjectId);
  const members = context.sessions.filter((session) => session.projectId === node.projectId);
  return (
    <>
      <dl className="flow-detail-list">
        <Row label="종류">{node.folderRole === "docs" ? "Drive 과제폴더(문서)" : "Git 레포"}</Row>
        {workProject ? <Row label="업무 프로젝트">{workProject.name}</Row> : null}
        <Row label="경로">
          <span className="flow-detail-path">{project?.rootPath ?? "—"}</span>
        </Row>
        <Row label="브랜치">
          {git === "loading" ? "확인 중…" : git === null ? "—" : git.isRepo ? (git.branch ?? "(분리된 HEAD)") : "Git 저장소 아님"}
        </Row>
        {git && git !== "loading" && git.isRepo ? <Row label="변경 파일">{`${git.changedFileCount}개`}</Row> : null}
      </dl>
      {node.excluded ? <ExcludedNote /> : null}
      <Block title="이 폴더의 세션">
        <SessionLinks sessions={members} context={context} onSelectSession={onSelectSession} />
      </Block>
      {project ? (
        <button
          type="button"
          className="flow-detail-action"
          onClick={() => void window.multiCliWork?.projects?.reveal(project.id).catch(() => undefined)}
        >
          <FolderOpen size={13} aria-hidden="true" />
          <span>폴더 열기</span>
        </button>
      ) : null}
    </>
  );
}

function LinearDetail({ context }: { context: FlowDetailContext }) {
  const { summary, loading, error, refresh } = context.linear;
  const missing = summary
    ? Object.entries(summary.prjKeyByProject).filter(
        ([, prjKey]) => !summary.projects.some((project) => project.prjKey === prjKey),
      )
    : [];
  const missingKeys = [...new Set(missing.map(([, prjKey]) => prjKey))].sort();
  return (
    <>
      {summary === null ? <p className="flow-detail-empty">Linear 상태를 확인하는 중입니다</p> : null}
      {summary && !summary.configured ? (
        <p className="flow-detail-empty">Linear API 키가 없습니다. 설정 &gt; 연동에서 키를 넣으면 PRJ별 열린 이슈가 보입니다.</p>
      ) : null}
      {summary?.configured && summary.projects.length === 0 && missingKeys.length === 0 ? (
        <p className="flow-detail-empty">화면의 폴더 중 PRJ에 연결된 폴더가 없습니다</p>
      ) : null}
      {summary?.projects.map((project) => (
        <section key={project.prjKey} className="flow-linear-project">
          <h4>
            <span className="flow-linear-key">{project.prjKey}</span>
            <span>{project.name}</span>
          </h4>
          <ul className="flow-linear-counts">
            <li>
              <strong>
                {project.openCount}
                {project.capped ? "+" : ""}
              </strong>
              <span>열린 이슈</span>
            </li>
            <li className={project.urgentCount > 0 ? "tone-awaiting-approval" : undefined}>
              <strong>{project.urgentCount}</strong>
              <span>긴급·높음</span>
            </li>
            <li className={project.overdueCount > 0 ? "tone-error" : undefined}>
              <strong>{project.overdueCount}</strong>
              <span>기한 지남</span>
            </li>
          </ul>
          {project.topIssues.length > 0 ? (
            <ul className="flow-linear-issues">
              {project.topIssues.map((issue) => (
                <li key={issue.identifier}>
                  <span className="flow-linear-issue-id">{issue.identifier}</span>
                  <span className="flow-linear-issue-title">{issue.title}</span>
                  <span className="flow-linear-issue-state">{issue.stateName}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {project.url ? (
            <button
              type="button"
              className="flow-detail-action"
              onClick={() => void window.multiCliWork?.shell?.openExternal(project.url).catch(() => undefined)}
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>Linear에서 열기</span>
            </button>
          ) : null}
        </section>
      ))}
      {missingKeys.length > 0 ? (
        <p className="flow-detail-empty">Linear 프로젝트를 찾지 못한 PRJ: {missingKeys.join(", ")}</p>
      ) : null}
      {summary?.lastError || error ? <p className="flow-detail-error">{error ?? summary?.lastError}</p> : null}
      {summary?.configured ? (
        <button type="button" className="flow-detail-action" disabled={loading} onClick={refresh}>
          <RefreshCw size={13} aria-hidden="true" className={loading ? "spinning" : undefined} />
          <span>{loading ? "확인 중…" : "다시 확인"}</span>
        </button>
      ) : null}
    </>
  );
}

function PcDetail({ node, context }: { node: FlowNode; context: FlowDetailContext }) {
  const pc = context.pcs.find((candidate) => candidate.hostId === node.hostId);
  if (!pc) return <p className="flow-detail-empty">이 PC의 기록이 더 이상 보이지 않습니다</p>;
  return (
    <>
      <dl className="flow-detail-list">
        <Row label="상태">{pc.statusLabel}</Row>
        <Row label="원격 연결">{pc.remoteConnected ? "열려 있음" : pc.remoteRegistered ? "등록됨" : "등록 안 됨"}</Row>
      </dl>
      <Block title="최근 프로젝트">
        {pc.projects.length === 0 ? (
          <p className="flow-detail-empty">최근 7일 기록이 없습니다</p>
        ) : (
          <ul className="flow-detail-pc-rows">
            {pc.projects.map((row) => (
              <li key={row.key}>
                <span className="flow-detail-pc-project">
                  {row.summary.project.name} · {row.summary.label}
                </span>
                <time>{relativeTime(row.summary.lastActivityAt)}</time>
                {row.summary.lastPrompt ? <span className="flow-detail-quote">{cut(row.summary.lastPrompt.text, 120)}</span> : null}
              </li>
            ))}
          </ul>
        )}
        {pc.hiddenCount > 0 ? <p className="flow-detail-empty">외 {pc.hiddenCount}개 프로젝트</p> : null}
      </Block>
      <p className="flow-detail-note">다른 PC 기록은 Drive의 pcs 폴더로 오갑니다. 발행 제외 프로젝트의 세션은 이 길에 실리지 않습니다.</p>
    </>
  );
}

const DUET_COMMITS_SHOWN = 5;

function DuetDetail({ context }: { context: FlowDetailContext }) {
  const repos = context.duet?.enabled ? context.duet.repos : [];
  return (
    <>
      {repos.length === 0 ? <p className="flow-detail-empty">최근 24시간에 Duet 커밋이 없습니다</p> : null}
      {repos.map((repo) => (
        <Block key={repo.path} title={repo.label}>
          <dl className="flow-detail-list">
            <Row label="브랜치">{repo.upstream ? `${repo.branch ?? "—"} ← ${repo.upstream}` : (repo.branch ?? "—")}</Row>
            {repo.overlap.length > 0 ? <Row label="겹침">{repo.overlap.join(", ")}</Row> : null}
            {repo.error ? <Row label="fetch">{repo.error}</Row> : null}
          </dl>
          <ul className="flow-detail-pc-rows">
            {repo.commits.slice(0, DUET_COMMITS_SHOWN).map((commit) => (
              <li key={commit.sha}>
                <span className="flow-detail-pc-project">
                  {commit.shortSha} · {commit.pending ? "받을 커밋" : "반영됨"}
                  {commit.source === "cloud-claude" ? " · 꼬리말 없음" : ""}
                </span>
                <time>{relativeTime(commit.committedAt)}</time>
                <span className="flow-detail-quote">{cut(commit.subject, 120)}</span>
              </li>
            ))}
          </ul>
          {repo.commits.length > DUET_COMMITS_SHOWN ? (
            <p className="flow-detail-empty">외 {repo.commits.length - DUET_COMMITS_SHOWN}개</p>
          ) : null}
        </Block>
      ))}
      <p className="flow-detail-note">
        커밋 꼬리말 Via: duet, 또는 작성자 noreply@anthropic.com으로 알아봅니다. MCW는 fetch만 하고 반영(pull)은 하지 않습니다.
      </p>
    </>
  );
}

function McwDetail({ context }: { context: FlowDetailContext }) {
  const count = (status: TerminalSessionView["status"]) => context.sessions.filter((session) => session.status === status).length;
  return (
    <>
      <dl className="flow-detail-list">
        <Row label="버전">{context.appVersion ? `v${context.appVersion}` : "—"}</Row>
        <Row label="세션">
          {`전체 ${context.sessions.length} · 작업 ${count("working")} · 입력 대기 ${count("awaiting-input")} · 승인 대기 ${count("awaiting-approval")} · 오류 ${count("error")}`}
        </Row>
        <Row label="Drive 발행">
          {DRIVE_STATE_LABELS[context.drive.state]}
          {context.drive.lastPublishedAt ? ` · ${relativeTime(context.drive.lastPublishedAt)}` : ""}
        </Row>
        {context.excludedWorkProjects.length > 0 ? (
          <Row label="발행 제외">{`업무 프로젝트 ${context.excludedWorkProjects.length}개`}</Row>
        ) : null}
      </dl>
      {context.drive.lastError ? <p className="flow-detail-error">{context.drive.lastError}</p> : null}
    </>
  );
}

function UserDetail({ context, onSelectSession }: { context: FlowDetailContext; onSelectSession(session: TerminalSessionView): void }) {
  const waiting = context.sessions.filter(
    (session) => session.status === "awaiting-approval" || session.status === "awaiting-input" || session.status === "error",
  );
  return (
    <Block title="나를 기다리는 세션">
      <SessionLinks sessions={waiting} context={context} onSelectSession={onSelectSession} />
    </Block>
  );
}

export function FlowDetailPanel({ node, mode, onSelectSession, onClose, ...context }: FlowDetailPanelProps) {
  return (
    <aside className={`flow-detail flow-detail-${mode}`} aria-label={`${node.label} 상세`}>
      <header className="flow-detail-header">
        <span className="flow-detail-kind">{KIND_TITLES[node.kind]}</span>
        <h3 title={node.label}>{node.label}</h3>
        <button type="button" className="flow-detail-close" onClick={onClose} aria-label="상세 닫기">
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="flow-detail-body">
        {node.kind === "session" ? <SessionDetail node={node} context={context} onSelectSession={onSelectSession} /> : null}
        {node.kind === "folder" ? <FolderDetail node={node} context={context} onSelectSession={onSelectSession} /> : null}
        {node.kind === "linear" ? <LinearDetail context={context} /> : null}
        {node.kind === "pc" ? <PcDetail node={node} context={context} /> : null}
        {node.kind === "duet" ? <DuetDetail context={context} /> : null}
        {node.kind === "mcw" ? <McwDetail context={context} /> : null}
        {node.kind === "user" ? <UserDetail context={context} onSelectSession={onSelectSession} /> : null}
      </div>
    </aside>
  );
}
