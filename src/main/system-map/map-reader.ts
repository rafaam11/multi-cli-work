import fs from "node:fs/promises";
import path from "node:path";
import { MISSING_SYSTEM_MAP, type SystemMapSnapshot, type SystemNode } from "../../shared/system-map-types";
import { parseSystemNote } from "./map-parse";

/** 세컨드브레인 안에서 시스템 지도 노트가 있는 자리. 세컨드브레인 폴더는 Drive 바로 아래에 있다. */
const MAP_FOLDER = path.join("Wiki", "systems");
const DEVICES_FOLDER = "devices";
const MAX_FILE_BYTES = 256 * 1024;

const names = (folder: string): Promise<string[]> => fs.readdir(folder).catch((): string[] => []);

export interface ResolveSystemMapInput {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  driveRoot: string | null;
}

/** 지도 폴더. 개발·격리 실행은 실제 Drive를 찾지 않는다(mailbox-path와 같은 규칙). */
export async function resolveSystemMap({ env, isPackaged, driveRoot }: ResolveSystemMapInput): Promise<string | null> {
  const chosen = (env.MULTI_CLI_WORK_SYSTEM_MAP ?? "").trim();
  const searched = isPackaged && !env.MULTI_CLI_WORK_USER_DATA && driveRoot ? await names(driveRoot) : [];
  const candidates = chosen ? [chosen] : searched.map((name) => path.join(driveRoot!, name, MAP_FOLDER));
  for (const candidate of candidates) {
    const found = await fs.stat(candidate).then((stat) => stat.isDirectory(), () => false);
    if (found) return candidate;
  }
  return null;
}

/** 지도를 볼 때마다 다시 읽는다. 하루에 몇 번 바뀌지 않는 노트라 지켜보지 않는다. 노트에는 아무것도 쓰지 않는다. */
export class SystemMapReader {
  private paths = new Map<string, string>();

  constructor(private readonly resolve: () => Promise<string | null>) {}

  async read(): Promise<SystemMapSnapshot> {
    const folder = await this.resolve();
    if (!folder) return MISSING_SYSTEM_MAP;
    const devices = path.join(folder, DEVICES_FOLDER);
    const files = [...(await names(folder)).map((name) => path.join(folder, name)), ...(await names(devices)).map((name) => path.join(devices, name))];
    const read = await Promise.all(files.filter((file) => /\.md$/i.test(file)).map((file) => this.readOne(file)));

    const nodes = new Map<string, SystemNode>();
    const paths = new Map<string, string>();
    for (const [file, node] of read) {
      if (!node || nodes.has(node.id)) continue;
      nodes.set(node.id, node);
      paths.set(node.id, file);
    }
    if (nodes.size === 0) return MISSING_SYSTEM_MAP;
    this.paths = paths;
    const known = (node: SystemNode, ids: string[]) => ids.filter((id) => id !== node.id && nodes.has(id));
    return {
      state: "ready",
      nodes: [...nodes.values()].map((node) => ({
        ...node,
        reads: known(node, node.reads),
        writes: known(node, node.writes),
        runs: known(node, node.runs),
      })),
    };
  }

  /** 마지막으로 읽은 지도에 있는 노트의 경로. 렌더러가 준 이름으로 다른 파일을 열 수 없게 한다. */
  pathOf(id: string): string | null {
    return this.paths.get(id) ?? null;
  }

  private async readOne(file: string): Promise<[string, SystemNode | null]> {
    try {
      const { size } = await fs.stat(file);
      if (size > MAX_FILE_BYTES) return [file, null];
      return [file, parseSystemNote(path.basename(file), await fs.readFile(file, "utf8"))];
    } catch {
      // 하나를 못 읽어도 나머지 지도는 보인다.
      return [file, null];
    }
  }
}
