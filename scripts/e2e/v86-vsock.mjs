// v86-vsock.mjs — end-to-end proof of /Ctl over virtio-vsock on the v86
// backend (#708): a guest drives the desktop with NO NIC in the path.
//
// Boots the real Buildroot 6.8 profile (ctlVsock: true — the patched libv86's
// VirtioVsock device + this kernel's CONFIG_VIRTIO_VSOCKETS), delivers the
// static i686 `pcctl` client through the 9p automount (pc's VFS at /mnt —
// itself NIC-independent), and WITHOUT configuring any network:
//   1. `pcctl clipset <token>` → the host clipboard must change
//   2. `pcctl open calc`      → the Calculator window must open
//
// Build the client first (once):
//   gcc -m32 -static -Os -o scripts/e2e/.cache/pcctl vendor/qemu/guest/pcctl.c
// (needs gcc-multilib; CI does this in its own step). The kernel image is the
// same cached buildroot-bzimage68.bin the guest-services e2e uses.
//
// Usage: node scripts/e2e/v86-vsock.mjs [port]
// (expects dev-server.py already running on the port; default 8936)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";
import { existsSync, readFileSync } from "fs";

const PORT = process.argv[2] || "8936";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

const CLIP_TOKEN = `vsock-708-${Math.random().toString(36).slice(2, 8)}`;

function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const pcctlPath = new URL("./.cache/pcctl", import.meta.url);
if (!existsSync(pcctlPath)) fail("scripts/e2e/.cache/pcctl missing — build it (see header)");
const pcctlB64 = readFileSync(pcctlPath).toString("base64");

const localImage = existsSync(new URL("./.cache/buildroot-bzimage68.bin", import.meta.url))
  ? `${BASE}/scripts/e2e/.cache/buildroot-bzimage68.bin`
  : null;
if (!localImage)
  fail("scripts/e2e/.cache/buildroot-bzimage68.bin missing (see e2e.yml cache step)");

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);
page.on("console", (m) => {
  const t = m.text();
  if (/error|warn/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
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

// Kill the boot-seeded windows that intercept clicks (Tips + welcome sticky).
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      await reg.killApp(id);
    } catch {
      /* not running */
    }
  }
});

// Stage pcctl + the test script in pc's VFS so the guest fetches BOTH through
// the 9p automount — delivery itself is NIC-independent, and the script keeps
// the typed surface down to one short constant command (the #708 issue's
// documented keyboard-char-drop trap: long typed tokens arrive corrupted, so
// nothing assertion-critical may travel via synthesized keystrokes).
await page.evaluate(
  async ({ b64, token }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const vfs = await import("/sdk/system/files.ts");
    // BINARY payloads use the `blob:` field — vfs.write's body: only accepts a
    // string (a Blob body is silently stored as empty). Learned the hard way.
    await vfs.write("/Home/pcctl", { blob: new Blob([bytes]) });
    // Stage the whole flow as a guest script so nothing assertion-critical
    // rides synthesized keystrokes (the #708 keyboard-char-drop trap): the only
    // typed line is the short, idempotent `sh /mnt/Home/v.sh`.
    const script = [
      "cp /mnt/Home/pcctl /tmp/pcctl",
      "chmod +x /tmp/pcctl",
      `/tmp/pcctl clipset ${token}`,
      "/tmp/pcctl open calc",
      "echo VSOCK-E2E-DONE",
    ].join("\n");
    await vfs.write("/Home/v.sh", { body: script });
  },
  { b64: pcctlB64, token: CLIP_TOKEN },
);
console.log("pcctl + test script staged in /Home");

// Boot buildroot6 via the real backend (ctlVsock: true in the catalog).
await page.evaluate(async (imageUrl) => {
  const { v86Backend } = await import("/apps/machines/backends/v86.ts");
  const orig = v86Backend.catalog.bind(v86Backend);
  v86Backend.catalog = () =>
    orig().map((p) =>
      p.id === "buildroot6"
        ? { ...p, config: { ...p.config, bzimage: { url: imageUrl, async: false } } }
        : p,
    );
  const store = await import("/apps/machines/store.ts");
  await store.createVm({ name: "E2E Vsock", backendId: "v86", profileId: "buildroot6" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
}, localImage);
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E Vsock").first().click();
await manager.getByText("Start", { exact: true }).click();
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 30_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.yore-window[app="machines"]')].find((w) =>
    w.$root?.querySelector("canvas"),
  );
  if (!vm) throw new Error("no canvas in VM window");
  window.__vmWin = vm;
  window.__vmCanvas = vm.$root.querySelector("canvas");
});
console.log("v86 worker constructed; waiting for guest boot…");

async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) | 0;
    return h;
  });
}
let settled = false;
let last = null;
const bootDeadline = Date.now() + 180_000;
while (Date.now() < bootDeadline) {
  await page.waitForTimeout(4000);
  const h = await canvasHash();
  if (h !== 0 && h === last) {
    settled = true;
    break;
  }
  last = h;
}
if (!settled) fail("guest console never settled (boot timeout)");
await page.waitForTimeout(2000);
console.log("guest console settled");

// ── type commands into the guest (the machines-guest-services apparatus) ────
await page.evaluate(() => {
  window.__vmWin.classList.add("active");
  window.__vmCanvas.focus();
});
const SHIFTED = {
  "|": "Backslash",
  "!": "Digit1",
  ":": "Semicolon",
  '"': "Quote",
  ">": "Period",
  "<": "Comma",
  "?": "Slash",
  _: "Minus",
  "&": "Digit7",
  "{": "BracketLeft",
  "}": "BracketRight",
};
async function guestType(s) {
  for (const ch of s) {
    if (/[A-Z]/.test(ch)) await page.keyboard.press(`Shift+Key${ch}`);
    else if (SHIFTED[ch]) await page.keyboard.press(`Shift+${SHIFTED[ch]}`);
    else await page.keyboard.press(ch === " " ? "Space" : ch);
    await page.waitForTimeout(30);
  }
}
async function guestRun(cmd, settleMs = 1500) {
  await guestType(cmd);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(settleMs);
}
await guestRun(""); // wake the prompt

// Run the staged script — NOTE: no ifconfig/DHCP anywhere; the NIC stays
// unconfigured. The one typed line is short and, if a keystroke drops, simply
// retried (the script itself is idempotent).
let clip = "";
for (let attempt = 0; attempt < 4 && clip !== CLIP_TOKEN; attempt++) {
  await guestRun("sh /mnt/Home/v.sh", 4000);
  const clipDeadline = Date.now() + 15_000;
  while (Date.now() < clipDeadline) {
    clip = await page.evaluate(async () => {
      const { getClipboardText } = await import("/sdk/system/clipboard.ts");
      return getClipboardText();
    });
    if (clip === CLIP_TOKEN) break;
    await page.waitForTimeout(1500);
  }
}
const canvas = page.locator('.yore-window[app="machines"] canvas').last();
if (clip !== CLIP_TOKEN) {
  await canvas.screenshot({ path: `${SHOT_DIR}/v86-vsock-clip-fail.png` });
  fail(`clipboard is ${JSON.stringify(clip)}, wanted ${CLIP_TOKEN} (see v86-vsock-clip-fail.png)`);
}
console.log(`OK: pcctl clipset over vsock (no NIC) → host clipboard = ${JSON.stringify(clip)}`);

// ── 2. open calc over vsock (the script's last verb) ────────────────────────
let calcOpen = false;
const calcDeadline = Date.now() + 30_000;
while (Date.now() < calcDeadline) {
  calcOpen = await page.evaluate(() => !!document.querySelector('.yore-window[app="calc"]'));
  if (calcOpen) break;
  await page.waitForTimeout(1500);
}
if (!calcOpen) {
  await canvas.screenshot({ path: `${SHOT_DIR}/v86-vsock-calc-fail.png` });
  fail("pcctl open calc — no Calculator window appeared (see v86-vsock-calc-fail.png)");
}
console.log("OK: pcctl open calc over vsock → Calculator window opened");

// ── screenshot: desktop with the VM + the vsock-opened Calc ─────────────────
await page.screenshot({ path: `${SHOT_DIR}/v86-vsock-verified.png` });
// Clean up the staged files.
await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const f of ["/Home/pcctl", "/Home/v.sh"]) await vfs.remove(f).catch(() => {});
});
console.log(
  "E2E PASS: /Ctl over virtio-vsock on v86 — clipset + open calc with no NIC (v86-vsock-verified.png)",
);
await browser.close();
process.exit(0);
