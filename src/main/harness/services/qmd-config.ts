import { fromLogicalPath, toLogicalPath, type LogicalRoots } from "@shared/logical-path";

/** Drive에 두는 설정. 원본 폴더와 제외 낱말은 개인 정보라 앱에 넣지 않는다. */
export interface QmdSettings {
  refreshMinutes: number;
  firstRefreshSeconds: number;
  /** 컬렉션 이름 → 원본 폴더(`drive/…`)와 검색에 쓰이는 설명. */
  sources: Record<string, { path: string; context: string }>;
  denyPaths: string[];
  denyWords: string[];
  allow: string[];
}

/** kb.mjs가 읽는 `config.json`. */
export interface KbConfig {
  port: number;
  refreshMinutes: number;
  firstRefreshSeconds: number;
  sources: Record<string, string>;
  denyPaths: string[];
  denyWords: string[];
  allow: string[];
}

const FORMAT = "multi-cli-work-qmd";
const VERSION = 1;
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 2000 || !value.every((item) => typeof item === "string" && item.length > 0 && item.length <= 500)) {
    throw new Error(`${label} 형식이 올바르지 않습니다`);
  }
  return value as string[];
}

function patterns(value: unknown, label: string): string[] {
  const list = strings(value, label);
  for (const source of list) {
    try {
      new RegExp(source, "i");
    } catch {
      throw new Error(`${label}에 쓸 수 없는 식이 있습니다`);
    }
  }
  return list;
}

function minutes(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

/** 틀리면 이유를 던진다. 원본은 Drive 안의 폴더만 받고, Drive 전체는 받지 않는다. */
export function parseSettings(text: string): QmdSettings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("파일이 깨졌거나 아직 동기화 중입니다");
  }
  if (!isRecord(raw) || raw.format !== FORMAT) throw new Error("qmd 설정 파일이 아닙니다");
  if (raw.version !== VERSION) throw new Error("이 앱보다 새 버전이 만든 설정입니다. 앱을 업데이트하세요");
  const entries = isRecord(raw.sources) ? Object.entries(raw.sources) : [];
  if (entries.length === 0 || entries.length > 20) throw new Error("원본 폴더가 없거나 너무 많습니다");
  const sources: QmdSettings["sources"] = {};
  for (const [name, source] of entries) {
    if (!NAME.test(name) || !isRecord(source) || typeof source.path !== "string") throw new Error("원본 폴더 형식이 올바르지 않습니다");
    const segments = source.path.split("/");
    if (segments[0] !== "drive" || segments.length < 2 || segments.some((part) => part === "" || part === "." || part === "..") || source.path.includes("\\")) {
      throw new Error("원본 폴더는 Drive 안의 폴더여야 합니다");
    }
    const context = typeof source.context === "string" ? source.context : "";
    // 명령 인자로 넘어가므로 옵션처럼 보이거나 줄이 나뉘는 값은 받지 않는다.
    // eslint-disable-next-line no-control-regex
    if (context.length > 300 || context.startsWith("-") || /[\u0000-\u001f]/.test(context)) throw new Error("원본 폴더 설명이 올바르지 않습니다");
    sources[name] = { path: source.path, context };
  }
  return {
    refreshMinutes: minutes(raw.refreshMinutes, 30, 5, 1440),
    firstRefreshSeconds: minutes(raw.firstRefreshSeconds, 120, 10, 3600),
    sources,
    denyPaths: patterns(raw.denyPaths, "제외 경로"),
    denyWords: patterns(raw.denyWords, "제외 낱말"),
    allow: strings(raw.allow, "허용 목록"),
  };
}

export function serializeSettings(settings: QmdSettings): string {
  return `${JSON.stringify({ format: FORMAT, version: VERSION, ...settings }, null, 2)}\n`;
}

export function toKbConfig(settings: QmdSettings, roots: LogicalRoots, port: number): KbConfig {
  const sources = Object.entries(settings.sources).map(([name, source]) => {
    const local = fromLogicalPath(source.path, roots);
    if (local === null) throw new Error("이 PC의 Drive 위치를 찾지 못했습니다. 설정 › PC · 프로필에서 지정하세요");
    return [name, local.replace(/\\/g, "/")] as const;
  });
  const { refreshMinutes, firstRefreshSeconds, denyPaths, denyWords, allow } = settings;
  return { port, refreshMinutes, firstRefreshSeconds, sources: Object.fromEntries(sources), denyPaths, denyWords, allow };
}

export function fromKbConfig(config: KbConfig, contexts: Record<string, string>, roots: LogicalRoots): QmdSettings {
  const sources = Object.entries(config.sources).map(([name, local]) => {
    // 홈이나 다른 루트가 겹쳐 잡혀도 Drive 기준으로만 적는다.
    const logical = toLogicalPath(local, { dev: null, data: null, work: null, home: null, drive: roots.drive });
    if (logical === null) throw new Error("원본 폴더가 이 PC의 Drive 밖에 있어 저장할 수 없습니다");
    return [name, { path: logical, context: contexts[name] ?? "" }] as const;
  });
  const { refreshMinutes, firstRefreshSeconds, denyPaths, denyWords, allow } = config;
  return parseSettings(serializeSettings({ refreshMinutes, firstRefreshSeconds, sources: Object.fromEntries(sources), denyPaths, denyWords, allow }));
}

/** 포트를 뺀 내용이 같은지. 포트는 PC마다 다를 수 있다. */
export function sameKbConfig(a: KbConfig, b: KbConfig): boolean {
  const key = ({ refreshMinutes, firstRefreshSeconds, sources, denyPaths, denyWords, allow }: KbConfig) =>
    JSON.stringify([
      refreshMinutes, firstRefreshSeconds, denyPaths, denyWords, allow ?? [],
      Object.entries(sources).map(([name, dir]) => [name, dir.replace(/\\/g, "/").toLowerCase()]).sort(),
    ]);
  return key(a) === key(b);
}

/** qmd가 쓰는 `index.yml`에서 컬렉션 이름과 설명만 읽는다. qmd가 만든 두 칸 들여쓰기 형식만 안다. */
export function readCollections(yml: string): Record<string, string> {
  const found: Record<string, string> = {};
  let inside = false;
  let current: string | null = null;
  for (const line of yml.split(/\r?\n/)) {
    if (/^\S/.test(line)) inside = line.startsWith("collections:");
    if (!inside) continue;
    const name = /^ {2}([^\s:]+):\s*$/.exec(line);
    if (name) found[(current = name[1]!)] = "";
    const context = /^ {6}"":\s*(.+)$/.exec(line);
    if (context && current) found[current] = unquote(context[1]!.trim());
  }
  return found;
}

function unquote(value: string): string {
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return "";
    }
  }
  return value.startsWith("'") ? value.slice(1, -1).replace(/''/g, "'") : value;
}
