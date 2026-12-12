import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../handoff/atomic-write";

/**
 * Duet 감시기가 이미 알린 것을 기억하는 파일(userData/duet-watch.json). 앱을 다시 켜도 같은 커밋·같은 겹침을
 * 두 번 알리지 않기 위한 것뿐이다 — 지워도 되고, 지우면 다음 한 바퀴는 알리지 않고 기준만 다시 잡는다.
 */

/** 레포마다 기억하는 커밋 sha 수. 24시간 창보다 넉넉하면 된다. */
export const SEEN_LIMIT = 300;

export interface DuetRepoMemory {
  /** 이미 본(알렸거나 기준으로 잡은) Duet 커밋 sha. */
  seen: string[];
  /** 마지막으로 알린 겹침. 같은 겹침이면 다시 알리지 않는다. null이면 겹침 없음. */
  overlapKey: string | null;
}

export interface DuetWatchState {
  schemaVersion: 1;
  /** repoSyncKey → 기억. */
  repos: Record<string, DuetRepoMemory>;
}

export const emptyDuetWatchState = (): DuetWatchState => ({ schemaVersion: 1, repos: {} });

export function parseDuetWatchState(raw: unknown): DuetWatchState {
  const state = emptyDuetWatchState();
  if (!raw || typeof raw !== "object") return state;
  const repos = (raw as { repos?: unknown }).repos;
  if (!repos || typeof repos !== "object") return state;
  for (const [key, value] of Object.entries(repos as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const seen = (value as { seen?: unknown }).seen;
    const overlapKey = (value as { overlapKey?: unknown }).overlapKey;
    state.repos[key] = {
      seen: Array.isArray(seen) ? seen.filter((sha): sha is string => typeof sha === "string").slice(-SEEN_LIMIT) : [],
      overlapKey: typeof overlapKey === "string" ? overlapKey : null,
    };
  }
  return state;
}

export class DuetStateStore {
  constructor(private readonly file: string) {}

  async read(): Promise<DuetWatchState> {
    try {
      return parseDuetWatchState(JSON.parse(await fs.readFile(this.file, "utf8")));
    } catch {
      return emptyDuetWatchState();
    }
  }

  async write(state: DuetWatchState): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await writeFileAtomic(this.file, `${JSON.stringify(state, null, 2)}\n`, { retry: true });
  }
}
