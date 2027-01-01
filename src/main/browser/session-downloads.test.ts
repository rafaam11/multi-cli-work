// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_DOWNLOAD_BYTES, SessionDownloads, safeFileName } from "./session-downloads";

let root: string;
let downloads: SessionDownloads;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mcw-downloads-"));
  downloads = new SessionDownloads(root);
  fs.mkdirSync(downloads.incomingDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** What Chrome does with `allowAndName`: the file lands in the incoming folder under its guid. */
const land = (guid: string, content: string) => fs.writeFileSync(path.join(downloads.incomingDir, guid), content);

describe("safeFileName", () => {
  it("keeps an ordinary name and strips what could leave the folder or upset Windows", () => {
    expect(safeFileName("nook-517715-abc123.json")).toBe("nook-517715-abc123.json");
    expect(safeFileName("보고서 최종.pdf")).toBe("보고서 최종.pdf");
    expect(safeFileName("..\\..\\Startup\\run.bat")).toBe("run.bat");
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName('a<b>:"c|d?*.txt')).toBe("a_b___c_d__.txt");
    expect(safeFileName("  ..  ")).toBe("download");
    expect(safeFileName("")).toBe("download");
    expect(safeFileName("CON")).toBe("_CON");
    expect(safeFileName(`${"x".repeat(300)}.json`).length).toBeLessThanOrEqual(120);
    expect(safeFileName(`${"x".repeat(300)}.json`).endsWith(".json")).toBe(true);
  });
});

describe("SessionDownloads", () => {
  it("moves a finished download into the session's own folder and reports it once", async () => {
    downloads.begin("g1", "session/one", "key.json");
    expect(downloads.list("session/one")).toEqual([{ name: "key.json", path: null, size: 0, state: "receiving" }]);
    land("g1", '{"private_key":"…"}');
    const done = await downloads.progress("g1", "completed", 21);
    const expected = path.join(root, "session_one", "key.json");
    expect(done).toEqual({ sessionId: "session/one", file: { name: "key.json", path: expected, size: 21, state: "done" } });
    expect(fs.readFileSync(expected, "utf8")).toBe('{"private_key":"…"}');
    expect(fs.existsSync(path.join(downloads.incomingDir, "g1"))).toBe(false);

    expect(downloads.takeNew("session/one")).toEqual([{ name: "key.json", path: expected, size: 21, state: "done" }]);
    expect(downloads.takeNew("session/one")).toEqual([]);
    expect(downloads.list("session/one")).toHaveLength(1);
    expect(downloads.list("other")).toEqual([]);
  });

  it("does not overwrite a file of the same name", async () => {
    for (const guid of ["g1", "g2", "g3"]) {
      downloads.begin(guid, "s", "report.pdf");
      land(guid, guid);
      await downloads.progress(guid, "completed", 2);
    }
    expect(downloads.list("s").map((file) => file.name)).toEqual(["report.pdf", "report (2).pdf", "report (3).pdf"]);
    expect(fs.readFileSync(path.join(root, "s", "report (3).pdf"), "utf8")).toBe("g3");
  });

  it("keeps both files when two of the same name finish at the same moment", async () => {
    for (const guid of ["g1", "g2"]) {
      downloads.begin(guid, "s", "r.csv");
      land(guid, guid);
    }
    const done = await Promise.all([downloads.progress("g1", "completed", 2), downloads.progress("g2", "completed", 2)]);
    const paths = done.map((outcome) => (outcome && outcome !== "too-big" ? outcome.file.path! : ""));
    expect(new Set(paths).size).toBe(2);
    expect(paths.map((file) => fs.readFileSync(file, "utf8")).sort()).toEqual(["g1", "g2"]);
  });

  it("lists files left in the session's folder by an earlier run", async () => {
    fs.mkdirSync(downloads.dirOf("s"), { recursive: true });
    fs.writeFileSync(path.join(downloads.dirOf("s"), "old.json"), "12345");
    expect(await downloads.listWithDisk("s")).toEqual([{ name: "old.json", path: path.join(downloads.dirOf("s"), "old.json"), size: 5, state: "done" }]);
    expect(await downloads.listWithDisk("nobody")).toEqual([]);
  });

  it("reports an oversize download once, and hands back what to cancel when a session goes", async () => {
    downloads.begin("g1", "s", "huge.bin");
    downloads.begin("g2", "s", "more.bin");
    expect(await downloads.progress("g1", "inProgress", MAX_DOWNLOAD_BYTES + 1)).toBe("too-big");
    expect(await downloads.progress("g1", "inProgress", MAX_DOWNLOAD_BYTES + 2)).toBeNull();
    expect(await downloads.forget("s")).toEqual(["g2"]);
    downloads.begin("g3", "t", "x.bin");
    downloads.failReceiving();
    expect(downloads.list("t")).toEqual([{ name: "x.bin", path: null, size: 0, state: "failed" }]);
  });

  it("marks a cancelled download failed and leaves nothing behind", async () => {
    downloads.begin("g1", "s", "big.iso");
    land("g1", "partial");
    expect(await downloads.progress("g1", "canceled", 7)).toBeNull();
    expect(downloads.list("s")).toEqual([{ name: "big.iso", path: null, size: 7, state: "failed" }]);
    expect(fs.existsSync(path.join(downloads.incomingDir, "g1"))).toBe(false);
    expect(downloads.takeNew("s")).toEqual([]);
  });

  it("says when a download has grown past the limit, and ignores ones it was never told about", async () => {
    downloads.begin("g1", "s", "huge.bin");
    expect(await downloads.progress("g1", "inProgress", MAX_DOWNLOAD_BYTES + 1)).toBe("too-big");
    expect(downloads.sessionOf("g1")).toBe("s");
    expect(await downloads.progress("unknown", "completed", 1)).toBeNull();
    expect(downloads.owns("g1")).toBe(true);
    expect(downloads.owns("unknown")).toBe(false);
  });

  it("removes a session's files when the session is forgotten", async () => {
    downloads.begin("g1", "s", "a.txt");
    land("g1", "a");
    await downloads.progress("g1", "completed", 1);
    expect(downloads.dirOf("s")).toBe(path.join(root, "s"));
    await downloads.forget("s");
    expect(fs.existsSync(path.join(root, "s"))).toBe(false);
    expect(downloads.list("s")).toEqual([]);
  });
});
