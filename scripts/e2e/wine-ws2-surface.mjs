// wine-ws2-surface.mjs — issue #798's regression gate: a REAL Win32 winsock EXE
// calls every ws2_32 entry point pc's Wine claims to support, and we assert on
// what each one returned.
//
// Why an EXE and not a unit test: the gap this catches lives in the interpreter,
// not in JS. An API that isn't in src/api_table.json and isn't handled by the
// soft-stub chain doesn't return an error — it prints "UNIMPLEMENTED API: <name>"
// to the console and traps, killing the guest. Nothing on the JS side can see
// that; only a guest that actually makes the call can. So the fixture writes one
// line per API (flushing each time) and we require every expected line: an API
// that regresses ends the transcript early and its line goes missing.
//
// No network needed — this covers the resolver/format/option half of winsock,
// which is where the gaps were. The live transport path is wine-wan.mjs's job.
//
// Run:  node scripts/e2e/wine-ws2-surface.mjs [--base http://localhost:8822] [--shots dir]
// Requires: a dev server on --base, i686-w64-mingw32-gcc.

import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @param {string} n @param {string} d @returns {string} */
const arg = (n, d) => {
  const i = process.argv.indexOf("--" + n);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:8822");
const SHOTS = arg("shots", path.join(tmpdir(), "wine-ws2-shots"));
const HERE = path.dirname(fileURLToPath(import.meta.url));
await mkdir(SHOTS, { recursive: true });

// The guest program's source is committed (fixtures/ws2probe.c) and built on
// demand with mingw, so no PE binary lives in the repo.
const exePath = arg("exe", "") || path.join(SHOTS, "ws2probe.exe");
if (!arg("exe", "")) {
  console.log("[e2e] building the guest exe with mingw…");
  const cc = spawnSync(
    "i686-w64-mingw32-gcc",
    ["-O2", "-mwindows", path.join(HERE, "fixtures", "ws2probe.c"), "-o", exePath, "-lws2_32"],
    { encoding: "utf8" },
  );
  if (cc.status !== 0) {
    console.error(
      "FAIL: could not build ws2probe.exe (need i686-w64-mingw32-gcc):",
      cc.stderr || cc.error,
    );
    process.exit(1);
  }
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
const unimplemented = [];
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message);
});
page.on("console", (m) => {
  const t = m.text();
  const hit = /UNIMPLEMENTED API:\s*(\S+)/.exec(t);
  if (hit) unimplemented.push(hit[1]);
  if (/UNIMPLEMENTED|WASM crash/i.test(t)) console.log("[console]", t.slice(0, 200));
});

console.log("[e2e] boot pc…");
await page.goto(BASE + "/?user=E2E&saver=0&welcome=0");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});

// A known hostname so the gethostname assertion is deterministic.
await page.evaluate(async () => {
  // SW control permits TypeScript imports; it does not mean the desktop's
  // host services are bound. Await the same startup module as boot.js before
  // using identity, files, or app services. Startup failures must propagate.
  await import("/shell/main.ts");
  const id = await import("/sdk/system/neighbors/identity.ts");
  await id.getIdentity();
  await id.setHostname("BUTTERCUP");
});

const exeBytes = await readFile(exePath);
await page.evaluate(
  async ({ b64 }) => {
    const vfs = await import("/sdk/system/files.ts");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    try {
      await vfs.mkdir("/Home/Programs");
    } catch {}
    try {
      await vfs.remove("/Home/ws2probe.txt");
    } catch {}
    await vfs.write("/Home/Programs/ws2probe.exe", {
      type: "file",
      blob: new Blob([bytes]),
      mime: "application/octet-stream",
      size: bytes.length,
      origName: "ws2probe.exe",
    });
  },
  { b64: exeBytes.toString("base64") },
);

console.log("[e2e] wine.openExe ws2probe.exe…");
await page.evaluate(async () => {
  const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
  const wine = await loadWineApp();
  await wine.openExe("/Home/Programs/ws2probe.exe");
});

let transcript = "";
for (let i = 0; i < 120; i++) {
  transcript = await page.evaluate(async () => {
    try {
      const vfs = await import("/sdk/system/files.ts");
      return await (await vfs.readBlob("/Home/ws2probe.txt")).text();
    } catch {
      return "";
    }
  });
  if (/ALL DONE/.test(transcript) || unimplemented.length) break;
  await page.waitForTimeout(1000);
}

await page.waitForTimeout(800);
await page.screenshot({ path: path.join(SHOTS, "wine-ws2-surface.png") });

console.log("\n===== GUEST TRANSCRIPT (Z:\\Home\\ws2probe.txt) =====");
console.log(transcript);
console.log("===================================================\n");

// One expected line per API. A missing line means either a wrong answer or —
// far more likely — that the API trapped and the guest died right there.
const EXPECT = [
  /^WSAStartup 0$/m,
  /^inet_addr 93\.184\.216\.34$/m,
  /^inet_ntoa 93\.184\.216\.34$/m,
  /^inet_pton 1$/m,
  /^inet_ntop 10\.0\.2\.15$/m,
  /^htons 20480$/m,
  /^ntohs 80$/m,
  /^htonl 16777216$/m,
  /^ntohl 1$/m,
  /^WSAHtons 20480$/m,
  /^WSAHtonl 16777216$/m,
  /^gethostname 0 BUTTERCUP$/m,
  /^gethostbyaddr 93\.184\.216\.34$/m,
  /^getaddrinfo 0 family=2 port=80$/m,
  /^freeaddrinfo ok$/m,
  /^getservbyname 80 tcp$/m,
  /^getservbyport telnet$/m,
  /^getprotobyname 6$/m,
  /^getprotobynumber udp$/m,
  /^socket /m,
  /^getsockopt 0 type=1$/m,
  /^setsockopt 0$/m,
  /^getsockname /m,
  /^getpeername /m,
  /^FD_ISSET 1 0$/m,
  /^select /m,
  /^ioctlsocket /m,
  /^WSASetLastError 10035$/m,
  /^WSAIsBlocking 0$/m,
  /^WSAUnhookBlockingHook 0$/m,
  // The socket was never connected, so Winsock refuses the shutdown
  // (SOCKET_ERROR, WSAENOTCONN) — it succeeded only against the old JS shim.
  /^shutdown -1$/m,
  /^closesocket 0$/m,
  /^WSACleanup 0$/m,
  /^ALL DONE$/m,
];

const missing = EXPECT.filter((re) => !re.test(transcript)).map((re) => String(re));
if (unimplemented.length) {
  console.error(
    `FAIL: the guest trapped on unimplemented ws2_32 APIs: ${unimplemented.join(", ")}`,
  );
}
if (missing.length)
  console.error("FAIL: missing/incorrect transcript lines:\n  " + missing.join("\n  "));

const ok = !missing.length && !unimplemented.length;
console.log(ok ? "RESULT: PASS — the whole ws2_32 surface answered ✓" : "RESULT: FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
