import { useEffect, useRef, useState } from "react";
import { isCategoryCode, sortCategoriesByCode } from "@shared/category-code";
import type { AppSettingsPatch, ProjectCategorySetting, ProjectSettings } from "@shared/settings-types";
import { MAX_CATEGORY_NAME_LENGTH, defaultFolderTemplates } from "@shared/settings-types";
import {
  MAX_FOLDER_TEMPLATE_NAME_LENGTH,
  MAX_FOLDER_TEMPLATES,
  parseFolderTemplateLines,
  type ProjectFolderTemplate,
} from "@shared/folder-template";
import { ACCENT_COLOR_COUNT, ACCENT_INDEXES, accentClass } from "@shared/accent-palette";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { isImeComposing } from "../../ime";

/**
 * 구분 목록·기본 구분 편집. 다른 즉시 저장 탭과 달리 목록 자체(순서·존재 여부)가 편집 대상이라
 * `settings.projects`를 그대로 렌더하지 않고 로컬 사본을 든다 — 이 다이얼로그는 저장 왕복 후에도
 * 같은 `settings` prop을 받을 수 있어(테스트가 그렇듯), 화면이 자기 손으로 만든 값을 스스로
 * 신뢰해야 다음 조작(순서 변경 뒤 삭제 등)이 최신 목록을 대상으로 한다. `onChange`가 실제 저장을
 * 맡고, 이 컴포넌트는 "지금 화면이 뭘 보여줄지"만 안다.
 */
export function ProjectsTab({
  projects,
  onChange,
}: {
  projects: ProjectSettings;
  onChange(next: AppSettingsPatch["projects"]): void;
}) {
  const [categories, setCategories] = useState<ProjectCategorySetting[]>(projects.categories);
  // 이름 입력의 타이핑 중 값 — blur까지는 categories(=이미 저장된 값)와 분리해 둔다.
  const [drafts, setDrafts] = useState<string[]>(() => projects.categories.map((category) => category.name));
  const [defaultCategory, setDefaultCategory] = useState(projects.defaultCategory);
  const [pendingFocusIndex, setPendingFocusIndex] = useState<number | null>(null);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (pendingFocusIndex === null) return;
    inputRefs.current[pendingFocusIndex]?.focus();
    setPendingFocusIndex(null);
  }, [pendingFocusIndex]);

  /**
   * 목록을 바꾸는 모든 동작(색·순서·추가·삭제·이름 커밋)이 지나는 한 곳 — 로컬 사본과 드래프트를
   * 함께 새 목록에 맞추고서야 저장을 보낸다.
   *
   * 기본 구분이 살아남으면 목록만 보낸다. 기본 구분이 사라졌는데 `renamedTo`가 있으면(이름 바꾸기가
   * 하필 기본 구분 행이었던 경우) 파서가 조용히 첫 항목으로 되돌리는 놀라움을 피하려고 같은 패치에
   * 새 이름을 함께 보낸다. `renamedTo`가 없으면(삭제) 브리핑 계약대로 목록만 보내고 — 화면과 select만
   * 파서가 낼 결과(첫 항목)에 미리 맞춰 둔다.
   */
  const applyCategories = (next: ProjectCategorySetting[], renamedTo?: string) => {
    setCategories(next);
    setDrafts(next.map((category) => category.name));

    if (next.some((category) => category.name === defaultCategory)) {
      onChange({ categories: next });
      return;
    }
    if (renamedTo !== undefined) {
      setDefaultCategory(renamedTo);
      onChange({ categories: next, defaultCategory: renamedTo });
      return;
    }
    setDefaultCategory(next[0]!.name);
    onChange({ categories: next });
  };

  const changeColor = (index: number, color: number) => {
    applyCategories(categories.map((category, at) => (at === index ? { ...category, color } : category)));
  };

  const moveUp = (index: number) => {
    if (index === 0) return;
    const next = [...categories];
    [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
    applyCategories(next);
  };

  const moveDown = (index: number) => {
    if (index === categories.length - 1) return;
    const next = [...categories];
    [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];
    applyCategories(next);
  };

  const removeCategory = (index: number) => {
    if (categories.length <= 1) return;
    applyCategories(categories.filter((_, at) => at !== index));
  };

  const addCategory = () => {
    const taken = new Set(categories.map((category) => category.name));
    let candidate = "새 구분";
    for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `새 구분 ${suffix}`;
    const color = (categories.length % ACCENT_COLOR_COUNT) + 1;
    const next = [...categories, { name: candidate, color }];
    applyCategories(next);
    setPendingFocusIndex(next.length - 1);
  };

  const commitName = (index: number) => {
    const original = categories[index]!.name;
    const trimmed = (drafts[index] ?? "").trim();
    if (trimmed.length === 0 || trimmed === original) {
      setDrafts((current) => current.map((draft, at) => (at === index ? original : draft)));
      return;
    }
    applyCategories(
      categories.map((category, at) => (at === index ? { ...category, name: trimmed } : category)),
      trimmed,
    );
  };

  const [codeError, setCodeError] = useState<string | null>(null);
  const changeCode = (index: number, raw: string) => {
    const code = raw.trim().toUpperCase();
    setCodeError(null);
    if (code.length > 0 && !isCategoryCode(code)) {
      setCodeError("구분 코드는 영문 대문자 한 글자입니다");
      return;
    }
    if (code.length > 0 && categories.some((category, at) => at !== index && category.code === code)) {
      setCodeError(`코드 ${code}는 이미 다른 구분이 쓰고 있습니다`);
      return;
    }
    applyCategories(
      categories.map((category, at) => {
        if (at !== index) return category;
        const { code: _previous, ...rest } = category;
        return code.length > 0 ? { ...rest, code } : rest;
      }),
    );
  };

  const sortByCode = () => applyCategories(sortCategoriesByCode(categories));

  const changeDefault = (name: string) => {
    setDefaultCategory(name);
    onChange({ defaultCategory: name });
  };

  const changeCategoryTemplate = (index: number, templateId: string) => {
    applyCategories(
      categories.map((category, at) => {
        if (at !== index) return category;
        const { templateId: _previous, ...rest } = category;
        return templateId.length > 0 ? { ...rest, templateId } : rest;
      }),
    );
  };

  const [templates, setTemplates] = useState<ProjectFolderTemplate[]>(projects.folderTemplates);
  // 되돌리기는 같은 id로 내용만 바꾸므로, 편집기의 드래프트를 버리게 key를 함께 바꾼다.
  const [templateGeneration, setTemplateGeneration] = useState(0);

  /** 템플릿이 사라지면 그 템플릿을 기본으로 쓰던 구분도 같은 패치에서 "없음"으로 돌린다. */
  const applyTemplates = (next: ProjectFolderTemplate[]) => {
    setTemplates(next);
    const ids = new Set(next.map((template) => template.id));
    if (!categories.some((category) => category.templateId !== undefined && !ids.has(category.templateId))) {
      onChange({ folderTemplates: next });
      return;
    }
    const nextCategories = categories.map((category) => {
      if (category.templateId === undefined || ids.has(category.templateId)) return category;
      const { templateId: _orphaned, ...rest } = category;
      return rest;
    });
    setCategories(nextCategories);
    onChange({ folderTemplates: next, categories: nextCategories });
  };

  const addTemplate = () => {
    const takenNames = new Set(templates.map((template) => template.name));
    let name = "새 템플릿";
    for (let suffix = 2; takenNames.has(name); suffix += 1) name = `새 템플릿 ${suffix}`;
    const takenIds = new Set(templates.map((template) => template.id));
    let id = `custom-${Date.now().toString(36)}`;
    for (let suffix = 2; takenIds.has(id); suffix += 1) id = `custom-${Date.now().toString(36)}-${suffix}`;
    applyTemplates([...templates, { id, name, folders: [] }]);
  };

  const resetTemplates = () => {
    applyTemplates(defaultFolderTemplates());
    setTemplateGeneration((current) => current + 1);
  };

  return (
    <>
      <h2>프로젝트</h2>
      <h3>구분</h3>
      <p className="settings-hint">
        업무 프로젝트를 나누는 이름과 색입니다. 사이드바, 홈 카드, 상세 페이지에 이 색으로 보입니다.
      </p>
      <div className="settings-category-head" aria-hidden="true">
        <span>코드</span>
        <span>이름</span>
        <span>색</span>
        <span>폴더 템플릿</span>
      </div>
      <ul className="settings-list settings-group" aria-label="구분 목록">
        {categories.map((category, index) => (
          <li key={index} className="settings-row settings-category-row">
            <input
              type="text"
              className="settings-category-code"
              aria-label={`구분 ${index + 1} 코드`}
              maxLength={1}
              value={category.code ?? ""}
              onChange={(event) => changeCode(index, event.target.value)}
            />
            <input
              type="text"
              aria-label={`구분 ${index + 1} 이름`}
              maxLength={MAX_CATEGORY_NAME_LENGTH}
              value={drafts[index] ?? category.name}
              ref={(element) => {
                inputRefs.current[index] = element;
              }}
              onChange={(event) => {
                const value = event.target.value;
                setDrafts((current) => current.map((draft, at) => (at === index ? value : draft)));
              }}
              onBlur={() => commitName(index)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isImeComposing(event)) event.currentTarget.blur();
              }}
            />
            <span role="radiogroup" aria-label={`${category.name} 색`} className="settings-swatches">
              {ACCENT_INDEXES.map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={category.color === n}
                  aria-label={`색 ${n}`}
                  className={`settings-swatch ${accentClass(n)}${category.color === n ? " selected" : ""}`}
                  onClick={() => changeColor(index, n)}
                />
              ))}
            </span>
            <select
              className="settings-category-template"
              aria-label={`${category.name} 폴더 템플릿`}
              title="드라이브 폴더를 만들 때 기본으로 고를 템플릿"
              value={category.templateId ?? ""}
              onChange={(event) => changeCategoryTemplate(index, event.target.value)}
            >
              <option value="">템플릿 없음</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
            <span className="settings-key-controls">
              <button
                type="button"
                className="icon-button"
                aria-label={`${category.name} 위로`}
                title="위로"
                disabled={index === 0}
                onClick={() => moveUp(index)}
              >
                <ArrowUp size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`${category.name} 아래로`}
                title="아래로"
                disabled={index === categories.length - 1}
                onClick={() => moveDown(index)}
              >
                <ArrowDown size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`${category.name} 삭제`}
                title="삭제"
                disabled={categories.length === 1}
                onClick={() => removeCategory(index)}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </span>
          </li>
        ))}
      </ul>
      <div className="settings-row">
        <span />
        <span className="settings-key-controls">
          <button type="button" className="text-button compact" onClick={sortByCode} disabled={!categories.some((category) => category.code)}>
            코드순 정렬
          </button>
          <button type="button" className="text-button compact" onClick={addCategory}>
            구분 추가
          </button>
        </span>
      </div>
      {codeError ? (
        <p className="settings-error" role="alert">
          {codeError}
        </p>
      ) : null}
      <p className="settings-hint">
        코드는 영문 대문자 한 글자이고, 업무 프로젝트와 드라이브 폴더 이름 앞에 붙습니다(<code>R_DOTORI</code>). 구분
        순서대로 알파벳을 고르면 드라이브에서도 같은 순서로 정렬됩니다.
      </p>
      <h3>새 프로젝트</h3>
      <div className="settings-group">
      <div className="settings-row">
        <label htmlFor="settings-default-category">기본 구분</label>
        <select
          id="settings-default-category"
          value={defaultCategory}
          onChange={(event) => changeDefault(event.target.value)}
        >
          {categories.map((category) => (
            <option key={category.name} value={category.name}>
              {category.name}
            </option>
          ))}
        </select>
      </div>
      </div>
      <p className="settings-hint">
        새로 만드는 업무 프로젝트가 받는 구분입니다. 이미 있는 프로젝트의 구분은 바뀌지 않습니다. 목록에서 뺀 구분을
        쓰던 프로젝트는 회색으로 보이고, 상세 페이지에서 다시 고를 수 있습니다.
      </p>
      <h3>드라이브 폴더 템플릿</h3>
      <p className="settings-hint">
        드라이브 폴더를 만들 때 함께 만들 하위 폴더입니다. 한 줄에 하나씩 적고, <code>/</code>로 하위 폴더를 만들 수
        있습니다(<code>02_발표자료/회의록</code>). 템플릿으로 만들면 <code>CLAUDE.md</code>도 함께 생깁니다. 구분마다
        기본 템플릿을 위 목록에서 고릅니다.
      </p>
      <ul className="settings-list" aria-label="폴더 템플릿 목록">
        {templates.map((template, index) => (
          <FolderTemplateEditor
            key={`${templateGeneration}:${template.id}`}
            template={template}
            onChange={(next) => applyTemplates(templates.map((current, at) => (at === index ? next : current)))}
            onRemove={() => applyTemplates(templates.filter((_, at) => at !== index))}
          />
        ))}
      </ul>
      <div className="settings-row">
        <span />
        <span className="settings-key-controls">
          <button type="button" className="text-button compact" onClick={resetTemplates}>
            기본값으로 되돌리기
          </button>
          <button type="button" className="text-button compact" onClick={addTemplate} disabled={templates.length >= MAX_FOLDER_TEMPLATES}>
            템플릿 추가
          </button>
        </span>
      </div>
    </>
  );
}

/**
 * 템플릿 하나. 이름과 폴더 목록은 blur에서 저장한다 — 타이핑 중 값과 저장된 값을 나눠 두는 것은 구분
 * 이름 입력과 같다. 잘못된 줄이 하나라도 있으면 저장하지 않고 줄 번호를 보여 준다.
 */
function FolderTemplateEditor({
  template,
  onChange,
  onRemove,
}: {
  template: ProjectFolderTemplate;
  onChange(next: ProjectFolderTemplate): void;
  onRemove(): void;
}) {
  const [name, setName] = useState(template.name);
  const [text, setText] = useState(template.folders.join("\n"));
  const [errors, setErrors] = useState<string[]>([]);

  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed === template.name) {
      setName(template.name);
      return;
    }
    onChange({ ...template, name: trimmed });
  };

  const commitFolders = () => {
    const parsed = parseFolderTemplateLines(text);
    setErrors(parsed.errors);
    if (parsed.errors.length > 0) return;
    setText(parsed.folders.join("\n"));
    if (parsed.folders.join("\n") === template.folders.join("\n")) return;
    onChange({ ...template, folders: parsed.folders });
  };

  return (
    <li className="settings-folder-template">
      <div className="settings-row">
        <input
          type="text"
          aria-label={`${template.name} 템플릿 이름`}
          maxLength={MAX_FOLDER_TEMPLATE_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposing(event)) event.currentTarget.blur();
          }}
        />
        <button type="button" className="text-button compact" onClick={onRemove}>
          {`${template.name} 템플릿 삭제`}
        </button>
      </div>
      <textarea
        aria-label={`${template.name} 폴더 목록`}
        rows={Math.max(3, text.split("\n").length)}
        spellCheck={false}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commitFolders}
      />
      {errors.length > 0 ? (
        <p className="settings-error" role="alert">
          {errors.join(" · ")}
        </p>
      ) : null}
    </li>
  );
}
