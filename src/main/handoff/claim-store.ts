import { CROSS_PC_VERSION, PC_CLAIMS_FORMAT, type PcClaim, type PcClaimsFile } from "../../shared/cross-pc-types";
import type { DriveStore } from "./drive-store";

export const CLAIM_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const CLAIM_MAX = 200;

export interface ClaimTarget {
  store: Pick<DriveStore, "readOwnClaims" | "write">;
  hostId: string;
}

export interface ClaimStoreOptions {
  now?(): number;
  log?(message: string, error?: unknown): void;
}

function sourceKey(c: PcClaim): string {
  return `${c.sourceHostId}/${c.sourceSessionId}`;
}

/** The newest claim per source session, none older than 30 days, at most 200, newest first. */
export function mergeClaims(existing: readonly PcClaim[], added: PcClaim, nowMs: number): PcClaim[] {
  const newest = new Map<string, { claim: PcClaim; at: number }>();
  for (const claim of [...existing, added]) {
    const at = Date.parse(claim.claimedAt);
    if (Number.isNaN(at) || nowMs - at > CLAIM_KEEP_MS) continue;
    const key = sourceKey(claim);
    const kept = newest.get(key);
    // On a tie the later one in the list wins, so the claim being added replaces an equal-time one.
    if (!kept || kept.at <= at) newest.set(key, { claim, at });
  }
  return [...newest.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, CLAIM_MAX)
    .map((entry) => entry.claim);
}

/**
 * Writes the own claims.json right after a resume opens its session (not through the publisher's
 * batching). Records run one at a time so two quick resumes cannot drop each other's claim. Never
 * rejects: a claim is a note for the other PCs, and a failed write must not fail the resume.
 */
export class ClaimStore {
  private readonly now: () => number;
  private readonly log: (message: string, error?: unknown) => void;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: ClaimStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  /** Resolves true once claims.json is written. */
  record(target: ClaimTarget, claim: PcClaim): Promise<boolean> {
    const run = this.chain.then(() => this.write(target, claim));
    this.chain = run;
    return run;
  }

  private async write(target: ClaimTarget, claim: PcClaim): Promise<boolean> {
    try {
      const existing = await target.store.readOwnClaims();
      const nowMs = this.now();
      const file: PcClaimsFile = {
        format: PC_CLAIMS_FORMAT,
        version: CROSS_PC_VERSION,
        hostId: target.hostId,
        writtenAt: new Date(nowMs).toISOString(),
        claims: mergeClaims(existing, claim, nowMs),
      };
      await target.store.write("claims.json", JSON.stringify(file));
      return true;
    } catch (error) {
      this.log("cross-pc: writing claims.json failed", error);
      return false;
    }
  }
}
