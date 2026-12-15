import { useEffect, useState } from "react";
import type { RemoteCatalog } from "@shared/remote-types";
import { AgentIcon } from "../brand-icons";
import { remoteAgent } from "./session-list-model";

interface NewSessionFormProps {
  /** 호스트에 물어 둔 폴더·에이전트 목록. 아직 답이 없으면 null. */
  catalog: RemoteCatalog | null;
  onStart(projectId: string, kind: string): void;
  onCancel(): void;
  /**
   * inline: 원격 PC의 새 세션 대화상자(desk/NewSessionDialog) 안의 폼. sheet: 폰 하단 시트 — 에이전트를 아이콘 버튼으로 고르고 시작
   * 버튼이 꽉 찬다. 취소는 시트 바깥을 누르거나 뒤로가기다.
   */
  variant?: "inline" | "sheet";
}

/**
 * 호스트 PC에 새 세션을 띄우는 폼. 어디서(폴더) 무엇을(에이전트) 돌릴지만 고른다 — 시작 크기는
 * 앱(PhoneApp·DeskApp)이 이 화면에 맞게 어림해 싣고, 열린 뒤에는 다른 세션과 같은 규칙으로 맞춘다.
 */
export function NewSessionForm({ catalog, onStart, onCancel, variant = "inline" }: NewSessionFormProps) {
  const sheet = variant === "sheet";
  const formClass = sheet ? "m-new-session m-new-session-sheet" : "m-new-session";
  const [projectId, setProjectId] = useState("");
  const [kind, setKind] = useState("");

  // 목록이 오면 첫 항목을 골라 둔다. 고른 것이 목록에서 사라졌을 때도 마찬가지다.
  useEffect(() => {
    if (!catalog) return;
    setProjectId((current) => (catalog.projects.some((project) => project.id === current) ? current : (catalog.projects[0]?.id ?? "")));
    setKind((current) => (catalog.agents.some((agent) => agent.id === current) ? current : (catalog.agents[0]?.id ?? "")));
  }, [catalog]);

  if (!catalog) {
    return (
      <form className={formClass} onSubmit={(event) => event.preventDefault()}>
        {sheet ? <h2 className="m-sheet-title">새 세션</h2> : null}
        <p className="m-empty">불러오는 중…</p>
        <div className="m-new-session-actions">
          <button type="button" onClick={onCancel}>
            취소
          </button>
        </div>
      </form>
    );
  }

  const ready = projectId !== "" && kind !== "";

  return (
    <form
      className={formClass}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onStart(projectId, kind);
      }}
    >
      {sheet ? <h2 className="m-sheet-title">새 세션</h2> : null}
      {catalog.projects.length === 0 ? (
        <p className="m-notice">호스트에 등록된 폴더가 없습니다</p>
      ) : (
        <label>
          폴더
          <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {catalog.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {catalog.agents.length === 0 ? (
        <p className="m-notice">호스트에서 실행할 수 있는 에이전트가 없습니다</p>
      ) : sheet ? (
        <div className="m-field">
          <span className="m-field-label">에이전트</span>
          <div className="m-agents" role="radiogroup" aria-label="에이전트">
            {catalog.agents.map((agent) => (
              <button
                type="button"
                key={agent.id}
                role="radio"
                aria-checked={kind === agent.id}
                className="m-agent"
                onClick={() => setKind(agent.id)}
              >
                <AgentIcon agent={remoteAgent({ kind: agent.id })} size={22} />
                <span>{agent.label}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <label>
          에이전트
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            {catalog.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {sheet ? (
        <button type="submit" className="m-primary-button m-start-button" disabled={!ready}>
          시작
        </button>
      ) : (
        <div className="m-new-session-actions">
          <button type="submit" disabled={!ready}>
            시작
          </button>
          <button type="button" onClick={onCancel}>
            취소
          </button>
        </div>
      )}
    </form>
  );
}
