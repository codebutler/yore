// Drive VMware Tools (mouse-only, silent) on XP → reboot → assert seamless absolute mouse.
// No SwiftShader: v86 is 2d ImageBitmap; software GL hung screenshots on this VM.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, copyFileSync } from "fs";
import { spawnSync } from "child_process";

const PORT = process.env.PORT || "8765";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.SHOT_DIR || "/tmp/xp-tools-repro";
mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const notes = [];

const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--unlimited-storage", "--disable-gpu"],
});
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
page.on("console", (m) => {
  const t = m.text();
  if (/machines-mouse|vmmouse|absolute|seamless|forceRelative|error|insert|BSOD/i.test(t)) {
    notes.push(t);
    log("console", t.slice(0, 240));
  }
});

const shot = async (name) => {
  const p = `${OUT}/${name}.png`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const t0 = Date.now();
      await page.screenshot({
        path: p,
        fullPage: false,
        timeout: 12_000,
        animations: "disabled",
      });
      log("shot", name, `${Date.now() - t0}ms`);
      return p;
    } catch (err) {
      log("shot retry", name, attempt, String(err?.message || err).slice(0, 80));
      await page.waitForTimeout(800 * attempt);
    }
  }
  log("shot FAILED", name);
  return p;
};

/** Host Network "Connect to the Internet" steals keyboard / blocks clicks. */
async function dismissHostModals() {
  for (let i = 0; i < 6; i++) {
    const nn = page.getByRole("button", { name: "Not now" });
    const nnText = page.getByText("Not now", { exact: true });
    if ((await nn.count()) || (await nnText.count())) {
      const target = (await nn.count()) ? nn.first() : nnText.first();
      await target.click({ force: true }).catch(() => {});
      log("dismissed host modal (Not now)");
      await page.waitForTimeout(400);
      continue;
    }
    break;
  }
}

/** OCR a screenshot (tesseract). Crop to the VM body first — full-page OCR
 *  was ~56s and hit the old 25s kill, returning "". */
function ocrPng(path) {
  try {
    const crop = `${path}.crop.png`;
    spawnSync("ffmpeg", ["-y", "-v", "error", "-i", path, "-vf", "crop=720:500:340:230", crop], {
      timeout: 10_000,
    });
    const r = spawnSync("tesseract", [crop, "stdout", "--psm", "6"], {
      encoding: "utf8",
      timeout: 90_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return String(r.stdout || "")
      .replace(/\s+/g, " ")
      .trim();
  } catch {
    return "";
  }
}

function pngStats(path) {
  const empty = { blueFrac: 0, blackFrac: 1, meanLuma: 0 };
  try {
    const r = spawnSync(
      "ffmpeg",
      ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
      { encoding: "buffer", maxBuffer: 20 * 1024 * 1024, timeout: 15_000 },
    );
    if (r.status !== 0 || !r.stdout?.length) return empty;
    const buf = r.stdout;
    let blue = 0,
      black = 0,
      lumaSum = 0,
      tot = 0;
    for (let i = 0; i < buf.length; i += 3 * 24) {
      const r0 = buf[i],
        g0 = buf[i + 1],
        b0 = buf[i + 2];
      tot++;
      lumaSum += 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
      if (r0 < 18 && g0 < 18 && b0 < 18) black++;
      if (b0 > 140 && r0 < 50 && g0 < 50) blue++;
    }
    if (!tot) return empty;
    return { blueFrac: blue / tot, blackFrac: black / tot, meanLuma: lumaSum / tot };
  } catch {
    return empty;
  }
}

async function canvasStats() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    if (!c || c.width < 8 || c.height < 8) {
      return { blueFrac: 0, blackFrac: 1, meanLuma: 0, w: 0, h: 0, ok: false };
    }
    const ctx = c.getContext("2d", { willReadFrequently: true });
    let img;
    try {
      img = ctx.getImageData(0, 0, c.width, c.height);
    } catch {
      const off = document.createElement("canvas");
      off.width = c.width;
      off.height = c.height;
      const octx = off.getContext("2d");
      octx.drawImage(c, 0, 0);
      try {
        img = octx.getImageData(0, 0, c.width, c.height);
      } catch {
        return { blueFrac: 0, blackFrac: 1, meanLuma: 0, w: c.width, h: c.height, ok: false };
      }
    }
    const d = img.data;
    let blue = 0,
      black = 0,
      lumaSum = 0,
      tot = 0;
    const step = 16 * 4;
    for (let i = 0; i < d.length; i += step) {
      const r0 = d[i],
        g0 = d[i + 1],
        b0 = d[i + 2];
      tot++;
      lumaSum += 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
      if (r0 < 18 && g0 < 18 && b0 < 18) black++;
      if (b0 > 140 && r0 < 60 && g0 < 80) blue++;
    }
    return {
      blueFrac: tot ? blue / tot : 0,
      blackFrac: tot ? black / tot : 1,
      meanLuma: tot ? lumaSum / tot : 0,
      w: c.width,
      h: c.height,
      ok: true,
    };
  });
}

function looksLikeDesktop(st) {
  if (!st?.ok || st.w < 640 || st.h < 400) return false;
  return st.blackFrac < 0.25 && st.blueFrac < 0.08 && st.meanLuma > 40 && st.meanLuma < 220;
}

await page.goto(`${BASE}/?user=E2E&mocknet=1`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  localStorage["cb.machines.mouseDebug"] = "1";
  localStorage["cb.boot.mobileWarningDismissed"] = "1";
  // Decline uplink consent up front — XP NTP (time.windows.com) otherwise pops
  // "Connect to the Internet" mid-Run and steals Enter / clicks from the guest.
  localStorage["cb.vnet.uplinkOffered"] = "1";
  await navigator.storage?.persist?.().catch(() => {});
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 30_000 });
await page.evaluate(() => {
  localStorage["cb.machines.mouseDebug"] = "1";
  localStorage["cb.boot.mobileWarningDismissed"] = "1";
  localStorage["cb.vnet.uplinkOffered"] = "1";
});
await page.waitForTimeout(1200);
await page.evaluate(() => {
  for (const w of document.querySelectorAll('.tk-window[app="tips"], .tk-window[app="stickies"]'))
    w.remove();
});

log("pre-seed Tools ISO…");
await page.evaluate(async () => {
  const vfs = await import("/js/vfs/index.ts");
  const { sha256Hex, verifyBytes } = await import("/js/packages/verify.ts");
  const { installCore } = await import("/js/packages/install.ts");
  const resp = await fetch("/.cache/vmware-tools.iso");
  if (!resp.ok) throw new Error("iso " + resp.status);
  const blob = await resp.blob();
  await vfs.write("/Home/vmware-tools.iso", { blob });
  const buf = new Uint8Array(await blob.arrayBuffer());
  const entry = {
    pkgId: "vmware-tools",
    title: "VMware Tools for Windows",
    isoName: "vmware-tools.iso",
    url: location.origin + "/.cache/vmware-tools.iso",
    bytes: buf.length,
    sha256: await sha256Hex(buf),
    version: 1,
    volumeName: "VMware Tools",
  };
  const mkdirp = async (dir) => {
    let cur = "";
    for (const p of dir.split("/").filter(Boolean)) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
    }
  };
  await installCore(entry, {
    stat: vfs.stat,
    mkdirp,
    write: vfs.write,
    mountIso: async () => `/Home/Library/Discs/${entry.isoName}`,
    verify: verifyBytes,
    ui: {
      async chooseComponents(o) {
        return o.components.map((c) => c.pkgId);
      },
      begin: () => ({ signal: new AbortController().signal }),
      progress() {},
      async fail() {
        return "cancel";
      },
      async confirmUpdate() {
        return "update";
      },
      async finish() {},
    },
    fetchImpl: fetch,
  });
});

log("create + start XP…");
const created = await page.evaluate(async () => {
  const store = await import("/js/apps/machines/store.ts");
  const { v86Backend } = await import("/js/apps/machines/backends/v86.ts");
  v86Backend.imageAssets = () => [];
  const vm = await store.createVm({
    name: "E2E XP Tools",
    backendId: "v86",
    profileId: "windowsxp",
  });
  await (await import("/js/app-registry.ts")).openApp("machines");
  return vm.id;
});
log("vm", created);
await page.waitForTimeout(600);
await shot("01-manager");

const manager = page.locator('.tk-window[app="machines"][name="Machines"]');
await manager.getByText("E2E XP Tools").first().click({ timeout: 15_000 });
await manager.getByText("Start", { exact: true }).click({ timeout: 15_000 });

{
  const canvas = page.locator('.tk-window[app="machines"] canvas');
  const deadline = Date.now() + 12 * 60_000;
  while (Date.now() < deadline) {
    if (await canvas.count()) break;
    await dismissHostModals();
    await page.waitForTimeout(2000);
  }
  if (!(await canvas.count())) throw new Error("no canvas");
}
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.tk-window[app="machines"]')].find((w) =>
    w.$root?.querySelector("canvas"),
  );
  window.__vmWin = vm;
  window.__vmCanvas = vm?.$root?.querySelector("canvas");
});

log("waiting for XP desktop (canvas pixels, not host chrome)…");
let desktopReady = false;
for (let i = 0; i < 100; i++) {
  await page.waitForTimeout(3000);
  await dismissHostModals();
  if (i % 2 !== 0) continue;
  const p = await shot(`02-boot-${String(i).padStart(2, "0")}`);
  const pageBlue = pngStats(p).blueFrac;
  const st = await canvasStats();
  log(
    `boot +${i * 3}s canvas ${st.w}x${st.h} blue=${st.blueFrac.toFixed(3)} black=${st.blackFrac.toFixed(3)} luma=${st.meanLuma.toFixed(1)} pageBlue=${pageBlue.toFixed(3)}`,
  );
  if (pageBlue > 0.45 || st.blueFrac > 0.55) {
    copyFileSync(p, `${OUT}/BSOD-boot.png`);
    throw new Error("BSOD during boot");
  }
  if (i >= 20 && looksLikeDesktop(st)) {
    await page.waitForTimeout(4000);
    const st2 = await canvasStats();
    if (looksLikeDesktop(st2)) {
      desktopReady = true;
      break;
    }
  }
}
if (!desktopReady) {
  await shot("02-desktop-TIMEOUT");
  throw new Error("XP desktop never appeared");
}
await dismissHostModals();
await shot("02-desktop");
await dismissHostModals();

let resetBtnXY = null;
let vmBox = null;
{
  const info = await page.evaluate(() => {
    const w = [...document.querySelectorAll('.tk-window[app="machines"]')].find((el) =>
      el.$root?.querySelector("canvas"),
    );
    const root = w?.$root;
    if (!root || !w) return null;
    const tipOf = (el) =>
      el.__cbTooltip || el.getAttribute("data-tooltip") || el.getAttribute("title") || "";
    const btns = [...root.querySelectorAll("button")].map((el) => {
      const r = el.getBoundingClientRect();
      return { tip: String(tipOf(el)).trim(), x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const wr = w.getBoundingClientRect();
    return { vm: { x: wr.x, y: wr.y, width: wr.width, height: wr.height }, btns };
  });
  vmBox = info?.vm || null;
  const reset = info?.btns?.find((b) => /^Reset$/i.test(b.tip));
  if (reset) resetBtnXY = { x: reset.x, y: reset.y };
  log("toolbar", { resetBtnXY, vmBox });
}

/** Exit pointer lock WITHOUT Escape (Esc closes guest Run/MSI dialogs). */
async function unlockPointer() {
  await page.evaluate(() => {
    try {
      document.exitPointerLock?.();
    } catch {
      /* ignore */
    }
  });
  await page.waitForTimeout(200);
}

async function hostReset() {
  await unlockPointer();
  await dismissHostModals();
  if (!resetBtnXY) throw new Error("no Reset button coords");
  await page.mouse.click(resetBtnXY.x, resetBtnXY.y);
  log("clicked host Reset", resetBtnXY);
}

async function typeText(text) {
  // ShiftLeft (not "Shift") — v86 keymap maps ShiftLeft; bare Shift is flaky
  // and turned D:\ into d; (colon → semicolon).
  const shift = async (key) => {
    await page.keyboard.down("ShiftLeft");
    await page.waitForTimeout(20);
    await page.keyboard.press(key);
    await page.keyboard.up("ShiftLeft");
    await page.waitForTimeout(20);
  };
  for (const ch of text) {
    if (ch === "\\") await page.keyboard.press("Backslash");
    else if (ch === "/") await page.keyboard.press("Slash");
    else if (ch === ":") await shift("Semicolon");
    else if (ch === '"') await shift("Quote");
    else if (ch === " ") await page.keyboard.press("Space");
    else if (ch === "=") await page.keyboard.press("Equal");
    else if (ch === ",") await page.keyboard.press("Comma");
    else if (ch === ".") await page.keyboard.press("Period");
    else if (ch === "-") await page.keyboard.press("Minus");
    else if (/[A-Z]/.test(ch)) await shift(`Key${ch}`);
    else if (/[a-z]/.test(ch)) await page.keyboard.press(`Key${ch.toUpperCase()}`);
    else if (/[0-9]/.test(ch)) await page.keyboard.press(`Digit${ch}`);
    else log("skip", JSON.stringify(ch));
    await page.waitForTimeout(40);
  }
}

/** True when v86 will accept host keyboard (canvas focused or pointer-locked). */
async function guestKeysActive() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    if (!c) return false;
    const root = c.getRootNode();
    const locked = (root.pointerLockElement ?? document.pointerLockElement) === c;
    return locked || document.activeElement === c || c === root.activeElement;
  });
}

/**
 * Grab keyboard for the guest. CRITICAL: once pointer-locked, do NOT click
 * again — a click while locked is delivered as a real guest button at the
 * guest cursor (often the desktop), which steals focus from MSI / Run and
 * was why Welcome stayed stuck through 20 wizard steps.
 */
async function ensureGuestKeys() {
  if (await guestKeysActive()) return;
  const canvas = page.locator('.tk-window[app="machines"] canvas').first();
  const box = await canvas.boundingBox();
  // Empty desktop region (icons top-left; taskbar bottom). First click only
  // requestPointerLock (no guest button); subsequent keys flow.
  if (box) {
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.72);
  } else {
    await canvas.click({ position: { x: 280, y: 520 } });
  }
  await page.waitForTimeout(500);
  if (!(await guestKeysActive())) {
    // Fallback: focus the canvas element so isActive() sees focused=true.
    await page.evaluate(() => window.__vmCanvas?.focus?.());
    await page.waitForTimeout(200);
  }
}

async function altKey(letter) {
  await page.keyboard.down("AltLeft");
  await page.waitForTimeout(30);
  await page.keyboard.press(`Key${letter.toUpperCase()}`);
  await page.keyboard.up("AltLeft");
  await page.waitForTimeout(80);
}

/**
 * Start→Run via Win+R only. Do NOT follow with Ctrl+Esc,R — that opens Start
 * and steals focus while leaving Run showing the image's MRU (`sdelete -z` on
 * this XP gallery), so typeText never replaces the field.
 */
async function guestRun(cmd) {
  await dismissHostModals();
  await ensureGuestKeys();
  // Dismiss Start / leftover dialogs without closing an in-progress MSI.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await page.keyboard.down("MetaLeft");
  await page.keyboard.press("KeyR");
  await page.keyboard.up("MetaLeft");
  await page.waitForTimeout(900);
  // Clear MRU: Ctrl+A then Backspace (Ctrl+A alone has failed when focus was
  // on Start). Spam Backspace as belt-and-suspenders.
  await page.keyboard.down("ControlLeft");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("ControlLeft");
  await page.waitForTimeout(80);
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(40);
  for (let i = 0; i < 40; i++) await page.keyboard.press("Backspace");
  await page.waitForTimeout(100);
  await typeText(cmd);
  await page.waitForTimeout(300);
  await shot(`run-${cmd.slice(0, 28).replace(/[^A-Za-z0-9]+/g, "_")}`);
  await page.keyboard.press("Enter");
  log("guestRun", cmd);
  await page.waitForTimeout(2500);
  await shot(`run-after-enter-${cmd.slice(0, 16).replace(/[^A-Za-z0-9]+/g, "_")}`);
}

// Insert Tools. Dismiss Network modal FIRST (it blocks clicks), then open the
// CD menu and click Insert in the same breath — a second dismiss closes the menu.
log("insert Tools…");
await unlockPointer();
let inserted = false;
for (let attempt = 0; attempt < 8 && !inserted; attempt++) {
  await dismissHostModals();
  await page.evaluate(() => {
    const root = window.__vmWin?.$root;
    const tipOf = (el) =>
      el.__cbTooltip || el.getAttribute("data-tooltip") || el.getAttribute("title") || "";
    const hit = [...root.querySelectorAll("*")].find((el) => /CD\/DVD/i.test(String(tipOf(el))));
    hit?.click?.();
  });
  try {
    await page
      .getByText("Insert VMware Tools", { exact: false })
      .first()
      .click({ timeout: 4_000, force: true });
    inserted = true;
    log("clicked Insert VMware Tools attempt", attempt);
  } catch (err) {
    log("Insert Tools click retry", attempt, String(err?.message || err).slice(0, 60));
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(400);
  }
}
if (!inserted) throw new Error("could not click Insert VMware Tools");
{
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await dismissHostModals();
    const st = await page.evaluate(() => window.__vmWin?.$root?.textContent?.slice(0, 200) || "");
    log("status", st.replace(/\s+/g, " ").slice(0, 120));
    if (/inserted/i.test(st) && !/fetching|inserting/i.test(st)) break;
    await page.waitForTimeout(1500);
  }
}
await shot("03-tools-inserted");

// Interactive Custom install (help.md). Keys only once pointer-locked —
// re-clicking steals MSI focus. After Install starts, STOP sending Alt+N /
// Enter (those hit Cancel on the Installing page and abort the copy).
log("interactive Custom install (keys only; idle while Installing)…");
const silentCmd = 'd:\\setup.exe /S /v"/qn REBOOT=R ADDLOCAL=Common,Drivers,Mouse"';
let sawWizard = false;
let installStarted = false;
let installFinished = false;
// Launch setup; retry if Welcome/Preparing never paints (Run MRU / focus miss).
let prepOk = false;
for (let attempt = 0; attempt < 3 && !prepOk; attempt++) {
  await guestRun("d:\\setup.exe");
  for (let w = 0; w < 14; w++) {
    await page.waitForTimeout(2500);
    await dismissHostModals();
    await ensureGuestKeys();
    const p = await shot(`04-prep-${attempt}-${String(w).padStart(2, "0")}`);
    const st = await canvasStats();
    log(`prep a${attempt}/${w} luma=${st.meanLuma.toFixed(1)} black=${st.blackFrac.toFixed(3)}`);
    // Welcome (~125) or large Preparing bump — not bare desktop (~95–105).
    if (st.meanLuma > 118 && st.blackFrac < 0.12) {
      prepOk = true;
      break;
    }
  }
  if (!prepOk) log("setup.exe launch retry — no Preparing/Welcome yet");
}
if (!prepOk) log("WARN: proceeding without clear Welcome luma");
// Advance Welcome → License → Custom → Ready → Install, then WAIT.
const advance = ["welcome", "license", "custom", "ready", "install"];
for (let step = 0; step < advance.length; step++) {
  await dismissHostModals();
  const p = await shot(`04-adv-${advance[step]}`);
  const st = await canvasStats();
  const pageSt = pngStats(p);
  log(
    `adv ${advance[step]} blue=${st.blueFrac.toFixed(3)} black=${st.blackFrac.toFixed(3)} luma=${st.meanLuma.toFixed(1)} pageBlue=${pageSt.blueFrac.toFixed(3)}`,
  );
  if (pageSt.blueFrac > 0.45 || st.blueFrac > 0.55) {
    copyFileSync(p, `${OUT}/BSOD-install.png`);
    throw new Error("BSOD during Tools install");
  }
  if (st.meanLuma > 90 && st.blackFrac < 0.2) sawWizard = true;
  await ensureGuestKeys();
  if (step === 0) {
    await page.keyboard.press("Enter"); // Welcome → Next
  } else if (step === 1) {
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    await altKey("A");
    await altKey("N");
  } else if (step === 2) {
    // Cu&stom — NOT Alt+C (Complete / Cancel).
    await altKey("S");
    await page.waitForTimeout(400);
    await altKey("N");
  } else if (step === 3) {
    // Ready / feature tree: Next then Install.
    await altKey("N");
    await page.waitForTimeout(600);
    await altKey("I");
    await page.waitForTimeout(200);
    await page.keyboard.press("Enter");
    installStarted = true;
  } else {
    await altKey("I");
    await page.keyboard.press("Enter");
    installStarted = true;
  }
  await page.waitForTimeout(3500);
}
await shot("04-installing");
log("sawWizard", sawWizard, "installStarted", installStarted);

/** "Files Needed" for i8042prt.sys — point at Windows' own PS/2 driver. */
async function answerFilesNeeded() {
  if (!(await guestKeysActive())) await ensureGuestKeys();
  await page.keyboard.down("ControlLeft");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("ControlLeft");
  await page.waitForTimeout(80);
  await typeText("C:\\WINDOWS\\system32\\drivers");
  await page.waitForTimeout(120);
  await page.keyboard.press("Enter");
  log("answered Files Needed → C:\\WINDOWS\\system32\\drivers");
}

// Wait for copy/driver phase. OCR-gate dialogs: typing "C:\\…" while the
// Installing page is up activates Cancel (C accelerator). Only type the
// i8042prt path when OCR sees Files Needed / i8042prt.
log("waiting for install to finish (OCR-gated Files Needed)…");
for (let i = 0; i < 72; i++) {
  await page.waitForTimeout(5000);
  await dismissHostModals();
  if (!(await guestKeysActive())) await ensureGuestKeys();
  if (i % 3 === 2) {
    const p = await shot(`05-inst-${String(i).padStart(2, "0")}`);
    const st = await canvasStats();
    const pageSt = pngStats(p);
    const text = ocrPng(p);
    log(
      `inst +${(i + 1) * 5}s blue=${st.blueFrac.toFixed(3)} black=${st.blackFrac.toFixed(3)} luma=${st.meanLuma.toFixed(1)} ocr=${JSON.stringify(text.slice(0, 80))}`,
    );
    if (pageSt.blueFrac > 0.45 || st.blueFrac > 0.55) {
      copyFileSync(p, `${OUT}/BSOD-install.png`);
      throw new Error("BSOD during Tools install");
    }
    if (/i8042prt|Files Needed|Copy files from/i.test(text)) {
      await answerFilesNeeded();
    } else if (/sure you want to cancel/i.test(text)) {
      // No is default — Enter resumes install. Never Alt+Y.
      await page.keyboard.press("Enter");
      log("dismissed Cancel confirm (No)");
    } else if (/must restart|restart your system|configuration changes/i.test(text)) {
      installFinished = true;
      log("reboot prompt detected — Yes");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      await altKey("Y");
      break;
    } else if (
      // tesseract often truncates "Finish" → "Fr" / "Completed" → "Fampleted".
      /Complet|Fampleted|Click the Fr|Click Finish|\bFinish\b/i.test(text) &&
      i >= 6
    ) {
      await page.keyboard.press("Enter");
      await altKey("F");
      log("Finish page — Enter/Alt+F");
      // Reboot dialog follows; Yes then STOP this loop. Further page.screenshot
      // during a live guest reboot hangs Playwright for 30s×retries.
      await page.waitForTimeout(2500);
      await page.keyboard.press("Enter");
      await altKey("Y");
      installFinished = true;
      log("Yes on reboot prompt — leaving install loop");
      break;
    }
    if (i >= 30 && st.meanLuma > 90 && st.meanLuma < 115 && st.blackFrac < 0.05) {
      installFinished = true;
      log("install heuristic: wizard likely gone");
      break;
    }
  }
}
await shot("05-inst-done");
log("installFinished", installFinished);

// Silent only if the GUI path never clearly started Installing.
if (!installStarted) {
  log("silent mouse-only fallback (GUI never reached Install)…");
  await guestRun(silentCmd);
  for (let i = 0; i < 36; i++) {
    await page.waitForTimeout(5000);
    await dismissHostModals();
    await ensureGuestKeys();
    if (i % 4 === 3) {
      const p = await shot(`05-silent-${String(i).padStart(2, "0")}`);
      const st = await canvasStats();
      const pageSt = pngStats(p);
      log(
        `silent +${(i + 1) * 5}s blue=${st.blueFrac.toFixed(3)} black=${st.blackFrac.toFixed(3)} luma=${st.meanLuma.toFixed(1)} pageBlue=${pageSt.blueFrac.toFixed(3)}`,
      );
      if (pageSt.blueFrac > 0.45 || st.blueFrac > 0.55) {
        copyFileSync(p, `${OUT}/BSOD-silent.png`);
        throw new Error("BSOD during silent Tools install");
      }
      if (i >= 11) {
        await page.keyboard.press("Enter");
        await altKey("F");
      }
    }
  }
  await shot("05-silent-done");
} else {
  log("skip silent — GUI install was started");
}

// Prefer Tools' own reboot prompt (Yes). Only hard-Reset if the guest is
// still sitting on that dialog after a soft reboot attempt — Reset mid-Yes
// previously raced the orderly driver load.
log("reboot via Yes (soft), Reset only if stuck…");
await ensureGuestKeys();
await page.keyboard.press("Enter");
await page.waitForTimeout(100);
await altKey("Y");
await page.waitForTimeout(20000);
{
  const p = await shot("06-pre-reset-check");
  const text = ocrPng(p);
  if (/must restart|restart your system|configuration changes/i.test(text)) {
    log("still on reboot prompt — host Reset");
    await hostReset();
  } else {
    log("soft reboot underway (no Reset)");
  }
}

let postDesktop = false;
for (let i = 0; i < 100; i++) {
  await page.waitForTimeout(3000);
  await dismissHostModals();
  if (i % 2 !== 0) continue;
  const p = await shot(`06-reboot-${String(i).padStart(2, "0")}`);
  const st = await canvasStats();
  const pageSt = pngStats(p);
  log(
    `reboot +${i * 3}s blue=${st.blueFrac.toFixed(3)} black=${st.blackFrac.toFixed(3)} luma=${st.meanLuma.toFixed(1)} pageBlue=${pageSt.blueFrac.toFixed(3)}`,
  );
  if (pageSt.blueFrac > 0.45 || st.blueFrac > 0.55) {
    copyFileSync(p, `${OUT}/BSOD-reboot.png`);
    throw new Error("BSOD after reboot");
  }
  // Need a settled desktop — prior run probed during the hourglass and missed
  // vmmouse coming up ~a minute later.
  if (i >= 24 && looksLikeDesktop(st)) {
    await page.waitForTimeout(8000);
    const st2 = await canvasStats();
    if (looksLikeDesktop(st2)) {
      postDesktop = true;
      break;
    }
  }
}
await shot("06-post-reboot");
if (!postDesktop) log("WARN: post-reboot desktop heuristic timed out");

// Give VMware Tools / vmmouse.sys time to start after the shell appears.
log("waiting for Tools/vmmouse to settle…");
await page.waitForTimeout(90000);
await shot("06-settled");

log("probing seamless mouse…");
const probeNotes = [];
page.removeAllListeners("console");
page.on("console", (m) => {
  const t = m.text();
  if (/machines-mouse|vmmouse|absolute|seamless|abs\+|delta|pointerlock/i.test(t)) {
    probeNotes.push(t);
    notes.push(t);
    log("console", t.slice(0, 200));
  }
});
await unlockPointer();
await dismissHostModals();
// Refresh vm box (window may have moved).
vmBox = await page.evaluate(() => {
  const w = [...document.querySelectorAll('.tk-window[app="machines"]')].find((el) =>
    el.$root?.querySelector("canvas"),
  );
  if (!w) return null;
  const wr = w.getBoundingClientRect();
  return { x: wr.x, y: wr.y, width: wr.width, height: wr.height };
});
if (vmBox) {
  const cx = vmBox.x + 40;
  const cy = vmBox.y + 90;
  const cw = vmBox.width - 80;
  const ch = vmBox.height - 140;
  // Hover + move for ~45s — absolute mode may arm after the first packets.
  for (let round = 0; round < 15; round++) {
    for (const [fx, fy] of [
      [0.25, 0.25],
      [0.5, 0.5],
      [0.75, 0.35],
      [0.6, 0.7],
      [0.4, 0.6],
    ]) {
      await page.mouse.move(cx + cw * fx, cy + ch * fy, { steps: 8 });
      await page.waitForTimeout(120);
    }
    if (probeNotes.some((t) => /vmmouse absolute → true|abs\+/i.test(t))) {
      log("seamless armed at probe round", round);
      break;
    }
  }
}
await shot("07-mouse-probe");
const cursor = await page.evaluate(() => {
  const c = window.__vmCanvas;
  return c ? getComputedStyle(c).cursor : null;
});
const abs = probeNotes.filter((t) => /absolute|abs\+|seamless|vmmouse absolute/i.test(t));
const rel = probeNotes.filter((t) => /pointerlock|delta /i.test(t) && !/abs\+/.test(t));
const seamless = abs.some((t) => /vmmouse absolute → true|abs\+/i.test(t)) || cursor === "none";
log("cursor", cursor, "abs", abs.length, "rel", rel.length, "seamless", seamless);

const summary = {
  created,
  silentCmd,
  cursor,
  absoluteLogs: abs,
  relativeLogs: rel.slice(-40),
  seamless,
  notes: notes.slice(-100),
};
writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
await shot("99-final");
log("DONE seamless=", summary.seamless, "cursor=", cursor);
await browser.close();
process.exit(seamless ? 0 : 3);
