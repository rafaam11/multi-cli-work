import type { CrossPcEntry } from "@shared/cross-pc-types";
import type { RemoteHostView } from "@shared/remote-types";
import { useEffect, useState } from "react";

const NO_PCS: CrossPcEntry[] = [];
const NO_HOSTS: RemoteHostView[] = [];

/**
 * Other PCs' published sessions plus the registered remote hosts. Reads on mount and again on each
 * change event; a failed read keeps the previous value, and a missing preload API yields empty lists.
 */
export function useCrossPcHandoff(): { pcs: CrossPcEntry[]; hosts: RemoteHostView[] } {
  const [pcs, setPcs] = useState<CrossPcEntry[]>(NO_PCS);
  const [hosts, setHosts] = useState<RemoteHostView[]>(NO_HOSTS);

  useEffect(() => {
    const handoff = window.multiCliWork?.handoff;
    if (!handoff?.listPcs) return undefined;
    let active = true;
    const load = (): void => {
      void handoff
        .listPcs()
        .then((next) => {
          if (active) setPcs(next);
        })
        .catch(() => undefined);
    };
    load();
    const unsubscribe = handoff.onPcsChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const remoteHosts = window.multiCliWork?.remoteHosts;
    if (!remoteHosts) return undefined;
    let active = true;
    void remoteHosts
      .list()
      .then((next) => {
        if (active) setHosts(next);
      })
      .catch(() => undefined);
    const unsubscribe = remoteHosts.onChanged((next) => {
      if (active) setHosts(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return { pcs, hosts };
}
