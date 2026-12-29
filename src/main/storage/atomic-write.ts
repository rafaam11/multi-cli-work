import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAY_MS = 50;
const MAX_RETRIES = 5;

export interface AtomicWriteOptions {
  retry?: boolean;
  sleep?(ms: number): Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function writeFileAtomic(
  target: string,
  text: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const sleep = options.sleep ?? defaultSleep;
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, text, "utf8");
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(tmp, target);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!options.retry || attempt >= MAX_RETRIES || !code || !RETRY_CODES.has(code)) throw error;
        await sleep(RETRY_DELAY_MS);
      }
    }
  } catch (error) {
    await fs.unlink(tmp).catch(() => undefined);
    throw error;
  }
}
