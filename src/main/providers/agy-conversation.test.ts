// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agyWorkspaceUris, findAgyConversation, parseAgyExitConversationId, readAgyConversationLink } from "./agy-conversation";

const ID = "7329149a-9d3c-4427-9db2-3e20316397e4";
const OTHER = "11111111-2222-4333-8444-555555555555";

describe("parseAgyExitConversationId", () => {
  it("reads the resume command agy prints on exit, through terminal escapes", () => {
    const output = `pong\r\n\u001b[2mResume with -c (or command below):\u001b[22m\r\n\u001b[1magy --conversation=${ID}\u001b[22m\r\n`;
    expect(parseAgyExitConversationId(output)).toBe(ID);
  });

  it("takes the last footer when a resumed session exits again", () => {
    expect(parseAgyExitConversationId(`agy --conversation=${OTHER}\nmore output\nagy --conversation=${ID}\n`)).toBe(ID);
  });

  it("finds nothing in output without a footer", () => {
    expect(parseAgyExitConversationId("agy --conversation=not-a-uuid\n> hello")).toBeNull();
  });
});

describe("readAgyConversationLink", () => {
  it("reads the conversation the plugin wrote for this session since it launched", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-agy-link-"));
    try {
      await fs.writeFile(path.join(dir, "session-1.json"), JSON.stringify({ conversationId: ID.toUpperCase(), generation: "g", at: "t" }));
      expect(await readAgyConversationLink(dir, "session-1", Date.now() - 1_000)).toBe(ID);
      // Written before this launch: the conversation of an earlier run, not necessarily this one.
      expect(await readAgyConversationLink(dir, "session-1", Date.now() + 60_000)).toBeNull();
      expect(await readAgyConversationLink(dir, "session-2", 0)).toBeNull();
      expect(await readAgyConversationLink(dir, "../session-1", 0)).toBeNull();
      await fs.writeFile(path.join(dir, "session-3.json"), JSON.stringify({ conversationId: "not-a-uuid" }));
      expect(await readAgyConversationLink(dir, "session-3", 0)).toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("agyWorkspaceUris", () => {
  it("spells the folder the ways agy may have written it", () => {
    expect(agyWorkspaceUris("C:\\dev\\내 폴더", "win32")).toEqual(
      expect.arrayContaining([
        "file:///C:/dev/%EB%82%B4%20%ED%8F%B4%EB%8D%94",
        "file:///C:/dev/내 폴더",
        "file:///c:/dev/내 폴더",
      ]),
    );
    expect(agyWorkspaceUris("/home/me/work", "linux")).toContain("file:///home/me/work");
  });
});

describe("findAgyConversation", () => {
  let dir: string;
  const cwd = "C:\\dev\\project";
  const since = Date.parse("2026-12-19T05:00:00.000Z");

  async function conversation(id: string, workspace: string, mtime: number): Promise<void> {
    const file = path.join(dir, `${id}.db`);
    // A protobuf string field in a SQLite page: tag, length, bytes — then the next field's tag, which
    // agy was seen writing as a printable `z` right after the folder.
    const uri = Buffer.from(workspace, "utf8");
    await fs.writeFile(file, Buffer.concat([Buffer.from([0, 1, 0x0a, uri.length]), uri, Buffer.from("z\u0002", "latin1"), Buffer.alloc(64)]));
    await fs.utimes(file, mtime / 1000, mtime / 1000);
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-conv-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("claims the one conversation written in this folder since the launch", async () => {
    await conversation(ID, "file:///C:/dev/project", since + 5_000);
    await conversation(OTHER, "file:///C:/dev/elsewhere", since + 6_000);
    expect(await findAgyConversation({ dir, cwd, since, claimed: new Set(), platform: "win32" })).toBe(ID);
  });

  it("does not take a folder whose path only starts with this one", async () => {
    await conversation(ID, "file:///C:/dev/project-two", since + 5_000);
    expect(await findAgyConversation({ dir, cwd, since, claimed: new Set(), platform: "win32" })).toBeNull();
  });

  it("skips conversations older than the launch or claimed by another session", async () => {
    await conversation(ID, "file:///C:/dev/project", since - 60_000);
    await conversation(OTHER, "file:///C:/dev/project", since + 5_000);
    expect(await findAgyConversation({ dir, cwd, since, claimed: new Set([OTHER]), platform: "win32" })).toBeNull();
  });

  it("refuses to guess between two new conversations in the same folder", async () => {
    await conversation(ID, "file:///C:/dev/project", since + 5_000);
    await conversation(OTHER, "file:///C:/dev/project", since + 6_000);
    expect(await findAgyConversation({ dir, cwd, since, claimed: new Set(), platform: "win32" })).toBeNull();
  });

  it("finds nothing when agy has no conversations folder yet", async () => {
    expect(await findAgyConversation({ dir: path.join(dir, "missing"), cwd, since, claimed: new Set(), platform: "win32" })).toBeNull();
  });
});
