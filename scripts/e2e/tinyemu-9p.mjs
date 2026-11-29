// tinyemu-9p.mjs — end-to-end proof of the TinyEMU native virtio-9p → pc VFS
// bridge + the DHCP guest lease (#658).
//
// Boots the vendored riscv64 busybox guest in the TinyEMU backend (all assets
// local — nothing streams), then types commands into the guest's xterm console
// and verifies their effects host-side THROUGH the 9P mount itself:
//   1. /mnt/yore is mounted with trans=virtio on the "yorevfs" tag (native path,
//      no network involved) — proven from the guest's /proc/mounts
//   2. guest write → host VFS sees it (guest→host direction)
//   3. host VFS write → guest reads it back through the mount (host→guest)
//   4. eth0 holds a DHCP lease from the vnet pool (10.0.2.100–200), NOT the
//      old static 10.0.2.15
//
// Usage: node scripts/e2e/tinyemu-9p.mjs [port]
// (expects dev-server.py already running on the port; default 8934)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8934";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

const WRITE_TOKEN = `tinyemu-658-${Math.random().toString(36).slice(2, 8)}`;
const HOST_TOKEN = `host-says-${Math.random().toString(36).slice(2, 8)}`;

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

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
await page.goto(`${BASE}/?user=E2E&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
// Same SW dance as machines-guest-services.mjs: register + reload so every
// lazy .ts import (the machines manifest thunk) loads through the transpiler.
await page.evaluate(async () => {
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
// Await real desktop startup: SW control alone does not bind host services.
await page.evaluate(() => import("/shell/main.ts"));

// ── 1. create the VM record + drive the manager UI (row → Start) ────────────
// Kill the boot-seeded windows first (Tip of the Day + welcome sticky) — they
// composite ABOVE the manager and intercept the clicks (the documented
// focus-stealing trap from the #643 verification notes).
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      reg.killApp(id);
      await Promise.resolve();
    } catch {
      /* not running */
    }
  }
});
await page.evaluate(async () => {
  const store = await import("/apps/machines/store.ts");
  await store.createVm({
    name: "E2E TinyEMU",
    backendId: "tinyemu",
    profileId: "tinyemu-linux-riscv64",
  });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
});
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E TinyEMU").first().click();
await manager.getByText("Start", { exact: true }).click();

// The VM window mounts the xterm terminal in its shadow root.
const term = page.locator('.yore-window[app="machines"] .xterm');
await term.waitFor({ timeout: 30_000 });
console.log("tinyemu worker constructed; waiting for guest boot…");

// ── 2. wait for the guest shell + the native 9p mount ───────────────────────
// Boot is sub-second but init runs mount/udhcpc; probe by typing a ping write
// through the mount and polling the host VFS until it lands. The probe doubles
// as the "shell is up AND /mnt/yore is mounted" gate.
await page.waitForTimeout(4000);
await term.click(); // activate the VM window; xterm's textarea takes the keys
/** @param {string} cmd @param {number} [settleMs] */
async function guestRun(cmd, settleMs = 800) {
  await page.keyboard.type(cmd, { delay: 12 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(settleMs);
}
/** @param {string} path */
async function readHostFile(path) {
  return page.evaluate(async (p) => {
    const vfs = await import("/sdk/system/files.ts");
    const entry = await vfs.stat(p);
    if (!entry) return null;
    return (await vfs.readBlob(p)).text();
  }, path);
}
let pinged = false;
for (let i = 0; i < 8 && !pinged; i++) {
  await guestRun("echo up > /mnt/yore/Home/t9-ping.txt", 1500);
  pinged = !!(await readHostFile("/Home/t9-ping.txt"));
  if (!pinged) await page.waitForTimeout(2500);
}
if (!pinged) {
  await term.screenshot({ path: `${SHOT_DIR}/tinyemu-boot-fail.png` });
  fail("guest ping write never reached the host VFS (see tinyemu-boot-fail.png)");
}
console.log("guest shell up, /mnt/yore live");

// ── 3. transport proof: /proc/mounts shows trans=virtio on the yorevfs tag ────
await guestRun("cat /proc/mounts > /mnt/yore/Home/t9-mounts.txt", 1200);
const mounts = (await readHostFile("/Home/t9-mounts.txt")) || "";
const mountLine = mounts.split("\n").find((l) => l.includes("/mnt/yore"));
if (!mountLine || !mountLine.startsWith("yorevfs ") || !mountLine.includes("trans=virtio")) {
  fail(`/mnt/yore mount line is ${JSON.stringify(mountLine)} — wanted yorevfs + trans=virtio`);
}
console.log(`OK: native virtio-9p mount → ${mountLine.trim()}`);

// ── 4. guest→host write ─────────────────────────────────────────────────────
await guestRun(`echo ${WRITE_TOKEN} > /mnt/yore/Home/t9-write.txt`, 1200);
const wrote = await readHostFile("/Home/t9-write.txt");
if (!wrote || !wrote.includes(WRITE_TOKEN)) {
  fail(`/Home/t9-write.txt = ${JSON.stringify(wrote)} — guest write didn't land`);
}
console.log(`OK: guest write → host VFS = ${JSON.stringify(wrote.trim())}`);

// ── 5. host→guest read-back through the mount ───────────────────────────────
await page.evaluate(async (token) => {
  const vfs = await import("/sdk/system/files.ts");
  await vfs.write("/Home/t9-host.txt", { body: token });
}, HOST_TOKEN);
await guestRun("cat /mnt/yore/Home/t9-host.txt > /mnt/yore/Home/t9-round.txt", 1500);
const round = await readHostFile("/Home/t9-round.txt");
if (!round || !round.includes(HOST_TOKEN)) {
  fail(`/Home/t9-round.txt = ${JSON.stringify(round)} — host→guest read-back failed`);
}
console.log(`OK: host write read back by guest = ${JSON.stringify(round.trim())}`);

// ── 6. DHCP lease from the vnet pool (not the old static .15) ───────────────
// udhcpc runs in the background; the lease can trail boot by a few seconds.
let lease = null;
for (let i = 0; i < 10 && !lease; i++) {
  await guestRun("ifconfig eth0 > /mnt/yore/Home/t9-net.txt", 1200);
  const net = (await readHostFile("/Home/t9-net.txt")) || "";
  const m = net.match(/inet addr:(10\.0\.2\.\d+)/);
  if (m && m[1] !== "0.0.0.0") lease = m[1];
  if (!lease) await page.waitForTimeout(2500);
}
if (!lease) fail("eth0 never obtained an address");
const last = Number(lease.split(".")[3]);
if (last < 100 || last > 200) {
  fail(`eth0 is ${String(lease)} — outside the DHCP pool 10.0.2.100–200 (static fallback?)`);
}
console.log(`OK: DHCP lease from the pool → eth0 = ${String(lease)}`);

// ── 7. screenshot + cleanup ─────────────────────────────────────────────────
await guestRun("mount | grep 9p; ifconfig eth0 | grep inet", 1200);
await page.waitForTimeout(800);
const vmWin = page.locator('.yore-window[app="machines"]').last();
await vmWin.screenshot({ path: `${SHOT_DIR}/tinyemu-9p-verified.png` });
await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const f of [
    "t9-ping.txt",
    "t9-mounts.txt",
    "t9-write.txt",
    "t9-host.txt",
    "t9-round.txt",
    "t9-net.txt",
  ]) {
    await vfs.remove(`/Home/${f}`).catch(() => {});
  }
});
console.log("E2E PASS: tinyemu native virtio-9p + DHCP verified (tinyemu-9p-verified.png)");
await browser.close();
process.exit(0);
