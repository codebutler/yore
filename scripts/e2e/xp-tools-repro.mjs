// Drive VMware Tools (mouse-only) on XP → reboot → assert seamless absolute mouse.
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
  const t0 = Date.now();
  await page.screenshot({ path: p, fullPage: false, timeout: 15_000, animations: "disabled" });
  log("shot", name, `${Date.now() - t0}ms`);
  return p;
};

/** Host Network "Connect to the Internet" steals keyboard from the guest. */
async function dismissHostModals() {
  for (let i = 0; i < 4; i++) {
    const nn = page.getByText("Not now", { exact: true });
    if (await nn.count()) {
      await nn.first().click().catch(() => {});
      log("dismissed host modal (Not now)");
      await page.waitForTimeout(300);
      continue;
    }
    break;
  }
}

/** Full-page PNG stats (BSOD scan). */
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
      // Pure BSOD / "starting up" blue (not Bliss sky which has green mix).
      if (b0 > 140 && r0 < 50 && g0 < 50) blue++;
    }
    if (!tot) return empty;
    return { blueFrac: blue / tot, blackFrac: black / tot, meanLuma: lumaSum / tot };
  } catch {
    return empty;
  }
}

/**
 * Sample ONLY the guest canvas pixels (host chrome would fake "desktop ready").
 * Rejects XP splash (black) and "Windows is starting up" (uniform blue).
 */
async function canvasStats() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    if (!c || c.width < 8 || c.height < 8) {
      return { blueFrac: 0, blackFrac: 1, meanLuma: 0, w: 0, h: 0, ok: false };
    }
    const ctx = c.getContext("2d", { willReadFrequently: true });
    // ImageBitmap path may taint — fall back to draw into offscreen if needed.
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
    const step = 16 * 4; // every ~16px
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

/** Real XP desktop (Bliss / explorer), not splash or "starting up". */
function looksLikeDesktop(st) {
  if (!st?.ok || st.w < 640 || st.h < 400) return false;
  // Splash: blackFrac high. "Starting up": blueFrac high. Desktop: mixed, low pure-blue.
  return st.blackFrac < 0.25 && st.blueFrac < 0.08 && st.meanLuma > 40 && st.meanLuma < 220;
}

await page.goto(`${BASE}/?user=E2E&mocknet=1`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  localStorage["cb.machines.mouseDebug"] = "1";
  localStorage["cb.boot.mobileWarningDismissed"] = "1";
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
  // Bypass #605 IDB pre-download (1.5GB QuotaExceeded on this VM); stream hda.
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
    const nn = page.getByText("Not now", { exact: true });
    if (await nn.count()) await nn.first().click().catch(() => {});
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
    // Require two consecutive hits so we don't catch a transitional frame.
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
await shot("02-desktop");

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

/** Exit pointer lock WITHOUT sending Escape (Esc closes guest Run/MSI dialogs). */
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
  if (!resetBtnXY) throw new Error("no Reset button coords");
  await page.mouse.click(resetBtnXY.x, resetBtnXY.y);
  log("clicked host Reset", resetBtnXY);
}

async function typeText(text) {
  for (const ch of text) {
    if (ch === "\\") await page.keyboard.press("Backslash");
    else if (ch === "/") await page.keyboard.press("Slash");
    else if (ch === ":") {
      await page.keyboard.down("Shift");
      await page.keyboard.press("Semicolon");
      await page.keyboard.up("Shift");
    } else if (ch === '"') {
      await page.keyboard.down("Shift");
      await page.keyboard.press("Quote");
      await page.keyboard.up("Shift");
    } else if (ch === " ") await page.keyboard.press("Space");
    else if (ch === "=") await page.keyboard.press("Equal");
    else if (ch === ",") await page.keyboard.press("Comma");
    else if (ch === ".") await page.keyboard.press("Period");
    else if (ch === "-") await page.keyboard.press("Minus");
    else if (/[A-Za-z]/.test(ch)) await page.keyboard.press(`Key${ch.toUpperCase()}`);
    else if (/[0-9]/.test(ch)) await page.keyboard.press(`Digit${ch}`);
    else log("skip", JSON.stringify(ch));
    await page.waitForTimeout(35);
  }
}

async function focusGuestCapture() {
  // Click deep in the guest canvas — never the host Pause/Reset toolbar.
  const canvas = page.locator('.tk-window[app="machines"] canvas').first();
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.6);
  } else {
    await canvas.click({ position: { x: 400, y: 300 } });
  }
  await page.waitForTimeout(500);
}

/** XP Start → Run. No Meta/Win chord (unreliable); no Escape unlock afterward. */
async function guestRun(cmd) {
  await dismissHostModals();
  await unlockPointer();
  await dismissHostModals();
  await focusGuestCapture();
  await page.keyboard.press("Control+Escape");
  await page.waitForTimeout(900);
  await dismissHostModals();
  // Re-focus guest if a host modal ate the Start menu chord.
  await focusGuestCapture();
  await page.keyboard.press("Control+Escape");
  await page.waitForTimeout(700);
  await page.keyboard.press("KeyR");
  await page.waitForTimeout(1200);
  await page.keyboard.press("Control+A");
  await page.waitForTimeout(120);
  await typeText(cmd);
  await page.waitForTimeout(200);
  await shot(`run-${cmd.slice(0, 24).replace(/[^A-Za-z0-9]+/g, "_")}`);
  await page.keyboard.press("Enter");
  log("guestRun", cmd);
  await page.waitForTimeout(500);
  await dismissHostModals();
}

// Insert Tools
log("insert Tools…");
await page.evaluate(() => {
  const root = window.__vmWin?.$root;
  const tipOf = (el) =>
    el.__cbTooltip || el.getAttribute("data-tooltip") || el.getAttribute("title") || "";
  const hit = [...root.querySelectorAll("*")].find((el) => /CD\/DVD/i.test(String(tipOf(el))));
  hit?.click?.();
});
await page.waitForTimeout(350);
await page.getByText("Insert VMware Tools", { exact: false }).first().click({ timeout: 10_000 });
{
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => window.__vmWin?.$root?.textContent?.slice(0, 200) || "");
    log("status", st.replace(/\s+/g, " ").slice(0, 120));
    if (/inserted/i.test(st) && !/fetching|inserting/i.test(st)) break;
    await page.waitForTimeout(1500);
  }
}
await shot("03-tools-inserted");

// Interactive Custom path (screenshot-driven). Escape is NOT used between steps.
log("launching setup.exe (interactive Custom)…");
await guestRun("D:\\setup.exe");
await page.waitForTimeout(8000);
let sawInstaller = false;
for (let step = 0; step < 18; step++) {
  await dismissHostModals();
  const p = await shot(`04-wiz-${String(step).padStart(2, "0")}`);
  const st = await canvasStats();
  const pageSt = pngStats(p);
  log(
    `wiz ${step} canvas blue=${st.blueFrac.toFixed(3)} black=${st.blackFrac.toFixed(3)} luma=${st.meanLuma.toFixed(1)} pageBlue=${pageSt.blueFrac.toFixed(3)}`,
  );
  if (pageSt.blueFrac > 0.45 || st.blueFrac > 0.55) {
    copyFileSync(p, `${OUT}/BSOD-install.png`);
    throw new Error("BSOD during Tools install");
  }
  if (st.meanLuma > 80 && st.blackFrac < 0.3) sawInstaller = true;
  await focusGuestCapture();
  if (step < 2) {
    await page.keyboard.press("Enter");
  } else if (step === 2) {
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyA");
    await page.keyboard.up("Alt");
    await page.waitForTimeout(200);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyN");
    await page.keyboard.up("Alt");
  } else if (step === 3) {
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyC");
    await page.keyboard.up("Alt");
    await page.waitForTimeout(300);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyN");
    await page.keyboard.up("Alt");
  } else if (step >= 4 && step <= 10) {
    await page.keyboard.down("Alt");
    await page.keyboard.press(step === 8 ? "KeyI" : "KeyN");
    await page.keyboard.up("Alt");
    await page.waitForTimeout(150);
    await page.keyboard.press("Enter");
  } else {
    await page.keyboard.press("Enter");
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyF");
    await page.keyboard.up("Alt");
  }
  await page.waitForTimeout(3500);
}

// Silent mouse-only (authoritative). Do not Escape-unlock while MSI may be up.
log("silent mouse-only install (authoritative)…");
await guestRun('cmd.exe /c D:\\setup.exe /S /v"/qn REBOOT=R ADDLOCAL=Mouse"');
for (let i = 0; i < 48; i++) {
  await page.waitForTimeout(5000);
  await dismissHostModals();
  if (i % 3 === 2) {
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
  }
}
await shot("05-silent-done");

// Soft reboot (flush NTFS), then host Reset. Unlock WITHOUT Escape.
log("guest shutdown -r, then host Reset…");
await guestRun("shutdown.exe -r -t 0");
await page.waitForTimeout(10000);
await hostReset();
let postDesktop = false;
for (let i = 0; i < 80; i++) {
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
  if (i >= 16 && looksLikeDesktop(st)) {
    postDesktop = true;
    break;
  }
}
await shot("06-post-reboot");
if (!postDesktop) log("WARN: post-reboot desktop heuristic timed out");

// Probe seamless: move only (no click). Expect cursor:none + abs+delta / vmmouse absolute.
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
if (vmBox) {
  const cx = vmBox.x + 40;
  const cy = vmBox.y + 90;
  const cw = vmBox.width - 80;
  const ch = vmBox.height - 140;
  await page.mouse.move(cx + 10, cy + 10);
  await page.waitForTimeout(200);
  for (const [fx, fy] of [
    [0.25, 0.25],
    [0.5, 0.5],
    [0.75, 0.35],
    [0.6, 0.7],
    [0.4, 0.6],
  ]) {
    await page.mouse.move(cx + cw * fx, cy + ch * fy, { steps: 12 });
    await page.waitForTimeout(250);
  }
}
await shot("07-mouse-probe");
const cursor = await page.evaluate(() => {
  const c = window.__vmCanvas;
  return c ? getComputedStyle(c).cursor : null;
});
const abs = probeNotes.filter((t) => /absolute|abs\+|seamless|vmmouse absolute/i.test(t));
const rel = probeNotes.filter((t) => /pointerlock|delta /i.test(t) && !/abs\+/.test(t));
const seamless = abs.length > 0 || cursor === "none";
log("cursor", cursor, "abs", abs.length, "rel", rel.length, "seamless", seamless);

const summary = {
  created,
  sawInstaller,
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
