// wine-wan.mjs — ticket #711 step 2: a REAL Win32 winsock EXE browses the real
// internet end-to-end, in a real browser, through the whole pc network stack.
//
// Path exercised (every layer real): the guest's Win32 winsock calls
// (WSAStartup / gethostbyname / socket / connect / send / recv) → the engine's
// own Winsock, which carries the stream as vln/1 frames → the worker's uplink
// (worker/uplink.ts) → the shell's relay → vnet hostConnect → the lwIP stack +
// wan0 slirp → the Wisp
// client → a LOCAL Wisp relay (scripts/wisp-local-relay.mjs) → the agent proxy's
// CONNECT tunnel → the real internet.
//
// Why a local relay: Chromium's egress in the CI/agent sandbox is confined to
// localhost + the agent proxy, so the in-browser WebSocket cannot reach a public
// Wisp relay (the upgrade is reset). The local relay is a real Wisp v1 gateway
// that the browser CAN reach over ws://127.0.0.1, and it does the real internet
// I/O through the proxy. The ONLY substitution in the whole chain is the relay
// endpoint — the exact seam sdk/system/vnet/internal/wan/providers.ts abstracts; on a deploy with
// open egress you would point at a public relay instead and delete the override.
//
// Run:  node scripts/e2e/wine-wan.mjs [--base http://localhost:8822] [--shots dir] [--exe prebuilt.exe]
// Requires: a dev server on --base, `bun` on PATH (relay), i686-w64-mingw32-gcc.

import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGuestExe } from "./lib/mingw.mjs";
import { startAndAnswer } from "./lib/emulated.mjs";

/** @param {string} n @param {string} d @returns {string} */
const arg = (n, d) => {
  const i = process.argv.indexOf("--" + n);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = arg("base", "http://localhost:8822");
const EXE = arg("exe", "");
const SHOTS = arg("shots", path.join(tmpdir(), "wine-wan-shots"));
const HERE = path.dirname(fileURLToPath(import.meta.url));
await mkdir(SHOTS, { recursive: true });

// The guest program: a real Win32 winsock client. Its source is committed
// (fixtures/httpget.c) and built on demand with mingw, so no PE binary lives in
// the repo. Pass --exe to use a prebuilt one instead.
let exePath = EXE;
if (!exePath) {
  const src = path.join(HERE, "fixtures", "httpget.c");
  exePath = path.join(SHOTS, "httpget.exe");
  console.log("[e2e] building the guest exe with mingw…");
  const cc = buildGuestExe(src, exePath, ["-lws2_32"]);
  if (!cc.ok) {
    console.error("FAIL: could not build httpget.exe (need i686-w64-mingw32-gcc):", cc.error);
    process.exit(1);
  }
}

// ── Start the local Wisp relay and read its ephemeral port ─────────────────
const relay = spawn("bun", [path.join(HERE, "wisp-local-relay.mjs"), "--port", "0"], {
  stdio: ["ignore", "pipe", "inherit"],
});
const relayPort = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => {
    rej(new Error("relay never came up"));
  }, 10000);
  relay.stdout.on(
    "data",
    /** @param {Buffer} d */ (d) => {
      buf += d.toString();
      const m = buf.match(/RELAY LISTENING (\d+)/);
      if (m) {
        clearTimeout(t);
        res(Number(m[1]));
      }
    },
  );
  relay.on("error", rej);
});
console.log(`[e2e] local Wisp relay on ws://127.0.0.1:${String(relayPort)}`);
const cleanup = () => {
  try {
    relay.kill("SIGKILL");
  } catch {}
};
process.on("exit", cleanup);

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message);
});
page.on("console", (m) => {
  const t = m.text();
  if (/wine|winsock|vnet|wan|wisp|sock|hostConnect|relay|WASM|crash|ERROR/i.test(t))
    console.log("[console]", t.slice(0, 220));
});

console.log("[e2e] boot pc…");
await page.goto(BASE + "/?user=E2E");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

// Point the uplink at the local relay through the PRODUCT's own seam — the
// `custom` provider (pc#799) — rather than monkey-patching the registry.
await page.evaluate(
  (relayUrl) => {
    localStorage.setItem(
      "yore.vnet.wan",
      JSON.stringify({
        enabled: true,
        provider: "custom",
        custom: { url: relayUrl, wispVersion: 1 },
      }),
    );
    localStorage.setItem("yore.vnet.uplinkOffered", "1");
    localStorage.setItem("yore.vnet.enabled", "1");
  },
  `ws://127.0.0.1:${String(relayPort)}/`,
);
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

console.log("[e2e] enable vnet + wait for uplink…");
const up = await page.evaluate(async () => {
  const vnet = await import("/sdk/system/vnet.ts");
  await vnet.enable();
  for (let i = 0; i < 60; i++) {
    const st = vnet.getStatus();
    if (st.wan?.connected) return { ok: true };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { ok: false, st: vnet.getStatus() };
});
console.log("[e2e] uplink connected:", JSON.stringify(up).slice(0, 200));

// Host-side sanity: prove hostConnect reaches the real internet before Wine.
const hostProbe = await page.evaluate(
  /** @returns {Promise<string>} */ async () => {
    try {
      const sockets = {
        // The stack itself: these probes test it, below the program-facing Socket.
        ...(await import("/sdk/system/vnet.ts")),
        ...(await import("/sdk/system/vnet/internal/services.ts")),
      };
      const sock = await sockets.hostConnect("example.com", 80, "emulated");
      return await new Promise((resolve) => {
        let got = "";
        sock.onData = (d) => {
          got += new TextDecoder().decode(d);
          if (got.length > 200) {
            sock.close();
            resolve(got);
          }
        };
        sock.onClose = () => {
          resolve(got);
        };
        sock.send(
          new TextEncoder().encode(
            "GET / HTTP/1.0\r\nHost: example.com\r\nConnection: close\r\n\r\n",
          ),
        );
        setTimeout(() => {
          try {
            sock.close();
          } catch {}
          resolve(got || "(timeout)");
        }, 12000);
      });
    } catch (e) {
      return "ERR " + String(e instanceof Error && e.message ? e.message : e);
    }
  },
);
console.log("[e2e] host hostConnect probe →", hostProbe.split("\r\n")[0]);

// ── Inject and run the real Win32 exe through Wine ─────────────────────────
const exeBytes = await readFile(exePath);
await page.evaluate(
  async ({ b64 }) => {
    const vfs = await import("/sdk/system/files.ts");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    try {
      await vfs.mkdir("/Home/Programs");
    } catch {}
    // Clear any stale result from a prior run.
    try {
      await vfs.remove("/Home/wine-httpget-result.txt");
    } catch {}
    await vfs.write("/Home/Programs/httpget.exe", {
      type: "file",
      blob: new Blob([bytes]),
      mime: "application/octet-stream",
      size: bytes.length,
      origName: "httpget.exe",
    });
  },
  { b64: exeBytes.toString("base64") },
);

console.log("[e2e] wine.openExe httpget.exe…");
await startAndAnswer(page, () =>
  page.evaluate(async () => {
    const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
    const wine = await loadWineApp();
    await wine.openExe("/Home/Programs/httpget.exe");
  }),
);

// The guest fetches before it opens its window, so the transcript is the
// signal; the window only has to exist (its canvas is renderer-private).
await page.waitForFunction(() => document.querySelector('.yore-window[app="berrrywine"]'), null, {
  timeout: 120000,
  polling: 300,
});
console.log("[e2e] guest window up; waiting for the fetch transcript…");

let transcript = "";
for (let i = 0; i < 60; i++) {
  transcript = await page.evaluate(async () => {
    try {
      const vfs = await import("/sdk/system/files.ts");
      const blob = await vfs.readBlob("/Home/wine-httpget-result.txt");
      return await blob.text();
    } catch {
      return "";
    }
  });
  if (/total \d+ bytes received/.test(transcript)) break;
  await page.waitForTimeout(1000);
}

await page.waitForTimeout(1200);
await page.screenshot({ path: path.join(SHOTS, "wine-httpget.png") });
try {
  const box = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="berrrywine"]');
    const r = win.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await page.screenshot({ path: path.join(SHOTS, "wine-httpget-window.png"), clip: box });
} catch {}

console.log("\n===== GUEST TRANSCRIPT (Z:\\Home\\wine-httpget-result.txt) =====");
console.log(transcript.slice(0, 1400));
console.log("===============================================================\n");

const ok =
  /connect ok/.test(transcript) &&
  /HTTP\/1\.[01] 200/.test(transcript) &&
  /Example Domain/.test(transcript);
console.log(
  ok ? "RESULT: PASS — real Win32 winsock EXE reached the real internet ✓" : "RESULT: FAIL",
);
await browser.close();
cleanup();
process.exit(ok ? 0 : 1);
