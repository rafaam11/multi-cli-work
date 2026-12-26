import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DoctorReport, DoctorSection } from "@shared/harness/doctor-types";
import type { HarnessOwnItem, HarnessSkippedItem } from "@shared/harness/harness-view-types";
import {
  MANIFEST_FILES,
  type CaptureTargetId,
  type ManifestFileName,
  type McpManifest,
  type PackageEntry,
  type PluginsManifest,
  type SkillsManifest,
  type ToolEntry,
} from "@shared/harness/manifest-types";
import { TARGET_PLANNERS, type CaptureContext, type TargetPlan } from "./capture/targets.js";
import { stableJson } from "./capture/text.js";
import { runDoctorWith, type DoctorContext } from "./doctor/doctor.js";
import { portableDoc } from "./global-docs.js";
import { validateManifestValue } from "./manifest/validate.js";
import { transferProblem } from "./profile-document.js";
import { hasSecret } from "./secrets.js";

/** 이 PC가 다른 PC에 보여 주는 하네스 목록. 파일 경로는 번들 정의(`resources/harness`)와 같다. */
export interface PcDefinition {
  files: Record<string, string>;
  skipped: HarnessSkippedItem[];
}

/** 정의에 담는 파일. 관리 키 목록은 받는 쪽 앱의 것을 쓰므로 담지 않는다. */
export const DEFINITION_FILES = [
  "manifest/packages.json",
  "manifest/tools.json",
  "manifest/plugins.json",
  "manifest/mcp.json",
  "manifest/skills.json",
  "home/agents/AGENTS.md",
  "home/claude/CLAUDE.md",
  "home/claude/settings.managed.json",
  "home/codex/config.managed.toml",
  "home/powershell/profile.ps1",
  "home/git/gitconfig.json",
] as const;

/** CLI 인자로 그대로 들어가는 이름. `-`로 시작하면 옵션으로 읽힌다. */
const SAFE_NAME = /^[A-Za-z0-9_][\w.@:/-]*$/;
/** Codex가 스스로 깔고 갱신하는 마켓플레이스와 그 플러그인. 옮길 것이 아니라서 "빠진 항목"으로도 알리지 않는다. */
const CODEX_OWNED = /(?:^|@)openai-(?:bundled|primary-runtime)$/;
const PERSONAL_REASON = "이 PC의 경로나 개인 값이 들어 있습니다";

const TARGET_SECTIONS: Partial<Record<CaptureTargetId, DoctorSection>> = {
  "claude-settings": "claude",
  "codex-config": "codex",
  plugins: "plugins",
  mcp: "mcp",
  skills: "skills",
  "powershell-profile": "dotfiles",
  gitconfig: "dotfiles",
};

const EMPTY_MANIFESTS: Record<ManifestFileName, object> = {
  packages: { schemaVersion: 1, packages: [] },
  tools: { schemaVersion: 1, tools: [] },
  plugins: { schemaVersion: 1, marketplaces: [], claude: { enabled: [] }, codex: { enabled: [] } },
  mcp: { schemaVersion: 1, servers: [] },
  skills: { schemaVersion: 1, external: [] },
};

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function leafKeys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, inner]) => leafKeys(inner, prefix ? `${prefix}.${key}` : key));
}

/** 캡처가 로컬 오버레이로 돌린 것의 이름만 뽑는다. 값은 읽기만 하고 어디에도 쓰지 않는다. */
function personalNames(relative: string, text: string): string[] {
  if (!text.trim()) return [];
  if (relative.endsWith(".ps1")) return ["PowerShell 프로필의 개인 부분"];
  const value = JSON.parse(text) as Record<string, unknown>;
  if (!relative.endsWith("manifest.local.json")) return relative.endsWith("gitconfig.local.json") ? Object.keys(value) : leafKeys(value);
  const { plugins, mcp, skills } = value as { plugins?: PluginsManifest; mcp?: McpManifest; skills?: SkillsManifest };
  return [
    ...(plugins ? [...plugins.marketplaces.map((entry) => entry.name), ...plugins.claude.enabled, ...plugins.codex.enabled] : []),
    ...(mcp?.servers.map((entry) => entry.name) ?? []),
    ...(skills?.external.map((entry) => entry.id) ?? []),
  ];
}

function dropUnsafeNames(files: Record<string, string>, skip: (section: DoctorSection, name: string, reason: string) => void): void {
  const keep = (section: DoctorSection, name: string): boolean => {
    if (SAFE_NAME.test(name)) return true;
    skip(section, name, "이름에 명령으로 넘길 수 없는 문자가 있습니다");
    return false;
  };
  const plugins = JSON.parse(files["manifest/plugins.json"]!) as PluginsManifest;
  plugins.marketplaces = plugins.marketplaces.filter((entry) => keep("plugins", entry.name));
  for (const provider of ["claude", "codex"] as const) plugins[provider].enabled = plugins[provider].enabled.filter((id) => keep("plugins", id));
  const mcp = JSON.parse(files["manifest/mcp.json"]!) as McpManifest;
  mcp.servers = mcp.servers.filter((entry) => keep("mcp", entry.name));
  const skills = JSON.parse(files["manifest/skills.json"]!) as SkillsManifest;
  skills.external = skills.external.filter((entry) => keep("skills", entry.id));
  files["manifest/plugins.json"] = stableJson(plugins);
  files["manifest/mcp.json"] = stableJson(mcp);
  files["manifest/skills.json"] = stableJson(skills);
}

/** 번들 목록 가운데 이 PC에 실제로 있는 패키지·도구. */
function installedFromBundle<T extends { id: string }>(entries: T[], report: DoctorReport, checkId: (entry: T) => string): T[] {
  const ok = new Set(report.cards.flatMap((card) => card.checks).filter((check) => check.state === "ok").map((check) => check.id));
  return entries.filter((entry) => ok.has(checkId(entry)));
}

const packageCheckId = (entry: PackageEntry) => `packages.${entry.source}.${entry.id}`;
const toolCheckId = (entry: ToolEntry) => `tools.${entry.id}`;

/**
 * 지금 이 PC의 상태로 정의를 처음부터 만든다. 앞서 만든 정의를 이어 쓰지 않으므로 지운 플러그인은 다음 정의에서
 * 빠진다. `ctx`는 번들 정의를 보는 진단 컨텍스트다.
 */
export async function buildPcDefinition(ctx: DoctorContext, resourcesDir: string): Promise<PcDefinition> {
  const files: Record<string, string> = {};
  const skipped: HarnessSkippedItem[] = [];
  const skip = (section: DoctorSection, name: string, reason: string): void => {
    if (section === "plugins" && CODEX_OWNED.test(name)) return;
    if (!skipped.some((item) => item.section === section && item.name === name)) skipped.push({ section, name, reason });
  };

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-harness-"));
  try {
    // 캡처가 볼 템플릿은 관리 키 목록뿐이다. 나머지가 비어 있어야 이 PC에 없는 항목이 섞이지 않는다.
    await fs.mkdir(path.join(root, "home"));
    await fs.copyFile(path.join(resourcesDir, "home", "managed-keys.json"), path.join(root, "home", "managed-keys.json"));
    const capture: CaptureContext = {
      repoRoot: root,
      home: ctx.home,
      claudeHome: ctx.claudeHome,
      claudeJson: ctx.claudeJson,
      codexHome: ctx.codexHome,
      skillLock: path.join(path.dirname(ctx.agentsSkillsDir), ".skill-lock.json"),
      profileDir: path.join(root, "local"),
      privateTerms: [],
      documentsDir: ctx.documentsDir,
      gitScope: ctx.gitScope,
    };
    for (const [id, section] of Object.entries(TARGET_SECTIONS) as [CaptureTargetId, DoctorSection][]) {
      let plan: TargetPlan;
      try {
        plan = await TARGET_PLANNERS[id](capture);
      } catch (error) {
        skip(section, id, `읽지 못했습니다: ${(error as Error).message}`);
        continue;
      }
      if (plan.error) skip(section, plan.label, plan.error);
      for (const item of plan.skipped ?? []) skip(section, item.name, item.reason);
      for (const file of plan.files) {
        if (file.scope === "local") for (const name of personalNames(file.displayPath, file.after)) skip(section, name, PERSONAL_REASON);
        else files[file.displayPath] = file.after;
      }
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }

  const [agents, claude] = await Promise.all([readIfExists(path.join(ctx.codexHome, "AGENTS.md")), readIfExists(path.join(ctx.claudeHome, "CLAUDE.md"))]);
  for (const [relative, text, section, label] of [
    ["home/agents/AGENTS.md", agents, "codex", "AGENTS.md"],
    ["home/claude/CLAUDE.md", claude, "claude", "CLAUDE.md"],
  ] as const) {
    if (text === null) continue;
    const doc = portableDoc(text, ctx.home, hasSecret);
    if (doc.text) files[relative] = doc.text;
    for (const name of doc.rejected) skip(section, `${label} · ${name}`, name === "(제목 없는 글)" ? "제목이 없어 짝지을 수 없습니다" : "인증 정보가 포함될 수 있습니다");
  }

  const report = await runDoctorWith(ctx);
  const bundled = async <T>(name: string, key: string): Promise<T[]> =>
    (JSON.parse(await fs.readFile(path.join(resourcesDir, "manifest", `${name}.json`), "utf8")) as Record<string, T[]>)[key]!;
  files["manifest/packages.json"] = stableJson({ schemaVersion: 1, packages: installedFromBundle(await bundled<PackageEntry>("packages", "packages"), report, packageCheckId) });
  files["manifest/tools.json"] = stableJson({ schemaVersion: 1, tools: installedFromBundle(await bundled<ToolEntry>("tools", "tools"), report, toolCheckId) });

  for (const name of MANIFEST_FILES) files[`manifest/${name}.json`] ??= stableJson(EMPTY_MANIFESTS[name]);
  dropUnsafeNames(files, skip);

  // 마지막 관문: 앞에서 놓친 인증 정보가 하나라도 보이면 그 파일을 통째로 뺀다.
  for (const [relative, text] of Object.entries(files)) {
    const powershellPath = relative.endsWith(".ps1") ? transferProblem(text) : null;
    if (!hasSecret(text) && !powershellPath) continue;
    skip(relative.includes("codex") ? "codex" : relative.includes("claude") ? "claude" : "dotfiles", relative, powershellPath ?? "인증 정보가 포함될 수 있습니다");
    const manifest = MANIFEST_FILES.find((name) => relative === `manifest/${name}.json`);
    if (manifest) files[relative] = stableJson(EMPTY_MANIFESTS[manifest]);
    else delete files[relative];
  }
  return { files: Object.fromEntries(DEFINITION_FILES.filter((file) => file in files).map((file) => [file, files[file]!])), skipped };
}

/** 받은 정의가 쓸 수 있는 모양인지. 이유를 돌려주거나 null. */
export function definitionProblem(files: Record<string, unknown>): string | null {
  for (const [relative, text] of Object.entries(files)) {
    if (!(DEFINITION_FILES as readonly string[]).includes(relative) || typeof text !== "string") return `허용하지 않는 파일: ${relative}`;
  }
  for (const name of MANIFEST_FILES) {
    let value: unknown;
    try {
      value = JSON.parse(String(files[`manifest/${name}.json`] ?? "null"));
    } catch {
      return `manifest/${name}.json을 읽을 수 없습니다`;
    }
    const report = validateManifestValue(name, value);
    if (!report.ok) return `manifest/${name}.json: ${report.errors[0]}`;
  }
  const names = definitionItems(files as Record<string, string>).map((item) => item.name);
  const unsafe = names.find((name) => !SAFE_NAME.test(name));
  return unsafe === undefined ? null : `쓸 수 없는 이름: ${unsafe}`;
}

interface DefinitionItem extends HarnessOwnItem {
  name: string;
}

/** 정의에 적힌 항목. id는 설치 step과 같다. 설정·문서는 항목이 아니라 내용이라 넣지 않는다. */
export function definitionItems(files: Record<string, string>): DefinitionItem[] {
  const read = <T>(name: string): T => JSON.parse(files[`manifest/${name}.json`]!) as T;
  const provider = (target: string) => (target === "claude" ? "Claude" : "Codex");
  const plugins = read<PluginsManifest>("plugins");
  return [
    ...read<{ packages: PackageEntry[] }>("packages").packages.map((entry) => ({ id: packageCheckId(entry), section: "toolchain" as const, title: entry.id, name: entry.id })),
    ...read<{ tools: ToolEntry[] }>("tools").tools.map((entry) => ({ id: toolCheckId(entry), section: "toolchain" as const, title: entry.name, name: entry.id })),
    ...plugins.marketplaces.flatMap((entry) =>
      entry.providers.map((target) => ({ id: `plugins.marketplace.${entry.name}.${target}`, section: "plugins" as const, title: `마켓플레이스 ${entry.name} (${provider(target)})`, name: entry.name })),
    ),
    ...(["claude", "codex"] as const).flatMap((target) =>
      plugins[target].enabled.map((id) => ({ id: `plugins.${target}.${id}`, section: "plugins" as const, title: `${id} (${provider(target)})`, name: id })),
    ),
    ...read<SkillsManifest>("skills").external.map((entry) => ({ id: `skills.external.${entry.id}`, section: "skills" as const, title: entry.id, name: entry.id })),
    ...read<McpManifest>("mcp").servers.flatMap((entry) =>
      entry.targets.map((target) => ({ id: `mcp.${entry.name}.${target}`, section: "mcp" as const, title: `${entry.name} (${provider(target)})`, name: entry.name })),
    ),
  ];
}
