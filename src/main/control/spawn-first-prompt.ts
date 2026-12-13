import type { CreateTerminalInput, TerminalSessionView } from "../../shared/api-types";
import type { BoardService } from "../board/board-service";
import type { DeliveryQueue, DeliveryRecord } from "./delivery-queue";

export interface SpawnWithFirstPromptDeps {
  create(input: CreateTerminalInput): Promise<TerminalSessionView>;
  delivery: Pick<DeliveryQueue, "enqueue">;
  board: Pick<BoardService, "recordDirect">;
}

export interface SpawnWithFirstPromptResult {
  session: TerminalSessionView;
  delivery: DeliveryRecord | null;
}

/**
 * Opens a session and hands it its first task — jk `spawn` and cross-PC resume share this order.
 * The first prompt is the new session's task, not a message from a peer, so it goes raw (no sender
 * prefix); the queue holds it until the CLI has finished drawing its first screen. The board is a
 * record of the send, not part of it: a failed board write never fails the spawn.
 */
export async function spawnWithFirstPrompt(
  deps: SpawnWithFirstPromptDeps,
  input: CreateTerminalInput,
  prompt: string | null,
  from: string | null,
): Promise<SpawnWithFirstPromptResult> {
  const session = await deps.create(input);
  if (prompt === null) return { session, delivery: null };
  const delivery = await deps.delivery.enqueue({ to: session.id, text: prompt, from, raw: true });
  await deps.board
    .recordDirect(delivery, "첫 프롬프트")
    .catch((error) => console.error("Failed to put a send on the board", error));
  return { session, delivery };
}
