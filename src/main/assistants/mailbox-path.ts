import fs from "node:fs/promises";
import path from "node:path";
import { parseMailName } from "./mail-parse";

/** 비서들이 정한 우편함 폴더 이름. */
export const MAILBOX_FOLDER = "Handoff";
/** Drive 데스크톱이 공유 폴더 바로가기의 실제 내용을 두는 곳. Drive 루트 옆에 있다. */
const SHORTCUT_TARGETS = ".shortcut-targets-by-id";

export interface ResolveMailboxInput {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  /** 설정에 적은 폴더. 없으면 자동으로 찾는다. */
  configured: string | null;
  driveRoot: string | null;
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function names(target: string): Promise<string[]> {
  try {
    return await fs.readdir(target);
  } catch {
    return [];
  }
}

/**
 * 우편함 폴더. 환경 변수, 설정, 자동 찾기 순서다. 설정에 적은 폴더가 사라졌으면 다른 곳을 찾지 않고 없는 것으로
 * 본다 — 사용자가 고른 폴더 대신 엉뚱한 폴더를 보이지 않게. 개발·격리 실행은 실제 Drive를 찾지 않는다
 * (cross-pc-service의 resolveHandoffBase와 같은 규칙).
 */
export async function resolveMailbox(input: ResolveMailboxInput): Promise<string | null> {
  const chosen = (input.env.MULTI_CLI_WORK_ASSISTANT_MAILBOX ?? "").trim() || input.configured;
  if (chosen) return (await isDirectory(chosen)) ? chosen : null;
  if (!input.isPackaged || input.env.MULTI_CLI_WORK_USER_DATA || !input.driveRoot) return null;

  const { driveRoot } = input;
  const parents = [driveRoot, path.join(driveRoot, "_config")];
  for (const base of [path.dirname(driveRoot), driveRoot]) {
    const targets = path.join(base, SHORTCUT_TARGETS);
    for (const id of await names(targets)) parents.push(path.join(targets, id));
  }
  let empty: string | null = null;
  for (const parent of parents) {
    const candidate = path.join(parent, MAILBOX_FOLDER);
    if (!(await isDirectory(candidate))) continue;
    if ((await names(candidate)).some((name) => parseMailName(name) !== null)) return candidate;
    empty ??= candidate;
  }
  return empty;
}
