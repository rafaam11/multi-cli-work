// @vitest-environment node
// harness-manager cli-settings 테스트 중 TOML 패치 케이스만 옮겼다. 나머지는 옮기지 않은 작업대 서비스(편집·적용)를 거친다.
import { expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import { patchTomlValues } from "./toml.js";
it("preserves TOML comments, root lists, quoted keys and multiline strings", () => {
  const original = '# private\nmodel="old" # retain\n[features]\nweb_search_request = true\n';
  const next = patchTomlValues(original, [{ provider: "codex", path: ["model"], operation: "set", value: "new\nline" }, { provider: "codex", path: ["notify"], operation: "set", value: ["my-tool", "arg"] }, { provider: "codex", path: ["plugins", "plugin.with.dots@market", "enabled"], operation: "set", value: false }]);
  expect(parseToml(next).model).toBe("new\nline"); expect(parseToml(next).notify).toEqual(["my-tool", "arg"]); expect(next).toContain('# retain'); expect(next).toContain('web_search_request = true');
});

it("replaces array tables and removes a managed table without serializing other sections", () => {
  const original = '# keep\n[[agents.extra]]\nname="first"\n[[agents.extra]]\nname="second"\n[unrelated]\nx=2 # untouched\n';
  const next = patchTomlValues(original, [{ provider: "codex", path: ["agents", "extra"], operation: "set", value: [{ name: "third" }] }]);
  expect((parseToml(next).agents as any).extra).toEqual([{ name: "third" }]); expect(next).toContain('x=2 # untouched');
  const removed = patchTomlValues(next, [{ provider: "codex", path: ["agents", "extra"], operation: "remove" }]); expect((parseToml(removed).agents as any)?.extra).toBeUndefined();
});

it("edits keys inside inline TOML tables without losing adjacent entries", () => {
  const initial = 'features = { a=true, b=false } # keep\n';
  const changed = patchTomlValues(initial, [{ provider: "codex", path: ["features", "a"], operation: "set", value: false }]);
  expect(changed).toContain('b=false');
  const removed = patchTomlValues(changed, [{ provider: "codex", path: ["features", "a"], operation: "remove" }]);
  expect((parseToml(removed).features as any)).toEqual({ b: false }); expect(removed).toContain('# keep');
});
