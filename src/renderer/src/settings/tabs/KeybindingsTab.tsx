import { useEffect, useState } from "react";
import {
  KEYMAP_ACTIONS,
  KEYMAP_CATEGORY_ORDER,
  effectiveAccelerator,
  findConflict,
  isBindableAccelerator,
  normalizeKeyEvent,
  type KeymapAction,
} from "../../keymap";
import type { TabProps } from "./BasicTabs";

/** 기본값과 같은 값은 오버라이드가 아니다 — 지워서 미래의 기본 키맵 변경을 따라가게 한다. */
function withBinding(
  overrides: Record<string, string | null>,
  actionId: string,
  accelerator: string | null,
): Record<string, string | null> {
  const catalog = KEYMAP_ACTIONS.find((candidate) => candidate.id === actionId);
  const next = { ...overrides };
  if (!catalog || accelerator === catalog.defaultAccelerator) delete next[actionId];
  else next[actionId] = accelerator;
  return next;
}

export function KeybindingsTab({ settings, update }: TabProps) {
  const [capturingActionId, setCapturingActionId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ actionId: string; accelerator: string; existing: KeymapAction } | null>(null);

  const applyBinding = (actionId: string, accelerator: string | null) => {
    update({ keybindings: withBinding(settings.keybindings, actionId, accelerator) });
  };

  useEffect(() => {
    if (!capturingActionId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setCapturingActionId(null);
        setNotice(null);
        return;
      }
      const accelerator = normalizeKeyEvent(event);
      if (!accelerator) return; // 수식어 단독 — 계속 기다린다
      if (!isBindableAccelerator(accelerator)) {
        setNotice("수식어 없는 단독 키는 터미널 입력과 충돌합니다 (F1~F12 제외)");
        return; // 계속 캡처
      }
      const existing = findConflict(accelerator, settings.keybindings, capturingActionId);
      if (existing?.fixed) {
        setNotice(`${accelerator}는 ${existing.label}의 고정 키입니다`);
        return;
      }
      setCapturingActionId(null);
      setNotice(null);
      if (existing) {
        setConflict({ actionId: capturingActionId, accelerator, existing });
        return;
      }
      update({ keybindings: withBinding(settings.keybindings, capturingActionId, accelerator) });
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [capturingActionId, settings.keybindings, update]);

  return (
    <>
      <h2>단축키</h2>
      <p className="settings-hint">키를 클릭해 새 조합을 누르세요. 수식어 없는 단독 키는 쓸 수 없습니다.</p>
      {KEYMAP_CATEGORY_ORDER.map((category) => (
        <section key={category} className="settings-section">
          <h3 className="settings-key-category">{category}</h3>
          <div className="settings-group">
            {KEYMAP_ACTIONS.filter((candidate) => candidate.category === category).map((candidate) => {
              const accelerator = effectiveAccelerator(candidate.id, settings.keybindings);
              const capturing = capturingActionId === candidate.id;
              return (
                <div className="settings-row settings-key-row" key={candidate.id}>
                  <span className="settings-key-label">{candidate.label}</span>
                  <span className="settings-key-controls">
                    <span
                      className={`settings-key ${capturing ? "capturing" : ""}`}
                      {...(capturing ? { "data-key-capture": "true" } : {})}
                    >
                      {capturing ? "키를 누르세요…" : (accelerator ?? "없음")}
                    </span>
                    {candidate.fixed ? (
                      <span className="settings-key-fixed">고정</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="text-button compact"
                          onClick={() => {
                            setCapturingActionId(candidate.id);
                            setNotice(null);
                          }}
                        >
                          키 변경
                        </button>
                        <button
                          type="button"
                          className="text-button compact"
                          disabled={settings.keybindings[candidate.id] === undefined}
                          onClick={() => applyBinding(candidate.id, candidate.defaultAccelerator)}
                        >
                          기본값으로
                        </button>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {notice ? (
        <p className="settings-error" role="alert">
          {notice}
        </p>
      ) : null}
      {conflict ? (
        <div className="settings-conflict" role="alertdialog" aria-label="단축키 충돌">
          <p>
            {conflict.accelerator}는 이미 &quot;{conflict.existing.label}&quot;이 사용합니다. 기존 바인딩을 해제할까요?
          </p>
          <div className="confirm-dialog-actions">
            <button type="button" className="text-button" onClick={() => setConflict(null)}>
              취소
            </button>
            <button
              type="button"
              className="text-button primary"
              onClick={() => {
                const cleared = withBinding(settings.keybindings, conflict.existing.id, null);
                update({ keybindings: withBinding(cleared, conflict.actionId, conflict.accelerator) });
                setConflict(null);
              }}
            >
              기존 바인딩 해제
            </button>
          </div>
        </div>
      ) : null}
      <div className="settings-row">
        <span />
        <button type="button" className="text-button compact" onClick={() => update({ keybindings: {} })}>
          모두 초기화
        </button>
      </div>
    </>
  );
}
