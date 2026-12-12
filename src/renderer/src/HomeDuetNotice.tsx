import { duetRepoCounts, type DuetSnapshot } from "@shared/duet-types";
import { CloudDownload, RefreshCw, TriangleAlert } from "lucide-react";
import { relativeTime } from "./session-labels";

/**
 * 홈 맨 위의 "Duet 커밋" 묶음(2026-12-12). 클라우드 Claude(Duet)가 원격에 올렸지만 아직 이 PC에 반영되지 않은 커밋과,
 * 그 커밋이 지금 로컬에서 고치는 파일과 겹치는 경우를 보인다. 받을 것도 겹침도 없으면 아무것도 그리지 않는다.
 * MCW는 fetch만 한다 — 반영(pull)은 사용자 몫이다.
 */
const FILES_SHOWN = 4;

export function HomeDuetNotice({ snapshot, onRefresh }: { snapshot: DuetSnapshot; onRefresh(): void }) {
  if (!snapshot.enabled) return null;
  const repos = snapshot.repos.filter((repo) => repo.overlap.length > 0 || repo.commits.some((commit) => commit.pending));
  if (repos.length === 0) return null;

  return (
    <section className="home-duet" aria-label="Duet 커밋">
      <header className="home-duet-header">
        <h2>Duet 커밋</h2>
        <span className="home-duet-hint">원격에만 있음 · pull은 직접</span>
        <button type="button" className="home-duet-refresh" onClick={onRefresh} disabled={snapshot.running} title="지금 확인">
          <RefreshCw size={12} aria-hidden="true" />
          <span>{snapshot.running ? "확인 중" : "지금 확인"}</span>
        </button>
      </header>
      <ul>
        {repos.map((repo) => {
          const counts = duetRepoCounts(repo);
          const latest = repo.commits.find((commit) => commit.pending) ?? repo.commits[0] ?? null;
          const shown = repo.overlap.slice(0, FILES_SHOWN).join(", ");
          const more = repo.overlap.length > FILES_SHOWN ? ` 외 ${repo.overlap.length - FILES_SHOWN}개` : "";
          return (
            <li key={repo.path} className={repo.overlap.length > 0 ? "home-duet-row overlap" : "home-duet-row"} title={repo.path}>
              {repo.overlap.length > 0 ? (
                <TriangleAlert size={13} aria-hidden="true" className="home-duet-icon" />
              ) : (
                <CloudDownload size={13} aria-hidden="true" className="home-duet-icon" />
              )}
              <span className="home-duet-name">{repo.label}</span>
              <span className="home-duet-count">
                받을 커밋 {counts.pending}
                {repo.upstream ? ` · ${repo.upstream}` : ""}
              </span>
              {latest ? (
                <span className="home-duet-subject" title={`${latest.shortSha} ${latest.subject}`}>
                  {latest.subject}
                </span>
              ) : null}
              {latest ? <span className="home-duet-time">{relativeTime(latest.committedAt)}</span> : null}
              {repo.overlap.length > 0 ? (
                <span className="home-duet-overlap" role="note">
                  겹침: 지금 고치는 {shown}
                  {more}
                </span>
              ) : null}
              {repo.error ? <span className="home-duet-error">{repo.error}</span> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
