import { mailStamp } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";
import { useSyncExternalStore } from "react";

export const PC_JOBS_KEY = "mcw.pc-jobs";
const MAX_MARKS = 200;

/** 이 PC에서 복사했거나 끝낸 때(ISO). 우편이 바뀌면(stamp가 달라지면) 없던 일이 된다. */
export interface PcJobMark {
  stamp: string;
  copiedAt: string | null;
  doneAt: string | null;
}

type PcJobMarks = Readonly<Record<string, PcJobMark>>;

/** 있는 우편은 고치지 않으므로 이 PC에만 남는다. */
let marks: PcJobMarks | null = null;
const listeners = new Set<() => void>();

const isTime = (value: unknown): boolean => value === null || typeof value === "string";
const lastAt = (mark: PcJobMark): string => [mark.copiedAt ?? "", mark.doneAt ?? ""].sort()[1];

function readMarks(): PcJobMarks {
  if (marks) return marks;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PC_JOBS_KEY) ?? "{}");
    const entries = stored && typeof stored === "object" ? Object.entries(stored as Record<string, PcJobMark>) : [];
    marks = Object.fromEntries(entries.filter(([, mark]) => typeof mark?.stamp === "string" && isTime(mark.copiedAt) && isTime(mark.doneAt)));
  } catch {
    marks = {};
  }
  return marks;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markOf(all: PcJobMarks, mail: AssistantMail): PcJobMark | null {
  const mark = all[mail.file];
  return mark?.stamp === mailStamp(mail) ? mark : null;
}

export function markPcJob(mail: AssistantMail, change: Partial<Pick<PcJobMark, "copiedAt" | "doneAt">>): void {
  const all = readMarks();
  const mark: PcJobMark = { copiedAt: null, doneAt: null, ...markOf(all, mail), ...change, stamp: mailStamp(mail) };
  marks = Object.fromEntries(
    Object.entries({ ...all, [mail.file]: mark })
      .filter(([, one]) => one.copiedAt || one.doneAt)
      .sort(([, left], [, right]) => lastAt(right).localeCompare(lastAt(left)))
      .slice(0, MAX_MARKS),
  );
  try {
    localStorage.setItem(PC_JOBS_KEY, JSON.stringify(marks));
  } catch {
    // 저장소를 못 쓰면 이번 실행에서만 기억한다.
  }
  for (const listener of listeners) listener();
}

/** 테스트용. */
export function resetPcJobMarks(): void {
  marks = null;
}

export function usePcJobMarks(): PcJobMarks {
  return useSyncExternalStore(subscribe, readMarks);
}
