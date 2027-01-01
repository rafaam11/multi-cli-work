import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where a session's browser may go. Local development addresses and the session's own folder are
 * free; any other web host needs the user's approval once (kept in settings); everything else —
 * other schemes, files outside the folder — is refused outright.
 *
 * Only main-frame navigations are judged. A page's own subresources load as they would anywhere.
 */

export type UrlVerdict =
  | { kind: "free" }
  /** `site` is the host name the user is asked about and what gets saved when they allow it. */
  | { kind: "ask"; site: string }
  | { kind: "blocked"; reason: string };

export interface UrlPolicyContext {
  /** Folders whose files the session may open as `file://` — its working directory. */
  roots: readonly string[];
  /** Host names the user allowed: exact (`github.com`) or with one leading wildcard (`*.github.com`). */
  allowedSites: readonly string[];
  platform?: NodeJS.Platform;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/**
 * Never asked about. Every Google site sends even a signed-in user through this host, and asking
 * there would put an approval strip in front of each of them. What a session may do on its
 * sign-in screens is limited elsewhere (`google-signin.ts`).
 */
export const ALWAYS_FREE_HOSTS: ReadonlySet<string> = new Set(["accounts.google.com"]);

/** What a person or an agent typed, as a URL: `localhost:3000` and `example.com/a` get a scheme. */
export function normalizeUrl(input: string): string {
  const text = input.trim();
  if (!text) throw new Error("주소가 비어 있습니다.");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(about|data|blob|javascript|file|view-source|chrome|devtools):/i.test(text)) return text;
  const host = text.split(/[/?#]/)[0].replace(/:\d+$/, "").toLowerCase();
  const local = LOCAL_HOSTS.has(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  return `${local ? "http" : "https"}://${text}`;
}

export function siteMatches(host: string, pattern: string): boolean {
  const wanted = pattern.trim().toLowerCase();
  const actual = host.toLowerCase();
  if (!wanted) return false;
  if (wanted.startsWith("*.")) return actual === wanted.slice(2) || actual.endsWith(wanted.slice(1));
  return actual === wanted;
}

/** True when `filePath` is `root` or lies under it. Case-blind on Windows. */
export function insideRoot(filePath: string, root: string, platform: NodeJS.Platform): boolean {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const fold = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const relative = pathApi.relative(fold(pathApi.resolve(root)), fold(pathApi.resolve(filePath)));
  return relative === "" || (!relative.startsWith("..") && !pathApi.isAbsolute(relative));
}

export function classifyUrl(raw: string, context: UrlPolicyContext): UrlVerdict {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: "blocked", reason: `주소를 해석할 수 없습니다: ${raw}` };
  }
  if (url.href === "about:blank") return { kind: "free" };
  if (url.protocol === "http:" || url.protocol === "https:") {
    if (url.username || url.password) return { kind: "blocked", reason: "주소에 사용자 이름·비밀번호를 넣을 수 없습니다." };
    if (LOCAL_HOSTS.has(url.hostname) || ALWAYS_FREE_HOSTS.has(url.hostname)) return { kind: "free" };
    if (context.allowedSites.some((pattern) => siteMatches(url.hostname, pattern))) return { kind: "free" };
    return { kind: "ask", site: url.hostname };
  }
  if (url.protocol === "file:") {
    const platform = context.platform ?? process.platform;
    let filePath: string;
    try {
      filePath = fileURLToPath(url, { windows: platform === "win32" });
    } catch {
      return { kind: "blocked", reason: `파일 주소를 해석할 수 없습니다: ${raw}` };
    }
    if (context.roots.some((root) => insideRoot(filePath, root, platform))) return { kind: "free" };
    return { kind: "blocked", reason: "세션 폴더 밖의 파일은 열 수 없습니다." };
  }
  return { kind: "blocked", reason: `열 수 없는 주소 형식입니다: ${url.protocol}` };
}
