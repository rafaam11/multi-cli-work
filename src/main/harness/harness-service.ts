import fs from "node:fs/promises";
import path from "node:path";
import {
  HARNESS_BUILTIN_SOURCE,
  type HarnessComparison,
  type HarnessEvent,
  type HarnessPublishPreview,
  type HarnessState,
} from "@shared/harness/harness-view-types";
import type { InstallRunResult } from "@shared/harness/install-types";
import type { PackageEntry, ToolEntry } from "@shared/harness/manifest-types";
import { writeFileAtomic } from "../storage/atomic-write.js";
import { DefinitionStore, STALE_AFTER_MS, unpackDefinition, type StoredDefinition } from "./definition-store.js";
import { planInstallWith, runInstallWith, type InstallContext } from "./install/engine.js";
import { InstallSession } from "./install/session.js";
import { stableJson } from "./capture/text.js";
import { sha256 } from "./lib/safe-write.js";
import { buildPcDefinition, definitionItems, type PcDefinition } from "./pc-definition.js";

const FIRST_PUBLISH_MS = 60_000;
const REPUBLISH_MS = 6 * 60 * 60_000;

export interface HarnessServiceOptions {
  /** 번들 정의(`resources/harness`). */
  resourcesDir: string;
  /** 올리기 설정. 이 PC만의 값이라 프로필 내보내기에 들어가지 않는 별도 파일에 둔다. */
  stateFile: string;
  /** 받은 정의를 푸는 곳. 앱이 통째로 지우고 다시 만든다. */
  cacheDir: string;
  /** Drive 공유 폴더. 없으면 null. */
  base(): string | null;
  hostId(): Promise<string>;
  pcName(): string;
  appVersion: string;
  /** 주어진 정의 폴더를 이 PC와 비교하는 컨텍스트. */
  context(definitionRoot: string): Promise<InstallContext>;
  emit(event: HarnessEvent): void;
  log(message: string, error: unknown): void;
  now?(): Date;
}

interface Prepared {
  comparison: HarnessComparison;
  context: InstallContext;
}

/** 올리기 동의. 어느 Drive에 동의했는지 함께 적어, Drive 계정이 바뀌면 이어 올리지 않는다. */
interface Consent {
  publish: boolean;
  spaceId: string | null;
}

/** 앱 기본 목록: 번들 가운데 누구에게나 필요한 `core` 패키지와 도구. 사람마다 다른 설정은 넣지 않는다. */
async function starterFiles(resourcesDir: string): Promise<Record<string, string>> {
  const read = (name: string) => fs.readFile(path.join(resourcesDir, "manifest", `${name}.json`), "utf8");
  const core = async <T extends PackageEntry | ToolEntry>(name: "packages" | "tools") => {
    const entries = (JSON.parse(await read(name)) as Record<string, T[]>)[name]!;
    return stableJson({ schemaVersion: 1, [name]: entries.filter((entry) => entry.profiles.includes("core")) });
  };
  return {
    "manifest/packages.json": await core<PackageEntry>("packages"),
    "manifest/tools.json": await core<ToolEntry>("tools"),
    "manifest/plugins.json": await read("plugins"),
    "manifest/mcp.json": await read("mcp"),
    "manifest/skills.json": await read("skills"),
  };
}

/** 하네스 화면의 뒤쪽: 이 PC의 목록 올리기, 다른 PC와 비교, 고른 항목 설치. */
export class HarnessService {
  readonly session = new InstallSession();
  private publishing: Promise<unknown> = Promise.resolve();
  private publishError: string | null = null;
  private last: { token: string; source: string } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly options: HarnessServiceOptions) {}

  start(): void {
    this.arm(FIRST_PUBLISH_MS);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.session.cancelAndWait();
    await this.publishing.catch(() => undefined);
  }

  async state(): Promise<HarnessState> {
    const base = this.options.base();
    const store = this.store();
    const consent = await this.consent();
    const self = await this.options.hostId();
    const entries = store ? await store.list() : [];
    const now = this.now().getTime();
    return {
      driveReady: store !== null,
      location: base,
      publish: consent.publish,
      publishPaused: consent.publish && store !== null && !(await this.sameSpace(store, consent.spaceId)),
      publishError: this.publishError,
      running: this.session.running,
      pcs: entries
        .map((entry) =>
          "error" in entry
            ? { hostId: entry.hostId, pcName: entry.hostId.slice(0, 8), updatedAt: null, stale: false, self: entry.hostId === self, error: entry.error }
            : {
                hostId: entry.hostId,
                pcName: entry.definition.pcName,
                updatedAt: entry.definition.writtenAt,
                stale: now - Date.parse(entry.definition.writtenAt) > STALE_AFTER_MS,
                self: entry.hostId === self,
              },
        )
        .sort((a, b) => a.pcName.localeCompare(b.pcName)),
    };
  }

  /** 올리기를 켜기 전에 보여 줄, 실제로 올라갈 내용. */
  async preview(): Promise<HarnessPublishPreview> {
    const { files, skipped } = await this.ownDefinition();
    return { files: Object.entries(files).map(([file, text]) => ({ path: file, text })), skipped };
  }

  async setPublish(enabled: boolean, removeFile: boolean): Promise<HarnessState> {
    const store = this.store();
    if (enabled && !store) throw new Error("Google Drive 폴더를 찾지 못했습니다. 설정 › PC · 프로필에서 Drive 위치를 확인하세요.");
    const before = await this.consent();
    // 끈 뒤에도 어디에 올렸는지는 기억한다. 나중에 지울 때 확인한다.
    const next: Consent = { publish: enabled, spaceId: enabled && store ? await store.ensureSpaceId() : before.spaceId };
    await fs.mkdir(path.dirname(this.options.stateFile), { recursive: true });
    await writeFileAtomic(this.options.stateFile, `${JSON.stringify(next)}\n`, { retry: true });
    if (enabled) await this.publish();
    else {
      this.publishError = null;
      await this.publishing.catch(() => undefined);
      // 켤 때와 다른 Drive면 그 안의 파일은 건드리지 않는다.
      if (removeFile && store && (await this.sameSpace(store, before.spaceId))) await store.remove(await this.options.hostId());
    }
    return this.state();
  }

  async compare(source: string): Promise<HarnessComparison> {
    if (this.session.running) throw new Error("설치가 진행 중입니다. 끝난 뒤 다시 비교하세요.");
    const { comparison } = await this.prepare(source);
    this.last = { token: comparison.token, source };
    return comparison;
  }

  /** 렌더러는 비교 지문과 step id만 보낸다. 다시 비교해 지문이 같을 때만 실행한다. */
  async apply(token: string, ids: readonly string[]): Promise<InstallRunResult> {
    const last = this.last;
    if (!last || last.token !== token) throw new Error("비교한 지 오래되었습니다. 다시 비교하세요.");
    try {
      return await this.session.run(async (signal) => {
        this.options.emit({ type: "state" });
        const { comparison, context } = await this.prepare(last.source);
        if (comparison.token !== token) throw new Error("비교한 뒤에 목록이나 이 PC의 상태가 바뀌었습니다. 다시 비교하세요.");
        const allowed = new Set(comparison.steps.filter((step) => step.actionable).map((step) => step.id));
        const refused = ids.find((id) => !allowed.has(id));
        if (ids.length === 0 || refused !== undefined) throw new Error(`설치할 수 없는 항목입니다: ${refused ?? "(없음)"}`);
        return runInstallWith(context, ids, (event) => this.options.emit(event), signal);
      });
    } finally {
      this.last = null;
      this.options.emit({ type: "state" });
      void this.publishIfEnabled();
    }
  }

  cancel(): void {
    this.session.cancel();
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private store(): DefinitionStore | null {
    const base = this.options.base();
    return base === null ? null : new DefinitionStore(base);
  }

  private async consent(): Promise<Consent> {
    try {
      const value = JSON.parse(await fs.readFile(this.options.stateFile, "utf8")) as { publish?: unknown; spaceId?: unknown };
      return { publish: value.publish === true, spaceId: typeof value.spaceId === "string" ? value.spaceId : null };
    } catch {
      return { publish: false, spaceId: null };
    }
  }

  /** 읽지 못하면 다른 Drive로 본다. 올리지 않는 쪽이 안전하다. */
  private async sameSpace(store: DefinitionStore, spaceId: string | null): Promise<boolean> {
    return spaceId !== null && (await store.spaceId().catch(() => null)) === spaceId;
  }

  private async ownDefinition(): Promise<PcDefinition> {
    const { resourcesDir } = this.options;
    return buildPcDefinition(await this.options.context(resourcesDir), resourcesDir);
  }

  private async sourceDefinition(source: string): Promise<PcDefinition & { root: string }> {
    const { resourcesDir, cacheDir } = this.options;
    if (source === HARNESS_BUILTIN_SOURCE) {
      const files = await starterFiles(resourcesDir);
      const root = path.join(cacheDir, HARNESS_BUILTIN_SOURCE);
      await unpackDefinition(files, resourcesDir, root);
      return { root, files, skipped: [] };
    }
    const store = this.store();
    if (!store) throw new Error("Google Drive 폴더를 찾지 못했습니다.");
    const entry = await store.read(source);
    if ("error" in entry) throw new Error(`이 PC의 목록을 쓸 수 없습니다: ${entry.error}`);
    const root = path.join(cacheDir, entry.hostId);
    await unpackDefinition(entry.definition.files, resourcesDir, root);
    return { root, files: entry.definition.files, skipped: entry.definition.skipped };
  }

  private async prepare(source: string): Promise<Prepared> {
    const definition = await this.sourceDefinition(source);
    const context = await this.options.context(definition.root);
    const [plan, own] = await Promise.all([planInstallWith(context), this.ownDefinition()]);
    const theirs = new Set(definitionItems(definition.files).map((item) => item.id));
    const onlyHere = definitionItems(own.files)
      .filter((item) => !theirs.has(item.id))
      .map(({ id, section, title }) => ({ id, section, title }));
    const token = sha256(JSON.stringify([source, definition.files, plan.steps.map((step) => [step.id, step.state, step.actionable, step.actions])]));
    return { context, comparison: { token, source, steps: plan.steps, onlyHere, skipped: definition.skipped } };
  }

  private arm(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.publishIfEnabled().finally(() => this.arm(REPUBLISH_MS));
    }, delay);
    this.timer.unref?.();
  }

  private async publishIfEnabled(): Promise<void> {
    if (this.stopped || !(await this.consent()).publish) return;
    await this.publish();
  }

  /** 실패는 화면에 보이게 남기고 던지지 않는다. Drive는 나중에 다시 붙을 수 있다. */
  private publish(): Promise<void> {
    const next = this.publishing.then(async () => {
      try {
        const store = this.store();
        if (!store) throw new Error("Google Drive 폴더를 찾지 못했습니다.");
        const definition: StoredDefinition = {
          hostId: await this.options.hostId(),
          pcName: this.options.pcName(),
          appVersion: this.options.appVersion,
          writtenAt: this.now().toISOString(),
          ...(await this.ownDefinition()),
        };
        // 만드는 동안 껐거나, 사용자가 올리기를 켠 Drive가 아니면 쓰지 않는다. 동기화가 늦은 것일 수 있어 설정은 그대로 둔다.
        const consent = await this.consent();
        if (consent.publish && (await this.sameSpace(store, consent.spaceId))) await store.write(definition);
        this.publishError = null;
      } catch (error) {
        this.publishError = (error as Error).message;
        this.options.log("publish failed", error);
      }
      this.options.emit({ type: "state" });
    });
    this.publishing = next;
    return next;
  }
}
