import { transferProblem } from "./profile-document.js";

const SECRET_FLAG = /^--?(?:api[-_]?key|(?:access|auth|bearer|refresh)?[-_]?token|secret|client[-_]?secret|password|passwd|authorization)$/i;
const SECRET_FLAG_VALUE = /^--?(?:api[-_]?key|(?:access|auth|bearer|refresh)?[-_]?token|secret|client[-_]?secret|password|passwd|authorization)=(?!\$\{)./i;
const SECRET_PARAM = /key|token|secret|sig|auth|password|credential/i;
/** 주소 경로에 박힌 키(웹훅형 MCP 주소). 사람이 지은 이름은 이만큼 길게 이어지지 않는다. */
const OPAQUE_SEGMENT = /^(?=.*\d)[A-Za-z0-9_-]{24,}$/;

/** 텍스트에 인증 정보로 보이는 것이 있는지. PC 절대경로는 비밀이 아니므로 세지 않는다. */
export function hasSecret(text: string): boolean {
  return transferProblem(text)?.includes("인증") ?? false;
}

export function secretInArgs(args: readonly string[]): boolean {
  if (hasSecret(args.join(" "))) return true;
  return args.some((arg, index) => {
    if (SECRET_FLAG_VALUE.test(arg) || (/^https?:\/\//i.test(arg) && secretInUrl(arg))) return true;
    const next = args[index + 1];
    return SECRET_FLAG.test(arg) && next !== undefined && !next.startsWith("-") && !next.startsWith("${");
  });
}

export function secretInUrl(value: string): boolean {
  if (hasSecret(value)) return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return true; // 읽지 못하는 주소는 안전하다고 볼 수 없다.
  }
  if (url.username || url.password) return true;
  if ([...url.searchParams.keys()].some((key) => SECRET_PARAM.test(key))) return true;
  return url.pathname.split("/").some((segment) => OPAQUE_SEGMENT.test(segment));
}

/** 이 PC 안에서만 닿는 주소. 로컬 서비스가 띄우는 것이라 다른 PC에 등록해도 쓸 수 없다. */
export function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127\./.test(host);
  } catch {
    return false;
  }
}
