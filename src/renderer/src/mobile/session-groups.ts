import type { RemoteSessionSummary } from "@shared/remote-types";
import { followUpFirst } from "@shared/follow-up";

export function pathIdentity(value: string): string {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(value);
  const normalized = windows ? value.replace(/\\/g, "/").toLowerCase() : value;
  return normalized.replace(/\/+$/, "") || "/";
}

export function shortPath(value?: string): string {
  if (!value) return "경로 정보 없음";
  const parts = value.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : value;
}

export function projectLabel(session: RemoteSessionSummary): string {
  return session.projectName || (session.projectRootPath?.replace(/[\\/]+$/, "").split(/[\\/]/).pop()) ||
    (session.projectId ? "이름 없는 프로젝트" : "프로젝트 없음");
}

export interface PathGroup { key: string; label: string; sessions: RemoteSessionSummary[] }
export interface ProjectGroup { key: string; label: string; root?: string; paths: PathGroup[] }

/**
 * 폴더·경로 묶음 순서는 호스트가 보낸 대로고, 상태 변화로는 줄이 움직이지 않는다(손가락 밑에서 행이 도망가지
 * 않게). 다만 사람이 붙인 🔒은 자기 경로 묶음 맨 위로 올린다.
 */
export function groupSessionsByPath(sessions: RemoteSessionSummary[]): ProjectGroup[] {
  const projects = new Map<string, ProjectGroup>();
  for (const session of sessions) {
    const key = JSON.stringify(session.projectId);
    let project = projects.get(key);
    if (!project) {
      project = { key, label: projectLabel(session), root: session.projectRootPath, paths: [] };
      projects.set(key, project);
    }
    const pathKey = JSON.stringify([key, session.cwd ? pathIdentity(session.cwd) : null]);
    let group = project.paths.find(path => path.key === pathKey);
    if (!group) {
      group = { key: pathKey, label: session.cwd || "경로 정보 없음", sessions: [] };
      project.paths.push(group);
    }
    group.sessions.push(session);
  }
  const result = [...projects.values()];
  for (const project of result) for (const path of project.paths) path.sessions = followUpFirst(path.sessions);
  return result;
}
