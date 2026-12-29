import { useEffect, useState, type ReactNode } from "react";
import { DRIVE_KINDS, driveKindLabel, inferDriveKind } from "@shared/drive-kind";
import type { PcRootsInfo } from "@shared/pc-roots-types";
import type { ProfileFolderAction, ProfileImportPreview } from "@shared/profile-types";
import type { AppSettings, AppSettingsPatch, PcRootKey } from "@shared/settings-types";
import { MAX_PC_NAME_LENGTH } from "@shared/settings-types";
import { DriveKindIcon } from "../../drive-kind-icon";
import { isImeComposing } from "../../ime";
import { errorMessage } from "../../ipc-error";

const PROFILE_SETTING_LABELS: Record<string, string> = {
  language: "언어",
  general: "일반",
  terminal: "터미널",
  notifications: "알림",
  keybindings: "단축키",
  projects: "프로젝트 구분·폴더 템플릿",
  files: "파일",
  fanOut: "팬아웃 템플릿",
  appearance: "테마",
  usage: "사용량",
};

const FOLDER_ACTION_LABELS: Record<ProfileFolderAction, string> = {
  add: "등록",
  exists: "이미 있음",
  missing: "이 PC에 없음",
};

/**
 * 설정 프로필 — 지금 PC의 설정·업무 프로젝트·폴더를 드라이브에 내보내고, 다른 PC에서 미리 본 뒤
 * 병합해 불러온다. 계속 동기화하지 않는다. 불러오기는 지우지 않고, 직전 파일을 백업한다.
 */
export function ProfileSection() {
  const [defaultPath, setDefaultPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<ProfileImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    window.multiCliWork.profile
      .defaultPath()
      .then((next) => {
        if (alive) setDefaultPath(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const exportProfile = () =>
    run(async () => {
      const result = await window.multiCliWork.profile.export();
      if (result) {
        setNotice(`내보냈습니다: ${result.path} (업무 프로젝트 ${result.workProjectCount}개, 폴더 ${result.folderCount}개)`);
      }
    });
  const previewImport = () =>
    run(async () => {
      setPreview(await window.multiCliWork.profile.preview());
    });
  const applyImport = () =>
    run(async () => {
      const result = await window.multiCliWork.profile.apply();
      setPreview(null);
      setNotice(
        [
          `불러왔습니다 — 업무 프로젝트 추가 ${result.addedWorkProjects}개·갱신 ${result.updatedWorkProjects}개, 폴더 등록 ${result.addedFolders}개.`,
          result.missingFolders.length > 0 ? `이 PC에 없어 건너뛴 폴더 ${result.missingFolders.length}개.` : "",
          `이전 파일 백업: ${result.backupDir}`,
        ]
          .filter(Boolean)
          .join(" "),
      );
    });

  const missing = preview?.folders.filter((folder) => folder.action === "missing") ?? [];

  return (
    <>
      <h3>설정 프로필</h3>
      <p className="settings-hint">
        설정·프로젝트 구분·업무 프로젝트·폴더 목록·태그를 파일 하나로 내보내고 다른 PC에서 불러옵니다. 경로는 위 루트
        기준으로 바꿔 옮기고, 원격 설정·이 PC의 루트는 옮기지 않습니다.
      </p>
      <p className="settings-hint">
        기본 위치: <code>{defaultPath ?? "드라이브 루트가 없어 직접 고릅니다"}</code>
      </p>
      <div className="settings-row">
        <span />
        <span className="settings-key-controls">
          <button type="button" className="text-button compact" disabled={busy} onClick={() => void exportProfile()}>
            내보내기
          </button>
          <button type="button" className="text-button compact" disabled={busy} onClick={() => void previewImport()}>
            불러오기…
          </button>
        </span>
      </div>
      {preview ? (
        <div className="profile-preview" role="region" aria-label="불러오기 미리보기">
          <p>
            <strong>{preview.exportedFrom || "알 수 없는 PC"}</strong>에서 {preview.exportedAt.slice(0, 16).replace("T", " ")}에 내보낸
            프로필
          </p>
          <ul className="settings-list">
            <li className="settings-hint">
              설정: {preview.settingsChanged.length > 0 ? preview.settingsChanged.map((key) => PROFILE_SETTING_LABELS[key] ?? key).join(", ") : "바뀌는 것 없음"}
            </li>
            <li className="settings-hint">
              업무 프로젝트: 추가 {preview.workProjects.filter((entry) => entry.action === "add").length}개 · 갱신{" "}
              {preview.workProjects.filter((entry) => entry.action === "update").length}개
            </li>
            <li className="settings-hint">
              폴더: 등록 {preview.folders.filter((entry) => entry.action === "add").length}개 · 이미 있음{" "}
              {preview.folders.filter((entry) => entry.action === "exists").length}개 · 이 PC에 없음 {missing.length}개
            </li>
          </ul>
          {preview.folders.length > 0 ? (
            <details>
              <summary>폴더 자세히</summary>
              <ul className="settings-list profile-folder-list">
                {preview.folders.map((entry) => (
                  <li key={entry.path} className={`profile-folder-${entry.action}`}>
                    <span title={entry.resolvedPath ?? undefined}>{entry.path}</span>
                    <span>{FOLDER_ACTION_LABELS[entry.action]}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <div className="settings-row">
            <span className="settings-hint">지우는 것은 없습니다. 적용 직전 파일을 백업합니다.</span>
            <span className="settings-key-controls">
              <button type="button" className="text-button compact" disabled={busy} onClick={() => setPreview(null)}>
                취소
              </button>
              <button type="button" className="text-button compact" disabled={busy} onClick={() => void applyImport()}>
                적용
              </button>
            </span>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p className="settings-hint" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="settings-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

const PC_ROOT_LABELS: Array<{ key: PcRootKey; label: string; hint: string }> = [
  { key: "drive", label: "문서", hint: "업무 프로젝트 문서 폴더의 기준입니다. Google Drive, OneDrive, NAS, 로컬 폴더 모두 됩니다." },
  { key: "dev", label: "dev", hint: "개발 레포를 두는 곳. 레포 추가 창이 여기서 열립니다." },
  { key: "data", label: "data", hint: "대용량 데이터를 두는 곳. 참고 폴더 창이 여기서 열립니다." },
  { key: "work", label: "work", hint: "작업 문서를 두는 곳(선택)." },
];

/**
 * 이 PC의 루트. 3대 PC가 `C:`·`D:`처럼 서로 달라 프로필로 옮기지 않는다 — 지정하지 않으면 관례
 * 위치를 찾아 쓴다. 아래의 설정 프로필은 이 루트를 기준으로 경로를 바꿔 옮긴다.
 */
export function PcTab({
  settings,
  onUpdate,
  profileSection,
  onOpenHarness,
}: {
  settings: AppSettings;
  onUpdate: (patch: AppSettingsPatch) => void;
  profileSection?: ReactNode;
  onOpenHarness?: () => void;
}) {
  const [info, setInfo] = useState<PcRootsInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    window.multiCliWork.pcRoots
      .get()
      .then((next) => {
        if (alive) setInfo(next);
      })
      .catch((cause: unknown) => {
        if (alive) setError(errorMessage(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const run = (action: () => Promise<PcRootsInfo | null>) => {
    setBusy(true);
    setError(null);
    action()
      .then((next) => {
        if (next) setInfo(next);
      })
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <h2>이 PC</h2>
      <h3>폴더 루트</h3>
      <p className="settings-hint">
        PC마다 다른 위치(<code>C:\dev</code>·<code>D:\dev</code> 등)입니다. 비워 두면 관례 위치를 자동으로 찾습니다.
      </p>
      {info === null ? (
        <p className="settings-hint">확인 중…</p>
      ) : (
        <ul className="settings-list settings-group" aria-label="PC 루트">
          {PC_ROOT_LABELS.map(({ key, label, hint }) => {
            const configured = info.configured[key];
            const effective = info.effective[key];
            return (
              <li key={key} className="settings-row pc-root-row">
                <span className="settings-list-copy">
                  <strong>{label}</strong>
                  <span title={effective ?? undefined}>
                    {effective ?? "찾지 못함"}
                    <span className="pc-root-source">{configured ? " · 지정" : effective ? " · 자동" : ""}</span>
                  </span>
                  <span className="settings-hint">{hint}</span>
                </span>
                <span className="settings-key-controls">
                  <button
                    type="button"
                    className="text-button compact"
                    disabled={busy}
                    aria-label={`${label} 루트 지정`}
                    onClick={() => run(() => window.multiCliWork.pcRoots.choose(key))}
                  >
                    지정
                  </button>
                  <button
                    type="button"
                    className="text-button compact"
                    disabled={busy || configured === null}
                    aria-label={`${label} 루트 자동으로`}
                    onClick={() => run(() => window.multiCliWork.pcRoots.clear(key))}
                  >
                    자동
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {info === null ? null : (
        <div className="drive-kind-picker">
          <span className="settings-hint">문서 루트 종류. 아이콘과 화면 문구의 이름이 여기에 맞춰집니다.</span>
          <div className="drive-kind-options" role="radiogroup" aria-label="문서 루트 종류">
            <button
              type="button"
              role="radio"
              aria-checked={info.driveKind.configured === null}
              className="drive-kind-option"
              disabled={busy}
              onClick={() => run(() => window.multiCliWork.pcRoots.setDriveKind(null))}
            >
              <DriveKindIcon kind={inferDriveKind(info.effective.drive)} size={18} />
              <span>자동 ({driveKindLabel(inferDriveKind(info.effective.drive))})</span>
            </button>
            {DRIVE_KINDS.map((kind) => (
              <button
                key={kind.id}
                type="button"
                role="radio"
                aria-checked={info.driveKind.configured === kind.id}
                className="drive-kind-option"
                disabled={busy}
                onClick={() => run(() => window.multiCliWork.pcRoots.setDriveKind(kind.id))}
              >
                <DriveKindIcon kind={kind.id} size={18} />
                <span>{kind.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="drive-kind-picker">
        <span className="settings-hint">이 PC의 구분. 회사 PC와 정하지 않은 PC에는 내 문서 검색 같은 개인 자료 서비스를 설치하지 않습니다.</span>
        <div className="drive-kind-options" role="radiogroup" aria-label="이 PC의 구분">
          {([[null, "정하지 않음"], ["personal", "개인"], ["work", "회사"]] as const).map(([value, label]) => (
            <button key={label} type="button" role="radio" aria-checked={settings.pcClass === value} className="drive-kind-option" onClick={() => onUpdate({ pcClass: value })}>
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="settings-row">
        <span />
        <span className="settings-key-controls">
          <button type="button" className="text-button compact" disabled={busy} onClick={() => run(() => window.multiCliWork.pcRoots.redetect())}>
            다시 찾기
          </button>
        </span>
      </div>
      {error ? (
        <p className="settings-error" role="alert">
          {error}
        </p>
      ) : null}
      <PcIdentitySection settings={settings} onUpdate={onUpdate} />
      {profileSection}
      {onOpenHarness ? (
        <>
          <h3>하네스</h3>
          <div className="settings-row">
            <span className="settings-hint">플러그인·MCP·스킬·도구·CLI 설정을 다른 PC와 비교하고, 고른 것만 이 PC에 맞춥니다.</span>
            <button type="button" className="text-button compact" onClick={onOpenHarness}>
              하네스 열기
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}

/** 이 PC를 부르는 이름과 턴 기록. 이름은 하네스의 PC 목록에, 턴 기록은 같은 PC 안의 세션 인계와 폰의 Turn 탭에 쓰인다. */
function PcIdentitySection({
  settings,
  onUpdate,
}: {
  settings: AppSettings;
  onUpdate: (patch: AppSettingsPatch) => void;
}) {
  const { handoff } = settings;
  const [nameDraft, setNameDraft] = useState(handoff.pcName ?? "");

  useEffect(() => {
    setNameDraft(handoff.pcName ?? "");
  }, [handoff.pcName]);

  const commitName = () => {
    const trimmed = nameDraft.trim();
    if (trimmed === (handoff.pcName ?? "")) return;
    onUpdate({ handoff: { pcName: trimmed === "" ? null : trimmed } });
  };

  return (
    <>
      <h3>이름과 기록</h3>
      <div className="settings-row">
        <label htmlFor="settings-handoff-pc-name">PC 이름</label>
        <input
          id="settings-handoff-pc-name"
          type="text"
          maxLength={MAX_PC_NAME_LENGTH}
          value={nameDraft}
          placeholder="비우면 컴퓨터 이름"
          onChange={(event) => setNameDraft(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposing(event)) commitName();
          }}
        />
      </div>
      <p className="settings-hint">하네스에서 다른 PC와 비교할 때 이 이름으로 보입니다.</p>
      <div className="settings-row">
        <label htmlFor="settings-handoff-turn-record">턴 기록</label>
        <input
          id="settings-handoff-turn-record"
          type="checkbox"
          checked={handoff.turnRecord}
          onChange={(event) => onUpdate({ handoff: { turnRecord: event.target.checked } })}
        />
      </div>
      <p className="settings-hint">
        세션의 마지막 요청과 답변을 이 PC에만 적어 둡니다. 세션 인계, 홈의 미리보기, 폰의 Turn 탭이 이 기록을 씁니다.
        끄면 새로 여는 세션부터 기록하지 않습니다.
      </p>
    </>
  );
}
