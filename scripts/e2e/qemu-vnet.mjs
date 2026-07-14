// qemu-vnet.mjs — end-to-end proof of the QEMU backend's vnet NIC bridging
// (#428 Phase 1: -netdev wasm rings → qemu-worker pump → v86-net-bridge →
// js/vnet lwIP LAN).
//
// Boots the vendored 64-bit Linux profile (qemu backend), whose rcS runs
// udhcpc against the vnet gateway automatically, then types commands into the
// guest VGA console to prove the network path from inside:
//   1. udhcpc lease landed (eth0 has the 10.0.2.x address)
//   2. mount -t 9p -o trans=tcp against the gateway :564 → write a file →
//      the host VFS must see it (proves TCP end to end through the NIC)
//
// Usage: node scripts/e2e/qemu-vnet.mjs [port]
// (expects dev-server.py already running on the port; default 8931)

import { chromium } from "playwright";

const PORT = process.argv[2] || "8931";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";
const FILE_TOKEN = `hello-from-qemu-net-${Math.random().toString(36).slice(2, 8)}`;

function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => {
  const t = m.text();
  if (/error|warn/i.test(m.type()) && !/favicon|Autoplay/.test(t)) console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
// Machines is a .ts app — the page must be SW-controlled before openApp fires
// the manifest's import("./index.ts") thunk (same dance as
// machines-guest-services.mjs; see the comment there).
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

// ── 1. vnet up + 9P listening ────────────────────────────────────────────────
const status = await page.evaluate(async () => {
  const vnet = await import("/js/vnet/index.js");
  await vnet.enable({ persist: false });
  return vnet.getStatus();
});
console.log("vnet status:", JSON.stringify(status));
if (!status.enabled) fail("vnet did not enable");
const svc = Object.fromEntries((status.services || []).map((s) => [s.port, s.listening]));
if (!svc[564]) fail("9P service not listening on 564");

// ── 2. boot the vendored 64-bit Linux guest via the real qemu backend ───────
await page.evaluate(async () => {
  const store = await import("/js/apps/machines/store.ts");
  await store.createVm({ name: "E2E QemuNet", backendId: "qemu", profileId: "qemu-linux-x86_64" });
  const reg = await import("/js/app-registry.js");
  await reg.openApp("machines");
});
const manager = page.locator('.tk-window[app="machines"][name="Machines"]');
await manager.getByText("E2E QemuNet").first().click();
await manager.getByText("Start", { exact: true }).click();
await page.locator('.tk-window[app="machines"] canvas').waitFor({ timeout: 60_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.tk-window[app="machines"]')].find((w) =>
    w.$root?.querySelector("canvas"),
  );
  if (!vm) throw new Error("no canvas in VM window");
  window.__vmWin = vm;
  window.__vmCanvas = vm.$root.querySelector("canvas");
});
console.log("qemu worker constructed; waiting for guest boot…");

// Wait for the console to settle (kernel boot → /bin/sh prompt on tty1).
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
const bootDeadline = Date.now() + 240_000;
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
const canvas = page.locator("canvas").last();
await canvas.screenshot({ path: `${SHOT_DIR}/qemu-net-booted.png` });
console.log("guest console settled; screenshot: qemu-net-booted.png");

// ── 3. type commands into the guest ─────────────────────────────────────────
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

// DHCP: rcS backgrounds udhcpc at boot; give it a nudge in case the lease
// hasn't landed yet, then show the address for the screenshot record.
await guestRun("udhcpc -i eth0 -n -q", 8000);
await guestRun("ip addr show eth0", 2500);
await canvas.screenshot({ path: `${SHOT_DIR}/qemu-net-dhcp.png` });

// 9P over TCP through the NIC: mount the gateway export, write a file.
await guestRun("mkdir -p /mnt/pc && mount -t 9p -o trans=tcp,port=564 10.0.2.1 /mnt/pc", 8000);
await guestRun(`echo ${FILE_TOKEN} > /mnt/pc/Home/from-qemu-net.txt`, 5000);

let text = null;
const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  text = await page.evaluate(async () => {
    const vfs = await import("/js/vfs/index.js");
    const entry = await vfs.stat("/Home/from-qemu-net.txt");
    if (!entry) return null;
    const blob = await vfs.readBlob("/Home/from-qemu-net.txt");
    return (await blob.text()).trim();
  });
  if (text) break;
  await page.waitForTimeout(2000);
}
await canvas.screenshot({ path: `${SHOT_DIR}/qemu-net-9p.png` });
if (text !== FILE_TOKEN) fail(`9p-over-tcp write not visible on host (got: ${JSON.stringify(text)})`);
console.log(`OK: guest wrote ${JSON.stringify(text)} into pc's VFS over the vnet NIC`);

await browser.close();
console.log("E2E PASS");
