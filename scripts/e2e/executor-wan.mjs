// executor-wan.mjs — ticket #711: Executor's classic-Mac MacTCP `.IPP` veneer
// reaches the REAL internet end-to-end, in a real browser, through the whole pc
// network stack.
//
// Path exercised (every layer real): the in-engine MacTCP self-test drives the
// `.IPP` driver exactly as a classic app does — OpenDriver("\p.IPP") + PBControl
// on a real TCPiopb (TCPCreate / TCPActiveOpen / TCPSend / TCPRcv) — and those
// csCodes flow: mactcp_bridge.cpp → the futex SOCK_* ring → mactcp-servicer.ts →
// the net bridge → vnet hostConnect → the lwIP stack + wan0 slirp → the Wisp
// client → a LOCAL Wisp relay (scripts/e2e/wisp-local-relay.mjs) → the agent
// proxy's CONNECT tunnel → the real internet. The guest sends a real HTTP/1.0
// request and TCPRcv returns the real "HTTP/1.1 200 OK" from example.com.
//
// Why a local relay + a `Host:` header: Chromium's egress in the sandbox is
// confined to localhost + the agent proxy (a public relay's WS upgrade is
// reset), and the proxy is a Host-checking MITM. The relay is a real Wisp v1
// gateway the browser CAN reach over ws://127.0.0.1; it routes the guest's HTTP
// by the request's Host header (so a MacTCP app needs no DNR). The ONLY
// substitution in the whole chain is the relay endpoint — the seam
// sdk/system/vnet/internal/wan/providers.ts abstracts; on a deploy with open egress you point at
// a public relay and delete the override.
//
// Run: node scripts/e2e/executor-wan.mjs [--base http://localhost:8822] [--shots dir]
// Requires: a dev server on --base, and `bun` on PATH (for the relay).

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @param {string} n @param {string} d */
const arg = (n, d) => {
  const i = process.argv.indexOf("--" + n);
  const value = i > 0 ? process.argv[i + 1] : undefined;
  return value || d;
};
const BASE = arg("base", "http://localhost:8822");
const SHOTS = arg("shots", path.join(tmpdir(), "executor-wan-shots"));
const HERE = path.dirname(fileURLToPath(import.meta.url));
await mkdir(SHOTS, { recursive: true });

// The self-test target: a placeholder off-LAN IP + an HTTP request whose Host
// header names the real site (the relay routes by Host). 198.51.100.0/24 is
// TEST-NET-2 — guaranteed non-LAN, so lwIP routes it out wan0.
const SELFTEST = "198.51.100.9:80:GET / HTTP/1.0\r\nHost: example.com\r\nConnection: close\r\n\r\n";

const relay = spawn("bun", [path.join(HERE, "wisp-local-relay.mjs"), "--port", "0"], {
  stdio: ["ignore", "pipe", "inherit"],
  // Seed the placeholder self-test IP → the real host, so the relay connects
  // immediately (no Host-peek deferral → no SYN retransmit → the full response
  // arrives in order). See wisp-local-relay.mjs's RELAY_STATIC_MAP comment.
  env: {
    ...process.env,
    RELAY_DEBUG: process.env.RELAY_DEBUG || "",
    RELAY_STATIC_MAP: "198.51.100.9=example.com",
  },
});
/** @type {Promise<number>} */
const relayPortPromise = new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => {
    rej(new Error("relay never came up"));
  }, 10000);
  relay.stdout.on("data", (/** @type {Buffer} */ d) => {
    buf += d.toString();
    const m = buf.match(/RELAY LISTENING (\d+)/);
    if (m) {
      clearTimeout(t);
      res(Number(m[1]));
    }
  });
  relay.on("error", rej);
});
const relayPort = await relayPortPromise;
console.log(`[e2e] local Wisp relay on ws://127.0.0.1:${String(relayPort)}`);
const cleanup = () => {
  try {
    relay.kill("SIGKILL");
  } catch {}
};
process.on("exit", cleanup);

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
/** @type {string[]} */
const trace = [];
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message.slice(0, 200));
});
page.on("console", (m) => {
  const t = m.text();
  if (/mactcp|SELFTEST/i.test(t)) {
    trace.push(t);
    console.log("[mactcp]", t.slice(0, 200));
  } else if (/vnet|wan|wisp|relay|hostConnect|ERROR/i.test(t))
    console.log("[console]", t.slice(0, 180));
});

console.log("[e2e] boot pc…");
await page.goto(BASE + "/?user=E2E");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

// Point the uplink at the local relay through the PRODUCT's own seam — the
// `custom` provider (pc#799) — rather than monkey-patching the registry.
await page.evaluate(
  ({ selftest, relayUrl }) => {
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
    localStorage.setItem("yore.executor.netSelfTest", selftest);
    localStorage.setItem("yore.executor.netDebug", "1");
  },
  { selftest: SELFTEST, relayUrl: `ws://127.0.0.1:${String(relayPort)}/` },
);
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 30000,
});

console.log("[e2e] enable vnet (relay uplink) + wait for connection…");
await page.evaluate(async () => {
  const vnet = await import("/sdk/system/vnet.ts");
  await vnet.enable();
  for (let i = 0; i < 60; i++) {
    if (vnet.getStatus().wan?.connected) return;
    await new Promise((r) => setTimeout(r, 300));
  }
});

// Boot the EMULATOR (not just the hub): show() opens the hub + seeds the
// bundled TeachText, then openFile(TeachText) cold-boots the engine — and
// yore_mactcp_init() runs the self-test during that boot.
console.log("[e2e] boot the Executor engine via TeachText (self-test fires in yore_mactcp_init)…");
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  const executor = await reg.loadAppModule("executor");
  executor.show(); // opens the hub → seeds /Home/Library/executor/Mac/TeachText
  const vfs = await import("/sdk/system/files.ts");
  for (let i = 0; i < 40; i++) {
    if (await vfs.stat("/Home/Library/executor/Mac/TeachText").catch(() => null)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await executor.openFile({ path: "/Home/Library/executor/Mac/TeachText" }); // cold-boots the engine
});

// Wait for the SELFTEST to finish (PASS/FAIL line) or time out. First boot
// self-extracts a System Folder, so allow a generous window.
const deadline = Date.now() + 150000;
while (Date.now() < deadline) {
  if (trace.some((l) => /SELFTEST (PASS|FAIL|TCPRcv)/.test(l))) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(1500);
try {
  await page.screenshot({ path: path.join(SHOTS, "executor-wan.png") });
} catch {}

console.log("\n===== MacTCP SELF-TEST TRACE =====");
for (const l of trace) console.log(l);
console.log("==================================\n");

// NOTE on the trace: the in-engine self-test ends with its OWN verdict line,
// and for this run it reads "SELFTEST FAIL rcv-mismatch". That is EXPECTED and
// is not a connectivity failure — the self-test's built-in assertion compares
// the received bytes to the bytes it sent, because it was written for the LAN
// echo service (#724). Here we deliberately point it at a web server, so the
// reply is an HTTP response rather than an echo. The real assertion for this
// e2e is below: the driver connected, and TCPRcv returned a genuine
// "HTTP/1.1 200 OK" from the internet.
const joined = trace.join("\n");
const gotResponse =
  /TCPRcv[^\n]*data='HTTP\/1\.[01] 200/i.test(joined) || /data='HTTP\/1\.[01] 200/i.test(joined);
const connected = /TCPActiveOpen err=0/.test(joined);
const ok = connected && gotResponse;
console.log(
  ok
    ? "RESULT: PASS — Executor MacTCP .IPP driver reached the real internet ✓"
    : "RESULT: FAIL — connected=" + String(connected) + " gotResponse=" + String(gotResponse),
);
await browser.close();
cleanup();
process.exit(ok ? 0 : 1);
