import type { ReactNode } from "react";
import { ArrowRight, Lock, X } from "lucide-react";
import type { DriveState } from "@shared/cross-pc-types";
import type { RemoteFlowJk, RemoteFlowSession, RemoteFlowSnapshot } from "@shared/remote-flow-types";
import type { CrossPcPcView } from "../../cross-pc-model";
import type { FlowNode } from "../../flow/flow-model";
import { projectName, sessionLabel, statusLabels } from "../../session-labels";
import { relativeTime } from "../list/relative-time";

/**
 * 흐름 보기에서 고른 노드의 상세. 데스크톱 FlowDetailPanel과 같은 항목을 호스트가 보낸 한 장(RemoteFlowSnapshot)
 * 에서만 읽는다 — 원격 화면에는 호스트 IPC가 없어서 폴더의 지금 Git 상태처럼 따로 묻는 값은 빠진다.
 */

export interface MobileFlowDetailProps {
  node: FlowNode;
  flow: RemoteFlowSnapshot;
  pcs: readonly CrossPcPcView[];
  now: number;
  mode: "side" | "sheet";
  onOpenSession(sessionId: string): void;
  onClose(): void;
}

const KIND_TITLES: Record<FlowNode["kind"], string> = {
  user: "나",
  mcw: "멀티 터미널 작업기",
  session: "세션",
  folder: "작업 대상",
  linear: "Linear",
  pc: "다른 PC",
  duet: "클라우드 Claude 커밋",
};

const DRIVE_STATE_LABELS: Record<DriveState, string> = {
  ok: "발행 중",
  off: "꺼짐",
  "drive-missing": "Drive를 찾을 수 없음",
  "write-failed": "쓰기 실패",
};

function cut(text: string, limit: number): string {
  const points = Array.from(text.replace(/\s+/g, " ").trim());
  return points.length > limit ? `${points.slice(0, limit).join("")}…` : points.join("");
}

function ago(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null;
  const text = relativeTime(iso, now);
  return text ? (text === "방금" ? text : `${text} 전`) : null;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mf-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Block({ title, meta, children }: { title: string; meta?: string | null; children: ReactNode }) {
  return (
    <section className="mf-block">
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
    <p className="mf-excluded">
      <Lock size={11} aria-hidden="true" />
      <span>이 프로젝트 세션은 Drive에 발행하지 않습니다</span>
    </p>
  );
}

function labelOf(session: RemoteFlowSession, flow: RemoteFlowSnapshot): string {
  return sessionLabel(
    session,
    flow.sessions.filter((candidate) => candidate.projectId === session.projectId),
    flow.agents,
  );
}

function JkMessage({ message, flow }: { message: RemoteFlowJk | undefined; flow: RemoteFlowSnapshot }) {
  if (!message) return <p className="mf-empty">아직 주고받은 jk 메시지가 없습니다</p>;
  const nameOf = (sessionId: string, fallback: string) => {
    const session = flow.sessions.find((candidate) => candidate.id === sessionId);
    return session ? labelOf(session, flow) : fallback;
  };
  const author =
    message.author.kind === "session"
      ? nameOf(message.author.sessionId, message.author.name)
      : message.author.kind === "user"
        ? "나"
        : "MCW";
  const recipients = message.to.map((recipient) => nameOf(recipient.sessionId, recipient.name)).join(", ");
  return (
    <p className="mf-message">
      <span className="mf-route">
        {author}
        {recipients ? ` → ${recipients}` : " → 팀 보드"}
      </span>
      <span className="mf-quote">{cut(message.text, 220)}</span>
    </p>
  );
}

function SessionLinks({ sessions, flow, onOpenSession }: { sessions: readonly RemoteFlowSession[]; flow: RemoteFlowSnapshot; onOpenSession(id: string): void }) {
  if (sessions.length === 0) return <p className="mf-empty">해당 세션이 없습니다</p>;
  return (
    <ul className="mf-sessions">
      {sessions.map((session) => (
        <li key={session.id}>
          <button type="button" onClick={() => onOpenSession(session.id)}>
            <span className={`m-dot m-dot-${session.status}`} aria-hidden="true" />
            <span className="mf-session-name">{labelOf(session, flow)}</span>
            <span className="mf-session-status">{statusLabels[session.status]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SessionDetail({ node, flow, now, onOpenSession }: { node: FlowNode; flow: RemoteFlowSnapshot; now: number; onOpenSession(id: string): void }) {
  const session = flow.sessions.find((candidate) => candidate.id === node.sessionId);
  if (!session) return <p className="mf-empty">세션이 닫혔습니다</p>;
  const record = flow.records[session.id];
  const project = flow.projects.find((candidate) => candidate.id === session.projectId);
  const sync = record && (record.ahead || record.behind) ? ` · ↑${record.ahead ?? 0} ↓${record.behind ?? 0}` : "";
  const jk = flow.latestJk[session.id];
  return (
    <>
      <dl className="mf-list">
        <Row label="상태">
          <span className={`mf-pill tone-${node.tone}`}>{statusLabels[session.status]}</span>
        </Row>
        <Row label="폴더">{project ? projectName(project) : "도구"}</Row>
        <Row label="브랜치">{record?.branch ?? "—"}</Row>
        <Row label="변경 파일">{record?.changedCount == null ? "—" : `${record.changedCount}개${sync}`}</Row>
      </dl>
      {node.excluded ? <ExcludedNote /> : null}
      <Block title="마지막 요청" meta={ago(record?.lastPrompt?.at, now)}>
        {record?.lastPrompt ? <p className="mf-quote">{record.lastPrompt.text}</p> : <p className="mf-empty">기록된 요청이 없습니다</p>}
      </Block>
      <Block title="최근 출력 요약" meta={ago(record?.lastReply?.at, now)}>
        {record?.lastReply ? <pre className="mf-reply">{record.lastReply.text}</pre> : <p className="mf-empty">기록된 답변이 없습니다</p>}
      </Block>
      <Block title="마지막 jk 메시지" meta={ago(jk?.createdAt, now)}>
        <JkMessage message={jk} flow={flow} />
      </Block>
      <button type="button" className="mf-action primary" onClick={() => onOpenSession(session.id)}>
        <span>세션 열기</span>
        <ArrowRight size={13} aria-hidden="true" />
      </button>
    </>
  );
}

function FolderDetail({ node, flow, onOpenSession }: { node: FlowNode; flow: RemoteFlowSnapshot; onOpenSession(id: string): void }) {
  const project = flow.projects.find((candidate) => candidate.id === node.projectId);
  const workProject = flow.workProjects.find((candidate) => candidate.id === node.workProjectId);
  return (
    <>
      <dl className="mf-list">
        <Row label="종류">{node.folderRole === "docs" ? "Drive 과제폴더(문서)" : "Git 레포"}</Row>
        {workProject ? <Row label="업무 프로젝트">{workProject.name}</Row> : null}
        <Row label="경로">
          <span className="mf-path">{project?.rootPath ?? "—"}</span>
        </Row>
      </dl>
      {node.excluded ? <ExcludedNote /> : null}
      <Block title="이 폴더의 세션">
        <SessionLinks
          sessions={flow.sessions.filter((session) => session.projectId === node.projectId)}
          flow={flow}
          onOpenSession={onOpenSession}
        />
      </Block>
    </>
  );
}

function LinearDetail({ flow }: { flow: RemoteFlowSnapshot }) {
  const summary = flow.linear;
  if (summary === null) return <p className="mf-empty">Linear 상태를 확인하는 중입니다</p>;
  if (!summary.configured) return <p className="mf-empty">호스트에 Linear API 키가 없습니다. 호스트의 설정 &gt; 연동에서 넣을 수 있습니다.</p>;
  return (
    <>
      {summary.projects.length === 0 ? <p className="mf-empty">화면의 폴더 중 PRJ에 연결된 폴더가 없습니다</p> : null}
      {summary.projects.map((project) => (
        <section key={project.prjKey} className="mf-linear">
          <h4>
            <span className="mf-linear-key">{project.prjKey}</span>
            <span>{project.name}</span>
          </h4>
          <ul className="mf-counts">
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
            <ul className="mf-issues">
              {project.topIssues.map((issue) => (
                <li key={issue.identifier}>
                  <span className="mf-issue-id">{issue.identifier}</span>
                  <span className="mf-issue-title">{issue.title}</span>
                  <span className="mf-issue-state">{issue.stateName}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
      {summary.lastError ? <p className="mf-error">{summary.lastError}</p> : null}
    </>
  );
}

function PcDetail({ node, pcs, now }: { node: FlowNode; pcs: readonly CrossPcPcView[]; now: number }) {
  const pc = pcs.find((candidate) => candidate.hostId === node.hostId);
  if (!pc) return <p className="mf-empty">이 PC의 기록이 더 이상 보이지 않습니다</p>;
  return (
    <>
      <dl className="mf-list">
        <Row label="상태">{pc.statusLabel}</Row>
        <Row label="원격 연결">{pc.remoteConnected ? "열려 있음" : pc.remoteRegistered ? "등록됨" : "등록 안 됨"}</Row>
      </dl>
      <Block title="최근 프로젝트">
        {pc.projects.length === 0 ? (
          <p className="mf-empty">최근 7일 기록이 없습니다</p>
        ) : (
          <ul className="mf-pc-rows">
            {pc.projects.map((row) => (
              <li key={row.key}>
                <span className="mf-pc-project">
                  {row.summary.project.name} · {row.summary.label}
                </span>
                <time>{ago(row.summary.lastActivityAt, now)}</time>
              </li>
            ))}
          </ul>
        )}
        {pc.hiddenCount > 0 ? <p className="mf-empty">외 {pc.hiddenCount}개 프로젝트</p> : null}
      </Block>
      <p className="mf-note">다른 PC 기록은 Drive의 pcs 폴더로 오갑니다. 발행 제외 프로젝트의 세션은 이 길에 실리지 않습니다.</p>
    </>
  );
}

function DuetDetail({ flow, now }: { flow: RemoteFlowSnapshot; now: number }) {
  const repos = (flow.duet?.repos ?? []).filter((repo) => repo.recent > 0 || repo.overlap > 0);
  return (
    <>
      {repos.length === 0 ? <p className="mf-empty">최근 24시간에 Duet 커밋이 없습니다</p> : null}
      <ul className="mf-pc-rows">
        {repos.map((repo) => (
          <li key={repo.label}>
            <span className="mf-pc-project">
              {repo.label} · {repo.pending > 0 ? `받을 커밋 ${repo.pending}` : `최근 커밋 ${repo.recent}`}
              {repo.overlap > 0 ? ` · 겹친 파일 ${repo.overlap}` : ""}
            </span>
            <time>{ago(repo.latestAt, now)}</time>
            {repo.latestSubject ? <span className="mf-quote">{cut(repo.latestSubject, 120)}</span> : null}
          </li>
        ))}
      </ul>
      <p className="mf-note">클라우드 Claude(Duet)가 원격에 올린 커밋입니다. 호스트 PC는 fetch만 하고, 반영은 PC에서 직접 합니다.</p>
    </>
  );
}

function McwDetail({ flow, now }: { flow: RemoteFlowSnapshot; now: number }) {
  const count = (status: RemoteFlowSession["status"]) => flow.sessions.filter((session) => session.status === status).length;
  const published = ago(flow.drive.lastPublishedAt, now);
  return (
    <>
      <dl className="mf-list">
        <Row label="버전">{flow.appVersion ? `v${flow.appVersion}` : "—"}</Row>
        <Row label="세션">
          {`전체 ${flow.sessions.length} · 작업 ${count("working")} · 입력 대기 ${count("awaiting-input")} · 승인 대기 ${count("awaiting-approval")} · 오류 ${count("error")}`}
        </Row>
        <Row label="Drive 발행">
          {DRIVE_STATE_LABELS[flow.drive.state]}
          {published ? ` · ${published}` : ""}
        </Row>
        {flow.excludedWorkProjects.length > 0 ? <Row label="발행 제외">{`업무 프로젝트 ${flow.excludedWorkProjects.length}개`}</Row> : null}
      </dl>
      {flow.drive.lastError ? <p className="mf-error">{flow.drive.lastError}</p> : null}
    </>
  );
}

export function MobileFlowDetail({ node, flow, pcs, now, mode, onOpenSession, onClose }: MobileFlowDetailProps) {
  const waiting = flow.sessions.filter(
    (session) => session.status === "awaiting-approval" || session.status === "awaiting-input" || session.status === "error",
  );
  return (
    <aside className={`mf-detail mf-detail-${mode}`} aria-label={`${node.label} 상세`}>
      <header className="mf-detail-head">
        <span className="mf-detail-kind">{KIND_TITLES[node.kind]}</span>
        <h3 title={node.label}>{node.label}</h3>
        <button type="button" className="mf-icon" onClick={onClose} aria-label="상세 닫기">
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="mf-detail-body">
        {node.kind === "session" ? <SessionDetail node={node} flow={flow} now={now} onOpenSession={onOpenSession} /> : null}
        {node.kind === "folder" ? <FolderDetail node={node} flow={flow} onOpenSession={onOpenSession} /> : null}
        {node.kind === "linear" ? <LinearDetail flow={flow} /> : null}
        {node.kind === "pc" ? <PcDetail node={node} pcs={pcs} now={now} /> : null}
        {node.kind === "duet" ? <DuetDetail flow={flow} now={now} /> : null}
        {node.kind === "mcw" ? <McwDetail flow={flow} now={now} /> : null}
        {node.kind === "user" ? (
          <Block title="나를 기다리는 세션">
            <SessionLinks sessions={waiting} flow={flow} onOpenSession={onOpenSession} />
          </Block>
        ) : null}
      </div>
    </aside>
  );
}
