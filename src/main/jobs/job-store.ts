import { ASSISTANT_IDS } from "../../shared/assistant-types";
import {
  JOB_KIND_LABELS, JOB_STATE_LABELS, JOB_WAIT_LABELS, type Job, type JobPolicies, type JobPolicy,
} from "../../shared/job-types";
import { readJsonStore, updateJsonStore, type JsonStoreSpec } from "../storage/json-store";
import { defaultPolicies } from "./job-state";

interface JobsFile { schemaVersion: 1; updatedAt: string; jobs: Job[]; policies: Partial<JobPolicies> }
class JobStoreError extends Error {}

type Check = (value: unknown) => boolean;
const isString: Check = value => typeof value === "string";
const isId: Check = value => typeof value === "string" && value !== "";
const isBoolean: Check = value => typeof value === "boolean";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const oneOf = (values: readonly string[]): Check => value => typeof value === "string" && values.includes(value);
const nullable = (check: Check): Check => value => value === null || check(value);
const listOf = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const shape = (fields: Record<string, Check>): Check => value =>
  isRecord(value) && Object.entries(fields).every(([key, check]) => check(value[key]));

const isState = oneOf(Object.keys(JOB_STATE_LABELS));
const isKind = oneOf(Object.keys(JOB_KIND_LABELS));
const isApprover: Check = value => isRecord(value) &&
  (value.kind === "local" || value.kind === "policy" || (value.kind === "remote" && isString(value.deviceId)));

// `satisfies`가 Job에 필드가 늘었는데 검사가 빠지는 것을 막는다.
const isJob = shape({
  id: isId, title: isString, requester: oneOf(["me", ...ASSISTANT_IDS]), request: isString, requestHash: isString,
  projectId: isString, kind: isKind, agent: oneOf(["claude", "codex"]), state: isState,
  wait: nullable(oneOf(Object.keys(JOB_WAIT_LABELS))), question: nullable(isString), note: nullable(isString),
  sessionId: nullable(isString), cwd: nullable(isString), worktreeId: nullable(isString), promptDelivered: isBoolean,
  result: nullable(shape({ summary: isString, files: listOf(isString) })),
  approvedBy: nullable(isApprover),
  history: listOf(shape({ at: isString, state: isState, note: nullable(isString) })),
  createdAt: isString, updatedAt: isString,
} satisfies Record<keyof Job, Check>);

const isPolicy = shape({
  projectIds: listOf(isString), kinds: listOf(isKind), autoStart: isBoolean,
  maxConcurrent: value => Number.isInteger(value) && (value as number) >= 0,
} satisfies Record<keyof JobPolicy, Check>);

const empty = (): JobsFile => ({ schemaVersion: 1, updatedAt: new Date(0).toISOString(), jobs: [], policies: {} });
const spec: JsonStoreSpec<JobsFile> = {
  label: "jobs", displayName: "작업 목록(jobs.json)", empty,
  error: (message, options) => new JobStoreError(message, options),
  isContentError: error => error instanceof JobStoreError,
  parse(value) {
    if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.updatedAt !== "string" ||
      !Array.isArray(value.jobs) || !isRecord(value.policies)) throw new JobStoreError("Invalid jobs file");
    // 하나라도 틀리면 전체를 거절한다. 일부만 버리면 그 세션이 보호 없이 재개된다.
    if (!value.jobs.every(isJob)) throw new JobStoreError("Invalid job in jobs file");
    const jobs = value.jobs as Job[];
    if (new Set(jobs.map(job => job.id)).size !== jobs.length) throw new JobStoreError("Duplicate job id in jobs file");
    const policies: Partial<JobPolicies> = {};
    for (const id of ASSISTANT_IDS) {
      const policy = value.policies[id];
      if (policy === undefined) continue;
      if (!isPolicy(policy)) throw new JobStoreError(`Invalid job policy: ${id}`);
      policies[id] = policy as JobPolicy;
    }
    return { schemaVersion: 1, updatedAt: value.updatedAt, jobs, policies };
  },
};

/** 작업과 비서 권한표를 담는다. 읽은 뒤에는 메모리의 작업 목록이 기준이다. */
export class JobStore {
  private queue: Promise<unknown> = Promise.resolve();
  private file: JobsFile | null = null;
  constructor(private readonly filePath: string, private readonly now: () => string = () => new Date().toISOString()) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** 읽은 뒤 기억한다. 파일이 없으면 빈 목록, 내용이 잘못됐으면 던지고 파일은 그대로 둔다. */
  load(): Promise<void> {
    return this.serial(async () => {
      const { value, source, warning } = await readJsonStore(spec, this.filePath);
      // 백업은 마지막 작업이 빠진 옛 목록일 수 있어 받지 않는다.
      if (source === "backup") throw new JobStoreError(warning ?? "Jobs file is unreadable");
      this.file = value;
    });
  }

  /** 새 것부터 */
  list(): Job[] {
    return structuredClone(this.file?.jobs ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): Job | null {
    return this.list().find(job => job.id === id) ?? null;
  }

  bySession(sessionId: string): Job | null {
    return this.list().find(job => job.sessionId === sessionId) ?? null;
  }

  /** 파일에 없는 비서는 defaultPolicies() 값 */
  policies(): JobPolicies {
    return { ...defaultPolicies(), ...structuredClone(this.file?.policies ?? {}) };
  }

  add(job: Job): Promise<void> {
    const added = structuredClone(job);
    return this.serial(async () => {
      const { jobs } = this.loaded();
      if (jobs.some(existing => existing.id === added.id)) throw new JobStoreError(`Duplicate job id: ${added.id}`);
      await this.write([...jobs, added]);
    });
  }

  /** 직렬로 실행한다. 저장에 실패하면 메모리도 바꾸지 않고 던진다. */
  update(id: string, change: (job: Job) => Job): Promise<Job> {
    return this.serial(async () => {
      const { jobs } = this.loaded();
      const index = jobs.findIndex(job => job.id === id);
      if (index < 0) throw new JobStoreError(`Unknown job: ${id}`);
      const draft = structuredClone(jobs[index]);
      const next = change(draft);
      if (next === draft) return structuredClone(jobs[index]);
      if (next.id !== id) throw new JobStoreError(`Job id cannot change: ${id}`);
      await this.write(jobs.map((job, i) => (i === index ? structuredClone(next) : job)));
      return structuredClone(next);
    });
  }

  private loaded(): JobsFile {
    if (!this.file) throw new JobStoreError("Job store is not loaded");
    return this.file;
  }

  private async write(jobs: Job[]): Promise<void> {
    this.file = await updateJsonStore(spec, this.filePath, current => ({ ...current, updatedAt: this.now(), jobs }));
  }
}
