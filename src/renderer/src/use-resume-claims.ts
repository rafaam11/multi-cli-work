import type { CrossPcClaim } from "@shared/cross-pc-types";
import { sessionLastActivityAt } from "@shared/handoff-types";
import { useEffect, useState } from "react";

export interface ResumeClaims {
  /** Every PC's resume claims, newest first. */
  claims: CrossPcClaim[];
  /** This PC's id on Drive; null while publishing has never been set up. */
  ownHostId: string | null;
  /** This PC's sessions → last activity, read only while another PC has resumed one of them. */
  ownActivity: Record<string, string>;
}

const NO_ACTIVITY: Record<string, string> = Object.freeze({}) as Record<string, string>;

/** Resume claims for the badges on the home screen. Any read failure leaves the last good value. */
export function useResumeClaims(): ResumeClaims {
  const [claims, setClaims] = useState<CrossPcClaim[]>([]);
  const [ownHostId, setOwnHostId] = useState<string | null>(null);
  const [activity, setActivity] = useState<Record<string, string>>(NO_ACTIVITY);

  useEffect(() => {
    const handoff = window.multiCliWork?.handoff;
    if (!handoff?.claims || !handoff.onPcsChanged) return;
    let active = true;
    const load = () => {
      void Promise.resolve()
        .then(() => handoff.claims())
        .then(
          (value) => {
            if (active) setClaims(value);
          },
          () => undefined,
        );
    };
    load();
    const unsubscribe = handoff.onPcsChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const handoff = window.multiCliWork?.handoff;
    if (!handoff?.driveStatus || !handoff.onDriveStatusChanged) return;
    let active = true;
    const load = () => {
      void Promise.resolve()
        .then(() => handoff.driveStatus())
        .then(
          (status) => {
            if (active) setOwnHostId(status.hostId);
          },
          () => undefined,
        );
    };
    load();
    const unsubscribe = handoff.onDriveStatusChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const resumedHere = ownHostId !== null && claims.some((claim) => claim.sourceHostId === ownHostId);

  useEffect(() => {
    const handoff = window.multiCliWork?.handoff;
    if (!resumedHere || !handoff?.local || !handoff.onChanged) return;
    let active = true;
    const load = () => {
      void Promise.resolve()
        .then(() => handoff.local())
        .then(
          (snapshot) => {
            if (!active) return;
            const next: Record<string, string> = {};
            for (const record of snapshot.sessions) next[record.sessionId] = sessionLastActivityAt(record);
            setActivity(next);
          },
          () => undefined,
        );
    };
    load();
    const unsubscribe = handoff.onChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [resumedHere]);

  return { claims, ownHostId, ownActivity: resumedHere ? activity : NO_ACTIVITY };
}
