// tinyemu-ctl.mjs — end-to-end proof of desktop control (/Ctl) from a TinyEMU
// guest (#727). TinyEMU's 2018 kernel has no virtio-vsock, so — unlike the
// qemu/v86 guests, which use vsock — it drives the desktop over the transport-
// neutral /Ctl protocol on the gateway's TCP listener (port 1024), reachable via
// its NIC + DHCP lease (#658). The guest carries a baked-in `pcctl` (a busybox
// `nc` wrapper at /usr/bin/pcctl). Verifies all three desktop-integration verbs:
//   1. guest→browser clipboard  — `pcctl clipset <t1>`  → the host clipboard = t1
//   2. app launch               — `pcctl open calc`     → the Calculator opens
//   3. browser→guest clipboard  — host clipboard := t2, `pcctl clipget` → t2
//      (read back through the 9p mount, which is network-independent)
//
// All assets are vendored (engine + riscv64 guest under vendor/tinyemu/), so
// nothing streams. Usage: node scripts/e2e/tinyemu-ctl.mjs [port]
// (expects dev-server.py already running on the port; default 8940)

import { vmWindow } from "./lib/machines-window.mjs";
import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8940";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

const T1 = `tclip-out-${Math.random().toString(36).slice(2, 8)}`; // guest → browser
const T2 = `tclip-in-${Math.random().toString(36).slice(2, 8)}`; // browser → guest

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
if (process.env.GUEST_CTL_DEBUG === "1")
  await page.addInitScript(() => {
    localStorage.setItem("yore.guestCtl.debug", "1");
  });
page.on("console", (m) => {
  const t = m.text();
  if ((/error|warn/i.test(m.type()) || t.startsWith("[guest-ctl]")) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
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
    name: "E2E TinyCtl",
    backendId: "tinyemu",
    profileId: "tinyemu-linux-riscv64",
  });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
});
// Boot-seeded windows (Tip of the Day) re-seed on a timer and composite above
// the manager — hard-remove them from the DOM before each click.
const nukeTips = () =>
  page.evaluate(() => {
    for (const w of document.querySelectorAll(
      '.yore-window[app="tips"], .yore-window[app="stickies"]',
    ))
      w.remove();
  });
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
/** @param {string} text @param {boolean} exact */
async function clickInManager(text, exact) {
  for (let i = 0; i < 10; i++) {
    await nukeTips();
    try {
      await manager.getByText(text, { exact }).first().click({ timeout: 3000 });
      return;
    } catch {
      await page.waitForTimeout(400);
    }
  }
  fail(`could not click ${JSON.stringify(text)} in the manager (Tips interception?)`);
}
await clickInManager("E2E TinyCtl", false);
await clickInManager("Start", true);

const term = vmWindow(page).locator('canvas:visible:has(+ textarea[aria-label="Terminal input"])');
await term.waitFor({ timeout: 30_000 });
console.log("tinyemu worker constructed; waiting for guest boot…");

await page.waitForTimeout(4000);
await term.click();
/** @param {string} cmd @param {number} [settleMs] */
async function guestRun(cmd, settleMs = 900) {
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
const readClip = () =>
  page.evaluate(async () => (await import("/sdk/system/clipboard.ts")).getClipboardText());
/** @param {string} t */
const setClip = (t) =>
  page.evaluate(async (v) => (await import("/sdk/system/clipboard.ts")).copyText(v), t);

// Gate: shell up AND /mnt/yore mounted (a ping write through the native 9p mount).
let pinged = false;
for (let i = 0; i < 8 && !pinged; i++) {
  await guestRun("echo up > /mnt/yore/Home/tc-ping.txt", 1500);
  pinged = !!(await readHostFile("/Home/tc-ping.txt"));
  if (!pinged) await page.waitForTimeout(2500);
}
if (!pinged) {
  await term.screenshot({ path: `${SHOT_DIR}/tinyemu-ctl-boot-fail.png` });
  fail("guest shell / 9p mount never came up");
}
console.log("guest shell up, /mnt/yore live");

// Gate: DHCP lease from the pool (pcctl needs the NIC + a default route).
let lease = null;
for (let i = 0; i < 10 && !lease; i++) {
  await guestRun("ifconfig eth0 > /mnt/yore/Home/tc-net.txt", 1200);
  const net = (await readHostFile("/Home/tc-net.txt")) || "";
  const m = net.match(/inet addr:(10\.0\.2\.\d+)/);
  if (m && m[1] !== "0.0.0.0") lease = m[1];
  if (!lease) await page.waitForTimeout(2500);
}
if (!lease) fail("eth0 never obtained a DHCP lease — pcctl can't reach the gateway");
console.log(`guest has DHCP lease → eth0 = ${String(lease)}`);

// ── 1. guest → browser clipboard (pcctl clipset) ────────────────────────────
let clip = "";
for (let attempt = 0; attempt < 4 && clip !== T1; attempt++) {
  await guestRun(`pcctl clipset ${T1}`, 3000);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    clip = await readClip();
    if (clip === T1) break;
    await page.waitForTimeout(1000);
  }
}
if (clip !== T1) {
  await term.screenshot({ path: `${SHOT_DIR}/tinyemu-ctl-clipset-fail.png` });
  fail(
    `guest→browser: clipboard is ${JSON.stringify(clip)}, wanted ${T1} (see tinyemu-ctl-clipset-fail.png)`,
  );
}
console.log(`OK: guest→browser clipboard over TCP /Ctl → ${JSON.stringify(clip)}`);

// ── 2. app launch (pcctl open calc) ─────────────────────────────────────────
let calcOpen = false;
for (let attempt = 0; attempt < 3 && !calcOpen; attempt++) {
  await term.click(); // re-focus the terminal input (page.evaluate can steal it)
  await guestRun("pcctl open calc", 3000);
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    calcOpen = await page.evaluate(() => !!document.querySelector('.yore-window[app="calc"]'));
    if (calcOpen) break;
    await page.waitForTimeout(1000);
  }
}
if (!calcOpen) fail("pcctl open calc — no Calculator window appeared");
console.log("OK: pcctl open calc over TCP /Ctl → Calculator window opened");

// ── 3. browser → guest clipboard (pcctl clipget, read back via 9p) ──────────
await setClip(T2);
await page.waitForTimeout(300);
let got = "";
for (let attempt = 0; attempt < 4 && got.trim() !== T2; attempt++) {
  // The Calculator step 2 opened is in front and has the keyboard. It covers
  // the terminal's lower right, so press the top left.
  await term.click({ position: { x: 20, y: 20 } });
  await guestRun("pcctl clipget > /mnt/yore/Home/tc-got.txt", 3000);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    got = (await readHostFile("/Home/tc-got.txt")) || "";
    if (got.trim() === T2) break;
    await page.waitForTimeout(1000);
  }
}
const vmWin = vmWindow(page);
await vmWin.screenshot({ path: `${SHOT_DIR}/tinyemu-ctl-verified.png` });
if (got.trim() !== T2) {
  fail(
    `browser→guest: guest read back ${JSON.stringify(got)}, wanted ${JSON.stringify(T2)} — see tinyemu-ctl-verified.png`,
  );
}
console.log(`OK: browser→guest clipboard over TCP /Ctl → guest read back ${JSON.stringify(T2)}`);

await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const f of ["tc-ping.txt", "tc-net.txt", "tc-got.txt"])
    await vfs.remove(`/Home/${f}`).catch(() => {});
});
console.log(
  "E2E PASS: TinyEMU desktop control + bidirectional clipboard over TCP /Ctl (no vsock needed)",
);
await browser.close();
process.exit(0);
