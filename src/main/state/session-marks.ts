import { isSessionFollowUp, type SessionFollowUp } from "../../shared/follow-up";
import { readJsonStore, updateJsonStore, type JsonStoreSpec } from "../storage/json-store";

interface MarksFile { schemaVersion: 1; updatedAt: string; marks: Record<string, SessionFollowUp> }
class SessionMarksError extends Error {}
const empty = (): MarksFile => ({ schemaVersion: 1, updatedAt: new Date(0).toISOString(), marks: {} });
const spec: JsonStoreSpec<MarksFile> = {
  label: "session marks", displayName: "세션 표시(session-marks.json)", empty,
  error: (message, options) => new SessionMarksError(message, options),
  isContentError: error => error instanceof SessionMarksError,
  parse(value) {
    const file = value as Partial<MarksFile> | null;
    if (!file || typeof file !== "object" || file.schemaVersion !== 1 || typeof file.updatedAt !== "string" ||
      !file.marks || typeof file.marks !== "object" || Array.isArray(file.marks)) throw new SessionMarksError("Invalid session marks file");
    const marks: Record<string, SessionFollowUp> = {};
    for (const [id, mark] of Object.entries(file.marks)) if (isSessionFollowUp(mark)) marks[id] = mark;
    return { schemaVersion: 1, updatedAt: file.updatedAt, marks };
  },
};

/** 세션 표시(이어서 할/끝냄)를 `state.json`과 따로 담는다. 옛 버전으로 되돌려도 이 파일은 그대로 남는다. */
export class SessionMarksStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly filePath: string, private readonly now: () => string = () => new Date().toISOString()) {}
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }
  /**
   * knownIds에 있는 세션의 표시만 돌려준다. 버린 것이 있으면 줄인 파일을 쓴다(쓰기 실패는 삼킨다).
   * prune이 false면 파일은 그대로 둔다 — knownIds가 백업처럼 온전하지 않은 목록에서 왔을 때다.
   */
  load(knownIds: ReadonlySet<string>, { prune = true }: { prune?: boolean } = {}): Promise<Record<string, SessionFollowUp>> {
    return this.serial(async () => {
      const { value } = await readJsonStore(spec, this.filePath);
      const kept: Record<string, SessionFollowUp> = {};
      for (const [id, mark] of Object.entries(value.marks)) if (knownIds.has(id)) kept[id] = mark;
      if (prune && Object.keys(kept).length !== Object.keys(value.marks).length) {
        try {
          await updateJsonStore(spec, this.filePath, current => {
            const marks: Record<string, SessionFollowUp> = {};
            for (const [id, mark] of Object.entries(current.marks)) if (knownIds.has(id)) marks[id] = mark;
            return { ...current, updatedAt: this.now(), marks };
          });
        } catch { /* 읽기 전용 백업 등 — 다음 시작 때 다시 시도한다 */ }
      }
      return kept;
    });
  }
  /** null이면 그 세션의 키를 지운다. updatedAt을 now()로 바꾼다. */
  set(sessionId: string, followUp: SessionFollowUp | null): Promise<void> {
    return this.serial(async () => {
      await updateJsonStore(spec, this.filePath, current => {
        const marks = { ...current.marks };
        if (followUp === null) delete marks[sessionId]; else marks[sessionId] = followUp;
        return { ...current, updatedAt: this.now(), marks };
      });
    });
  }
}
