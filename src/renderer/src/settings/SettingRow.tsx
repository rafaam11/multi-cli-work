import type { ReactNode } from "react";

/**
 * 설정 한 줄의 모양을 한곳에서 정한다: 짧은 라벨, 그 아래 작은 설명 한 줄, 오른쪽에 컨트롤.
 * 라벨에 설명을 붙여 쓰지 않는다 — 라벨은 무엇인지만 말하고, 왜·언제는 `hint`와 `when`이 맡는다.
 */
interface RowCopy {
  label: string;
  /** 라벨 아래 한 줄. 켜면 무슨 일이 생기는지처럼 라벨만으로 알 수 없는 것만 적는다. */
  hint?: ReactNode;
  /** 바꾼 값이 언제 먹는지("새 세션부터"). 즉시 적용이면 적지 않는다. */
  when?: string;
}

interface SettingRowProps extends RowCopy {
  /** 컨트롤의 id. 있으면 라벨이 그 컨트롤을 가리키고, 설정 검색이 이 줄로 온다. */
  htmlFor?: string;
  children: ReactNode;
}

export const hintId = (id: string): string => `${id}-hint`;

export function SettingRow({ label, hint, when, htmlFor, children }: SettingRowProps) {
  return (
    <div className="settings-row" data-setting={htmlFor}>
      <span className="settings-row-copy">
        <span className="settings-row-title">
          {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span className="settings-row-label">{label}</span>}
          {when ? <span className="settings-when">{when}</span> : null}
        </span>
        {hint ? (
          <span className="settings-row-hint" id={htmlFor ? hintId(htmlFor) : undefined}>
            {hint}
          </span>
        ) : null}
      </span>
      <span className="settings-row-control">{children}</span>
    </div>
  );
}

/** 탭 안의 한 묶음. 제목 아래 줄들이 한 상자에 선으로 나뉘어 선다. */
export function SettingSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h3>{title}</h3>
      {hint ? <p className="settings-hint">{hint}</p> : null}
      <div className="settings-group">{children}</div>
    </section>
  );
}

interface ToggleRowProps extends RowCopy {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange(next: boolean): void;
}

export function ToggleRow({ id, checked, disabled, onChange, ...copy }: ToggleRowProps) {
  return (
    <SettingRow {...copy} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-describedby={copy.hint ? hintId(id) : undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
    </SettingRow>
  );
}

interface SelectRowProps<T extends string> extends RowCopy {
  id: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange(next: T): void;
}

export function SelectRow<T extends string>({ id, value, options, onChange, ...copy }: SelectRowProps<T>) {
  return (
    <SettingRow {...copy} htmlFor={id}>
      <select
        id={id}
        value={value}
        aria-describedby={copy.hint ? hintId(id) : undefined}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </SettingRow>
  );
}

interface NumberRowProps extends RowCopy {
  id: string;
  value: number;
  range: { min: number; max: number };
  step: number;
  /** 범위 안의 수일 때만 불린다. 범위 밖 값은 입력칸에만 남고 저장되지 않는다. */
  onChange(next: number): void;
}

export function NumberRow({ id, value, range, step, onChange, ...copy }: NumberRowProps) {
  return (
    <SettingRow {...copy} htmlFor={id}>
      <input
        id={id}
        type="number"
        min={range.min}
        max={range.max}
        step={step}
        defaultValue={value}
        aria-describedby={copy.hint ? hintId(id) : undefined}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next) && next >= range.min && next <= range.max) onChange(next);
        }}
      />
    </SettingRow>
  );
}
