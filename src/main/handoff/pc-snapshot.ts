import {
  CROSS_PC_ID_PATTERN,
  CROSS_PC_VERSION,
  PC_HANDOFF_FORMAT,
  PC_SNAPSHOT_FORMAT,
  type PcHandoffFile,
  type PcSessionSummary,
  type PcSnapshot,
} from "../../shared/cross-pc-types";
import type { LocalHandoffSnapshot, LocalSessionRecord } from "../../shared/handoff-types";
import { toLogicalPath, type LogicalRoots } from "../../shared/logical-path";
import type { SharedProject } from "../../shared/project-types";
import { cutUtf16 } from "../../shared/text-cut";
import type { WorkProject } from "../../shared/work-project-types";

export const PROMPT_SUMMARY_MAX = 300;

export interface PcSnapshotInput {
  local: LocalHandoffSnapshot;
  hostId: string;
  pcName: string;
  appVersion: string;
  online: boolean;
  writtenAt: string;
  roots: LogicalRoots;
  projects: Record<string, SharedProject>;
  workProjects: Record<string, WorkProject>;
  /**
   * Work projects whose sessions never leave this PC (settings › handoff). Their sessions are left
   * out of pc.json and get no handoff file, so the publisher removes any file already on Drive.
   */
  excludedWorkProjectIds?: readonly string[];
}

function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p.length > 0);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function timeRank(at: string | undefined): number {
  if (at === undefined) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(at);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

function lastActivityAt(record: LocalSessionRecord): string {
  const promptAt = record.lastPrompt?.at;
  const replyAt = record.lastReply?.at;
  if (promptAt === undefined && replyAt === undefined) return record.updatedAt;
  if (promptAt === undefined) return replyAt as string;
  if (replyAt === undefined) return promptAt;
  return timeRank(replyAt) > timeRank(promptAt) ? replyAt : promptAt;
}

function resolveProject(
  record: LocalSessionRecord,
  input: PcSnapshotInput,
): PcSessionSummary["project"] {
  const registered = record.projectId ? input.projects[record.projectId] : undefined;
  const basePath = registered ? registered.rootPath : record.cwd;
  const name = (registered?.displayName ?? "").trim() || folderName(basePath);
  const logical = toLogicalPath(basePath, input.roots);
  return logical === null
    ? { name, path: basePath, pathKind: "absolute" }
    : { name, path: logical, pathKind: "logical" };
}

function resolveWorkProject(
  record: LocalSessionRecord,
  workProjects: Record<string, WorkProject>,
): WorkProject | null {
  if (!record.projectId) return null;
  const projectId = record.projectId;
  const match = Object.values(workProjects)
    .filter((wp) => wp.members.some((m) => m.projectId === projectId))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  return match ?? null;
}

function summarize(record: LocalSessionRecord, input: PcSnapshotInput): PcSessionSummary {
  const g = record.git;
  return {
    sessionId: record.sessionId,
    kind: record.kind,
    provider: record.provider,
    label: record.label,
    status: record.status,
    lastActivityAt: lastActivityAt(record),
    closedAt: record.closedAt,
    project: resolveProject(record, input),
    workProject: resolveWorkProject(record, input.workProjects)?.name ?? null,
    git: g
      ? {
          branch: g.branch,
          head: g.head,
          remote: g.remote,
          changedCount: g.changedCount,
          ahead: g.ahead,
          behind: g.behind,
        }
      : null,
    lastPrompt: record.lastPrompt
      ? {
          text: cutUtf16(record.lastPrompt.text, PROMPT_SUMMARY_MAX).text,
          at: record.lastPrompt.at,
        }
      : null,
    lastReplyAt: record.lastReply?.at ?? null,
  };
}

export function buildPcSnapshot(input: PcSnapshotInput): {
  snapshot: PcSnapshot;
  handoffs: PcHandoffFile[];
} {
  const excluded = new Set(input.excludedWorkProjectIds ?? []);
  const entries = input.local.sessions
    .filter((r) => CROSS_PC_ID_PATTERN.test(r.sessionId))
    .filter((r) => {
      const workProject = excluded.size > 0 ? resolveWorkProject(r, input.workProjects) : null;
      return workProject === null || !excluded.has(workProject.id);
    })
    .map((record) => ({ record, session: summarize(record, input) }))
    .sort((a, b) => timeRank(b.session.lastActivityAt) - timeRank(a.session.lastActivityAt));

  const snapshot: PcSnapshot = {
    format: PC_SNAPSHOT_FORMAT,
    version: CROSS_PC_VERSION,
    hostId: input.hostId,
    pcName: input.pcName,
    appVersion: input.appVersion,
    online: input.online,
    writtenAt: input.writtenAt,
    sessions: entries.map((e) => e.session),
  };
  const handoffs: PcHandoffFile[] = entries.map(({ record, session }) => ({
    format: PC_HANDOFF_FORMAT,
    version: CROSS_PC_VERSION,
    hostId: input.hostId,
    pcName: input.pcName,
    writtenAt: input.writtenAt,
    session,
    lastPrompt: record.lastPrompt,
    lastReply: record.lastReply,
    replyMatchesPrompt: record.replyMatchesPrompt,
    git: record.git,
    authored: null,
  }));
  return { snapshot, handoffs };
}
