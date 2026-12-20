import zlib from "node:zlib";

export const MAX_ZSTD_COMPRESSED_BYTES = 8 * 1024 * 1024;
export const MAX_ZSTD_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

export function isZstdPath(filePath: string): boolean {
  return filePath.toLocaleLowerCase("en-US").endsWith(".zst");
}

type ZstdDecompressFn = (
  buf: Buffer,
  options: { maxOutputLength: number },
  callback: (error: Error | null, result: Buffer) => void,
) => void;

/**
 * Decompresses a zstd buffer using Node's built-in `zlib.zstdDecompress` when available, capped at
 * `maxOutputBytes`. Returns null on unsupported runtimes, corrupt frames, or oversized payloads.
 */
export async function decompressZstdBounded(
  input: Buffer,
  maxOutputBytes = MAX_ZSTD_DECOMPRESSED_BYTES,
): Promise<Buffer | null> {
  const fn = (zlib as unknown as { zstdDecompress?: ZstdDecompressFn }).zstdDecompress;
  if (typeof fn !== "function") return null;
  return new Promise((resolve) => {
    try {
      fn(input, { maxOutputLength: maxOutputBytes }, (error, result) => {
        resolve(error ? null : result);
      });
    } catch {
      resolve(null);
    }
  });
}
