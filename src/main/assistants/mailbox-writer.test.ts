import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailText, RELAY_RULES_FILE, type SendMailInput } from "../../shared/assistant-compose";
import { ARCHIVE_FOLDER, MailboxReader } from "./mailbox-reader";
import { MailboxWriter, type MailboxWriterOptions } from "./mailbox-writer";

const NOW = new Date(2026, 11, 16, 15, 30, 12);
const DUET = "2026-12-16-jinmin-to-duet-논문-초안-검토.md";
const DOTS = "2026-12-16-jinmin-to-dots-논문-초안-검토.md";
const input: SendMailInput = { to: ["duet", "dots"], title: "논문 초안 검토", message: "봐 주세요.", urgent: false };
const dotsText = mailText({ group: "20261216-153012", to: "dots", title: input.title, message: input.message, urgent: false });

let box: string;
let enabled: boolean;
let reader: MailboxReader;
beforeEach(async () => {
  box = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-mail-write-"));
  await fs.writeFile(path.join(box, RELAY_RULES_FILE), "# 규칙");
  enabled = true;
  reader = new MailboxReader({ enabled: () => enabled, resolve: async () => box, onChange: () => undefined, now: () => NOW });
  await reader.refresh();
});
afterEach(async () => {
  reader.dispose();
  await fs.rm(box, { recursive: true, force: true });
});

const make = (options: Partial<MailboxWriterOptions> = {}) =>
  new MailboxWriter({ snapshot: () => reader.snapshot(), refresh: () => reader.refresh(), now: () => NOW, ...options });
const text = (file: string) => fs.readFile(path.join(box, file), "utf8");
const mails = async () => (await fs.readdir(box)).filter((file) => file !== RELAY_RULES_FILE).sort();

describe("MailboxWriter", () => {
  it("puts one new mail per assistant and reads the mailbox again", async () => {
    const outcome = await make().send(input);
    expect(outcome).toEqual({
      group: "20261216-153012",
      results: [
        { to: "duet", file: DUET, error: null },
        { to: "dots", file: DOTS, error: null },
      ],
    });
    expect(await text(DOTS)).toBe(dotsText);
    expect(reader.snapshot().mails.map((mail) => mail.taskId).sort()).toEqual(["20261216-153012-dots", "20261216-153012-duet"]);
  });

  it("gives two sends in the same second their own groups", async () => {
    const writer = make();
    const [first, second] = await Promise.all([writer.send(input), writer.send(input)]);
    expect([first.group, second.group]).toEqual(["20261216-153012", "20261216-153013"]);
  });

  it("refuses a folder without the relay rules", async () => {
    await fs.rm(path.join(box, RELAY_RULES_FILE));
    await expect(make().send(input)).rejects.toThrow(/비서들의 우편함이 아닌 것 같습니다/);
    expect(await fs.readdir(box)).toEqual([]);
  });

  it("never makes the folder, and keeps working after a refusal", async () => {
    const writer = make();
    await fs.rm(box, { recursive: true });
    await expect(writer.send(input)).rejects.toThrow(/우편함 폴더를 열 수 없습니다/);
    await expect(fs.stat(box)).rejects.toThrow(/ENOENT/);
    await fs.mkdir(box);
    await fs.writeFile(path.join(box, RELAY_RULES_FILE), "# 규칙");
    expect((await writer.send(input)).results.map((result) => result.error)).toEqual([null, null]);
  });

  it("refuses when the mailbox is not connected", async () => {
    enabled = false;
    await reader.refresh();
    await expect(make().send(input)).rejects.toThrow(/우편함이 연결되지 않았습니다/);
    expect(await mails()).toEqual([]);
  });

  it.each(["", ARCHIVE_FOLDER])("steps past a name already used in the mailbox or its archive (%s)", async (folder) => {
    await fs.mkdir(path.join(box, folder), { recursive: true });
    await fs.writeFile(path.join(box, folder, DUET), "남의 우편");
    const { results } = await make().send({ ...input, to: ["duet"] });
    expect(results).toEqual([{ to: "duet", file: DUET.replace(".md", "-2.md"), error: null }]);
    expect(await text(path.join(folder, DUET))).toBe("남의 우편");
  });

  it("steps past a name that appears while it writes", async () => {
    const writeFile = vi.fn(async (target: string, body: string) => {
      if (path.basename(target) === DUET) await fs.writeFile(target, "먼저 온 우편");
      await fs.writeFile(target, body, { encoding: "utf8", flag: "wx" });
    });
    const { results } = await make({ writeFile }).send({ ...input, to: ["duet"] });
    expect(results).toEqual([{ to: "duet", file: DUET.replace(".md", "-2.md"), error: null }]);
    expect(await text(DUET)).toBe("먼저 온 우편");
  });

  describe("retrying the same group", () => {
    const retry: SendMailInput = { ...input, to: ["dots"], group: "20261216-153012" };

    it("keeps the first day and number after midnight", async () => {
      const outcome = await make({ now: () => new Date(2026, 11, 17, 0, 1) }).send(retry);
      expect(outcome).toEqual({ group: "20261216-153012", results: [{ to: "dots", file: DOTS, error: null }] });
      expect(await text(DOTS)).toContain("task_id: 20261216-153012-dots\n");
      expect(await text(DOTS)).toContain("\ncreated: 2026-12-16\n");
    });

    it.each(["", ARCHIVE_FOLDER])("takes the same mail already there as sent (%s)", async (folder) => {
      await fs.mkdir(path.join(box, folder), { recursive: true });
      await fs.writeFile(path.join(box, folder, DOTS), dotsText);
      const before = await mails();
      expect((await make().send(retry)).results).toEqual([{ to: "dots", file: DOTS, error: null }]);
      expect(await mails()).toEqual(before);
    });

    it.each([
      ["a half-written file", dotsText.slice(0, 40)],
      ["an empty file", ""],
      ["the same number with another body", dotsText.replace("status: pending", "status: in_progress")],
    ])("leaves %s alone and says so", async (_what, body) => {
      await fs.writeFile(path.join(box, DOTS), body);
      expect((await make().send(retry)).results).toEqual([{ to: "dots", file: DOTS, error: "conflict" }]);
      expect(await text(DOTS)).toBe(body);
      expect(await mails()).toEqual([DOTS]);
    });

    it("steps past someone else's mail", async () => {
      await fs.writeFile(path.join(box, DOTS), "---\ntask_id: 20261216-001\nparent_task: 20261216-153012-dots\n---\n");
      expect((await make().send(retry)).results).toEqual([{ to: "dots", file: DOTS.replace(".md", "-2.md"), error: null }]);
    });
  });

  it("reports each assistant on its own and logs no names", async () => {
    const log = vi.fn<(message: string) => void>();
    const writeFile = async (target: string, body: string) => {
      if (target.includes("-to-dots-")) throw Object.assign(new Error(`ENOSPC: write '${target}'`), { code: "ENOSPC" });
      await fs.writeFile(target, body, { encoding: "utf8", flag: "wx" });
    };
    const { results } = await make({ writeFile, log }).send(input);
    expect(results).toEqual([
      { to: "duet", file: DUET, error: null },
      { to: "dots", file: null, error: "failed" },
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    const line = log.mock.calls[0].join(" ");
    expect(line).toContain("ENOSPC");
    expect(line).toContain("1");
    expect(line).not.toMatch(/논문|\.md/);
  });
});
