import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const rendererRoot = resolve("src/renderer/src");
const stylesheet = readFileSync(join(rendererRoot, "index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const rules = [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
  selectors!.split(",").map((selector) => ({ selector: selector.replace(/\s+/g, " ").trim(), body: body! })),
);

function ruleBody(selector: string): string {
  const bodies = rules.filter((rule) => rule.selector === selector).map((rule) => rule.body);
  if (bodies.length === 0) throw new Error(`Missing CSS rule: ${selector}`);
  return bodies.join("\n");
}

/**
 * Parents that style the plain buttons inside them, because those are not text buttons: menu items,
 * tabs, list rows, chips and icon strips. A text button carries `.text-button` instead.
 */
const STYLING_PARENTS = [
  // Menus.
  "context-menu",
  "provider-menu",
  // Tabs and segmented switches.
  "git-panel-tabs",
  "home-view-toggle",
  "pr-detail-tabs",
  "quick-open-filters",
  "session-panel-scope",
  "tree-controls",
  // List rows.
  "activity-timeline",
  "cross-pc-panel-others",
  "flow-detail-sessions",
  "new-session-row-actions",
  "prompt-library-list",
  "quick-launch-actions",
  "saved-view-list",
  "settings-search-results",
  // Icon strips and marks.
  "detail-track-header",
  "detail-track-items",
  "pr-annotation-gutter",
  "tag-editor-chip",
  "terminal-search",
  "window-controls",
  // Borderless words inside an error line.
  "action-error",
  "sidebar-failure",
];

/** Components that render only such buttons and leave the parent to whoever uses them. */
const MENU_ITEM_FILES = ["NewSessionMenuItems.tsx", "TerminalContextMenu.tsx", "TitleBar.tsx"];

interface FoundButton {
  at: string;
  file: string;
  className: string | null;
  /** The class names of every element around it, nearest last. */
  parents: string;
  iconOnly: boolean;
}

function desktopButtons(): FoundButton[] {
  const files = readdirSync(rendererRoot, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    // The phone and remote web have their own base button (mobile/core/base.css).
    .filter((file) => file.endsWith(".tsx") && !/\.test\.|^mobile\//.test(file));
  return files.flatMap((file) => {
    const source = ts.createSourceFile(file, readFileSync(join(rendererRoot, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: FoundButton[] = [];
    const visit = (node: ts.Node, parents: string): void => {
      let within = parents;
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = ts.isJsxElement(node) ? node.openingElement : node;
        const className = tag.attributes.properties
          .find((property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === "className")
          ?.initializer?.getText() ?? null;
        if (tag.tagName.getText() === "button") {
          const children = ts.isJsxElement(node) ? node.children.filter((child) => !ts.isJsxText(child) || child.text.trim() !== "") : [];
          found.push({
            at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
            file,
            className,
            parents,
            iconOnly: children.length > 0 && children.every(ts.isJsxSelfClosingElement),
          });
        }
        within = `${parents} ${className ?? ""}`;
      }
      ts.forEachChild(node, (child) => visit(child, within));
    };
    visit(source, "");
    return found;
  });
}

const buttons = desktopButtons();

describe("button contract", () => {
  it("never leaves a button to Chromium's own bevelled look", () => {
    // Zero specificity: every component rule still wins, so this must stay free of size and spacing.
    const net = ruleBody(":where(button)");
    expect(net).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(net).toMatch(/background:\s*var\(--surface-raised\)/);
    expect(net).toMatch(/color:\s*var\(--text\)/);
    expect(net).not.toMatch(/padding|height|radius|font/);
  });

  it("styles the button a file input draws for itself", () => {
    expect(ruleBody("::file-selector-button")).toMatch(/border:\s*1px solid var\(--line\)/);
  });

  it("defines one text button, its two sizes and its states", () => {
    expect(ruleBody(".text-button")).toMatch(/min-height:\s*28px/);
    expect(ruleBody(".text-button.compact")).toMatch(/min-height:\s*24px/);
    expect(ruleBody(".text-button:hover:not(:disabled)")).toMatch(/background:\s*var\(--surface-hover\)/);
    expect(ruleBody(".text-button:disabled")).toMatch(/opacity/);
    expect(ruleBody(".text-button.primary")).toMatch(/border-color:\s*var\(--accent\)/);
    expect(ruleBody(".text-button.danger")).toMatch(/color:\s*var\(--danger-text\)/);
  });

  it("gives every plain button either .text-button or a parent that styles it", () => {
    const bare = buttons.filter(
      ({ className, parents, file }) =>
        className === null &&
        !MENU_ITEM_FILES.includes(file) &&
        !STYLING_PARENTS.some((parent) => new RegExp(`(?<![\\w-])${parent}(?![\\w-])`).test(parents)),
    );
    expect(bare.map(({ at }) => at)).toEqual([]);
  });

  it("keeps .text-button for words, leaving icons to .icon-button", () => {
    const icons = buttons.filter(({ className, iconOnly }) => iconOnly && className?.includes("text-button"));
    expect(icons.map(({ at }) => at)).toEqual([]);
  });

  it("does not grow another text button out of a parent selector", () => {
    const lookalikes = rules
      .filter(({ selector, body }) => / button$/.test(selector) && /border:\s*1px solid var\(--line/.test(body))
      .map(({ selector }) => selector)
      .filter((selector) => !STYLING_PARENTS.some((parent) => selector.includes(`.${parent}`)));
    expect(lookalikes).toEqual([]);
  });

  it("keeps the allowlists free of entries nothing uses", () => {
    const unused = STYLING_PARENTS.filter((parent) => !new RegExp(`\\.${parent}(?![\\w-])[^{}]*button`).test(stylesheet));
    expect(unused).toEqual([]);
    for (const file of MENU_ITEM_FILES) expect(existsSync(join(rendererRoot, file)), file).toBe(true);
  });
});
