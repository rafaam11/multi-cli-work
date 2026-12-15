import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSystemMap, SystemMapReader } from "./map-reader";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-system-map-"));
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

async function write(relative: string, head: string): Promise<void> {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `---\nnote_type: system\n${head}\n---\n`);
}

describe("resolveSystemMap", () => {
  it("finds the notes one folder below the Drive root, and only in the installed app", async () => {
    await write("vault/Wiki/systems/a.md", "title: A\nreads: []");
    const found = path.join(root, "vault", "Wiki", "systems");
    const input = { env: {}, isPackaged: true, driveRoot: root };
    expect(await resolveSystemMap(input)).toBe(found);
    expect(await resolveSystemMap({ ...input, isPackaged: false })).toBeNull();
    expect(await resolveSystemMap({ ...input, env: { MULTI_CLI_WORK_USER_DATA: root } })).toBeNull();
    expect(await resolveSystemMap({ ...input, driveRoot: null })).toBeNull();
    expect(await resolveSystemMap({ env: { MULTI_CLI_WORK_SYSTEM_MAP: found }, isPackaged: false, driveRoot: null })).toBe(found);
    expect(await resolveSystemMap({ ...input, env: { MULTI_CLI_WORK_SYSTEM_MAP: path.join(root, "gone") } })).toBeNull();
  });
});

describe("SystemMapReader", () => {
  it("reads the services and the devices, and drops links to notes that are not on the map", async () => {
    await write("a.md", 'title: A\nkind: app\nreads: ["[[systems/b|B]]", "[[systems/gone|없음]]", "[[systems/a|A]]"]');
    await write("b.md", "title: B\nkind: storage\nreads: []");
    await write("devices/pc.md", 'title: PC\nkind: device\nruns: ["[[systems/a|A]]"]');
    await fs.writeFile(path.join(root, "_지도.md"), "---\nnote_type: system-map\n---\n");
    await fs.writeFile(path.join(root, "desktop.ini"), "");
    const reader = new SystemMapReader(async () => root);
    const { state, nodes } = await reader.read();
    expect(state).toBe("ready");
    expect(nodes.map((node) => [node.id, node.reads, node.runs])).toEqual([
      ["a", ["b"], []],
      ["b", [], []],
      ["pc", [], ["a"]],
    ]);
    expect(reader.pathOf("pc")).toBe(path.join(root, "devices", "pc.md"));
    expect(reader.pathOf("../a")).toBeNull();
  });

  it("is missing without a folder or without a single service in it", async () => {
    expect((await new SystemMapReader(async () => null).read()).state).toBe("missing");
    expect((await new SystemMapReader(async () => root).read()).state).toBe("missing");
  });
});
