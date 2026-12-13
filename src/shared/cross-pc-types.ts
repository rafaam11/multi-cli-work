import type { GitContext, LocalSessionRecord, TurnProvider } from "./handoff-types";
import type { ResumeSyncOutcome } from "./resume-prompt";
import type { TerminalStatus } from "./terminal-types";

export const PC_SNAPSHOT_FORMAT = "multi-cli-work-pc";
export const PC_HANDOFF_FORMAT = "multi-cli-work-handoff";
export const PC_CLAIMS_FORMAT = "multi-cli-work-claims";
export const CROSS_PC_VERSION = 1;
export const CROSS_PC_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

export interface PcSessionSummary {
  sessionId: string;
  kind: string; // LocalSessionRecord.kind
  provider: TurnProvider | null;
  label: string;
  status: TerminalStatus;
  lastActivityAt: string; // later of the last prompt and reply time
  closedAt: string | null;
  project: { name: string; path: string; pathKind: "logical" | "absolute" };
  workProject: string | null; // work project name
  git: {
    branch: string;
    head: string;
    remote: string | null;
    changedCount: number | null;
    ahead: number | null;
    behind: number | null;
  } | null;
  lastPrompt: { text: string; at: string } | null; // cut to 300 chars
  lastReplyAt: string | null;
}

export interface PcSnapshot {
  // pc.json
  format: typeof PC_SNAPSHOT_FORMAT;
  version: 1;
  hostId: string;
  pcName: string;
  appVersion: string; // app.getVersion()
  online: boolean;
  writtenAt: string;
  sessions: PcSessionSummary[]; // newest lastActivityAt first
}

export interface PcHandoffFile {
  // handoffs/<sessionId>.json
  format: typeof PC_HANDOFF_FORMAT;
  version: 1;
  hostId: string;
  pcName: string;
  writtenAt: string;
  session: PcSessionSummary;
  lastPrompt: LocalSessionRecord["lastPrompt"]; // P1 as is (4,000 chars)
  lastReply: LocalSessionRecord["lastReply"]; // P1 as is (12,000 chars)
  replyMatchesPrompt: boolean;
  git: GitContext | null; // includes changedFiles
  authored: null; // always null until P4
}

/** One resume of another PC's session. Ids and times only: no project name, path or text. */
export interface PcClaim {
  sourceHostId: string;
  sourceSessionId: string;
  claimedAt: string;
  /** The source session's lastActivityAt when it was resumed; later activity reads as "이후 갱신됨". */
  sourceLastActivityAt: string;
}

export interface PcClaimsFile {
  // claims.json, written by the PC that resumed
  format: typeof PC_CLAIMS_FORMAT;
  version: 1;
  hostId: string;
  writtenAt: string;
  claims: PcClaim[]; // newest claimedAt first
}

/** A claim as the app shows it, with the PC that resumed. */
export interface CrossPcClaim extends PcClaim {
  byHostId: string;
  byPcName: string;
}

export interface CrossPcEntry {
  hostId: string;
  pcName: string;
  appVersion: string;
  online: boolean;
  writtenAt: string;
  sessions: PcSessionSummary[];
}

export type DriveState = "ok" | "off" | "drive-missing" | "write-failed";

export interface DriveStatus {
  state: DriveState;
  base: string | null;
  hostId: string | null;
  pcName: string;
  lastPublishedAt: string | null;
  lastError: string | null;
}

export interface CrossPcReadResult {
  file: PcHandoffFile;
  localPath: string | null;
}

/** Where a resumed session opens on this PC, and what this PC's checkout looks like there. */
export interface ResumeLocalState {
  openPath: string;
  openKind: "root" | "worktree";
  /** The branch checked out at openPath; null when git could not tell (detached, not a repo, timeout). */
  branch: string | null;
  /** Set when no checkout of the source branch was found and the session opens at the project root. */
  branchMismatch: { source: string; local: string | null } | null;
  /** Uncommitted changes at openPath on this PC; null when unread. */
  changedCount: number | null;
}

/** An agent a resume can start, as this PC knows it. */
export interface ResumeAgentOption {
  id: string;
  label: string;
  available: boolean;
}

/**
 * What the detail window shows before a resume. Only a ready plan carries a token; resuming sends
 * the token and the agent, never a path.
 */
export type ResumePlan =
  | { state: "not-arrived" }
  | {
      state: "missing";
      /** `git clone <remote>`, only when the handoff carries a plain remote URL. */
      cloneCommand: string | null;
      claims: CrossPcClaim[];
    }
  | {
      state: "ready";
      token: string;
      here: ResumeLocalState;
      /** The folder is not a project on this PC yet; resuming registers it. */
      register: boolean;
      claims: CrossPcClaim[];
      agents: ResumeAgentOption[];
      defaultAgent: string;
    };

export interface ResumeResult {
  sessionId: string;
  sync: ResumeSyncOutcome;
}

export function emptyDriveStatus(): DriveStatus {
  return {
    state: "off",
    base: null,
    hostId: null,
    pcName: "",
    lastPublishedAt: null,
    lastError: null,
  };
}
