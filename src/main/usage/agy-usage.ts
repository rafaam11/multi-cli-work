import { execFile } from "node:child_process";
import type { ProviderUsage, UsageWindow } from "../../shared/usage-types";

/**
 * Antigravity usage, from `agy usage --json`. The account has a quota per model group (Gemini
 * models; Claude and GPT models), each with a 5-hour and a weekly window, and reports what is left
 * of each as a fraction. The command asks agy's server, so it is run only while agy is in use.
 */

const GROUP_LABELS: Record<string, string> = {
  "Gemini Models": "Gemini",
  "Claude and GPT models": "Claude·GPT",
};

function windowKind(value: unknown): UsageWindow["kind"] {
  if (value === "5h") return "5h";
  if (value === "weekly") return "weekly";
  return "other";
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Null for anything that is not a successful usage answer, or one with a figure out of range. */
export function parseAgyUsage(output: string, now: Date): ProviderUsage | null {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let raw: { status?: unknown; command?: { data?: { groups?: unknown } } };
  try {
    raw = JSON.parse(output.slice(start, end + 1));
  } catch {
    return null;
  }
  if (raw.status !== "SUCCESS" || !Array.isArray(raw.command?.data?.groups)) return null;
  const windows: UsageWindow[] = [];
  for (const group of raw.command.data.groups as unknown[]) {
    if (!group || typeof group !== "object") return null;
    const { name, buckets } = group as { name?: unknown; buckets?: unknown };
    if (typeof name !== "string" || !Array.isArray(buckets)) return null;
    for (const bucket of buckets as unknown[]) {
      if (!bucket || typeof bucket !== "object") return null;
      const { window, remaining_fraction: remaining, reset_time: reset } = bucket as Record<string, unknown>;
      if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) return null;
      windows.push({
        kind: windowKind(window),
        usedPercent: Math.round((1 - remaining) * 1000) / 10,
        resetsAt: isoOrNull(reset),
        group: GROUP_LABELS[name] ?? name,
      });
    }
  }
  return windows.length > 0 ? { windows, plan: null, updatedAt: now.toISOString() } : null;
}

export type RunCommand = (executable: string, args: string[]) => Promise<string>;

const runCommand: RunCommand = (executable, args) =>
  new Promise((resolve, reject) => {
    execFile(executable, args, { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

export async function readAgyUsage(executable: string | null, now: Date, run: RunCommand = runCommand): Promise<ProviderUsage | null> {
  if (!executable) return null;
  try {
    return parseAgyUsage(await run(executable, ["usage", "--json"]), now);
  } catch {
    return null;
  }
}
