import path from "node:path";
import type { HtmlPreviewBounds, WindowZoomAction } from "../shared/api-types";
import type { FileExplorerTarget } from "../shared/file-explorer-types";
import type { ProjectRegistrySnapshot } from "../shared/project-types";
import type { WorkspaceSnapshot } from "../shared/workspace-types";
import type { IpcRegistrar, MainIpcDependencies } from "./ipc-gateways";
import {
  WINDOW_ZOOM_ACTIONS,
  exactObject,
  nonEmptyString,
  crossPcId,
  harnessStepIds,
  harnessToken,
  resumeToken,
  agentId,
  integer,
  followUpInput,
  sendMailInput,
  slotViewsInput,
  validateBoardPostInput,
  validateCreateInput,
  validateCreateToolInput,
  validateResumeInput,
  validateProjectPatch,
  validateWorkProjectPatch,
  memberRole,
  validateFileExplorerTarget,
  validateWorkspaceFileWriteOptions,
  relativePathString,
  terminalPathString,
  validateEditorPosition,
  validateOpenEntryOptions,
  validateViewBounds,
  validateGitCommitRequest,
  positiveInteger,
  booleanValue,
  exportFileStem,
  exportTimestamp,
  validateRemoteHostAdd,
  validateRemoteMirror,
  validateSettingsPatch,
  validateDriveAlignChoices,
  validateDriveAlignRequest,
  validatePullRequestQuery,
  validateReviewFinishRequest,
  validateReviewAnnotationInput,
  projectIdList,
  externalUrl,
  selectedProject,
  projectForPath,
} from "./ipc-validation";
import { assertNotReviewSession } from "./terminal/review-guard";
import { isHumanTerminalInput } from "./terminal/human-input";
import { driveKindLabel, isDriveKind } from "../shared/drive-kind";
import { findFolderTemplate } from "../shared/folder-template";
import type { DriveAlignChoices } from "../shared/drive-types";
import { PC_ROOT_KEYS, type PcRootKey } from "../shared/settings-types";
import type { WorkProjectRole } from "../shared/work-project-types";
import { emptyLocalHandoffSnapshot } from "../shared/handoff-types";
import { emptyDriveStatus } from "../shared/cross-pc-types";
import { EMPTY_ASSISTANT_SNAPSHOT } from "../shared/assistant-types";
import { MISSING_SYSTEM_MAP } from "../shared/system-map-types";
import { EMPTY_DUET_SNAPSHOT } from "../shared/duet-types";
import { EMPTY_REMOTE_CONTROL_SNAPSHOT } from "../shared/remote-control-types";
import {
  createDriveProjectFolder,
  driveNameKey,
  driveFolderPath,
  driveProjectStatus,
  scanDriveFolders,
} from "./projects/drive-service";
import { planDriveAlign, resolveDriveAlign } from "./projects/drive-align";
import { isLaunchProfileAgent } from "../shared/launch-profile";
import { isPullRequestReviewAgent } from "../shared/github-types";

export type { IpcRegistrar } from "./ipc-gateways";

export function registerMainIpc(registrar: IpcRegistrar, dependencies: MainIpcDependencies): void {
  // 원격 창처럼 메인 렌더러가 아닌 곳에서 온 요청은 어떤 채널도 받지 않는다.
  const ipc: IpcRegistrar = {
    handle: (channel, listener) =>
      registrar.handle(channel, (event, ...args) => {
        if (dependencies.isTrustedSender && !dependencies.isTrustedSender(event)) {
          throw new Error(`Untrusted sender for ${channel}`);
        }
        return listener(event, ...args);
      }),
  };
  const annotateMissingRoots = async (snapshot: ProjectRegistrySnapshot) => ({
    ...snapshot,
    missingRootProjectIds: await dependencies.projectService.findMissingProjectRoots(snapshot.registry),
  });
  const workspaceSnapshot = async () => annotateMissingRoots(await dependencies.readRegistry());
  const projectRoot = async (projectId: string) => {
    const { registry } = await dependencies.readRegistry();
    return selectedProject(registry, projectId).rootPath;
  };

  ipc.handle("projects:list", () => workspaceSnapshot());
  ipc.handle("activity:list", (_event, sessionId: unknown) => dependencies.activity?.list(sessionId === undefined ? undefined : nonEmptyString(sessionId, "Session id")) ?? []);
  const workbenchService = () => {
    if (!dependencies.workbench) throw new Error("작업공간 저장소를 사용할 수 없습니다");
    return dependencies.workbench;
  };
  ipc.handle("workbench:state", () => workbenchService().state());
  ipc.handle("workbench:save-launch-profile", (_event, value: unknown) => workbenchService().saveLaunchProfile(value));
  ipc.handle("workbench:remove-launch-profile", (_event, id: unknown) => workbenchService().removeLaunchProfile(nonEmptyString(id, "Profile id")));
  ipc.handle("workbench:default-launch-profile", (_event, agent: unknown, id: unknown) => {
    if (!isLaunchProfileAgent(agent)) throw new Error("Invalid launch profile agent");
    return workbenchService().setDefaultLaunchProfile(agent, id === null ? null : nonEmptyString(id, "Profile id"));
  });
  ipc.handle("workbench:save-view", (_event, value: unknown) => workbenchService().saveView(value));
  ipc.handle("workbench:remove-view", (_event, id: unknown) => workbenchService().removeView(nonEmptyString(id, "View preset id")));
  ipc.handle("workbench:save-prompt", (_event, value: unknown) => workbenchService().savePrompt(value));
  ipc.handle("workbench:remove-prompt", (_event, id: unknown) => workbenchService().removePrompt(nonEmptyString(id, "Prompt id")));
  ipc.handle("workbench:import-prompts", (_event, json: unknown) => {
    if (typeof json !== "string") throw new Error("Library must be JSON text");
    return workbenchService().importPrompts(json);
  });
  ipc.handle("workbench:export-prompts", async () => {
    const snapshot = await workbenchService().state();
    if (snapshot.warning) throw new Error(snapshot.warning);
    return dependencies.saveTextFile("mcw-prompts.json", JSON.stringify({ format: "mcw-prompts", version: 1, prompts: snapshot.state.prompts }, null, 2));
  });
  ipc.handle("workbench:save-draft", (_event, id: unknown, draft: unknown) => {
    if (typeof draft !== "string") throw new Error("Draft must be text");
    return workbenchService().saveDraft(nonEmptyString(id, "Session id"), draft);
  });
  const deliveryService = () => {
    if (!dependencies.deliveries) throw new Error("전달 큐를 사용할 수 없습니다");
    return dependencies.deliveries;
  };
  const deliveryText = (value: unknown) => {
    const text = nonEmptyString(value, "Message text");
    if (text.length > 8000) throw new Error("메시지는 8000자까지 입력할 수 있습니다");
    return text;
  };
  ipc.handle("deliveries:list", () => deliveryService().list());
  ipc.handle("deliveries:send", async (_event, id: unknown, text: unknown) => {
    const record = await deliveryService().enqueue({ to: nonEmptyString(id, "Session id"), text: deliveryText(text), raw: true });
    try { await dependencies.board.recordDirect(record); }
    catch (cause) {
      // A recording failure must not invite resending a prompt that is already queued.
      return { ...record, recordingWarning: `전달 큐에는 등록됐지만 기록 저장에 실패했습니다: ${String(cause)}` };
    }
    return record;
  });
  ipc.handle("deliveries:edit", (_event, id: unknown, text: unknown) =>
    deliveryService().edit(nonEmptyString(id, "Delivery id"), deliveryText(text)));
  ipc.handle("deliveries:drop", (_event, id: unknown) => deliveryService().drop(nonEmptyString(id, "Delivery id")));
  ipc.handle("deliveries:send-now", (_event, id: unknown) => deliveryService().sendNow(nonEmptyString(id, "Delivery id")));
  ipc.handle("deliveries:send-all", (_event, sessionId?: unknown) =>
    deliveryService().sendAllNow(sessionId === undefined ? undefined : nonEmptyString(sessionId, "Session id")),
  );
  ipc.handle("deliveries:move", (_event, id: unknown, direction: unknown) => {
    if (direction !== "up" && direction !== "down") throw new Error("Invalid delivery move direction");
    return deliveryService().move(nonEmptyString(id, "Delivery id"), direction);
  });
  ipc.handle("projects:add-folder", async () => {
    const rootPath = await dependencies.chooseDirectory();
    if (!rootPath) return null;
    const current = await dependencies.readRegistry();
    const owner = await dependencies.worktrees.ownerForPath(rootPath, Object.values(current.registry.projects));
    if (owner) {
      return { project: selectedProject(current.registry, owner.projectId), worktreeId: owner.worktreeId };
    }
    const registry = await dependencies.projectService.registerManualFolder(rootPath, path.basename(rootPath));
    return { project: projectForPath(registry, rootPath), worktreeId: null };
  });
  ipc.handle("projects:update", async (_event, projectId: unknown, patch: unknown) => {
    const id = nonEmptyString(projectId, "Project id");
    return selectedProject(await dependencies.projectService.updateProjectMetadata(id, validateProjectPatch(patch)), id);
  });
  // Returns the whole snapshot, not one project: a reorder rewrites `order` across the list.
  ipc.handle("projects:reorder", async (_event, orderedIds: unknown) => {
    if (!Array.isArray(orderedIds)) throw new Error("Project order must be an array of project ids");
    await dependencies.projectService.reorderProjects(
      orderedIds.map((id) => nonEmptyString(id, "Project id")),
    );
    return workspaceSnapshot();
  });
  ipc.handle("projects:remove", async (_event, projectId: unknown) => {
    const id = nonEmptyString(projectId, "Project id");
    // Sessions first: unregistering the folder before its sessions are torn down would strand
    // any surviving PTY with no UI left to reach it.
    await dependencies.coordinator.removeProjectSessions(id);
    await dependencies.projectService.removeProject(id);
    // Work projects last: a dangling member is harmless (ignored on read) while a half-removed
    // project is not, so the ordering favors the registry that owns the folder.
    await dependencies.workProjectService.removeProjectReferences(id);
    return workspaceSnapshot();
  });
  ipc.handle("projects:restore-backup", async () => {
    await dependencies.restoreRegistryBackup();
    return workspaceSnapshot();
  });
  ipc.handle("projects:relink", async (_event, projectId: unknown) => {
    const id = nonEmptyString(projectId, "Project id");
    // A moved folder is usually a sibling of where it was, so the picker starts beside the old
    // root rather than at the OS default. Electron ignores a defaultPath that no longer exists.
    const rootPath = await dependencies.chooseDirectory(path.dirname(await projectRoot(id)));
    if (!rootPath) return null;
    return selectedProject(await dependencies.projectService.relinkProject(id, rootPath), id);
  });
  ipc.handle("projects:reveal", async (_event, projectId: unknown) =>
    dependencies.projectActions.reveal(await projectRoot(nonEmptyString(projectId, "Project id"))),
  );
  ipc.handle("projects:open-editor", async (_event, projectId: unknown) =>
    dependencies.projectActions.openInEditor(await projectRoot(nonEmptyString(projectId, "Project id"))),
  );
  ipc.handle("projects:open-github", async (_event, projectId: unknown) =>
    dependencies.projectActions.openOnGitHub(await projectRoot(nonEmptyString(projectId, "Project id"))),
  );
  ipc.handle("projects:git-status", async (_event, projectId: unknown) =>
    dependencies.projectActions.gitStatus(await projectRoot(nonEmptyString(projectId, "Project id"))),
  );
  ipc.handle("projects:git-diff", async (_event, projectId: unknown) =>
    dependencies.projectActions.gitDiff(await projectRoot(nonEmptyString(projectId, "Project id"))),
  );

  ipc.handle("work-projects:list", () => dependencies.readWorkProjectRegistry());
  ipc.handle("work-projects:create", async (_event, input: unknown) => {
    const parsed = exactObject(input, ["name", "category"], "Work project create input");
    return dependencies.workProjectService.createWorkProject({
      name: nonEmptyString(parsed.name, "Work project name"),
      ...(parsed.category !== undefined ? { category: nonEmptyString(parsed.category, "Work project category") } : {}),
    });
  });
  ipc.handle("work-projects:update", async (_event, workProjectId: unknown, patch: unknown) =>
    dependencies.workProjectService.updateWorkProjectMetadata(
      nonEmptyString(workProjectId, "Work project id"),
      validateWorkProjectPatch(patch),
    ),
  );
  ipc.handle("work-projects:remove", async (_event, workProjectId: unknown) =>
    dependencies.workProjectService.removeWorkProject(nonEmptyString(workProjectId, "Work project id")),
  );
  ipc.handle("work-projects:add-member", async (_event, workProjectId: unknown, projectId: unknown, role: unknown) =>
    dependencies.workProjectService.addMember(
      nonEmptyString(workProjectId, "Work project id"),
      nonEmptyString(projectId, "Project id"),
      memberRole(role),
    ),
  );
  ipc.handle("work-projects:remove-member", async (_event, workProjectId: unknown, projectId: unknown) =>
    dependencies.workProjectService.removeMember(
      nonEmptyString(workProjectId, "Work project id"),
      nonEmptyString(projectId, "Project id"),
    ),
  );
  ipc.handle("work-projects:reorder", async (_event, orderedIds: unknown) => {
    if (!Array.isArray(orderedIds)) throw new Error("Work project order must be an array of ids");
    return dependencies.workProjectService.reorderWorkProjects(
      orderedIds.map((id) => nonEmptyString(id, "Work project id")),
    );
  });
  // Register a folder (or reuse its existing entry) and make it a member — shared by the folder
  // picker and the Drive "link/create" actions.
  const registerMemberFolder = async (workProjectId: string, rootPath: string, role: WorkProjectRole) => {
    // Same guard as projects:add-folder — a linked worktree directory belongs to its project and
    // must not be registered as a second folder entry.
    const current = await dependencies.readRegistry();
    const owner = await dependencies.worktrees.ownerForPath(rootPath, Object.values(current.registry.projects));
    const project = owner
      ? selectedProject(current.registry, owner.projectId)
      : projectForPath(
          await dependencies.projectService.registerManualFolder(rootPath, path.basename(rootPath)),
          rootPath,
        );
    const workProjects = await dependencies.workProjectService.addMember(workProjectId, project.id, role);
    return { project, workProjects };
  };
  // One step for "add a repo/docs folder to this work project": dialog → register → membership.
  // The docs picker starts at the Drive root (legacy: the Teams sync root); repos start at dev.
  ipc.handle("work-projects:add-member-folder", async (_event, workProjectId: unknown, role: unknown) => {
    const id = nonEmptyString(workProjectId, "Work project id");
    const memberRoleValue = memberRole(role);
    const roots = dependencies.pcRoots.info().effective;
    const teamsRoot = (await dependencies.readWorkProjectRegistry()).teamsSyncRoot;
    const startAt = memberRoleValue === "docs" ? roots.drive ?? teamsRoot ?? undefined : roots.dev ?? undefined;
    const rootPath = await dependencies.chooseDirectory(startAt);
    if (!rootPath) return null;
    return registerMemberFolder(id, rootPath, memberRoleValue);
  });
  // Picks a reference folder without touching either registry: the renderer drops the path into its
  // row and commits it through work-projects:update, so local folders keep a single write path.
  ipc.handle("work-projects:choose-local-folder", () =>
    dependencies.chooseDirectory(dependencies.pcRoots.info().effective.data ?? undefined),
  );
  // The renderer names a folder the work project already stores; it never hands over a free path.
  // Same reasoning as projects:reveal resolving a project id rather than accepting a root path.
  ipc.handle("work-projects:reveal-local-folder", async (_event, workProjectId: unknown, folderPath: unknown) => {
    const id = nonEmptyString(workProjectId, "Work project id");
    const target = nonEmptyString(folderPath, "Local folder path");
    const workProject = (await dependencies.readWorkProjectRegistry()).workProjects[id];
    if (!workProject) throw new Error(`Work project ${id} was not found`);
    if (!workProject.localFolders.some((folder) => folder.path === target)) {
      throw new Error(`Local folder is not registered on work project ${id}`);
    }
    return dependencies.projectActions.reveal(target);
  });
  ipc.handle("work-projects:choose-teams-root", async () => {
    const rootPath = await dependencies.chooseDirectory();
    if (!rootPath) return null;
    return dependencies.workProjectService.setTeamsSyncRoot(rootPath);
  });
  ipc.handle("work-projects:clear-teams-root", () => dependencies.workProjectService.setTeamsSyncRoot(null));
  // 레포 일괄 최신화(계약 docs/contracts/repo-sync.md). 버튼은 쿨다운을 무시하고, 기록 조회는 네트워크를 쓰지 않는다.
  ipc.handle("work-projects:sync-repos", async (_event, workProjectId: unknown) =>
    dependencies.repoSync.sync(nonEmptyString(workProjectId, "Work project id"), { force: true }),
  );
  ipc.handle("work-projects:last-repo-sync", async (_event, workProjectId: unknown) =>
    dependencies.repoSync.last(nonEmptyString(workProjectId, "Work project id")),
  );

  // ── 이 PC의 루트 ──────────────────────────────────────────────────────────────────────────
  const rootKey = (value: unknown): PcRootKey => {
    if (!(PC_ROOT_KEYS as readonly unknown[]).includes(value)) throw new Error("PC root key is invalid");
    return value as PcRootKey;
  };
  ipc.handle("pc-roots:get", () => dependencies.pcRoots.info());
  ipc.handle("pc-roots:redetect", () => dependencies.pcRoots.redetect());
  ipc.handle("pc-roots:choose", async (_event, key: unknown) => {
    const rootName = rootKey(key);
    const chosen = await dependencies.chooseDirectory(dependencies.pcRoots.info().effective[rootName] ?? undefined);
    if (!chosen) return null;
    await dependencies.settings.update({ pcRoots: { [rootName]: chosen } });
    return dependencies.pcRoots.info();
  });
  ipc.handle("pc-roots:clear", async (_event, key: unknown) => {
    await dependencies.settings.update({ pcRoots: { [rootKey(key)]: null } });
    return dependencies.pcRoots.info();
  });
  ipc.handle("pc-roots:set-drive-kind", async (_event, kind: unknown) => {
    if (kind !== null && !isDriveKind(kind)) throw new Error("Drive kind is invalid");
    await dependencies.settings.update({ driveKind: kind });
    return dependencies.pcRoots.info();
  });

  // ── 설정 프로필 ──────────────────────────────────────────────────────────────────────────
  ipc.handle("profile:default-path", () => dependencies.profile.defaultPath());
  ipc.handle("profile:export", () => dependencies.profile.exportProfile());
  ipc.handle("profile:preview", () => dependencies.profile.previewImport());
  ipc.handle("profile:apply", () => dependencies.profile.applyImport());

  // ── 문서 루트(드라이브): 업무 프로젝트 ↔ 드라이브 최상위 폴더(이름이 같으면 연결) ─────────────────
  const driveRoot = () => dependencies.pcRoots.info().effective.drive;
  const driveKind = () => dependencies.pcRoots.info().driveKind.effective;
  const requireDriveRoot = () => {
    const root = driveRoot();
    if (root === null) {
      throw new Error(`이 PC의 문서 루트(${driveKindLabel(driveKind())}) 폴더가 지정되지 않았습니다 (설정 › PC · 프로필)`);
    }
    return root;
  };
  const workProjectById = async (value: unknown) => {
    const id = nonEmptyString(value, "Work project id");
    const workProject = (await dependencies.readWorkProjectRegistry()).workProjects[id];
    if (!workProject) throw new Error(`Work project ${id} was not found`);
    return workProject;
  };
  const driveStatusOf = async (workProjectId: unknown) => {
    const workProject = await workProjectById(workProjectId);
    const { registry } = await dependencies.readRegistry();
    return driveProjectStatus({ root: driveRoot(), workProject, projects: registry.projects });
  };
  const driveOverview = async (root: string | null) =>
    scanDriveFolders(
      root,
      dependencies.settings.get().projects.categories,
      Object.values((await dependencies.readWorkProjectRegistry()).workProjects),
    );
  ipc.handle("drive:overview", () => driveOverview(driveRoot()));
  ipc.handle("drive:status", (_event, workProjectId: unknown) => driveStatusOf(workProjectId));
  ipc.handle("drive:link", async (_event, workProjectId: unknown) => {
    const status = await driveStatusOf(workProjectId);
    if (status.folderPath === null || !status.exists) throw new Error("드라이브에 같은 이름의 폴더가 없습니다");
    return registerMemberFolder(nonEmptyString(workProjectId, "Work project id"), status.folderPath, "docs");
  });
  ipc.handle("drive:create-folder", async (_event, workProjectId: unknown, options: unknown) => {
    const workProject = await workProjectById(workProjectId);
    const parsed = exactObject(options, ["templateId"], "Drive folder options");
    let templateFolders: string[] | null = null;
    if (parsed.templateId !== null) {
      const templateId = nonEmptyString(parsed.templateId, "Drive folder templateId");
      const template = findFolderTemplate(dependencies.settings.get().projects.folderTemplates, templateId);
      if (template === undefined) throw new Error(`폴더 템플릿을 찾을 수 없습니다: ${templateId}`);
      templateFolders = template.folders;
    }
    const folderPath = await createDriveProjectFolder(
      requireDriveRoot(),
      workProject.name,
      workProject.category,
      templateFolders,
      driveKind(),
    );
    return registerMemberFolder(workProject.id, folderPath, "docs");
  });
  // 드라이브에 있지만 업무 프로젝트가 없는 폴더들을 한 번에 업무 프로젝트로 — 구분은 접두 코드로.
  ipc.handle("drive:import", async (_event, names: unknown) => {
    if (!Array.isArray(names) || names.length === 0) throw new Error("Drive folder names must be a non-empty array");
    const wanted = new Set(names.map((name) => driveNameKey(nonEmptyString(name, "Drive folder name"))));
    const root = requireDriveRoot();
    const overview = await driveOverview(root);
    for (const folder of overview.folders) {
      if (!wanted.has(driveNameKey(folder.name)) || folder.workProjectId !== null) continue;
      const before = new Set(Object.keys((await dependencies.readWorkProjectRegistry()).workProjects));
      const registry = await dependencies.workProjectService.createWorkProject({
        name: folder.name,
        ...(folder.category !== null ? { category: folder.category } : {}),
      });
      const created = Object.keys(registry.workProjects).find((id) => !before.has(id));
      if (created) await registerMemberFolder(created, driveFolderPath(root, folder), "docs");
    }
    return dependencies.readWorkProjectRegistry();
  });
  // Teams·OneDrive에 남은 문서 폴더를 드라이브의 같은 이름 폴더로 옮겨 단다 — 폴더 항목의 경로만
  // 바꾸므로 세션·메모·순서는 그대로다. 제안 경로가 없는 항목은 거부한다(자유 경로를 받지 않는다).
  ipc.handle("drive:migrate-docs", async (_event, workProjectId: unknown, projectId: unknown) => {
    const id = nonEmptyString(projectId, "Project id");
    const status = await driveStatusOf(workProjectId);
    const legacy = status.legacyDocs.find((entry) => entry.projectId === id);
    if (!legacy?.suggestedPath) throw new Error("드라이브에 옮겨 갈 폴더가 없습니다");
    return selectedProject(await dependencies.projectService.relinkProject(id, legacy.suggestedPath), id);
  });
  // 드라이브 체계를 고친 뒤 업무 프로젝트 이름·구분·폴더 경로를 드라이브에 맞춘다. 화면이 본 계획을 믿지 않고
  // 적용할 때 다시 계산하며, 하나라도 어긋나면 쓰기 전에 멈춘다.
  const driveAlignPlan = async (choicesFor: (workProjectIds: string[]) => DriveAlignChoices) => {
    const { workProjects } = await dependencies.readWorkProjectRegistry();
    const { registry } = await dependencies.readRegistry();
    return planDriveAlign({
      root: driveRoot(),
      categories: dependencies.settings.get().projects.categories,
      workProjects: Object.values(workProjects),
      projects: registry.projects,
      choices: choicesFor(Object.keys(workProjects)),
    });
  };
  ipc.handle("drive:align-plan", (_event, value: unknown) => {
    const choices = validateDriveAlignChoices(value);
    return driveAlignPlan(() => choices);
  });
  ipc.handle("drive:align", async (_event, value: unknown) => {
    const request = validateDriveAlignRequest(value);
    requireDriveRoot();
    const chosen = new Map(request.projects.map(({ workProjectId, folder }) => [workProjectId, folder]));
    // 고르지 않은 업무 프로젝트는 폴더를 비워 둔다 — 옮겨 갈 경로를 먼저 차지하지 않게.
    const plan = await driveAlignPlan((ids) => Object.fromEntries(ids.map((id) => [id, chosen.get(id) ?? null])));
    const changes = resolveDriveAlign(plan, request, dependencies.settings.get().projects);
    await dependencies.settings.update({ projects: changes.settings });
    for (const { id, update } of changes.workProjects) {
      await dependencies.workProjectService.updateWorkProjectMetadata(id, update);
    }
    for (const { projectId, to } of changes.relinks) await dependencies.projectService.relinkProject(projectId, to);
    for (const { projectId, to } of changes.displayNames) {
      await dependencies.projectService.updateProjectMetadata(projectId, { displayName: to });
    }
  });
  ipc.handle("drive:reveal", async (_event, workProjectId: unknown, subfolder: unknown) => {
    const status = await driveStatusOf(workProjectId);
    if (status.folderPath === null || !status.exists) throw new Error("드라이브 폴더가 없습니다");
    if (subfolder === undefined || subfolder === null) return dependencies.projectActions.reveal(status.folderPath);
    const name = nonEmptyString(subfolder, "Drive subfolder");
    const match = status.subfolders.find((candidate) => candidate.name === name);
    if (!match) throw new Error(`드라이브 하위 폴더가 없습니다: ${name}`);
    return dependencies.projectActions.reveal(match.path);
  });

  ipc.handle("project-tags:list", () => dependencies.projectTags.list());
  ipc.handle("project-tags:set", async (_event, workProjectId: unknown, tags: unknown) => {
    if (!Array.isArray(tags)) throw new Error("Project tags must be an array");
    // 빈 문자열은 여기서 거부하지 않는다 — 지우는 일은 normalizeTags의 몫이고, 칩 편집기가
    // 공백 하나를 흘렸다고 오류 배너가 뜨면 안 된다.
    return dependencies.projectTags.set(
      nonEmptyString(workProjectId, "Work project id"),
      tags.map((tag) => {
        if (typeof tag !== "string") throw new Error("Project tag must be a string");
        return tag;
      }),
    );
  });

  // 워크스페이스 루트를 바꾸면 업무 프로젝트 묶음도 따라 바뀌므로, 두 스냅샷을 함께 돌려준다.
  const workspaceResult = async (workspace: WorkspaceSnapshot) => ({
    workspace,
    workProjects: await dependencies.readWorkProjectRegistry(),
  });
  ipc.handle("workspace:list", () => dependencies.workspace.snapshot());
  ipc.handle("workspace:add", async () => {
    const rootPath = await dependencies.chooseDirectory();
    if (!rootPath) return null;
    await dependencies.workspace.addRoot(rootPath);
    // 새 루트의 셸을 업무 프로젝트로 옮겨 적고 나서 결과를 준다 — 두 번 왕복할 이유가 없다.
    return workspaceResult(await dependencies.workspace.sync());
  });
  // 렌더러는 이미 등록된 루트만 지목한다. 자유 경로를 받지 않는 것은 projects:reveal과 같은 이유다.
  ipc.handle("workspace:remove", async (_event, rootPath: unknown) =>
    workspaceResult(await dependencies.workspace.removeRoot(nonEmptyString(rootPath, "Workspace root path"))),
  );
  ipc.handle("workspace:sync", async () => workspaceResult(await dependencies.workspace.sync()));

  const worktreePath = async (worktreeId: unknown) => {
    const id = nonEmptyString(worktreeId, "Worktree id");
    const worktree = await dependencies.worktrees.get(id);
    if (!worktree) throw new Error(`Unknown worktree: ${id}`);
    return worktree.path;
  };
  ipc.handle("worktrees:list", () => dependencies.worktrees.list());
  ipc.handle("worktrees:sync", async () => {
    const { registry } = await dependencies.readRegistry();
    return dependencies.worktrees.sync(Object.values(registry.projects));
  });
  ipc.handle("worktrees:reveal", async (_event, worktreeId: unknown) =>
    dependencies.projectActions.reveal(await worktreePath(worktreeId)),
  );
  ipc.handle("worktrees:open-editor", async (_event, worktreeId: unknown) =>
    dependencies.projectActions.openInEditor(await worktreePath(worktreeId)),
  );
  ipc.handle("worktrees:git-status", async (_event, worktreeId: unknown) =>
    dependencies.projectActions.gitStatus(await worktreePath(worktreeId)),
  );
  ipc.handle("worktrees:git-diff", async (_event, worktreeId: unknown) =>
    dependencies.projectActions.gitDiff(await worktreePath(worktreeId)),
  );

  const rootPathForTarget = (target: FileExplorerTarget) =>
    target.kind === "project" ? projectRoot(target.id) : worktreePath(target.id);
  ipc.handle("workspace-files:list-directory", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.workspaceFiles.listDirectory(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
    ),
  );
  ipc.handle("workspace-files:read-file", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.workspaceFiles.readFile(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
    ),
  );
  ipc.handle("workspace-files:search", async (_event, target: unknown, query: unknown) => {
    if (typeof query !== "string" || query.length > 200) throw new Error("Search query must be a short string");
    if (!query.trim() || !dependencies.workspaceFiles.searchFiles) return [];
    return dependencies.workspaceFiles.searchFiles(await rootPathForTarget(validateFileExplorerTarget(target)), query);
  });
  ipc.handle("workspace-files:write-file", async (_event, target: unknown, relativePath: unknown, content: unknown, options?: unknown) => {
    if (typeof content !== "string") throw new Error("File content must be a string");
    const rootPath = await rootPathForTarget(validateFileExplorerTarget(target));
    const cleanPath = relativePathString(relativePath);
    const validated = validateWorkspaceFileWriteOptions(options);
    return validated === undefined
      ? dependencies.workspaceFiles.writeFile(rootPath, cleanPath, content)
      : dependencies.workspaceFiles.writeFile(rootPath, cleanPath, content, validated);
  });
  // The context menu's own calls. The name is only checked for its type here; what a file system
  // will accept is workspace-files.ts's business, next to the root guard it belongs with.
  ipc.handle("workspace-files:absolute-path", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.workspaceFiles.absolutePath(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
    ),
  );
  ipc.handle("workspace-files:reveal", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.workspaceFiles.reveal(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
    ),
  );
  ipc.handle("workspace-files:open-in-editor", async (_event, target: unknown, relativePath: unknown, position: unknown) =>
    dependencies.workspaceFiles.openInEditor(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
      validateEditorPosition(position),
    ),
  );
  // A path a terminal printed. Resolved in main against the session's own root, so the renderer
  // only ever sees a root-relative path — or nothing, for one outside it.
  ipc.handle("workspace-files:resolve-terminal-path", async (_event, sessionId: unknown, raw: unknown) =>
    dependencies.workspaceFiles.resolveTerminalPath(nonEmptyString(sessionId, "Session id"), terminalPathString(raw)),
  );
  ipc.handle("workspace-files:resolve-printed-path", async (_event, sessionId: unknown, raw: unknown) =>
    dependencies.workspaceFiles.resolvePrintedPath(nonEmptyString(sessionId, "Session id"), terminalPathString(raw)),
  );
  ipc.handle("workspace-files:open-printed-path", async (_event, sessionId: unknown, raw: unknown) =>
    dependencies.workspaceFiles.openPrintedPath(nonEmptyString(sessionId, "Session id"), terminalPathString(raw)),
  );
  ipc.handle(
    "workspace-files:create",
    async (_event, target: unknown, parentRelativePath: unknown, name: unknown, kind: unknown) => {
      if (kind !== "file" && kind !== "directory") throw new Error("Entry kind must be 'file' or 'directory'");
      return dependencies.workspaceFiles.create(
        await rootPathForTarget(validateFileExplorerTarget(target)),
        relativePathString(parentRelativePath),
        nonEmptyString(name, "Entry name"),
        kind,
      );
    },
  );
  ipc.handle("workspace-files:rename", async (_event, target: unknown, relativePath: unknown, name: unknown) =>
    dependencies.workspaceFiles.rename(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
      nonEmptyString(name, "Entry name"),
    ),
  );
  ipc.handle("workspace-files:duplicate", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.workspaceFiles.duplicate(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
    ),
  );
  ipc.handle("workspace-files:trash", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.workspaceFiles.trash(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
    ),
  );
  const targetRoot = (target: unknown) => rootPathForTarget(validateFileExplorerTarget(target));
  ipc.handle("git:panel-data", async (_event, target: unknown) => dependencies.git.panelData(await targetRoot(target)));
  ipc.handle("git:checkout", async (_event, target: unknown, branch: unknown) =>
    dependencies.git.checkout(await targetRoot(target), nonEmptyString(branch, "Branch name")),
  );
  ipc.handle("git:create-branch", async (_event, target: unknown, branch: unknown) =>
    dependencies.git.createBranch(await targetRoot(target), nonEmptyString(branch, "Branch name")),
  );
  ipc.handle("git:commit", async (_event, target: unknown, request: unknown) =>
    dependencies.git.commit(await targetRoot(target), validateGitCommitRequest(request)),
  );
  ipc.handle("git:push", async (_event, target: unknown) => dependencies.git.push(await targetRoot(target)));
  ipc.handle("git:fetch", async (_event, target: unknown) => dependencies.git.fetch(await targetRoot(target)));
  ipc.handle("git:pull", async (_event, target: unknown) => dependencies.git.pull(await targetRoot(target)));
  ipc.handle("git:base-pull-target", async (_event, target: unknown) =>
    dependencies.git.basePullTarget(await targetRoot(target)),
  );
  ipc.handle("git:pull-base", async (_event, target: unknown) => dependencies.git.pullBase(await targetRoot(target)));
  ipc.handle("git:file-original", async (_event, target: unknown, relativePath: unknown) =>
    dependencies.git.fileOriginal(await targetRoot(target), nonEmptyString(relativePath, "Relative path")),
  );
  ipc.handle("github:remotes", (_event, projectId: unknown) =>
    dependencies.github.remotes(nonEmptyString(projectId, "Project id")));
  ipc.handle("github:status", (_event, projectId: unknown, remoteName: unknown) =>
    dependencies.github.status(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name")));
  ipc.handle("github:authenticate", (_event, projectId: unknown, remoteName: unknown) =>
    dependencies.github.authenticate(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name")));
  ipc.handle("github:list", (_event, projectId: unknown, remoteName: unknown, query: unknown) =>
    dependencies.github.list(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), validatePullRequestQuery(query)));
  ipc.handle("github:detail", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown) =>
    dependencies.github.detail(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number")));
  ipc.handle("github:diff", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown) =>
    dependencies.github.diff(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number")));
  ipc.handle("github:comment", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown, body: unknown) =>
    dependencies.github.comment(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number"), nonEmptyString(body, "Comment body")));
  ipc.handle("github:reply", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown, commentId: unknown, body: unknown) =>
    dependencies.github.reply(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number"), nonEmptyString(commentId, "Comment id"), nonEmptyString(body, "Comment body")));
  ipc.handle("github:active-reviews", () => dependencies.github.activeReviews());
  ipc.handle("github:start-review", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown, agent: unknown) => {
    if (!isPullRequestReviewAgent(agent)) throw new Error("Review agent is invalid");
    return dependencies.github.startReview(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number"), agent);
  });
  ipc.handle("github:refill-review", (_event, reviewId: unknown) =>
    dependencies.github.refillReview(nonEmptyString(reviewId, "Review id")));
  ipc.handle("github:finish-review", (_event, reviewId: unknown, request: unknown) =>
    dependencies.github.finishReview(nonEmptyString(reviewId, "Review id"), validateReviewFinishRequest(request)));
  ipc.handle("github:annotations", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown) =>
    dependencies.github.annotations(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number")));
  ipc.handle("github:upsert-annotation", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown, input: unknown) =>
    dependencies.github.upsertAnnotation(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number"), validateReviewAnnotationInput(input)));
  ipc.handle("github:delete-annotation", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown, annotationId: unknown) =>
    dependencies.github.deleteAnnotation(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number"), nonEmptyString(annotationId, "Annotation id")));
  ipc.handle("github:send-draft-annotations", (_event, projectId: unknown, remoteName: unknown, prNumber: unknown) =>
    dependencies.github.sendDraftAnnotations(nonEmptyString(projectId, "Project id"), nonEmptyString(remoteName, "Remote name"), positiveInteger(prNumber, "PR number")));
  ipc.handle("git-graph:available", async (_event, target: unknown) => dependencies.gitGraph.available(await targetRoot(target)));
  ipc.handle("git-graph:open", async (_event, target: unknown) => dependencies.gitGraph.open(await targetRoot(target)));

  const htmlPreviewRequests = new Map<string, object>();
  const htmlPreviewBounds = new Map<string, HtmlPreviewBounds>();
  ipc.handle("html-preview:open", async (_event, rawViewId: unknown, target: unknown, relativePath: unknown, bounds: unknown) => {
    const viewId = nonEmptyString(rawViewId, "HTML preview view id");
    const validatedPath = nonEmptyString(relativePath, "Relative path");
    const initialBounds = validateViewBounds(bounds);
    const request = {};
    htmlPreviewRequests.set(viewId, request);
    htmlPreviewBounds.set(viewId, initialBounds);
    dependencies.htmlPreview.close(viewId);
    let rootPath: string;
    try {
      rootPath = await targetRoot(target);
    } catch (error) {
      if (htmlPreviewRequests.get(viewId) !== request) return;
      htmlPreviewRequests.delete(viewId);
      htmlPreviewBounds.delete(viewId);
      throw error;
    }
    if (htmlPreviewRequests.get(viewId) !== request) return;
    try {
      await dependencies.htmlPreview.open(
        viewId,
        rootPath,
        validatedPath,
        htmlPreviewBounds.get(viewId)!,
      );
    } catch (error) {
      if (htmlPreviewRequests.get(viewId) === request) {
        htmlPreviewRequests.delete(viewId);
        htmlPreviewBounds.delete(viewId);
      }
      throw error;
    }
  });
  ipc.handle("html-preview:set-bounds", (_event, rawViewId: unknown, bounds: unknown) => {
    const viewId = nonEmptyString(rawViewId, "HTML preview view id");
    if (!htmlPreviewRequests.has(viewId)) return;
    const validated = validateViewBounds(bounds);
    htmlPreviewBounds.set(viewId, validated);
    dependencies.htmlPreview.setBounds(viewId, validated);
  });
  ipc.handle("html-preview:reload", (_event, rawViewId: unknown) =>
    dependencies.htmlPreview.reload(nonEmptyString(rawViewId, "HTML preview view id")));
  ipc.handle("html-preview:close", (_event, rawViewId: unknown) => {
    const viewId = nonEmptyString(rawViewId, "HTML preview view id");
    htmlPreviewRequests.delete(viewId);
    htmlPreviewBounds.delete(viewId);
    dependencies.htmlPreview.close(viewId);
  });

  ipc.handle("shell:open-external", async (_event, url: unknown) => dependencies.shell.openExternal(externalUrl(url)));
  // async so a bad-input throw reaches the renderer as a rejected invoke, matching every other handler.
  ipc.handle("clipboard:read-text", async () => dependencies.clipboard.readText());
  ipc.handle("clipboard:write-text", async (_event, text: unknown) => {
    if (typeof text !== "string") throw new Error("Clipboard text must be a string");
    dependencies.clipboard.writeText(text);
  });
  ipc.handle("workspace-files:open-entry", async (_event, target: unknown, relativePath: unknown, options: unknown) =>
    dependencies.workspaceFiles.openEntry(
      await rootPathForTarget(validateFileExplorerTarget(target)),
      relativePathString(relativePath),
      validateOpenEntryOptions(options),
    ),
  );
  ipc.handle("workspace-files:changed-paths", async (_event, target: unknown) =>
    dependencies.workspaceFiles.changedPaths(await rootPathForTarget(validateFileExplorerTarget(target))),
  );
  ipc.handle("workspace-files:clear-changes", async (_event, target: unknown) =>
    dependencies.workspaceFiles.clearChanges(await rootPathForTarget(validateFileExplorerTarget(target))),
  );

  ipc.handle("providers:availability", () => dependencies.getAvailability());
  ipc.handle("agents:list", () => dependencies.listAgents());
  ipc.handle("agents:edit", () => dependencies.editAgents());
  ipc.handle("attention:state", () => dependencies.attentionState());
  ipc.handle("terminals:list", () => dependencies.coordinator.list());
  ipc.handle("terminals:state", () => dependencies.coordinator.state());
  ipc.handle("terminals:create", async (_event, input: unknown) => {
    // A background start puts a session in a folder's grid without going to it, so it must leave
    // the saved selection — what the next launch reopens — pointing wherever the user actually is.
    const created = validateCreateInput(input);
    return dependencies.coordinator.create(created, { updateSelection: created.background !== true });
  });
  ipc.handle("terminals:create-tool", async (_event, input: unknown) =>
    dependencies.coordinator.createTool(validateCreateToolInput(input)),
  );
  // The size is optional: a renderer that cannot measure its pane yet attaches without one and the
  // coordinator falls back to its default, exactly as before.
  ipc.handle("terminals:attach", (_event, sessionId: unknown, cols: unknown, rows: unknown) =>
    dependencies.coordinator.attachForRenderer(
      nonEmptyString(sessionId, "Session id"),
      cols === undefined || rows === undefined
        ? undefined
        : { cols: integer(cols, "Terminal columns"), rows: integer(rows, "Terminal rows") },
    ),
  );
  ipc.handle("terminals:refresh", (_event, sessionId: unknown) =>
    dependencies.coordinator.attach(nonEmptyString(sessionId, "Session id")),
  );
  ipc.handle("terminals:write", async (_event, sessionId: unknown, data: unknown) => {
    if (typeof data !== "string") throw new Error("Terminal input must be a string");
    const id = nonEmptyString(sessionId, "Session id");
    // 폰이 이 세션의 크기를 가져갔다면 데스크톱이 입력하는 순간 되찾는다. 되찾기가 실패해도 입력은 보낸다.
    // xterm sends focus reports and its replies to terminal queries through onData as well. They
    // reach the PTY, but are not a person typing: reclaiming a phone's size or updating presence
    // here would make focus and every program's terminal query destructive.
    if (isHumanTerminalInput(data)) {
      await dependencies.sizes.desktopInput(id).catch((error) => console.error("Failed to reclaim terminal size", error));
      dependencies.humanInput.note(id, data);
    }
    return dependencies.coordinator.write(id, data);
  });
  ipc.handle("terminals:resize", (_event, sessionId: unknown, cols: unknown, rows: unknown) =>
    dependencies.sizes.desktopResize(
      nonEmptyString(sessionId, "Session id"),
      integer(cols, "Terminal columns"),
      integer(rows, "Terminal rows"),
    ),
  );
  ipc.handle("terminals:repaint", (_event, sessionId: unknown) =>
    dependencies.sizes.desktopRepaint(nonEmptyString(sessionId, "Session id")),
  );
  ipc.handle("terminals:size-owners", () => dependencies.sizes.deviceOwners());
  ipc.handle("terminals:indicators", () => dependencies.indicators.snapshot());
  ipc.handle("board:list", (_event, projectId: unknown) =>
    dependencies.board.list(nonEmptyString(projectId, "Project id")),
  );
  ipc.handle("board:post", (_event, input: unknown) => dependencies.board.post(validateBoardPostInput(input)));
  ipc.handle("usage:state", () => dependencies.usage.state());
  ipc.handle("usage:history", () => dependencies.usageHistory?.list() ?? { samples: [] });
  ipc.handle("usage:refresh", (_event, options?: { force?: unknown }) => dependencies.usage.refresh(options?.force === true));
  ipc.handle("duet:snapshot", () => dependencies.duet?.snapshot() ?? EMPTY_DUET_SNAPSHOT);
  ipc.handle("duet:refresh", () => dependencies.duet?.refresh() ?? EMPTY_DUET_SNAPSHOT);
  ipc.handle("assistants:snapshot", () => dependencies.assistants?.snapshot() ?? EMPTY_ASSISTANT_SNAPSHOT);
  ipc.handle("assistants:refresh", () => dependencies.assistants?.refresh() ?? EMPTY_ASSISTANT_SNAPSHOT);
  // 렌더러는 파일 이름만 넘긴다. 게이트웨이가 마지막 스냅샷에 있는 우편만 연다.
  ipc.handle("assistants:open", (_event, file: unknown) => {
    const name = nonEmptyString(file, "Mail file");
    return dependencies.assistants?.open(name);
  });
  // 이것도 이름만 받는다. 이 앱 앞으로 온 우편이 아니면 게이트웨이가 거절한다.
  ipc.handle("assistants:prompt", (_event, file: unknown) => {
    const name = nonEmptyString(file, "Mail file");
    if (!dependencies.assistants) throw new Error("우편함이 연결되지 않았습니다.");
    return dependencies.assistants.prompt(name);
  });
  ipc.handle("assistants:send", (_event, input: unknown) => {
    const mail = sendMailInput(input);
    if (!dependencies.assistants) throw new Error("우편함이 연결되지 않았습니다.");
    return dependencies.assistants.send(mail);
  });
  ipc.handle("assistants:choose-folder", async () => {
    const chosen = await dependencies.chooseDirectory(dependencies.pcRoots.info().effective.drive ?? undefined);
    if (chosen) await dependencies.settings.update({ general: { assistantMailboxDir: chosen } });
  });
  ipc.handle("assistants:clear-folder", async () => {
    await dependencies.settings.update({ general: { assistantMailboxDir: null } });
  });
  ipc.handle("system-map:read", () => dependencies.systemMap?.read() ?? MISSING_SYSTEM_MAP);
  ipc.handle("system-map:open", (_event, id: unknown) => {
    const name = nonEmptyString(id, "System note");
    return dependencies.systemMap?.open(name);
  });
  ipc.handle("remote-control:snapshot", () => dependencies.remoteControl?.snapshot() ?? EMPTY_REMOTE_CONTROL_SNAPSHOT);
  ipc.handle("handoff:local", () => dependencies.handoff?.local() ?? emptyLocalHandoffSnapshot());
  ipc.handle("handoff:drive-status", () => dependencies.handoff?.driveStatus() ?? emptyDriveStatus());
  ipc.handle("handoff:list-pcs", () => dependencies.handoff?.listPcs() ?? []);
  ipc.handle("handoff:read", (_event, hostId, sessionId) => {
    const validHostId = crossPcId(hostId, "Cross-PC host id");
    const validSessionId = crossPcId(sessionId, "Cross-PC session id");
    return dependencies.handoff?.read(validHostId, validSessionId) ?? Promise.resolve(null);
  });
  // An explicit user action: a missing gateway or the service's refusal (publishing on) surfaces as a rejection.
  ipc.handle("handoff:clear-own", () =>
    dependencies.handoff ? dependencies.handoff.clearOwn() : Promise.reject(new Error("Cross-PC handoff is unavailable")),
  );
  ipc.handle("handoff:claims", () => dependencies.handoff?.claims() ?? []);
  ipc.handle("handoff:resume-plan", (_event, hostId, sessionId) => {
    const validHostId = crossPcId(hostId, "Cross-PC host id");
    const validSessionId = crossPcId(sessionId, "Cross-PC session id");
    return dependencies.handoff?.resumePlan(validHostId, validSessionId) ?? Promise.resolve({ state: "not-arrived" });
  });
  // Ids only: the main process opens the dialog and keeps the folder; the renderer never sends a path.
  ipc.handle("handoff:choose-folder", (_event, hostId, sessionId) => {
    const validHostId = crossPcId(hostId, "Cross-PC host id");
    const validSessionId = crossPcId(sessionId, "Cross-PC session id");
    return dependencies.handoff
      ? dependencies.handoff.chooseFolder(validHostId, validSessionId)
      : Promise.reject(new Error("Cross-PC handoff is unavailable"));
  });
  // The token names everything the plan resolved; the agent is the only other choice the user makes.
  ipc.handle("handoff:resume", (_event, token, agentKind) => {
    const validToken = resumeToken(token, "Resume token");
    const validAgent = agentId(agentKind, "Resume agent");
    return dependencies.handoff
      ? dependencies.handoff.resume(validToken, validAgent)
      : Promise.reject(new Error("Cross-PC handoff is unavailable"));
  });
  const harness = () => {
    if (!dependencies.harness) throw new Error("Harness is unavailable");
    return dependencies.harness;
  };
  ipc.handle("harness:state", () => harness().state());
  ipc.handle("harness:preview", () => harness().preview());
  ipc.handle("harness:set-publish", (_event, enabled, removeFile) => {
    if (typeof enabled !== "boolean" || typeof removeFile !== "boolean") throw new Error("Harness publish options must be booleans");
    return harness().setPublish(enabled, removeFile);
  });
  ipc.handle("harness:compare", (_event, source) => harness().compare(crossPcId(source, "Harness source")));
  // 지문과 항목 id만 받는다. 실행할 명령과 쓸 내용은 main이 다시 계산한다.
  ipc.handle("harness:apply", (_event, token, stepIds) => harness().apply(harnessToken(token), harnessStepIds(stepIds)));
  ipc.handle("harness:cancel", () => harness().cancel());
  const qmd = () => {
    if (!dependencies.qmd) throw new Error("Document search is unavailable");
    return dependencies.qmd;
  };
  const confirmable = (action: unknown) => {
    if (action !== "save" && action !== "uninstall") throw new Error("Document search action is invalid");
    return action;
  };
  ipc.handle("qmd:state", () => qmd().state());
  ipc.handle("qmd:install", (_event, reviewToken) => qmd().install(reviewToken === null ? null : harnessToken(reviewToken)));
  ipc.handle("qmd:control", (_event, action) => {
    if (action !== "start" && action !== "stop" && action !== "refresh") throw new Error("Document search action is invalid");
    return qmd().control(action);
  });
  ipc.handle("qmd:preview", (_event, action) => qmd().preview(confirmable(action)));
  ipc.handle("qmd:confirm", (_event, action, token) => qmd().confirm(confirmable(action), harnessToken(token)));
  // 패인 머리줄의 "크기 되찾기". 입력할 때와 같은 길이다 — 기기가 갖고 있지 않으면 아무 일도 없다.
  ipc.handle("terminals:reclaim-size", (_event, sessionId: unknown) =>
    dependencies.sizes.desktopInput(nonEmptyString(sessionId, "Session id")),
  );
  ipc.handle("terminals:stop", (_event, sessionId: unknown) =>
    dependencies.coordinator.stop(nonEmptyString(sessionId, "Session id")),
  );
  ipc.handle("terminals:resume", (_event, input: unknown) => dependencies.coordinator.resume(validateResumeInput(input)));
  ipc.handle("terminals:fork", async (_event, input: unknown) => {
    const value = exactObject(input, ["sourceSessionId", "name", "cols", "rows"], "Fork input");
    const sourceSessionId = nonEmptyString(value.sourceSessionId, "Source session id");
    assertNotReviewSession(await dependencies.github.activeReviews(), sourceSessionId);
    const name = nonEmptyString(value.name, "Session name");
    if (name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) throw new Error("분기 이름이 올바르지 않습니다");
    if (!dependencies.coordinator.fork) throw new Error("대화 분기를 사용할 수 없습니다");
    const child = await dependencies.coordinator.fork({ sourceSessionId, name, cols: positiveInteger(value.cols, "Columns"), rows: positiveInteger(value.rows, "Rows") });
    // The PTY already exists; a metadata write failure must not invite a duplicate launch.
    await dependencies.workbench?.recordFork(child.id, sourceSessionId).catch(error => console.error("Failed to record fork lineage", error));
    return child;
  });
  ipc.handle("terminals:remove", async (_event, sessionId: unknown) => {
    const id = nonEmptyString(sessionId, "Session id");
    assertNotReviewSession(await dependencies.github.activeReviews(), id);
    return dependencies.coordinator.remove(id);
  });
  ipc.handle("terminals:export-log", async (_event, sessionId: unknown, fileLabel: unknown) => {
    const id = nonEmptyString(sessionId, "Session id");
    const label = typeof fileLabel === "string" && fileLabel.trim() ? fileLabel.trim() : id;
    const text = await dependencies.coordinator.logText(id);
    return dependencies.saveTextFile(`${exportFileStem(label)}-${exportTimestamp(new Date())}.txt`, text);
  });
  // The folder comes from the session's own record, never from the renderer, for the same reason
  // projects:reveal takes a project id rather than a root path.
  ipc.handle("terminals:reveal", async (_event, sessionId: unknown) => {
    const id = nonEmptyString(sessionId, "Session id");
    const session = dependencies.coordinator.list().find((item) => item.id === id);
    if (!session) throw new Error(`Unknown terminal session: ${id}`);
    return dependencies.projectActions.reveal(session.cwd);
  });
  ipc.handle("terminals:rename", async (_event, sessionId: unknown, name: unknown) => {
    if (name !== null && typeof name !== "string") throw new Error("Session name must be a string or null");
    if (typeof name === "string" && name.length > 120) throw new Error("Session name is too long");
    return dependencies.coordinator.rename(nonEmptyString(sessionId, "Session id"), name);
  });
  ipc.handle("terminals:select", async (_event, projectId: unknown, sessionId: unknown) => {
    if (projectId !== null && typeof projectId !== "string") throw new Error("Selected project id is invalid");
    if (sessionId !== null && typeof sessionId !== "string") throw new Error("Selected session id is invalid");
    const snapshot = await dependencies.coordinator.select(projectId, sessionId);
    dependencies.onSessionSelected?.(sessionId);
    if (sessionId !== null) dependencies.onSessionOpened?.(sessionId);
    return snapshot;
  });
  ipc.handle("terminals:set-exposed-sessions", (_event, sessionIds: unknown) => {
    if (!Array.isArray(sessionIds) || !sessionIds.every(id => typeof id === "string" && id.length > 0)) throw new Error("Exposed session ids are invalid");
    dependencies.onExposedSessions?.(sessionIds);
  });
  ipc.handle("terminals:set-visible-sessions", async (_event, sessionIds: unknown) => {
    if (!Array.isArray(sessionIds) || sessionIds.some((id) => typeof id !== "string" || id.length === 0)) {
      throw new Error("Visible session ids are invalid");
    }
    const snapshot = await dependencies.coordinator.setVisibleSessions(sessionIds as string[]);
    // Every pane is on screen from this moment, so their unread badges clear like a selection.
    for (const sessionId of sessionIds as string[]) dependencies.onSessionSelected?.(sessionId);
    return snapshot;
  });
  ipc.handle("terminals:set-slot-views", async (_event, input: unknown) => {
    return dependencies.coordinator.setSlotViews(slotViewsInput(input));
  });
  ipc.handle("terminals:set-follow-up", async (_event, input: unknown) => {
    const { sessionId, followUp } = followUpInput(input);
    return dependencies.coordinator.setFollowUp(sessionId, followUp);
  });
  ipc.handle("window:minimize", () => dependencies.windowControls.minimize());
  ipc.handle("window:toggle-maximize", () => dependencies.windowControls.toggleMaximize());
  ipc.handle("window:close", () => dependencies.windowControls.close());
  ipc.handle("window:state", () => dependencies.windowControls.state());
  ipc.handle("window:toggle-full-screen", () => dependencies.windowControls.toggleFullScreen());
  ipc.handle("window:toggle-dev-tools", () => dependencies.windowControls.toggleDevTools());
  ipc.handle("window:reload", () => dependencies.windowControls.reload());
  ipc.handle("window:zoom", (_event, action: unknown) => {
    if (!WINDOW_ZOOM_ACTIONS.includes(action as WindowZoomAction)) throw new Error("Zoom action is invalid");
    dependencies.windowControls.zoom(action as WindowZoomAction);
  });
  ipc.handle("app:quit", () => dependencies.windowControls.quit());
  ipc.handle("app:version", () => dependencies.appVersion());
  ipc.handle("updater:status", () => dependencies.updater.status());
  ipc.handle("updater:check", () => dependencies.updater.check());
  ipc.handle("updater:install", () => dependencies.updater.install());
  ipc.handle("app:open-releases", () => dependencies.updater.openReleases());
  ipc.handle("app:open-repository", () => dependencies.updater.openRepository());

  ipc.handle("remote:status", () => dependencies.remote.status());
  ipc.handle("remote:issue-pairing-code", () => dependencies.remote.issuePairingCode());
  ipc.handle("remote:list-devices", () => dependencies.remote.listDevices());
  ipc.handle("remote:revoke-device", (_event, deviceId: unknown) =>
    dependencies.remote.revokeDevice(nonEmptyString(deviceId, "Device id")),
  );
  ipc.handle("remote:publish-mirror", (_event, mirror: unknown) =>
    dependencies.remote.publishMirror(validateRemoteMirror(mirror)),
  );
  ipc.handle("remote-hosts:list", () => dependencies.remoteHosts.list());
  // async라 잘못된 입력의 throw가 rejected invoke로 렌더러에 도달한다.
  ipc.handle("remote-hosts:add", async (_event, input: unknown) =>
    dependencies.remoteHosts.add(validateRemoteHostAdd(input)),
  );
  ipc.handle("remote-hosts:remove", (_event, hostId: unknown) =>
    dependencies.remoteHosts.remove(nonEmptyString(hostId, "Host id")),
  );
  ipc.handle("remote-hosts:open", (_event, hostId: unknown) =>
    dependencies.remoteHosts.open(nonEmptyString(hostId, "Host id")),
  );
  ipc.handle("remote-hosts:set-notify", (_event, hostId: unknown, notify: unknown) =>
    dependencies.remoteHosts.setNotify(nonEmptyString(hostId, "Host id"), booleanValue(notify, "Host notify")),
  );
  ipc.handle("linear:status", () => dependencies.linear.status());
  ipc.handle("linear:set-key", async (_event, key: unknown) =>
    // 노션 토큰과 같이, 붙여넣은 키의 앞뒤 공백을 다듬은 뒤 다시 비었는지 본다.
    dependencies.linear.setKey(nonEmptyString(nonEmptyString(key, "Linear key").trim(), "Linear key")),
  );
  ipc.handle("linear:clear-key", () => dependencies.linear.clearKey());
  ipc.handle("linear:flow-summary", (_event, projectIds: unknown) =>
    dependencies.linear.flowSummary(projectIdList(projectIds, "Project ids")),
  );

  ipc.handle("settings:get", () => dependencies.settings.get());
  ipc.handle("settings:update", (_event, patch: unknown) => dependencies.settings.update(validateSettingsPatch(patch)));
}
