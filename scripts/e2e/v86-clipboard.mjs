import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// v86-clipboard.mjs — end-to-end proof of the BIDIRECTIONAL guest↔browser
// clipboard on the v86 backend (#727), over the vsock /Ctl channel (#708) with
// NO NIC in the path. #708's e2e already proved guest→browser (clipset); this
// adds the browser→guest (clipget) direction, so the full manual clipboard path
// is verified both ways:
//   1. guest→browser: `pcctl clipset <t1>`            → the host clipboard = t1
//   2. browser→guest: host clipboard := t2, then the guest reads it back with
//      `pcctl clipget` and relays it as `clipset GOT:<t2>` → host sees GOT:t2
//
// (The console Buildroot guest has no graphical clipboard, so the SEAMLESS
// vdagent-style auto-sync — copy in a GUI guest, paste in the browser — is a
// separate, guest-agent + graphical-guest concern verified on a deploy, same
// class as #641. This test covers the transport that any such agent rides.)
//
// Build the i686 pcctl first (CI does this in its own step):
//   gcc -m32 -static -Os -o scripts/e2e/.cache/pcctl vendor/qemu/guest/pcctl.c
//
// Each phase's script is typed ONCE and awaited through a done-file it
// writes back over 9p. The old loop re-typed a phase when the guest was slow;
// the extra copies ran later, so a phase-1 `clipset <t1>` landed after the
// host had set t2, and each phase-2 retry relayed the previous answer:
// "GOT:GOT:GOT:GOT:clip-out-…" (#1132). Only the readiness handshake, whose
// command is idempotent, is retried.
//
// Usage: node scripts/e2e/v86-clipboard.mjs [port]   (dev-server.py already up)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";
import { guestConsole } from "./lib/guest-console.mjs";
import { existsSync, readFileSync } from "fs";

const PORT = process.argv[2] || "8939";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

const T1 = `clip-out-${Math.random().toString(36).slice(2, 8)}`; // guest → browser
const T2 = `clip-in-${Math.random().toString(36).slice(2, 8)}`; // browser → guest

/** @param {string} msg */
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
await page.addInitScript(installBrowserInspection);
page.on("console", (m) => {
  const t = m.text();
  if (/error/i.test(m.type()) && !/favicon|Autoplay/.test(t))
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

const nukeTips = () =>
  page.evaluate(() => {
    for (const w of document.querySelectorAll(
      '.yore-window[app="tips"], .yore-window[app="stickies"]',
    ))
      w.remove();
  });
await nukeTips();

// Stage pcctl + the two-phase test script in pc's VFS (delivered via the 9p
// automount — NIC-independent). BINARY payloads use `blob:` (#730).
await page.evaluate(
  async ({ b64, t1 }) => {
    const vfs = await import("/sdk/system/files.ts");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await vfs.write("/Home/pcctl", { blob: new Blob([bytes]) });
    // Phase 1 (guest→browser): set the host clipboard to t1.
    await vfs.write("/Home/clip1.sh", {
      body: [
        "cp /mnt/Home/pcctl /tmp/pcctl && chmod +x /tmp/pcctl",
        `/tmp/pcctl clipset ${t1}`,
        "echo $? > /mnt/Home/clip1.done",
      ].join("\n"),
    });
    // Phase 2 (browser→guest): read the host clipboard back and relay it prefixed.
    await vfs.write("/Home/clip2.sh", {
      body: [
        '/tmp/pcctl clipset "GOT:$(/tmp/pcctl clipget)"',
        "echo $? > /mnt/Home/clip2.done",
      ].join("\n"),
    });
  },
  { b64: pcctlB64, t1: T1 },
);
console.log("pcctl + clip scripts staged in /Home");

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
  await store.createVm({ name: "E2E Clipboard", backendId: "v86", profileId: "buildroot6" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
}, localImage);
await nukeTips();
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E Clipboard").first().click({ timeout: 15_000 });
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

const guest = guestConsole(page);
const readClip = () =>
  page.evaluate(async () => (await import("/sdk/system/clipboard.ts")).getClipboardText());
/** @param {string} t */
const setClip = (t) =>
  page.evaluate(async (v) => (await import("/sdk/system/clipboard.ts")).copyText(v), t);

// Readiness: an idempotent command whose result reaches the host over 9p, the
// only thing typed more than once (lib/guest-console.mjs).
if (!(await guest.waitForShell("clip-ready.txt")))
  fail("the guest shell never wrote /Home/clip-ready.txt (not ready)");
console.log("guest shell ready");

// ── Phase 1: guest → browser (clipset) ──────────────────────────────────────
await guest.line("sh /mnt/Home/clip1.sh");
const done1 = await guest.waitForHostFile("/Home/clip1.done", 120_000);
if (done1 === null) fail("clip1.sh never finished (no /Home/clip1.done)");
if (done1 !== "0") fail(`pcctl clipset exited ${String(done1)}`);
const clip = await readClip();
if (clip !== T1) fail(`guest→browser: clipboard is ${JSON.stringify(clip)}, wanted ${T1}`);
console.log(`OK: guest→browser clipboard over vsock → ${JSON.stringify(clip)}`);

// ── Phase 2: browser → guest (clipget), relayed back prefixed ───────────────
await setClip(T2);
const want = `GOT:${T2}`;
await guest.line("sh /mnt/Home/clip2.sh");
const done2 = await guest.waitForHostFile("/Home/clip2.done", 120_000);
if (done2 === null) fail("clip2.sh never finished (no /Home/clip2.done)");
const relayed = await readClip();
const canvas = page.locator('.yore-window[app="machines"] canvas').last();
await canvas.screenshot({ path: `${SHOT_DIR}/v86-clipboard-verified.png` });
if (relayed !== want) {
  fail(`browser→guest: guest read back ${JSON.stringify(relayed)}, wanted ${JSON.stringify(want)}`);
}
console.log(`OK: browser→guest clipboard over vsock → guest read back ${JSON.stringify(T2)}`);

await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const f of [
    "/Home/pcctl",
    "/Home/clip1.sh",
    "/Home/clip2.sh",
    "/Home/clip-ready.txt",
    "/Home/clip1.done",
    "/Home/clip2.done",
  ])
    await vfs.remove(f).catch(() => {});
});
console.log("E2E PASS: v86 bidirectional guest↔browser clipboard over vsock (no NIC)");
await browser.close();
process.exit(0);
