export type DisposalStage = () => void | Promise<void>;

export interface ShutdownStageSteps {
  beginShutdown(): void;
  shutdownCoordinator(): Promise<void>;
  stopHandoff(): Promise<void>;
  stopCrossPc(): Promise<void>;
  log?(message: string, error: unknown): void;
}

/**
 * Coordinator shutdown followed by the handoff and Drive stops. The stops run once, handoff first
 * (its final flush notifies the publisher), and are never repeated on a retry; only the coordinator
 * is retried. Stop failures are logged and never mask the coordinator error.
 */
export function createShutdownStage(steps: ShutdownStageSteps): DisposalStage {
  let began = false;
  let stopsStarted = false;
  return async () => {
    try {
      if (!began) {
        began = true;
        steps.beginShutdown();
      }
      await steps.shutdownCoordinator();
    } finally {
      if (!stopsStarted) {
        stopsStarted = true;
        try {
          await steps.stopHandoff();
        } catch (error) {
          steps.log?.("handoff stop failed", error);
        }
        try {
          await steps.stopCrossPc();
        } catch (error) {
          steps.log?.("cross-PC stop failed", error);
        }
      }
    }
  };
}

/** Runs teardown stages once, retaining progress while allowing a failed stage to be retried. */
export function createRetryableDisposer(stages: readonly DisposalStage[]): () => Promise<void> {
  let nextStage = 0;
  let inFlight: Promise<void> | null = null;
  return () => {
    if (inFlight) return inFlight;
    const attempt = (async () => {
      while (nextStage < stages.length) {
        await stages[nextStage]();
        nextStage += 1;
      }
    })();
    inFlight = attempt;
    void attempt.finally(() => {
      if (inFlight === attempt) inFlight = null;
    }).catch(() => undefined);
    return attempt;
  };
}
