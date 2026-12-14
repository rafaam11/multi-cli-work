import type { UpdaterStatus } from "@shared/api-types";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { updaterStatusLabel } from "./session-labels";

export function UpdateBadge() {
  const [version, setVersion] = useState("");
  const [status, setStatus] = useState<UpdaterStatus>({ state: "idle" });

  useEffect(() => {
    void window.multiCliWork.updates.appVersion().then(setVersion).catch(() => undefined);
    // The first check starts before this component mounts, so read the current state instead of
    // waiting for an event that may already have fired.
    void window.multiCliWork.updates.status().then(setStatus).catch(() => undefined);
    return window.multiCliWork.updates.onEvent(setStatus);
  }, []);

  const downloaded = status.state === "downloaded";
  const busy = status.state === "checking" || status.state === "downloading";

  // Up to date is the usual case and says nothing the 도움말 menu's version line does not; the badge
  // only takes sidebar room while an update is on its way, waiting for a restart, or has failed.
  if (status.state === "idle") return null;

  return (
    <div className="update-badge">
      <RefreshCw size={12} className={busy ? "spinning" : undefined} aria-hidden="true" />
      <span className="app-version">{version ? `v${version}` : ""}</span>
      <span className={`update-status ${status.state}`}>{updaterStatusLabel(status)}</span>
      {status.state === "installFailed" ? (
        <button type="button" className="text-button compact" title="자동 설치가 적용되지 않았습니다 — 릴리스 페이지에서 Setup.exe를 받아 실행하세요" onClick={() => void window.multiCliWork.updates.openReleases()}>
          수동 설치
        </button>
      ) : status.state === "error" ? (
        <button type="button" className="text-button compact" onClick={() => void window.multiCliWork.updates.openReleases()}>
          릴리스
        </button>
      ) : (
        <button
          type="button"
          className="text-button compact"
          disabled={busy}
          title={downloaded ? "업데이트를 설치하려면 앱을 재시작하세요" : "업데이트 확인"}
          onClick={() =>
            void (downloaded ? window.multiCliWork.updates.install() : window.multiCliWork.updates.check())
          }
        >
          {downloaded ? "재시작" : "확인"}
        </button>
      )}
    </div>
  );
}
