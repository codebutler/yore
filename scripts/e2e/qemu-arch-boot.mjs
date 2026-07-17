// qemu-arch-boot.mjs — end-to-end proof of the disc-packaged QEMU aarch64 /
// riscv64 targets (#640): install-on-first-boot through the REAL channel +
// Setup-wizard + ensureDisc path, then boot the -M virt guest to its
// virtio-gpu framebuffer console and prove the keyboard reaches it.
//
// The channel is served locally: Playwright routes intercept the package
// host's latest.json + versioned .iso and answer with a locally built disc
// (scripts/build-qemu-arch-disc.mjs output), so this runs with no live R2
// publish — CI/PR runs prove the whole pipeline except the production URL
// (same posture as disc-install.mjs; see .claude/rules/disc-packages.md).
//
// Usage: node scripts/e2e/qemu-arch-boot.mjs <aarch64|riscv64> [port] [iso]
// (expects dev-server.py already running on the port; default 8931; iso
// defaults to dist/qemu-<arch>.iso)

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const ARCH = process.argv[2];
if (ARCH !== "aarch64" && ARCH !== "riscv64") {
  console.error("usage: node scripts/e2e/qemu-arch-boot.mjs <aarch64|riscv64> [port] [iso]");
  process.exit(2);
}
const PORT = process.argv[3] || "8931";
const BASE = `http://localhost:${PORT}`;
const ISO_PATH = process.argv[4] || `dist/qemu-${ARCH}.iso`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";
const PKG = `qemu-${ARCH}`;
const PROFILE = `qemu-linux-${ARCH}`;

function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const iso = readFileSync(ISO_PATH);
const isoSha = createHash("sha256").update(iso).digest("hex");
console.log(`serving ${ISO_PATH} (${iso.length} bytes, sha256 ${isoSha.slice(0, 12)}…)`);

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => {
  const t = m.text();
  if (/error|warn/i.test(m.type()) && !/favicon|Autoplay/.test(t)) {
    console.log(`[page:${m.type()}] ${t}`);
  }
});

// The local channel: latest.json + the versioned .iso, straight from disk.
const channelBase = `https://pc-previews.eric-c6b.workers.dev/packages/${PKG}`;
await page.route(`${channelBase}/latest.json`, (route) =>
  route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      version: 1,
      image: { url: `${channelBase}/1.iso`, bytes: iso.length, sha256: isoSha },
    }),
  }),
);
await page.route(`${channelBase}/1.iso`, (route) =>
  route.fulfill({ contentType: "application/x-iso9660-image", body: iso }),
);

await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
await page.evaluate(() => {
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  // Disable the screensaver ("Never") — a TCG-on-wasm boot leaves the page
  // idle for minutes, and a saver kicking in would steal the keyboard from
  // the guest and cover the canvas (cb.saver is read by initScreensaver).
  localStorage.setItem("cb.saver", JSON.stringify({ timeoutSec: null, enabled: false }));
});
// Machines is a .ts app — the page must be SW-controlled before openApp fires
// the manifest's import("./index.ts") thunk (same dance as qemu-vnet.mjs).
await page.evaluate(async () => {
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
await page.waitForTimeout(1500);

// ── create + start the arch VM through the real manager ─────────────────────
await page.evaluate(
  async ({ profile }) => {
    const store = await import("/js/apps/machines/store.ts");
    await store.createVm({ name: "E2E Arch", backendId: "qemu", profileId: profile });
    const reg = await import("/js/app-registry.ts");
    await reg.openApp("machines");
  },
  { profile: PROFILE },
);
const manager = page.locator('.tk-window[app="machines"][name="Machines"]');
await manager.getByText("E2E Arch").first().click();
await manager.getByText("Start", { exact: true }).click();

// ── the Setup wizard appears (ensureDisc) — drive it like a user ────────────
const wizard = page.locator('.tk-window[app="installer"]');
await wizard.waitFor({ timeout: 30_000 });
console.log("Setup wizard open — Choose Components");
await wizard.getByText("Next ›").click(); // single required component, pre-checked
// Progress runs (local iso — quick), then the Finish banner page.
await wizard.getByText("Finish", { exact: true }).waitFor({ timeout: 120_000 });
await page.screenshot({ path: `${SHOT_DIR}/qemu-${ARCH}-wizard-finish.png` });
await wizard.getByText("Finish", { exact: true }).click();
console.log("disc installed + mounted");

// ── guest boots to the virtio-gpu console ────────────────────────────────────
await page.locator('.tk-window[app="machines"] canvas').waitFor({ timeout: 120_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.tk-window[app="machines"]')].find((w) =>
    w.$root?.querySelector("canvas"),
  );
  if (!vm) throw new Error("no canvas in VM window");
  window.__vmWin = vm;
  window.__vmCanvas = vm.$root.querySelector("canvas");
});
console.log("qemu worker constructed; waiting for guest boot…");

// Dense canvas hash (every pixel's red channel) — same probe as qemu-vnet.mjs.
async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i]) | 0;
    return `${c.width}x${c.height}:${h}`;
  });
}

// Wait for the console to settle (kernel log + shell prompt painted, then
// nothing for a while). TCG-on-wasm boots take a while, and the kernel log
// has multi-second probe pauses mid-boot — require a LONG stable window
// (8 × 3 s) so a driver-probe stall doesn't read as "booted".
let last = "";
let stable = 0;
const deadline = Date.now() + 600_000;
for (;;) {
  await page.waitForTimeout(3000);
  const h = await canvasHash();
  if (h === last && !h.endsWith(":0")) stable++;
  else stable = 0;
  last = h;
  if (stable >= 8) break;
  if (Date.now() > deadline) fail("guest console never settled");
}
console.log("console settled:", last);

// ── keyboard reaches the guest (virtio-keyboard end to end) ─────────────────
await page.evaluate(() => window.__vmCanvas.focus());
await page.keyboard.type("uname -a", { delay: 40 });
await page.keyboard.press("Enter");
await page.waitForTimeout(4000);
const after = await canvasHash();
if (after === last) fail("console pixels unchanged after typing — keyboard didn't reach the guest");
console.log("keyboard input echoed on the console");

const shot = `${SHOT_DIR}/qemu-${ARCH}-console.png`;
await page.evaluate(() => {
  // Screenshot hygiene: hide every other window above the VM.
  for (const w of document.querySelectorAll(".tk-window")) {
    if (w !== window.__vmWin) w.style.display = "none";
  }
});
await page.locator('.tk-window[app="machines"] canvas').first().screenshot({ path: shot });
console.log("screenshot:", shot);

console.log(`E2E PASS: qemu ${ARCH} disc install + virt guest boot + keyboard`);
await browser.close();
