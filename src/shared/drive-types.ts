/**
 * Google Drive "내 드라이브" 연동. 업무 프로젝트 하나가 드라이브 프로젝트 폴더 하나에 대응한다 —
 * 이름이 같으면 연결된 것이다(`R_DOTORI` ↔ `<drive>\R_DOTORI`). 프로젝트 폴더는 최상위에 있거나,
 * 코드가 같은 최상위 채널 폴더 바로 안에 있다(`<drive>\D_수행프로젝트\D_DOTORI`). 같은 이름이 없으면
 * 접두어만 다른 유일한 폴더로 잇는다(루트 접두어 개편 뒤에도 연결이 끊기지 않게). 그래서
 * `work-projects.json`에 새 필드가 없다: 엄격 파서가 있는 그 파일을 건드리지 않아야 구버전으로 내려가도 안전하다.
 */

/** 드라이브의 `<코드>_<이름>` 프로젝트 폴더 하나 — 최상위이거나 같은 코드 채널 폴더 바로 안. */
export interface DriveFolderEntry {
  name: string;
  /** 채널 폴더 안에 있으면 그 최상위 채널 폴더 이름. 최상위 폴더면 없다. */
  parent?: string;
  code: string;
  /** 코드에 해당하는 구분 이름. 설정에 그 코드가 없으면 null. */
  category: string | null;
  /** 같은 이름의 업무 프로젝트. 없으면 "드라이브에서 가져오기" 대상이다. */
  workProjectId: string | null;
}

export interface DriveOverview {
  /** 이 PC의 드라이브 루트. 설정도 탐지도 없으면 null. */
  root: string | null;
  /** 루트가 있고 실제로 열리는지. */
  available: boolean;
  folders: DriveFolderEntry[];
}

/** 드라이브 밖(Teams·OneDrive·사라진 경로)을 가리키는 문서 폴더와 옮겨 갈 드라이브 경로. */
export interface DriveLegacyDocs {
  projectId: string;
  rootPath: string;
  /** 드라이브에 같은 이름 폴더가 있으면 그 경로. 없으면 null — 직접 옮겨야 한다. */
  suggestedPath: string | null;
  /** 지금 경로가 실제로 열리는지. */
  exists: boolean;
}

export interface DriveProjectStatus {
  root: string | null;
  /** `<root>\<업무 프로젝트 이름>`. 루트가 없으면 null. */
  folderPath: string | null;
  exists: boolean;
  /** 폴더 바로 아래 하위 폴더(숨김 제외, 이름순). 바로가기 칩으로 쓴다. */
  subfolders: { name: string; path: string }[];
  /** 이 폴더를 문서 폴더로 등록한 멤버(폴더 프로젝트 id). 없으면 아직 연결하지 않은 것. */
  linkedProjectId: string | null;
  legacyDocs: DriveLegacyDocs[];
}

/** "Drive 이름에 맞추기"에서 고를 수 있는 드라이브 프로젝트 폴더. */
export type DriveAlignFolder = Pick<DriveFolderEntry, "name" | "parent" | "code">;

/** 드라이브 접두 코드 하나가 쓸 구분 이름. 빈 문자열은 아직 정하지 않은 것이다. */
export interface DriveCategoryName {
  code: string;
  name: string;
}

/** 멤버 폴더 하나의 값이 어떻게 바뀌는지. */
export interface DriveAlignMemberChange {
  projectId: string;
  from: string;
  to: string;
}

/** 업무 프로젝트 하나를 드라이브 폴더에 맞추면 바뀌는 것. */
export interface DriveAlignProject {
  workProjectId: string;
  name: string;
  category: string;
  /** 맞출 폴더. 못 찾았거나 여러 업무 프로젝트가 같은 폴더를 가리키면 null — 직접 골라야 한다. */
  folder: DriveAlignFolder | null;
  /** 이름·구분·경로·표시 이름이 이미 다 맞아 바꿀 것이 없다. */
  aligned: boolean;
  /** 드라이브 안에서 사라진 멤버 경로와 새 자리. */
  relinks: DriveAlignMemberChange[];
  /** 옛 폴더 이름이 남은 멤버의 표시 이름. */
  displayNames: DriveAlignMemberChange[];
  /** 드라이브 안에서 사라졌지만 새 자리를 찾지 못한 멤버 경로. */
  missing: string[];
}

export interface DriveAlignPlan {
  root: string | null;
  available: boolean;
  projects: DriveAlignProject[];
  folders: DriveAlignFolder[];
  /** 드라이브에 있는 접두 코드마다 하나. 순서가 곧 새 구분 순서다. */
  categories: DriveCategoryName[];
}

/** 업무 프로젝트 id → 직접 고른 폴더 이름. null은 고른 것을 지운 것이고, 없는 id는 제안을 쓴다. */
export type DriveAlignChoices = Record<string, string | null>;

export interface DriveAlignRequest {
  projects: { workProjectId: string; folder: string }[];
  categories: DriveCategoryName[];
  removeUnusedCategories: boolean;
}

export interface DriveCreateOptions {
  /** 설정의 폴더 템플릿 id. 고르면 그 폴더들과 CLAUDE.md를 같이 만들고, null이면 빈 폴더만 만든다. */
  templateId: string | null;
}
