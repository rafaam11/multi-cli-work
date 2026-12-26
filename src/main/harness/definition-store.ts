import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { HarnessSkippedItem } from "@shared/harness/harness-view-types";
import type { PackageEntry, ToolEntry } from "@shared/harness/manifest-types";
import { CROSS_PC_ID_PATTERN } from "@shared/cross-pc-types";
import { writeFileAtomic } from "../handoff/atomic-write.js";
import { stableJson } from "./capture/text.js";
import { definitionProblem, type PcDefinition } from "./pc-definition.js";

const FORMAT = "multi-cli-work-harness";
const VERSION = 1;
const MAX_BYTES = 4 * 1024 * 1024;
export const STALE_AFTER_MS = 7 * 24 * 60 * 60_000;
/** 내용이 같아도 하루에 한 번은 다시 써서, 켜 둔 PC가 "오래됨"으로 보이지 않게 한다. */
const HEARTBEAT_MS = 24 * 60 * 60_000;

export interface StoredDefinition extends PcDefinition {
  hostId: string;
  pcName: string;
  appVersion: string;
  writtenAt: string;
}

export type StoredEntry = { hostId: string; definition: StoredDefinition } | { hostId: string; error: string };

/** 이 Drive 폴더의 표시. 이름에 `_`가 있어 PC 목록(`CROSS_PC_ID_PATTERN`)에 섞이지 않는다. */
const SPACE_FILE = "_space.json";

/** PC마다 파일 하나(`<Drive>/_config/multi-cli-work/harness/<hostId>.json`). 자기 파일만 쓴다. */
export class DefinitionStore {
  private readonly dir: string;

  constructor(base: string) {
    this.dir = path.join(base, "harness");
  }

  /** 이 폴더의 표시. 없거나 깨졌으면 null. */
  async spaceId(): Promise<string | null> {
    let text: string;
    try {
      text = await fs.readFile(path.join(this.dir, SPACE_FILE), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      const value: unknown = JSON.parse(text);
      return isRecord(value) && typeof value.id === "string" && value.id ? value.id : null;
    } catch {
      return null;
    }
  }

  /** 사용자가 올리기를 켤 때만 부른다. 이미 있으면 그대로 쓴다. */
  async ensureSpaceId(): Promise<string> {
    const current = await this.spaceId();
    if (current !== null) return current;
    const id = randomUUID();
    await fs.mkdir(this.dir, { recursive: true });
    await writeFileAtomic(path.join(this.dir, SPACE_FILE), stableJson({ id }), { retry: true });
    return id;
  }

  async list(): Promise<StoredEntry[]> {
    const names = await fs.readdir(this.dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    // Drive가 만드는 충돌 사본(`이름 (1).json`)과 쓰다 만 임시 파일은 이름에서 걸러진다.
    const ids = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter((id) => CROSS_PC_ID_PATTERN.test(id));
    return Promise.all(ids.map((hostId) => this.read(hostId)));
  }

  async read(hostId: string): Promise<StoredEntry> {
    if (!CROSS_PC_ID_PATTERN.test(hostId)) return { hostId, error: "잘못된 PC id입니다" };
    try {
      const file = path.join(this.dir, `${hostId}.json`);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) return { hostId, error: "파일 형식이나 크기가 올바르지 않습니다" };
      return parse(hostId, await fs.readFile(file, "utf8"));
    } catch (error) {
      return { hostId, error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "올라온 목록이 없습니다" : `읽지 못했습니다: ${(error as Error).message}` };
    }
  }

  /** 썼으면 true. 내용이 같고 최근에 썼으면 건드리지 않는다. */
  async write(next: StoredDefinition): Promise<boolean> {
    const current = await this.read(next.hostId);
    if ("definition" in current) {
      const same = content(current.definition) === content(next);
      if (same && Date.parse(next.writtenAt) - Date.parse(current.definition.writtenAt) < HEARTBEAT_MS) return false;
    }
    await fs.mkdir(this.dir, { recursive: true });
    await writeFileAtomic(path.join(this.dir, `${next.hostId}.json`), stableJson({ format: FORMAT, version: VERSION, ...next }), { retry: true });
    return true;
  }

  async remove(hostId: string): Promise<void> {
    if (!CROSS_PC_ID_PATTERN.test(hostId)) throw new Error("잘못된 PC id입니다");
    await fs.rm(path.join(this.dir, `${hostId}.json`), { force: true });
  }
}

function content(definition: StoredDefinition): string {
  const { pcName, appVersion, files, skipped } = definition;
  return JSON.stringify([pcName, appVersion, Object.entries(files).sort(([a], [b]) => a.localeCompare(b)), skipped]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(hostId: string, text: string): StoredEntry {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { hostId, error: "파일이 깨졌거나 아직 동기화 중입니다" };
  }
  if (!isRecord(value) || value.format !== FORMAT) return { hostId, error: "하네스 목록 파일이 아닙니다" };
  if (value.version !== VERSION) return { hostId, error: "이 앱보다 새 버전이 만든 목록입니다. 앱을 업데이트하세요" };
  if (value.hostId !== hostId || !isRecord(value.files) || typeof value.writtenAt !== "string" || Number.isNaN(Date.parse(value.writtenAt))) {
    return { hostId, error: "목록 파일의 형식이 올바르지 않습니다" };
  }
  const problem = definitionProblem(value.files);
  if (problem) return { hostId, error: problem };
  const skipped = (Array.isArray(value.skipped) ? value.skipped : []).filter(
    (item): item is HarnessSkippedItem => isRecord(item) && [item.section, item.name, item.reason].every((field) => typeof field === "string"),
  );
  return {
    hostId,
    definition: {
      hostId,
      pcName: typeof value.pcName === "string" && value.pcName ? value.pcName.slice(0, 80) : hostId.slice(0, 8),
      appVersion: typeof value.appVersion === "string" ? value.appVersion : "",
      writtenAt: value.writtenAt,
      files: value.files as Record<string, string>,
      skipped,
    },
  };
}

/**
 * 받은 정의를 엔진이 읽는 폴더로 푼다. 패키지·도구는 id만 받고 설치 명령은 이 앱의 번들에서 가져온다 —
 * Drive 파일이 바뀌어도 앱이 모르는 설치 스크립트를 돌리지 않는다. 관리 키 목록도 번들 것을 쓴다.
 */
export async function unpackDefinition(files: Record<string, string>, resourcesDir: string, target: string): Promise<void> {
  const known = async <T extends { id: string }>(name: "packages" | "tools"): Promise<string> => {
    const list = (text: string) => (JSON.parse(text) as Record<string, T[]>)[name]!;
    const wanted = new Set(list(files[`manifest/${name}.json`]!).map((entry) => entry.id));
    const bundle = list(await fs.readFile(path.join(resourcesDir, "manifest", `${name}.json`), "utf8"));
    return stableJson({ schemaVersion: 1, [name]: bundle.filter((entry) => wanted.has(entry.id)) });
  };
  const next: Record<string, string> = {
    ...files,
    "manifest/packages.json": await known<PackageEntry>("packages"),
    "manifest/tools.json": await known<ToolEntry>("tools"),
    "home/managed-keys.json": await fs.readFile(path.join(resourcesDir, "home", "managed-keys.json"), "utf8"),
  };
  await fs.rm(target, { recursive: true, force: true });
  for (const [relative, text] of Object.entries(next)) {
    const file = path.join(target, ...relative.split("/"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, "utf8");
  }
}
