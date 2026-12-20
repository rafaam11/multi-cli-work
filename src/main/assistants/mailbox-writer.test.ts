import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailText, RELAY_RULES_FILE, SHARED_NOTE, type SendMailInput } from "../../shared/assistant-compose";
import { isSharedMail } from "../../shared/assistant-rooms";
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

  describe("speaking on in a room", () => {
    const ROOM = "20261216-153012";
    const NEXT = "20261216-160000";
    const later = () => new Date(2026, 11, 16, 16, 0, 0);
    const more: SendMailInput = { ...input, message: "둘째 장만 다시 봐 주세요.", room: ROOM };
    const DUET_2 = DUET.replace(".md", "-2.md");
    const DOTS_2 = DOTS.replace(".md", "-2.md");

    const answer = async (from: "duet" | "dots", parent: string, topic: string) => {
      const file = `2026-12-16-${from}-to-jinmin-${topic}.md`;
      const head = ["---", `task_id: ${from}-${topic}`, `parent_task: ${parent}`, `from: ${from}`, "to: jinmin", "status: completed", "created: 2026-12-16", "---"];
      await fs.writeFile(path.join(box, file), [...head, "", "# 요청 사항", "읽었습니다.", ""].join("\n"));
      await reader.refresh();
      return file;
    };
    const failingOn = (name: string) => vi.fn(async (target: string, body: string) => {
      if (target.includes(name)) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      await fs.writeFile(target, body, { encoding: "utf8", flag: "wx" });
    });

    it("names each assistant's own first mail and keeps the others' answers out", async () => {
      await make().send(input);
      const fromDuet = await answer("duet", `${ROOM}-duet`, "듀엣-의견");
      const fromDots = await answer("dots", `${ROOM}-dots`, "닷츠-의견");

      const outcome = await make({ now: later }).send(more);
      expect(outcome).toEqual({
        group: NEXT,
        results: [{ to: "duet", file: DUET_2, error: null }, { to: "dots", file: DOTS_2, error: null }],
      });
      const [duet, dots] = [await text(DUET_2), await text(DOTS_2)];
      expect(duet).toContain(`\ntask_id: ${NEXT}-duet\n`);
      expect(duet).toContain(`\nparent_task: ${ROOM}-duet\n`);
      expect(dots).toContain(`\ntask_id: ${NEXT}-dots\n`);
      expect(dots).toContain(`\nparent_task: ${ROOM}-dots\n`);
      expect(duet).toContain(`${DUET}\n${fromDuet}\n`);
      expect(dots).toContain(`${DOTS}\n${fromDots}\n`);
      expect(duet).not.toMatch(/dots|닷츠/);
      expect(dots).not.toMatch(/duet|듀엣/);
    });

    it("names the whole room, others' answers too, when the room is shared", async () => {
      await make().send(input);
      const fromDuet = await answer("duet", `${ROOM}-duet`, "듀엣-의견");
      const fromDots = await answer("dots", `${ROOM}-dots`, "닷츠-의견");

      const { results } = await make({ now: later }).send({ ...more, to: ["dots", "muse"], shared: true });
      expect(results.map((result) => result.error)).toEqual([null, null]);
      const [dots, muse] = [await text(results[0].file!), await text(results[1].file!)];
      for (const mail of [dots, muse]) {
        expect(mail).toContain(SHARED_NOTE);
        expect(mail).toContain(fromDuet);
        expect(mail).toContain(fromDots);
        expect(mail).toContain(DUET);
      }
      expect(dots).toContain(`\nparent_task: ${ROOM}-dots\n`);
      expect(muse).toContain(`\nparent_task: ${ROOM}-duet\n`);
      await reader.refresh();
      const sent = reader.snapshot().mails.filter((mail) => mail.taskId?.startsWith(NEXT));
      expect(sent.map((mail) => isSharedMail(mail))).toEqual([true, true]);
    });

    it("gives an assistant new to the room the room number", async () => {
      await make().send(input);
      const { results } = await make({ now: later }).send({ ...more, to: ["muse"] });
      expect(results[0].error).toBeNull();
      const muse = await text(results[0].file!);
      expect(muse).toContain(`\nparent_task: ${ROOM}-duet\n`);
      expect(muse).not.toContain(DUET);
    });

    it("refuses a room it cannot see before writing anything", async () => {
      await make().send(input);
      const before = await mails();
      const writeFile = vi.fn(async () => undefined);
      const sending = make({ now: later, writeFile }).send({ ...more, room: "20261201-090000" });
      await expect(sending).rejects.toThrow("이 방의 우편을 찾지 못했습니다. 새 방에서 쓰세요.");
      expect(writeFile).not.toHaveBeenCalled();
      expect(await mails()).toEqual(before);
    });

    it.each([
      ["the mailbox is off", async () => { enabled = false; await reader.refresh(); }, /우편함이 연결되지 않았습니다/],
      ["the rules are gone", () => fs.rm(path.join(box, RELAY_RULES_FILE)), /비서들의 우편함이 아닌 것 같습니다/],
      ["the folder is gone", () => fs.rm(box, { recursive: true }), /우편함 폴더를 열 수 없습니다/],
    ])("refuses before writing when %s", async (_what, breakIt, message) => {
      await make().send(input);
      await breakIt();
      const writeFile = vi.fn(async () => undefined);
      await expect(make({ now: later, writeFile }).send(more)).rejects.toThrow(message);
      expect(writeFile).not.toHaveBeenCalled();
    });

    it("reports a failure after the first file as that assistant's error", async () => {
      await make().send(input);
      const { group, results } = await make({ now: later, writeFile: failingOn("-to-dots-") }).send(more);
      expect(group).toBe(NEXT);
      expect(results).toEqual([{ to: "duet", file: DUET_2, error: null }, { to: "dots", file: null, error: "failed" }]);
    });

    it("makes no second mail when an answer came before the retry", async () => {
      await make().send(input);
      await make({ now: later, writeFile: failingOn("-to-dots-") }).send(more);
      const sent = await text(DUET_2);
      await answer("duet", `${ROOM}-duet`, "늦은-답");

      const { results } = await make({ now: later }).send({ ...more, group: NEXT });
      expect(results).toEqual([{ to: "duet", file: DUET_2, error: null }, { to: "dots", file: DOTS_2, error: null }]);
      expect(await text(DUET_2)).toBe(sent);
      expect((await mails()).filter((file) => file.includes("-jinmin-to-duet-"))).toEqual([DUET_2, DUET]);
    });

    it("still tells another message under the same number apart", async () => {
      await make().send(input);
      await make({ now: later }).send({ ...more, to: ["duet"] });
      const { results } = await make({ now: later }).send({ ...more, to: ["duet"], message: "다른 말", group: NEXT });
      expect(results).toEqual([{ to: "duet", file: DUET_2, error: "conflict" }]);
    });
  });
});
