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
import { existsSync, readFileSync } from "fs";

const PORT = process.argv[2] || "8939";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

const T1 = `clip-out-${Math.random().toString(36).slice(2, 8)}`; // guest → browser
const T2 = `clip-in-${Math.random().toString(36).slice(2, 8)}`; // browser → guest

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
  if (/error/i.test(m.type()) && !/favicon|Autoplay/.test(t))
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
    const vfs = await import("/js/vfs/index.ts");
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
  const { v86Backend } = await import("/js/apps/machines/backends/v86.ts");
  const orig = v86Backend.catalog.bind(v86Backend);
  v86Backend.catalog = () =>
    orig().map((p) =>
      p.id === "buildroot6"
        ? { ...p, config: { ...p.config, bzimage: { url: imageUrl, async: false } } }
        : p,
    );
  const store = await import("/js/apps/machines/store.ts");
  await store.createVm({ name: "E2E Clipboard", backendId: "v86", profileId: "buildroot6" });
  const reg = await import("/js/app-registry.ts");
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
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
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

async function focusGuest() {
  await page.evaluate(() => {
    window.__vmWin.classList.add("active");
    window.__vmCanvas.focus();
  });
}
async function guestType(s) {
  for (const ch of s) {
    if (/[A-Z]/.test(ch)) await page.keyboard.press(`Shift+Key${ch}`);
    else if (ch === "$") await page.keyboard.press("Shift+Digit4");
    else if (ch === "(") await page.keyboard.press("Shift+Digit9");
    else if (ch === ")") await page.keyboard.press("Shift+Digit0");
    else if (ch === '"') await page.keyboard.press("Shift+Quote");
    else if (ch === ":") await page.keyboard.press("Shift+Semicolon");
    else if (ch === ">") await page.keyboard.press("Shift+Period");
    else if (ch === "/") await page.keyboard.press("Slash");
    else if (ch === ".") await page.keyboard.press("Period");
    else await page.keyboard.press(ch === " " ? "Space" : ch);
    await page.waitForTimeout(30);
  }
}
async function guestRun(cmd, settleMs = 2500) {
  await focusGuest();
  await guestType(cmd);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(settleMs);
}
const readClip = () =>
  page.evaluate(async () => (await import("/js/clipboard.ts")).getClipboardText());
const setClip = (t) =>
  page.evaluate(async (v) => (await import("/js/clipboard.ts")).copyText(v), t);

/** The text of a /Home file the guest wrote over 9p, or null. */
const hostFile = (path) =>
  page.evaluate(async (p) => {
    const vfs = await import("/js/vfs/index.ts");
    if (!(await vfs.stat(p))) return null;
    return (await (await vfs.readBlob(p)).text()).trim();
  }, path);
async function waitForHostFile(path, ms) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const text = await hostFile(path);
    if (text !== null) return text;
    await page.waitForTimeout(500);
  }
  return null;
}

// Readiness: the shell runs a command and 9p carries its result to the host.
// The command is idempotent, so a copy that ran late does no harm, and it is
// the only thing ever typed more than once.
let ready = null;
for (let attempt = 0; attempt < 10 && ready === null; attempt++) {
  await guestRun("echo ready > /mnt/Home/clip-ready.txt", 0);
  ready = await waitForHostFile("/Home/clip-ready.txt", 10_000);
}
if (ready === null) fail("the guest shell never wrote /Home/clip-ready.txt (not ready)");
console.log("guest shell ready");

// ── Phase 1: guest → browser (clipset) ──────────────────────────────────────
await guestRun("sh /mnt/Home/clip1.sh", 0);
const done1 = await waitForHostFile("/Home/clip1.done", 120_000);
if (done1 === null) fail("clip1.sh never finished (no /Home/clip1.done)");
if (done1 !== "0") fail(`pcctl clipset exited ${done1}`);
const clip = await readClip();
if (clip !== T1) fail(`guest→browser: clipboard is ${JSON.stringify(clip)}, wanted ${T1}`);
console.log(`OK: guest→browser clipboard over vsock → ${JSON.stringify(clip)}`);

// ── Phase 2: browser → guest (clipget), relayed back prefixed ───────────────
await setClip(T2);
const want = `GOT:${T2}`;
await guestRun("sh /mnt/Home/clip2.sh", 0);
const done2 = await waitForHostFile("/Home/clip2.done", 120_000);
if (done2 === null) fail("clip2.sh never finished (no /Home/clip2.done)");
const relayed = await readClip();
const canvas = page.locator('.yore-window[app="machines"] canvas').last();
await canvas.screenshot({ path: `${SHOT_DIR}/v86-clipboard-verified.png` });
if (relayed !== want) {
  fail(`browser→guest: guest read back ${JSON.stringify(relayed)}, wanted ${JSON.stringify(want)}`);
}
console.log(`OK: browser→guest clipboard over vsock → guest read back ${JSON.stringify(T2)}`);

await page.evaluate(async () => {
  const vfs = await import("/js/vfs/index.ts");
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
