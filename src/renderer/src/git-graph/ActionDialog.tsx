import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { GitGraphAction } from "@shared/git-graph-types";
import { changesFiles, type ActionRequest, type RequestField, type RequestValues } from "./graph-requests";

interface ActionDialogProps {
  request: ActionRequest;
  /** 이 폴더에서 지금 작업 중인 세션들. */
  sessions: readonly string[];
  busy: boolean;
  /** 앞서 누른 것이 실패한 까닭. 이름만 고쳐 다시 누를 수 있게 창은 그대로 둔다. */
  error: string | null;
  onSubmit(action: GitGraphAction): void;
  onCancel(): void;
}

function Field({ field, value, autoFocus, onChange }: { field: RequestField; value: string | boolean; autoFocus: boolean; onChange(value: string | boolean): void }) {
  switch (field.kind) {
    case "text":
      return (
        <label className="gg-field">
          <span>{field.label}</span>
          {field.multiline ? (
            <textarea className="text-field" rows={3} value={String(value)} onChange={(event) => onChange(event.target.value)} />
          ) : (
            <input
              className="text-field"
              type="text"
              spellCheck={false}
              value={String(value)}
              placeholder={field.placeholder}
              autoFocus={autoFocus}
              onFocus={(event) => event.target.select()}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
        </label>
      );
    case "check":
      return (
        <label className="gg-check">
          <input type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} />
          <span>
            {field.label}
            {field.hint ? <small>{field.hint}</small> : null}
          </span>
        </label>
      );
    case "choice":
      return (
        <fieldset className="gg-choices">
          <legend>{field.label}</legend>
          {field.options.map((option) => (
            <label key={option.value} className="gg-check">
              <input type="radio" name={field.id} checked={value === option.value} onChange={() => onChange(option.value)} />
              <span>
                {option.label}
                {option.hint ? <small>{option.hint}</small> : null}
              </span>
            </label>
          ))}
        </fieldset>
      );
  }
}

export function ActionDialog({ request, sessions, busy, error, onSubmit, onCancel }: ActionDialogProps) {
  const [values, setValues] = useState<RequestValues>(() =>
    Object.fromEntries(request.fields.map((field) => [field.id, field.initial])),
  );
  const incomplete = request.fields.some(
    (field) => field.kind === "text" && !field.optional && String(values[field.id] ?? "").trim() === "",
  );
  const firstText = request.fields.find((field) => field.kind === "text")?.id;
  const disturbs = sessions.length > 0 && changesFiles(request.action(values));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!incomplete && !busy) onSubmit(request.action(values));
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !busy) onCancel();
      }}
    >
      <form className="confirm-dialog gg-dialog" role="dialog" aria-modal="true" aria-label={request.title} onSubmit={submit}>
        <h2>{request.title}</h2>
        {request.message ? <p className="confirm-dialog-message">{request.message}</p> : null}
        {request.fields.map((field) => (
          <Field
            key={field.id}
            field={field}
            value={values[field.id]!}
            autoFocus={field.id === firstText}
            onChange={(value) => setValues((previous) => ({ ...previous, [field.id]: value }))}
          />
        ))}
        {disturbs ? (
          <p className="gg-dialog-note gg-dialog-warning" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              이 폴더에서 {sessions.slice(0, 3).join(", ")}
              {sessions.length > 3 ? ` 외 ${sessions.length - 3}개` : ""} 세션이 작업 중입니다. 작업하던 파일이 바뀔 수 있습니다.
            </span>
          </p>
        ) : null}
        {error ? (
          <p className="gg-dialog-note gg-dialog-error" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{error}</span>
          </p>
        ) : null}
        <footer className="confirm-dialog-actions">
          <button type="button" className="text-button" onClick={onCancel} disabled={busy}>
            취소
          </button>
          <button
            type="submit"
            className={request.danger ? "text-button danger" : "text-button primary"}
            autoFocus={firstText === undefined}
            disabled={busy || incomplete}
          >
            {busy ? <LoaderCircle size={13} className="spin" /> : null}
            {request.confirmLabel}
          </button>
        </footer>
      </form>
    </div>
  );
}
