import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// v86-mouse-abs.mjs — end-to-end proof of v86 seamless (absolute) mouse (#727).
//
// v86 emulates VMware's vmmouse absolute pointing device; the machines backend
// now auto-switches into seamless 1:1 tracking when a guest activates it (the
// `vmware-absolute-mouse` bus event → the host hides the cursor and forwards
// `mouse-absolute` coords, no click-to-capture). A GUI guest activates vmmouse
// through its X driver; the console Buildroot guest has none, so this test
// activates it directly from userspace with a tiny helper (vmmouse-enable.c:
// ring-3 `inl` on the VMware backdoor port 0x5658 — no iopl, matching the
// Windows Tools installer's TouchBackDoor probe). Two assertions, both real
// hardware round-trips — no mocking:
//   1. after the guest enables vmmouse, the HOST switches to seamless — the VM
//      canvas cursor becomes "none" (guest → v86 device → bus event → host).
//   2. moving the host pointer over the canvas centre lands an ABSOLUTE packet
//      in the guest-readable queue: the helper reads it back (0..65535 range)
//      and relays it over the vsock /Ctl clipboard; x/y must be ~mid-range
//      (host → mouse-abs → v86 device queue → guest `in` → clipboard).
//
// Build the two i686 guest clients first (CI does this in its own step):
//   gcc -m32 -static -Os -o scripts/e2e/.cache/pcctl vendor/qemu/guest/pcctl.c
//   gcc -m32 -static -Os -o scripts/e2e/.cache/vmmouse-enable scripts/e2e/vmmouse-enable.c
//
// Every wait is on a real signal, not a fixed window: a retried idempotent
// handshake proves the shell is live, staging and the run each report
// completion through a done-file over 9p, and the pointer is moved until the
// host has actually gone seamless and the guest has finished reading. (The
// old fixed 9 s wiggle started when the command was typed; on a slow host the
// guest was still copying its binaries over 9p when it ended — #1132.)
//
// Usage: node scripts/e2e/v86-mouse-abs.mjs [port]   (dev-server.py already up)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";
import { guestConsole } from "./lib/guest-console.mjs";
import { existsSync, readFileSync } from "fs";

const PORT = process.argv[2] || "8938";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

/** @param {string} p */
const b64 = (p) => {
  const url = new URL(p, import.meta.url);
  if (!existsSync(url)) fail(`${p} missing — build it (see header)`);
  return readFileSync(url).toString("base64");
};
const pcctlB64 = b64("./.cache/pcctl");
const vmmouseB64 = b64("./.cache/vmmouse-enable");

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
const mouseLogs = [];
await page.addInitScript(installBrowserInspection);
page.on("console", (m) => {
  const t = m.text();
  if (/machines-mouse/i.test(t)) mouseLogs.push(t);
  if (/error/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  localStorage["yore.machines.mouseDebug"] = "1";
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
await page.evaluate(() => {
  localStorage["yore.machines.mouseDebug"] = "1";
});

// Boot-seeded windows re-seed on a timer and sit above the manager — hard-remove
// them from the DOM before each interaction so they can't intercept clicks.
const nukeTips = () =>
  page.evaluate(() => {
    for (const w of document.querySelectorAll(
      '.yore-window[app="tips"], .yore-window[app="stickies"]',
    ))
      w.remove();
  });
await nukeTips();

// Stage both i686 clients + the run script in pc's VFS; the guest fetches them
// through the 9p automount at /mnt. BINARY payloads use the `blob:` field (a
// string-only `body:` would store an empty file — #730). The run script enables
// vmmouse, reads one absolute packet back, and relays it over the vsock /Ctl
// clipboard (the NIC-free channel proven in #708) so the host can assert it.
await page.evaluate(
  async ({ pcctl, vmmouse }) => {
    const vfs = await import("/sdk/system/files.ts");
    /** @param {string} s */
    const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    await vfs.write("/Home/pcctl", { blob: new Blob([bytes(pcctl)]) });
    await vfs.write("/Home/vmmouse-enable", { blob: new Blob([bytes(vmmouse)]) });
    await vfs.write("/Home/mabs-stage.sh", {
      body: [
        "cp /mnt/Home/pcctl /tmp/pcctl && chmod +x /tmp/pcctl",
        "cp /mnt/Home/vmmouse-enable /tmp/vm && chmod +x /tmp/vm",
        "echo $? > /mnt/Home/mabs.staged",
      ].join("\n"),
    });
    await vfs.write("/Home/mabs.sh", {
      body: [
        // vm enables vmmouse (→ host goes seamless) then polls ~8s for a
        // packet, writing the latest "x y buttons" it reads to /tmp/absxy.txt.
        "/tmp/vm /tmp/absxy.txt",
        '/tmp/pcctl clipset "MOUSEABS $(cat /tmp/absxy.txt 2>/dev/null)"',
        "echo $? > /mnt/Home/mabs.done",
      ].join("\n"),
    });
  },
  { pcctl: pcctlB64, vmmouse: vmmouseB64 },
);
console.log("pcctl + vmmouse-enable + run script staged in /Home");

// Boot buildroot6 (ctlVsock: true) via the real backend.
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
  await store.createVm({ name: "E2E MouseAbs", backendId: "v86", profileId: "buildroot6" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
}, localImage);
await nukeTips();
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E MouseAbs").first().click({ timeout: 15_000 });
await nukeTips();
await manager.getByText("Start", { exact: true }).click({ timeout: 15_000 });
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 30_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.yore-window[app="machines"]')].find((w) =>
    window.__pcE2E?.root(w)?.querySelector("canvas"),
  );
  if (!vm) throw new Error("no canvas in VM window");
  const mountedCanvas = window.__pcE2E?.root(vm)?.querySelector("canvas");
  if (!(vm instanceof HTMLElement) || !mountedCanvas)
    throw new Error("VM window/canvas is missing");
  window.__vmWin = vm;
  window.__vmCanvas = mountedCanvas;
});
console.log("v86 worker constructed; waiting for guest boot…");

async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    if (!c) throw new Error("VM canvas is missing");
    const context = c.getContext("2d");
    if (!context) throw new Error("VM canvas context is missing");
    const d = context.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 97) {
      const byte = d[i];
      if (byte === undefined) throw new Error("Missing pixel byte");
      h = (h * 31 + byte) | 0;
    }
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

await page.evaluate(() => {
  window.__vmWin?.classList.add("active");
  window.__vmCanvas?.focus();
});

const guest = guestConsole(page);

// Where is the VM canvas on screen? (Recomputed fresh inside the loop — the
// console canvas can resize/reposition as the guest settles.)
const canvasCentre = () =>
  page.evaluate(() => {
    const r = window.__vmCanvas.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  });

// Readiness: an idempotent command whose result reaches the host over 9p, the
// only thing typed more than once (lib/guest-console.mjs).
if (!(await guest.waitForShell("mabs-ready.txt")))
  fail("the guest shell never wrote /Home/mabs-ready.txt (not ready)");
await guest.line("sh /mnt/Home/mabs-stage.sh");
const staged = await guest.waitForHostFile("/Home/mabs.staged", 120_000);
if (staged !== "0") fail(`staging the guest clients failed (mabs.staged = ${String(staged)})`);
console.log("guest shell ready; clients staged");

// Run it, and move the pointer over the canvas centre until the host has gone
// seamless AND the guest has finished its read (vm polls ~8 s after enabling).
let cursorNone = false;
let done = null;
await guest.line("sh /mnt/Home/mabs.sh");
for (let step = 0, end = Date.now() + 120_000; Date.now() < end; step++) {
  // Recompute the centre each move (the canvas may have resized) and
  // oscillate, since the device coalesces identical positions.
  const c = await canvasCentre();
  const dx = (step % 2 === 0 ? 1 : -1) * 6;
  await page.mouse.move(c.cx + dx, c.cy + dx, { steps: 2 });
  if (!cursorNone)
    cursorNone = await page.evaluate(
      // Computed, not inline: the toolkit applies cursors through its own
      // style pipeline, so `style.cursor` is empty even when the cursor is hidden.
      () => getComputedStyle(window.__vmCanvas).cursor === "none",
    );
  if (step % 4 === 0 && (done = await guest.hostFile("/Home/mabs.done")) !== null) break;
  await page.waitForTimeout(250);
}
if (done === null) fail("mabs.sh never finished (no /Home/mabs.done)");
const clip = await page.evaluate(async () =>
  (await import("/sdk/system/clipboard.ts")).getClipboardText(),
);
const canvas = page.locator('.yore-window[app="machines"] canvas').last();
await canvas.screenshot({ path: `${SHOT_DIR}/v86-mouse-abs-verified.png` });
console.log(`mouseDebug tail: ${JSON.stringify(mouseLogs.slice(-4))}`);
console.log(`clipboard: ${JSON.stringify(clip)}`);

// Assertion 1: the guest's vmmouse activation switched the host into seamless
// mode (cursor hidden). This is the whole guest → v86 device → host round-trip.
if (!cursorNone)
  fail("host never switched to seamless mode (canvas cursor != none) after guest enabled vmmouse");
console.log("OK: guest enabled vmmouse → host switched to seamless (cursor hidden)");

// Assertion 2: the host pointer's absolute position reached the guest-readable
// queue. Centre of the canvas → ~0x8000 (32768) on each axis; allow a wide band
// (the pointer oscillates ±6px and the canvas may be letterboxed in the window).
const m = /MOUSEABS (\d+) (\d+)/.exec(clip);
if (!m) fail(`guest never read back an absolute coordinate (clipboard=${JSON.stringify(clip)})`);
const x = Number(m[1]);
const y = Number(m[2]);
if (!(x > 12000 && x < 54000 && y > 12000 && y < 54000)) {
  fail(
    `read-back absolute coord (${String(x)}, ${String(y)}) not near canvas centre (~32768) — see v86-mouse-abs-verified.png`,
  );
}
console.log(
  `OK: host pointer → guest-readable absolute queue → (${String(x)}, ${String(y)}) ≈ canvas centre`,
);

// Clean up staged files.
await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const f of [
    "/Home/pcctl",
    "/Home/vmmouse-enable",
    "/Home/mabs-stage.sh",
    "/Home/mabs.sh",
    "/Home/mabs-ready.txt",
    "/Home/mabs.staged",
    "/Home/mabs.done",
  ])
    await vfs.remove(f).catch(() => {});
});
console.log(
  `E2E PASS: v86 seamless mouse — guest-activated vmmouse → host seamless + absolute (${String(x)}, ${String(y)}) round-tripped`,
);
await browser.close();
process.exit(0);
