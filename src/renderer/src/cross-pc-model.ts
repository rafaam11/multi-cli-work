import type { CrossPcClaim, CrossPcEntry, PcSessionSummary } from "@shared/cross-pc-types";
import type { RemoteHostView } from "@shared/remote-types";
import { relativeTime } from "./session-labels";

export const ONLINE_FRESH_MS = 15 * 60_000;
export const RECENT_MS = 7 * 24 * 3_600_000;
export const PROJECTS_PER_PC = 5;

export interface CrossPcProjectRow {
  key: string;
  hostId: string;
  summary: PcSessionSummary;
  /** Other recent sessions of the same project, newest first. */
  others: PcSessionSummary[];
}

export interface CrossPcPcView {
  hostId: string;
  pcName: string;
  status: "on" | "stale" | "off";
  statusLabel: string;
  remoteRegistered: boolean;
  remoteConnected: boolean;
  /** The first PROJECTS_PER_PC rows. */
  projects: CrossPcProjectRow[];
  /** Rows after the first PROJECTS_PER_PC, same order; `hiddenCount` is its length. */
  hiddenProjects: CrossPcProjectRow[];
  hiddenCount: number;
}

export function projectKey(project: PcSessionSummary["project"]): string {
  return `${project.pathKind}:${project.path.replace(/\\/g, "/").toLowerCase()}`;
}

function statusOf(entry: CrossPcEntry, linkOpen: boolean, now: number): Pick<CrossPcPcView, "status" | "statusLabel"> {
  const written = Date.parse(entry.writtenAt);
  const known = Number.isFinite(written);
  const ago = known ? ` (${relativeTime(entry.writtenAt, now)})` : "";
  if (linkOpen) return { status: "on", statusLabel: "켜져 있음" };
  if (entry.online && known && now - written <= ONLINE_FRESH_MS) return { status: "on", statusLabel: "켜져 있음" };
  if (entry.online) return { status: "stale", statusLabel: `응답 없음${ago}` };
  return { status: "off", statusLabel: `꺼짐${ago}` };
}

function rowsOf(entry: CrossPcEntry, now: number): CrossPcProjectRow[] {
  const recent = entry.sessions
    .map((session) => ({ session, at: Date.parse(session.lastActivityAt) }))
    .filter(({ at }) => Number.isFinite(at) && now - at <= RECENT_MS)
    .sort((left, right) => right.at - left.at);
  const groups = new Map<string, PcSessionSummary[]>();
  for (const { session } of recent) {
    const key = projectKey(session.project);
    const group = groups.get(key);
    if (group) group.push(session);
    else groups.set(key, [session]);
  }
  // Map keeps insertion order and the input is newest first, so projects come out newest first too.
  return [...groups].map(([key, [summary, ...others]]) => ({ key, hostId: entry.hostId, summary, others }));
}

export function buildCrossPcView(
  entries: readonly CrossPcEntry[],
  hosts: readonly Pick<RemoteHostView, "hostId" | "link">[],
  now: number,
): CrossPcPcView[] {
  const linkByHost = new Map(hosts.map((host) => [host.hostId, host.link]));
  const pcs: { view: CrossPcPcView; latest: number }[] = [];
  for (const entry of entries) {
    const rows = rowsOf(entry, now);
    if (rows.length === 0) continue;
    const link = linkByHost.get(entry.hostId);
    pcs.push({
      view: {
        hostId: entry.hostId,
        pcName: entry.pcName,
        ...statusOf(entry, link === "open", now),
        remoteRegistered: link !== undefined,
        remoteConnected: link === "open",
        projects: rows.slice(0, PROJECTS_PER_PC),
        hiddenProjects: rows.slice(PROJECTS_PER_PC),
        hiddenCount: Math.max(0, rows.length - PROJECTS_PER_PC),
      },
      latest: Date.parse(rows[0].summary.lastActivityAt),
    });
  }
  return pcs.sort((left, right) => right.latest - left.latest).map(({ view }) => view);
}

function timeOf(at: string): number {
  const t = Date.parse(at);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** The newest claim on one source session, or null; an unparseable claimedAt ranks below any real one. */
export function latestClaim(claims: readonly CrossPcClaim[], sourceHostId: string, sourceSessionId: string): CrossPcClaim | null {
  let best: CrossPcClaim | null = null;
  for (const claim of claims) {
    if (claim.sourceHostId !== sourceHostId || claim.sourceSessionId !== sourceSessionId) continue;
    if (best === null || timeOf(claim.claimedAt) > timeOf(best.claimedAt)) best = claim;
  }
  return best;
}

function monthDayTime(at: string): string | null {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "<PC>에서 M/D HH:mm 이어받음", with " · 이후 갱신됨" when the source session's activity now is later
 * than it was at the resume. `currentLastActivityAt` is null when the source session is not known here.
 */
export function claimBadge(claim: CrossPcClaim, currentLastActivityAt: string | null): string {
  const at = monthDayTime(claim.claimedAt);
  const base = at === null ? `${claim.byPcName}에서 이어받음` : `${claim.byPcName}에서 ${at} 이어받음`;
  const then = Date.parse(claim.sourceLastActivityAt);
  const current = currentLastActivityAt === null ? Number.NaN : Date.parse(currentLastActivityAt);
  const moved = !Number.isNaN(then) && !Number.isNaN(current) && current > then;
  return moved ? `${base} · 이후 갱신됨` : base;
}
