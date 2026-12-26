import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELAY_RULES_FILE } from "../../shared/assistant-compose";
import type { AssistantSnapshot } from "../../shared/assistant-types";
import { ARCHIVE_FOLDER, MailboxReader, type MailboxReaderOptions } from "./mailbox-reader";

let box: string;
const readers: MailboxReader[] = [];
beforeEach(async () => {
  box = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-mail-"));
});
afterEach(async () => {
  for (const reader of readers.splice(0)) reader.dispose();
  await fs.rm(box, { recursive: true, force: true });
});

const NOW = new Date(2026, 11, 15, 12);
function make(options: Partial<MailboxReaderOptions> = {}) {
  const onChange = vi.fn<(snapshot: AssistantSnapshot) => void>();
  const readFile = vi.fn((target: string) => fs.readFile(target, "utf8"));
  const reader = new MailboxReader({
    enabled: () => true,
    resolve: async () => box,
    onChange,
    now: () => NOW,
    readFile,
    ...options,
  });
  readers.push(reader);
  return { reader, onChange, readFile };
}
const put = (file: string, status: string, folder = "") =>
  fs.mkdir(path.join(box, folder), { recursive: true }).then(() =>
    fs.writeFile(path.join(box, folder, file), `---\nstatus: ${status}\n---\n# 제목\n\n## 요청 사항\n내용\n`),
  );

const A = "2026-12-14-muse-to-duet-a.md";
const B = "2026-12-15-duet-to-pickle-b.md";

describe("MailboxReader.promptOf", () => {
  const JOB = "2026-12-15-duet-to-mcw-할-일.md";
  const prompt = `먼저\n\`\`\`bash\n# 주석\n\`\`\`\n${"가".repeat(20_000)}\n끝`;
  const job = (text: string, head = "status: pending") => fs.writeFile(path.join(box, JOB), `---\n${head}\n---\n# 실행 프롬프트\n~~~~\n${text}\n~~~~\n`);

  it("gives the whole prompt from the file as it is now, longer than the snapshot keeps", async () => {
    await job(prompt);
    const { reader } = make();
    await reader.refresh();
    expect(await reader.promptOf(JOB)).toBe(prompt);
    await job("고친 글");
    expect(await reader.promptOf(JOB)).toBe("고친 글");
  });

  it("refuses names the last snapshot does not have", async () => {
    await job(prompt);
    const { reader, readFile } = make();
    await expect(reader.promptOf(JOB)).rejects.toThrow(/우편함에 없는 파일/);
    await reader.refresh();
    readFile.mockClear();
    for (const name of [`../${path.basename(box)}/${JOB}`, "README.md", ""]) await expect(reader.promptOf(name)).rejects.toThrow(/우편함에 없는 파일/);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("refuses mail to anyone else, also when the file changed after the snapshot", async () => {
    await put(A, "pending");
    await job(prompt);
    const { reader } = make();
    await reader.refresh();
    await expect(reader.promptOf(A)).rejects.toThrow(/PC에서 할 일이 아닌/);
    await job(prompt, "to: duet");
    await expect(reader.promptOf(JOB)).rejects.toThrow(/PC에서 할 일이 아닌/);
  });

  it("says why there is nothing to give", async () => {
    await job(prompt);
    const { reader } = make();
    await reader.refresh();
    await job("");
    await expect(reader.promptOf(JOB)).rejects.toThrow(/비어 있습니다/);
    await job("가".repeat(100_000));
    await expect(reader.promptOf(JOB)).rejects.toThrow(/너무 큽니다/);
    await fs.rm(path.join(box, JOB));
    await expect(reader.promptOf(JOB)).rejects.toThrow(/옮겨졌거나/);
  });
});

describe("MailboxReader", () => {
  it("reads mail and skips everything else", async () => {
    await put(A, "pending");
    await put(B, "blocked");
    await fs.writeFile(path.join(box, "README.md"), "# 규칙");
    const { reader, onChange } = make();
    const snapshot = await reader.refresh();
    expect(snapshot).toMatchObject({ state: "ready", folder: box, broken: 0, checkedAt: NOW.toISOString() });
    expect(snapshot.mails.map((mail) => [mail.file, mail.status])).toEqual([[A, "pending"], [B, "blocked"]]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("can be written to only where the relay rules are, and is read either way", async () => {
    await put(A, "pending");
    const { reader } = make();
    expect(await reader.refresh()).toMatchObject({ state: "ready", writable: false, mails: [{ file: A }] });
    const rules = path.join(box, RELAY_RULES_FILE.normalize("NFD"));
    await fs.writeFile(rules, "# 규칙");
    expect(await reader.refresh()).toMatchObject({ state: "ready", writable: true, mails: [{ file: A }] });
    await fs.rename(rules, path.join(box, RELAY_RULES_FILE));
    expect(await reader.refresh()).toMatchObject({ writable: true });
  });

  it("opens only files that changed, and stays quiet when nothing did", async () => {
    await put(A, "pending");
    await put(B, "pending");
    const { reader, onChange, readFile } = make();
    await reader.refresh();
    expect(readFile).toHaveBeenCalledTimes(2);
    await reader.refresh();
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(1);
    await put(A, "in_progress");
    await reader.refresh();
    expect(readFile).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(reader.snapshot().mails[0].status).toBe("in_progress");
  });

  it("opens archived mail of the last eight days only", async () => {
    await put("2026-12-12-dots-to-pickle-최근.md", "completed", ARCHIVE_FOLDER);
    await put("2026-12-01-dots-to-pickle-옛것.md", "completed", ARCHIVE_FOLDER);
    const { reader, readFile } = make();
    const { mails } = await reader.refresh();
    expect(mails.map((mail) => [mail.file, mail.archived])).toEqual([["2026-12-12-dots-to-pickle-최근.md", true]]);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("keeps my own archived mail for thirty days, so a room can go on", async () => {
    const kept = [
      "2026-12-07-pickle-to-dots-a.md",
      "2026-11-15-jinmin-to-duet-b.md",
      "2026-11-15-duet-to-jinmin-c.md",
    ];
    const gone = [
      "2026-12-06-pickle-to-dots-a.md",
      "2026-11-14-jinmin-to-duet-b.md",
      "2026-11-14-duet-to-jinmin-c.md",
    ];
    for (const file of [...kept, ...gone]) await put(file, "completed", ARCHIVE_FOLDER);
    const { reader } = make();
    const { mails } = await reader.refresh();
    expect(mails.map((mail) => mail.file).sort()).toEqual([...kept].sort());
  });

  it("follows a mail that moved to the archive instead of showing it twice", async () => {
    await put(A, "pending");
    const { reader } = make();
    await reader.refresh();
    await fs.mkdir(path.join(box, ARCHIVE_FOLDER));
    await fs.copyFile(path.join(box, A), path.join(box, ARCHIVE_FOLDER, A));
    const { mails } = await reader.refresh();
    expect(mails.map((mail) => mail.archived)).toEqual([true]);
  });

  it("keeps the last good copy of a file it cannot read, and counts one it never read", async () => {
    await put(A, "pending");
    const { reader, readFile } = make();
    await reader.refresh();
    await put(A, "in_progress");
    await put(B, "pending");
    readFile.mockRejectedValue(new Error("EIO"));
    const snapshot = await reader.refresh();
    expect(snapshot.mails.map((mail) => [mail.file, mail.status])).toEqual([[A, "pending"]]);
    expect(snapshot.broken).toBe(1);
    readFile.mockImplementation((target) => fs.readFile(target, "utf8"));
    const healed = await reader.refresh();
    expect(healed).toMatchObject({ broken: 0 });
    expect(healed.mails.map((mail) => mail.status)).toEqual(["in_progress", "pending"]);
  });

  it("does not open an oversized file", async () => {
    await fs.writeFile(path.join(box, A), "x".repeat(300 * 1024));
    const { reader, readFile } = make();
    expect(await reader.refresh()).toMatchObject({ mails: [], broken: 1 });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("turns missing when the folder is gone and off when the setting is off", async () => {
    await put(A, "pending");
    let folder: string | null = box;
    let enabled = true;
    const { reader, onChange } = make({ resolve: async () => folder, enabled: () => enabled });
    await reader.refresh();
    folder = null;
    expect(await reader.refresh()).toMatchObject({ state: "missing", folder: null, mails: [] });
    folder = path.join(box, "gone");
    expect(await reader.refresh()).toMatchObject({ state: "missing", mails: [] });
    enabled = false;
    expect(await reader.refresh()).toMatchObject({ state: "off", mails: [] });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("announces the first read even when it found nothing to show", async () => {
    const { reader, onChange } = make({ enabled: () => false });
    await reader.refresh();
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toMatchObject({ state: "off", checkedAt: NOW.toISOString() });
  });

  it("gives the path only of a mail in the last snapshot", async () => {
    await put(A, "pending");
    await put("2026-12-12-dots-to-pickle-최근.md", "completed", ARCHIVE_FOLDER);
    const { reader } = make();
    await reader.refresh();
    expect(reader.pathOf(A)).toBe(path.join(box, A));
    expect(reader.pathOf("2026-12-12-dots-to-pickle-최근.md")).toBe(path.join(box, ARCHIVE_FOLDER, "2026-12-12-dots-to-pickle-최근.md"));
    expect(reader.pathOf("..\\secret.md")).toBeNull();
    expect(reader.pathOf(B)).toBeNull();
  });

  it("runs one more read for calls that arrive during a read", async () => {
    await put(A, "pending");
    const resolve = vi.fn(async () => box);
    const { reader } = make({ resolve });
    await Promise.all([reader.refresh(), reader.refresh(), reader.refresh()]);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("polls until disposed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const resolve = vi.fn(async () => null);
      const { reader } = make({ resolve, intervalMs: 1000 });
      reader.start();
      await reader.idle();
      expect(resolve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      await reader.idle();
      expect(resolve).toHaveBeenCalledTimes(2);
      reader.dispose();
      await vi.advanceTimersByTimeAsync(5000);
      expect(resolve).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
