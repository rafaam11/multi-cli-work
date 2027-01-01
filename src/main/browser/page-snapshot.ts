/**
 * The scripts the app runs inside a page through CDP. They are plain source strings, not compiled
 * functions: the page is a sandboxed, untrusted world with no preload, and a bundler's helpers would
 * not exist there. Everything the agent needs is asked for with `Runtime.evaluate` and comes back as
 * JSON.
 *
 * A snapshot is a short outline of what a person would see — text, headings, and every element that
 * can be operated, numbered. The numbers index `window.__mcwRefs`, which `locate` reads back, so a
 * click names an element without a selector. A page can tamper with that array; all that buys it is
 * a click landing somewhere else on its own page.
 *
 * The page source below must not contain backticks or `${`.
 */

export const SNAPSHOT_MAX_CHARS = 20_000;

const SNAPSHOT_SOURCE = String.raw`function (selector, maxChars, mainOnly, from) {
  var root = selector ? document.querySelector(selector) : document.body;
  if (!root) return { error: "selector와 맞는 요소가 없습니다: " + selector };
  var note = null;
  if (!selector && mainOnly) {
    // The first one that is on screen: some pages keep a hidden <main> for another view.
    var region = Array.from(document.querySelectorAll("main, [role=main]")).filter(function (candidate) {
      var rect = candidate.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })[0];
    if (region) root = region;
    else note = "이 페이지에는 본문 영역(main)이 없어 전체를 돌려줍니다.";
  }
  var count = 0;
  var next = null;
  var refs = [];
  var lines = [];
  var size = 0;
  var truncated = false;
  var inline = "";
  var SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK"]);
  var ROLES = new Set(["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "switch", "option", "combobox", "textbox", "searchbox", "slider", "treeitem"]);
  function clean(text, limit) {
    var flat = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    return flat.length > limit ? flat.slice(0, limit) + "…" : flat;
  }
  // Every line is counted, and every element numbered, whether or not its line is returned:
  // a later call that continues from "next" must see the same numbers.
  function push(line) {
    if (!line) return;
    var index = count;
    count += 1;
    if (index < from || truncated) return;
    if (size + line.length + 1 > maxChars) { truncated = true; next = index; return; }
    lines.push(line);
    size += line.length + 1;
  }
  function flush() {
    var text = clean(inline, 2000);
    inline = "";
    if (text) push(text);
  }
  function visible(element, style) {
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (style.display === "contents") return true;
    var rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 || element.childElementCount > 0;
  }
  function interactive(element, style) {
    var tag = element.tagName;
    var role = element.getAttribute("role");
    if (tag === "A" && element.hasAttribute("href")) return "link";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "INPUT") {
      if (element.type === "hidden") return null;
      return ["button", "submit", "reset", "image"].indexOf(element.type) >= 0 ? "button" : "input(" + element.type + ")";
    }
    if (tag === "SELECT") return "select";
    if (tag === "TEXTAREA") return "textarea";
    if (role && ROLES.has(role)) return role;
    if (element.isContentEditable && !(element.parentElement && element.parentElement.isContentEditable)) return "editable";
    if (element.hasAttribute("onclick")) return "clickable";
    if (element.hasAttribute("tabindex") && element.getAttribute("tabindex") !== "-1" && style.cursor === "pointer") return "clickable";
    return null;
  }
  function describe(element, kind) {
    var field = kind.indexOf("input") === 0 || kind === "textarea" || kind === "select";
    var image = element.querySelector("img[alt]");
    var label =
      element.getAttribute("aria-label") ||
      (element.labels && element.labels[0] ? element.labels[0].innerText : "") ||
      (field ? "" : element.innerText) ||
      element.getAttribute("title") ||
      element.getAttribute("alt") ||
      (image ? image.getAttribute("alt") : "") ||
      (kind === "button" ? element.value : "");
    var parts = ["[" + refs.length + "] " + kind];
    var name = clean(label, 100);
    if (name) parts.push(JSON.stringify(name));
    if (kind.indexOf("input") === 0 || kind === "textarea") {
      if (element.name) parts.push("name=" + element.name);
      if (element.placeholder) parts.push("placeholder=" + JSON.stringify(clean(element.placeholder, 60)));
      if (element.type === "checkbox" || element.type === "radio") parts.push(element.checked ? "checked" : "unchecked");
      else if (element.type !== "password" && element.value) parts.push("value=" + JSON.stringify(clean(element.value, 80)));
    }
    if (kind === "select") {
      var chosen = element.selectedOptions[0];
      parts.push("value=" + JSON.stringify(clean(chosen ? chosen.text : "", 60)));
      parts.push("options=" + JSON.stringify(Array.from(element.options).slice(0, 20).map(function (option) { return clean(option.text, 40); })));
    }
    if (kind === "link") {
      var href = element.getAttribute("href") || "";
      if (href && href.indexOf("javascript:") !== 0) parts.push("→ " + clean(href, 120));
    }
    if (tagIsNot(element, "INPUT")) {
      var state = element.getAttribute("aria-checked") || element.getAttribute("aria-selected") || element.getAttribute("aria-expanded");
      if (state) parts.push("state=" + state);
    }
    if (element.disabled || element.getAttribute("aria-disabled") === "true") parts.push("disabled");
    return parts.join(" ");
  }
  function tagIsNot(element, tag) { return element.tagName !== tag; }
  function walk(node) {
    if (node.nodeType === 3) { inline += node.nodeValue || ""; return; }
    if (node.nodeType !== 1) return;
    var element = node;
    if (SKIP.has(element.tagName) || element.getAttribute("aria-hidden") === "true") return;
    var style = getComputedStyle(element);
    if (!visible(element, style)) return;
    var kind = interactive(element, style);
    if (kind) {
      flush();
      push(describe(element, kind));
      refs.push(element);
      return;
    }
    if (element.tagName === "IFRAME") {
      flush();
      push("(iframe " + clean(element.getAttribute("src"), 120) + " — 내용은 여기에 나오지 않는다)");
      return;
    }
    if (element.tagName === "IMG") {
      var alt = clean(element.getAttribute("alt"), 80);
      if (alt) inline += " [그림: " + alt + "] ";
      return;
    }
    if (element.tagName === "BR") { flush(); return; }
    var block = style.display.indexOf("inline") !== 0;
    if (block) flush();
    var heading = /^H([1-6])$/.exec(element.tagName);
    var children = Array.from((element.shadowRoot || element).childNodes);
    for (var index = 0; index < children.length; index += 1) walk(children[index]);
    if (heading) {
      var text = clean(inline, 300);
      inline = "";
      if (text) push("#".repeat(Number(heading[1])) + " " + text);
    } else if (block) flush();
  }
  walk(root);
  flush();
  window.__mcwRefs = refs;
  return {
    url: location.href,
    title: document.title,
    scroll: Math.round(scrollY) + "/" + Math.max(0, Math.round(document.documentElement.scrollHeight - innerHeight)),
    elements: refs.length,
    truncated: truncated,
    lines: count,
    next: next === null ? undefined : next,
    note: note === null ? undefined : note,
    outline: lines.join("\n")
  };
}`;

const LOCATE_SOURCE = String.raw`function (ref) {
  var element = window.__mcwRefs && window.__mcwRefs[ref];
  if (!element || !element.isConnected) return { error: "[" + ref + "] 요소가 더는 없습니다. browser_snapshot을 다시 받으세요." };
  element.scrollIntoView({ block: "center", inline: "center" });
  var rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return { error: "[" + ref + "] 요소가 화면에 보이지 않습니다." };
  var x = Math.min(Math.max(rect.x + rect.width / 2, 1), innerWidth - 1);
  var y = Math.min(Math.max(rect.y + rect.height / 2, 1), innerHeight - 1);
  var top = document.elementFromPoint(x, y);
  var result = { x: x, y: y, tag: element.tagName.toLowerCase() };
  if (top && top !== element && !element.contains(top) && !top.contains(element)) {
    result.coveredBy = top.tagName.toLowerCase() + (top.id ? "#" + top.id : "");
  }
  return result;
}`;

const FOCUS_SOURCE = String.raw`function (ref, clear) {
  var element = window.__mcwRefs && window.__mcwRefs[ref];
  if (!element || !element.isConnected) return { error: "[" + ref + "] 요소가 더는 없습니다. browser_snapshot을 다시 받으세요." };
  element.scrollIntoView({ block: "center", inline: "center" });
  element.focus();
  if (document.activeElement !== element && !element.contains(document.activeElement)) return { error: "[" + ref + "] 요소는 글을 받을 수 없습니다." };
  if (clear) {
    if (typeof element.select === "function") element.select();
    else if (element.isContentEditable) document.getSelection().selectAllChildren(element);
  }
  return { ok: true };
}`;

const call = (source: string, ...args: unknown[]) => `(${source})(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;

export interface SnapshotOptions {
  /** Only the page's main region (`main`, then `[role=main]`), when no selector is given. */
  main: boolean;
  /** The line to start from: the `next` of an outline that was cut. */
  from: number;
}

export const snapshotExpression = (selector: string | null, options: SnapshotOptions = { main: false, from: 0 }, maxChars = SNAPSHOT_MAX_CHARS) =>
  call(SNAPSHOT_SOURCE, selector, maxChars, options.main, options.from);
export const locateExpression = (ref: number) => call(LOCATE_SOURCE, ref);
export const focusForTypingExpression = (ref: number, clear: boolean) => call(FOCUS_SOURCE, ref, clear);
