import { useEffect, useState } from "react";

const NONE: Readonly<Record<string, string>> = {};

/**
 * sessionId -> last prompt text from the main process's local handoff snapshot. Reads on mount and
 * again whenever the snapshot changes; a failed read keeps the previous map.
 */
export function useLocalHandoff(): Readonly<Record<string, string>> {
  const [prompts, setPrompts] = useState<Readonly<Record<string, string>>>(NONE);

  useEffect(() => {
    // An older preload (or a test double) may not expose the handoff API at all.
    const handoff = window.multiCliWork?.handoff;
    if (!handoff) return undefined;
    let active = true;
    const load = (): void => {
      void handoff
        .local()
        .then((snapshot) => {
          if (!active) return;
          const next: Record<string, string> = {};
          for (const record of snapshot.sessions) {
            if (record.lastPrompt) next[record.sessionId] = record.lastPrompt.text;
          }
          setPrompts(next);
        })
        .catch(() => undefined);
    };
    load();
    const unsubscribe = handoff.onChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return prompts;
}
