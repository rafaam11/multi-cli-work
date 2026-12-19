#!/usr/bin/env node
// Serves the Android dev build (android/app/build/outputs/apk/debug/app-debug.apk) to a phone on the same
// Tailscale or LAN network, for trying a change on the device. Usage: node scripts/serve-debug-apk.mjs [port]
// The dev build installs beside the real app (package .dev), so the real app's pairings stay as they are.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apk = path.join(root, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk");
const port = Number(process.argv[2] ?? 8766);

function addresses() {
  const found = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const [a, b] = entry.address.split(".").map(Number);
      const tailscale = a === 100 && b >= 64 && b <= 127;
      const lan = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
      if (tailscale || lan) found.push({ address: entry.address, kind: tailscale ? "Tailscale" : "LAN" });
    }
  }
  return found;
}

createServer((request, response) => {
  let size;
  try {
    size = statSync(apk).size;
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("먼저 android/에서 ./gradlew assembleDebug를 실행하세요.\n");
    return;
  }
  if (request.url === "/app-debug.apk") {
    response.writeHead(200, {
      "content-type": "application/vnd.android.package-archive",
      "content-length": size,
      "content-disposition": 'attachment; filename="mcw-dev.apk"',
      "cache-control": "no-store",
    });
    createReadStream(apk).pipe(response);
    return;
  }
  const built = statSync(apk).mtime.toLocaleString("ko-KR");
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>MCW 개발판</title>
<body style="font:16px system-ui;padding:24px"><h1 style="font-size:20px">멀티 터미널 (개발)</h1>
<p>빌드: ${built} · ${(size / 1024 / 1024).toFixed(1)} MB</p><p><a href="/app-debug.apk" style="font-size:20px">APK 받기</a></p></body>`);
}).listen(port, "0.0.0.0", () => {
  console.log(`dev APK server on port ${port}`);
  for (const { address, kind } of addresses()) console.log(`  ${kind}: http://${address}:${port}/`);
});
