// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { tightestWindows } from "../../shared/usage-types";
import { parseAgyUsage, readAgyUsage } from "./agy-usage";

/** `agy usage --json` as agy 1.6.1 printed it, trimmed to the parts the app reads. */
const OUTPUT = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t99%\t2026-12-26T05:26:19Z\n",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.75, reset_time: "2026-12-26T05:26:19Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.4, reset_time: "2026-12-19T10:26:19Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", window: "weekly", remaining_fraction: 1 },
            { id: "3p-5h", window: "5h", remaining_fraction: 0.9 },
          ],
        },
      ],
    },
  },
});

describe("parseAgyUsage", () => {
  it("turns each quota bucket into a used-percent window labelled with its model group", () => {
    expect(parseAgyUsage(OUTPUT, new Date("2026-12-19T06:00:00.000Z"))).toEqual({
      plan: null,
      updatedAt: "2026-12-19T06:00:00.000Z",
      windows: [
        { kind: "weekly", usedPercent: 25, resetsAt: "2026-12-26T05:26:19.000Z", group: "Gemini" },
        { kind: "5h", usedPercent: 60, resetsAt: "2026-12-19T10:26:19.000Z", group: "Gemini" },
        { kind: "weekly", usedPercent: 0, resetsAt: null, group: "Claude·GPT" },
        { kind: "5h", usedPercent: 10, resetsAt: null, group: "Claude·GPT" },
      ],
    });
  });

  it("reads past text agy printed before the JSON", () => {
    expect(parseAgyUsage(`Fetching usage...\r\n${OUTPUT}\r\n`, new Date())?.windows).toHaveLength(4);
  });

  it("gives nothing for a failed command, garbage, or figures out of range", () => {
    expect(parseAgyUsage(JSON.stringify({ status: "ERROR", command: { data: { groups: [] } } }), new Date())).toBeNull();
    expect(parseAgyUsage("not json", new Date())).toBeNull();
    const broken = JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ name: "X", buckets: [{ window: "5h", remaining_fraction: 7 }] }] } } });
    expect(parseAgyUsage(broken, new Date())).toBeNull();
  });
});

describe("tightestWindows", () => {
  it("keeps, per window kind, the group closest to its limit, five hours first", () => {
    const usage = parseAgyUsage(OUTPUT, new Date("2026-12-19T06:00:00.000Z"))!;
    expect(tightestWindows(usage.windows)).toEqual([
      { kind: "5h", usedPercent: 60, resetsAt: "2026-12-19T10:26:19.000Z", group: "Gemini" },
      { kind: "weekly", usedPercent: 25, resetsAt: "2026-12-26T05:26:19.000Z", group: "Gemini" },
    ]);
  });

  it("leaves windows without a group as they are", () => {
    const windows = [{ kind: "5h" as const, usedPercent: 3, resetsAt: null }];
    expect(tightestWindows(windows)).toEqual(windows);
  });
});

describe("readAgyUsage", () => {
  it("runs agy's own usage command and reads its answer", async () => {
    const run = vi.fn(async () => OUTPUT);
    const usage = await readAgyUsage("C:\\agy.exe", new Date("2026-12-19T06:00:00.000Z"), run);
    expect(run).toHaveBeenCalledWith("C:\\agy.exe", ["usage", "--json"]);
    expect(usage?.windows).toHaveLength(4);
  });

  it("gives nothing when agy is not installed or the command fails", async () => {
    expect(await readAgyUsage(null, new Date(), vi.fn())).toBeNull();
    expect(await readAgyUsage("C:\\agy.exe", new Date(), vi.fn(async () => { throw new Error("signed out"); }))).toBeNull();
  });
});
