/** @import {getStatus} from "../../sdk/system/vnet.ts" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// machines-guest-services.mjs — end-to-end proof of Machines guest/host
// integration over the virtual LAN (sdk/system/vnet/internal/guest-services.js).
//
// Boots the REAL Buildroot Linux profile in the v86 backend (image streams
// from i.copy.sh), then types commands into the guest console to exercise the
// gateway services from inside the guest:
//   0. mount -t 9p trans=virtio (the pc_vfs_9p device, #428-B) BEFORE any
//      network setup → write a file → host VFS must see it (no NIC needed)
//   1. static-IP the NIC (also proves the vnet bridge path)
//   2. /Ctl CLIPSET via busybox nc → host clipboard must change
//   3. mount -t 9p trans=tcp → write a file → host VFS must see it
//   4. /Ctl OPEN calc via nc → the Calculator window must open
//
// Usage: node scripts/e2e/machines-guest-services.mjs [port]
// (expects dev-server.py already running on the port; default 8931)
//
// The guest kernel image is served SAME-ORIGIN from scripts/e2e/.cache/
// (download once: curl -o scripts/e2e/.cache/buildroot-bzimage68.bin
// https://i.copy.sh/buildroot-bzimage68.bin) — sandboxed/CI Chromium can't
// reach i.copy.sh through the egress proxy (TLS reset), and same-origin also
// sidesteps COEP. Falls back to the remote URL when the cache file is absent.

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";
import { guestConsole } from "./lib/guest-console.mjs";
import { existsSync } from "fs";

const PORT = process.argv[2] || "8931";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

const GUEST_IP = "10.0.2.15";
const GATEWAY = "10.0.2.1";
const CLIP_TOKEN = `guest-${Math.random().toString(36).slice(2, 8)}`;
const FILE_TOKEN = `hello-from-guest-${Math.random().toString(36).slice(2, 8)}`;
const VIRTIO_TOKEN = `hello-over-virtio-${Math.random().toString(36).slice(2, 8)}`;

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

// In sandboxed/CI environments outbound HTTPS rides an egress proxy (env
// HTTPS_PROXY) that Chromium won't pick up from the environment on its own —
// without it the i.copy.sh image download dies with a bare ProgressEvent.
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
const browser = await chromium.launch({
  args: ["--no-sandbox"],
  ...(proxy ? { proxy: { server: proxy, bypass: "localhost,127.0.0.1" } } : {}),
});
const page = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  ignoreHTTPSErrors: true, // the egress proxy re-signs TLS with its own CA
});
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);
await page.addInitScript(installBrowserInspection);
page.on("console", (m) => {
  const t = m.text();
  if (/error|warn/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
// This e2e loads .ts modules (apps/machines/store.ts + index.ts) below, which
// the sw.js transpiler only serves once it CONTROLS the page. The app registers
// sw.js at boot, but it doesn't always claim the page before we get here in
// headless CI (the .js imports above don't need the SW, so boot "works" while
// .ts fetches are still served raw → strict-MIME LinkError). Register sw.js, then
// RELOAD so the document itself loads under the controlling SW — merely waiting
// for a controller on the already-uncontrolled page leaves lazy .ts imports (the
// machines manifest's `() => import("./index.ts")` thunk fired by openApp) still
// racing it; the reload is what makes every subsequent .ts import reliable.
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

// ── 1. vnet up + services listening ─────────────────────────────────────────
// Same race as qemu-vnet.mjs: the 9P + /Ctl listeners register asynchronously
// after boot, so poll instead of reading getStatus() once.
const status = await page.evaluate(async () => {
  const vnet = await import("/sdk/system/vnet.ts");
  await vnet.enable({ persist: false });
  /** @param {ReturnType<typeof getStatus>} s */
  const listening = (s) => Object.fromEntries(s.services.map((x) => [x.port, x.listening]));
  let s = vnet.getStatus();
  for (let i = 0; i < 60; i++) {
    const l = listening(s);
    if (l[564] && l[1024]) break;
    await new Promise((r) => setTimeout(r, 250));
    s = vnet.getStatus();
  }
  return s;
});
console.log("vnet status:", JSON.stringify(status));
if (!status.enabled) fail("vnet did not enable");
const svc = Object.fromEntries(status.services.map((s) => [s.port, s.listening]));
if (!svc[564]) fail("9P service not listening on 564");
if (!svc[1024]) fail("/Ctl service not listening on 1024");
console.log("OK: services listening on 564 (9P) + 1024 (/Ctl)");

// ── 2. boot the Buildroot guest via the real v86 backend ────────────────────
// Fully-qualified, not relative: the v86 worker runs from a Blob URL, so a
// relative image URL can't resolve against it (see the v86.js ENGINE_URL note).
const localImage = existsSync(new URL("./.cache/buildroot-bzimage68.bin", import.meta.url))
  ? `${BASE}/scripts/e2e/.cache/buildroot-bzimage68.bin`
  : null;
if (!localImage)
  console.warn("no cached image — falling back to i.copy.sh (may fail behind a proxy)");
// Boot through the REAL VM window rather than a bare div: a focused yore-window
// is what makes the desktop's keyboard-broker handlers (desktop-icons
// type-select etc.) yield — typing into a naked canvas gets letters eaten by
// desktop shortcuts, exactly as a real user's VM does not.
//
// Machines is a toolkit app now (no vm-window.js/openVmWindow): patch the v86
// backend's catalog so the buildroot6 profile boots the local image, create a
// VM record, then drive the manager UI (select row → Start) like a user would.
await page.evaluate(async (imageUrl) => {
  const { v86Backend } = await import("/apps/machines/backends/v86.ts");
  if (!v86Backend.catalog().some((p) => p.id === "buildroot6"))
    throw new Error("buildroot6 profile missing");
  if (imageUrl) {
    const orig = v86Backend.catalog.bind(v86Backend);
    v86Backend.catalog = () =>
      orig().map((p) =>
        p.id === "buildroot6"
          ? { ...p, config: { ...p.config, bzimage: { url: imageUrl, async: false } } }
          : p,
      );
  }
  const store = await import("/apps/machines/store.ts");
  await store.createVm({ name: "E2E Buildroot", backendId: "v86", profileId: "buildroot6" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
}, localImage);
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E Buildroot").first().click();
await manager.getByText("Start", { exact: true }).click();
// The VM window mounts with the guest canvas in its shadow root.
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

// Wait for the console to settle (buildroot boots to an autologin shell).
// "Settled" = canvas pixels unchanged across a 4s window, after at least one
// painted frame.
async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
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
const canvas = page.locator("canvas").last();
await canvas.screenshot({ path: `${SHOT_DIR}/guest-booted.png` });
console.log("guest console settled; screenshot: guest-booted.png");

// ── 3. type commands into the guest (lib/guest-console) ─────────────────────
// Typed once each, after the shell has proved it is reading: a settled screen
// is not a live shell, and keys typed into the rest of boot are dropped.
const guest = guestConsole(page);
/** @param {string} cmd @param {number} [settleMs] */
async function guestRun(cmd, settleMs = 1500) {
  await guest.line(cmd);
  await page.waitForTimeout(settleMs);
}
if (!(await guest.waitForShell("guest-ready.txt")))
  // The handshake rides the virtio-9p automount that step 0 then asserts.
  fail("the guest shell never wrote /Home/guest-ready.txt (not ready, or virtio-9p is down)");
console.log("guest shell ready");

// ── 0. virtio-9p pc VFS (#428-B) — exercised BEFORE any network setup ───────
// buildroot6 boots with `pc_vfs_9p: true`, so the "host9p" paravirtual device
// is live from power-on. This buildroot image's own init AUTOMOUNTS host9p at
// /mnt ("Files send via emulator appear in /mnt/") and a virtio-9p channel
// serves ONE mount — so write through the automount rather than mounting a
// second time (a fresh mount attempt would fail "no channels available", and
// /mnt/yorev can't be created anyway: the automount makes /mnt pc's read-only
// VFS root). Fallback for an image without the automount: mount at /tmp/pcv
// (tmpfs, writable). Either way this proves the no-network path end to end:
// guest T-message → v86 jd device → worker postMessage → v86-9p-bridge → the
// shared 9P server → pc VFS.
await guestRun(
  `echo ${VIRTIO_TOKEN} > /mnt/Home/from-virtio.txt || { mkdir -p /tmp/pcv && mount -t 9p -o trans=virtio,version=9p2000.L host9p /tmp/pcv && echo ${VIRTIO_TOKEN} > /tmp/pcv/Home/from-virtio.txt; }`,
  5000,
);
let virtioText = null;
const virtioDeadline = Date.now() + 30_000;
while (Date.now() < virtioDeadline) {
  virtioText = await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    const entry = await vfs.stat("/Home/from-virtio.txt");
    if (!entry) return null;
    return (await vfs.readBlob("/Home/from-virtio.txt")).text();
  });
  if (virtioText && virtioText.includes(VIRTIO_TOKEN)) break;
  await page.waitForTimeout(1500);
}
if (!virtioText || !virtioText.includes(VIRTIO_TOKEN)) {
  await canvas.screenshot({ path: `${SHOT_DIR}/guest-virtio9p-fail.png` });
  fail(
    `/Home/from-virtio.txt = ${JSON.stringify(virtioText)} — virtio-9p mount before network failed (see guest-virtio9p-fail.png)`,
  );
}
console.log(
  `OK: virtio-9p write from guest with NO network → /Home/from-virtio.txt = ${JSON.stringify(virtioText.trim())}`,
);

await guestRun(`ifconfig eth0 ${GUEST_IP} netmask 255.255.255.0 up`, 2500);

// /Ctl CLIPSET
// This buildroot image ships socat (no nc) — same raw-TCP one-liner shape.
await guestRun(
  `printf 'CLIPSET ${String(CLIP_TOKEN.length)}\\n${CLIP_TOKEN}' | socat - TCP:${GATEWAY}:1024`,
  3000,
);
let clip = "";
const clipDeadline = Date.now() + 30_000;
while (Date.now() < clipDeadline) {
  clip = await page.evaluate(async () => {
    const { getClipboardText } = await import("/sdk/system/clipboard.ts");
    return getClipboardText();
  });
  if (clip === CLIP_TOKEN) break;
  await page.waitForTimeout(1500);
}
if (clip !== CLIP_TOKEN) {
  await canvas.screenshot({ path: `${SHOT_DIR}/guest-clip-fail.png` });
  fail(`clipboard is ${JSON.stringify(clip)}, wanted ${CLIP_TOKEN} (see guest-clip-fail.png)`);
}
console.log(`OK: /Ctl CLIPSET from guest → host clipboard = ${JSON.stringify(clip)}`);

// 9P mount + write. Mountpoint is under /tmp (tmpfs): with pc_vfs_9p enabled,
// buildroot's init automounts host9p AT /mnt, which makes /mnt pc's read-only
// VFS root — a mkdir there fails EROFS (the pre-#428-B /mnt/yore spot is gone).
await guestRun(`mkdir -p /tmp/pc9`);
await guestRun(
  `mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=65536 ${GATEWAY} /tmp/pc9`,
  4000,
);
await guestRun(`echo ${FILE_TOKEN} > /tmp/pc9/Home/from-guest.txt`, 3000);
let fileText = null;
const fileDeadline = Date.now() + 30_000;
while (Date.now() < fileDeadline) {
  fileText = await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    const entry = await vfs.stat("/Home/from-guest.txt");
    if (!entry) return null;
    return (await vfs.readBlob("/Home/from-guest.txt")).text();
  });
  if (fileText && fileText.includes(FILE_TOKEN)) break;
  await page.waitForTimeout(1500);
}
if (!fileText || !fileText.includes(FILE_TOKEN)) {
  await canvas.screenshot({ path: `${SHOT_DIR}/guest-9p-fail.png` });
  fail(`/Home/from-guest.txt = ${JSON.stringify(fileText)} (see guest-9p-fail.png)`);
}
console.log(`OK: 9P write from guest → /Home/from-guest.txt = ${JSON.stringify(fileText.trim())}`);

// guest reads a host-created file back
await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  await vfs.write("/Home/for-guest.txt", { body: "host-says-hi" });
});
await guestRun(`cat /tmp/pc9/Home/for-guest.txt > /tmp/pc9/Home/roundtrip.txt`, 3000);
const roundtrip = await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  const e = await vfs.stat("/Home/roundtrip.txt");
  return e ? (await vfs.readBlob("/Home/roundtrip.txt")).text() : null;
});
if (!roundtrip || !roundtrip.includes("host-says-hi")) {
  fail(`9P read-back roundtrip = ${JSON.stringify(roundtrip)}`);
}
console.log("OK: guest read a host file over 9P and wrote it back");

// /Ctl OPEN calc
await guestRun(`printf 'OPEN 4\\ncalc' | socat - TCP:${GATEWAY}:1024`, 3000);
let calcOpen = false;
const calcDeadline = Date.now() + 30_000;
while (Date.now() < calcDeadline) {
  calcOpen = await page.evaluate(async () => {
    const reg = await import("/sdk/system/apps.ts");
    return reg.appWindows("calc").length > 0;
  });
  if (calcOpen) break;
  await page.waitForTimeout(1500);
}
if (!calcOpen) fail("OPEN calc from guest did not open the Calculator");
console.log("OK: /Ctl OPEN from guest launched the Calculator");

await canvas.screenshot({ path: `${SHOT_DIR}/guest-done.png` });
await page.screenshot({ path: `${SHOT_DIR}/desktop-done.png` });

// cleanup guest file records
await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const p of [
    "/Home/from-guest.txt",
    "/Home/for-guest.txt",
    "/Home/roundtrip.txt",
    "/Home/from-virtio.txt",
    "/Home/guest-ready.txt",
  ]) {
    try {
      await vfs.remove(p);
    } catch {}
  }
});

console.log("E2E PASS: Machines guest ↔ host integration (vnet + 9P + /Ctl) verified");
await browser.close();
process.exit(0);
