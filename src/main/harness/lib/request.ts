/**
 * 렌더러가 보낸 IPC 인자를 main이 믿고 쓸 수 있는 값으로 바꾼다. 모양이 틀리면 400으로 던진다 —
 * 렌더러가 무엇을 보내든 서비스까지 날것으로 가지 않는다.
 */
export class RequestError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function fail(message: string): never {
  throw new RequestError(400, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 정확히 허용된 키만 가진 object인지 검사한다. 모르는 키가 섞여 있으면 거절한다. */
export function exactObject(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} must be an object`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) fail(`${label} contains unknown fields: ${unknown.join(", ")}`);
  return value;
}

export function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
  return value;
}
