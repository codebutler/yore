// boxedwine-rootless.mjs — wineyore.drv rootless: SkiFree CREATE + snow.
// Root FS comes from the boxedwine-fs disc package (R2). For offline/local
// runs, set BOXEDWINE_FS_ZIP to a Wine-*-wineyore.zip (or leave unset to use
// vendor/boxedwine/Wine-11.0-wineyore.zip / boxedwine.zip when present) — the
// script fulfills the Worker package URLs from that file.
// Usage: node scripts/e2e/boxedwine-rootless.mjs [baseUrl]
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-rootless";
await mkdir(OUT, { recursive: true });

async function resolveLocalZip() {
  const candidates = [
    process.env.BOXEDWINE_FS_ZIP,
    "vendor/boxedwine/Wine-11.0-wineyore.zip",
    "vendor/boxedwine/boxedwine.zip",
  ].filter(Boolean);
  for (const c of candidates) {
    const p = resolve(c);
    try {
      await access(p);
      const st = await stat(p);
      if (st.size > 1_000_000) return p;
    } catch {
      /* try next */
    }
  }
  return null;
}

const localZip = await resolveLocalZip();
let localMeta = null;
if (localZip) {
  console.log("Using local FS zip for package fulfill:", localZip);
  const st = await stat(localZip);
  const hash = createHash("sha256");
  await new Promise((resolveP, reject) => {
    createReadStream(localZip)
      .on("data", (c) => hash.update(c))
      .on("error", reject)
      .on("end", resolveP);
  });
  localMeta = {
    bytes: st.size,
    sha256: hash.digest("hex"),
    path: localZip,
  };
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

if (localMeta) {
  // Point the channel at the same-origin vendored zip (dev-server serves it).
  // Do NOT route.fulfill the 504MB body — Playwright base64-encodes path
  // fulfills and hits ERR_STRING_TOO_LONG.
  const rel = localMeta.path.includes("Wine-11.0-wineyore.zip")
    ? "vendor/boxedwine/Wine-11.0-wineyore.zip"
    : "vendor/boxedwine/boxedwine.zip";
  const zipUrl = `${BASE.replace(/\/$/, "")}/${rel}`;
  const pkgBase = "https://pc-previews.eric-c6b.workers.dev/packages/boxedwine-fs";
  await page.route(`${pkgBase}/latest.json`, async (route) => {
    const body = JSON.stringify({
      version: 1,
      image: {
        url: zipUrl,
        bytes: localMeta.bytes,
        sha256: localMeta.sha256,
      },
    });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: {
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
      },
      body,
    });
  });
  console.log("Channel image URL →", zipUrl);
}

const logs = [];
const marks = {
  loadedZip: false,
  skiFreeCreate: false,
  yorewmFlush: 0,
  workingDirFail: false,
  fatal: null,
};
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (/Loaded boxedwine\.zip/i.test(t)) marks.loadedZip = true;
  if (/yorewm:\s*CREATE.*SkiFree/i.test(t)) marks.skiFreeCreate = true;
  if (/yorewm:\s*FLUSH/i.test(t)) marks.yorewmFlush++;
  if (/could not open working directory/i.test(t)) marks.workingDirFail = true;
  if (
    (/didn.t open a window|Failed to start/i.test(t) || /\bfatal\b/i.test(t)) &&
    !/winebth|fixme:|err:ntoskrnl/i.test(t) &&
    !marks.fatal
  ) {
    marks.fatal = t.slice(0, 200);
  }
  if (
    /yorewm:|bw-yorewm|wineyore|Loaded boxedwine|Launching|working directory|fatal|Failed|BoxedWine Wine FS|Installing/i.test(
      t,
    )
  ) {
    console.log("CONSOLE", t.slice(0, 280));
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

/** Click Setup wizard Next/Finish while the installer window is up. */
async function clickSetupNext(timeoutMs = 600000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const clicked = await page.evaluate(() => {
      const win = document.querySelector('.yore-window[app="installer"]');
      if (!win || win.classList.contains("minimized")) return false;
      const btn =
        win.querySelector('button[aria-label="Installer next"]') ||
        [...(win.$root?.querySelectorAll("button") || [])].find((b) =>
          /^(Next|Finish)/i.test((b.textContent || "").trim()),
        );
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    });
    if (clicked) return true;
    await page.waitForTimeout(400);
  }
  return false;
}

await page.goto(`${BASE}/?user=boxedwine-rootless-e2e&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(async () => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.wine.bwWmDebug", "1");
  localStorage.removeItem("yore.wine.boxedRootZip"); // package channel
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("#yore-taskbar", { timeout: 60000 });

// Drive openExe in the background — Setup wizard blocks ensurePackageBlob.
const openPromise = page.evaluate(async () => {
  for (const w of document.querySelectorAll(".yore-window")) {
    const app = w.getAttribute("app") || "";
    if (app === "stickies" || app === "tips") w.querySelector(".yore-close,.yore-close")?.click();
  }
  const vfs = await import("/sdk/system/files.ts");
  for (const d of [
    "/Home/Library",
    "/Home/Library/Wine",
    "/Home/Library/Wine/Programs",
    "/Home/Library/Wine/Programs/ski32",
  ]) {
    try {
      await vfs.mkdir(d);
    } catch {
      /* exists */
    }
  }
  await vfs.write("/Home/Library/Wine/Programs/ski32/.boxed", {
    type: "file",
    blob: new Blob([new Uint8Array([0])]),
    mime: "application/octet-stream",
    size: 1,
    origName: ".boxed",
  });
  const wine = await (await import("/sdk/system/apps.ts")).loadAppModule("wine");
  await wine.openExe("/Home/Library/Wine/Programs/ski32/.boxed", { demoId: "ski32" });
});

// Choose Components → Next, then Finish after install (download can be minutes).
console.log("Waiting for BoxedWine Wine FS Setup…");
if (!(await clickSetupNext(120000))) {
  console.log("WARN: no Choose Components Next (already installed?)");
}
// Finish appears after download+verify; allow long timeout for ~504MB.
void (async () => {
  const ok = await clickSetupNext(900000);
  console.log(ok ? "Clicked Setup Finish" : "WARN: no Finish click");
})();

await openPromise.catch((e) => console.log("openExe error:", e.message));

const deadline = Date.now() + 300000;
while (Date.now() < deadline && !(marks.skiFreeCreate && marks.yorewmFlush > 0)) {
  await page.waitForTimeout(500);
}
await page.waitForTimeout(3000);

const box = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="wine"]')];
  const w = wins.find((el) => !el.classList.contains("minimized")) || wins[0];
  const c = w?.$root?.querySelector("canvas");
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
if (box) {
  await page.mouse.click(box.x, box.y);
  for (const k of ["ArrowDown", "ArrowDown", "Space"]) {
    await page.keyboard.press(k);
    await page.waitForTimeout(80);
  }
}
await page.waitForTimeout(6000);

// The guest canvas has `transferControlToOffscreen()`'d its control to
// rootless-paint-worker.ts (#859 — painting moved off the main thread), so a
// main-thread `getContext("2d")` on it throws InvalidStateError permanently.
// Read pixels via a Playwright element screenshot (the browser compositor's
// output, not the JS canvas API) decoded with pngjs instead.
const domInfo = await page.evaluate(() => {
  const wineWins = [...document.querySelectorAll('.yore-window[app="wine"]')];
  const w = wineWins.find((el) => !el.classList.contains("minimized")) || wineWins[0];
  const hasCanvas = !!w?.$root?.querySelector("canvas");
  return { name: w?.getAttribute("name"), hasCanvas, wineWindows: wineWins.length };
});

let pixels = null;
if (domInfo.hasCanvas) {
  const canvasHandle = await page.evaluateHandle(() => {
    const wineWins = [...document.querySelectorAll('.yore-window[app="wine"]')];
    const w = wineWins.find((el) => !el.classList.contains("minimized")) || wineWins[0];
    return w?.$root?.querySelector("canvas") ?? null;
  });
  const canvasEl = canvasHandle.asElement();
  if (canvasEl) {
    try {
      // SkiFree's falling snow repaints continuously, so the element never
      // satisfies Playwright's layout-stability actionability check under
      // the default 30s action timeout — this capture is best-effort, not a
      // gate: a null `pixels` still surfaces in `stats` for the caller.
      const png = PNG.sync.read(await canvasEl.screenshot({ timeout: 5000 }));
      let white = 0,
        yellow = 0,
        nonblack = 0;
      for (let i = 0; i < png.data.length; i += 4) {
        const r = png.data[i],
          g = png.data[i + 1],
          b = png.data[i + 2];
        if (r > 250 && g > 250 && b > 250) white++;
        if (r > 240 && g > 240 && b < 40) yellow++;
        if (r + g + b > 30) nonblack++;
      }
      pixels = { w: png.width, h: png.height, white, yellow, nonblack };
    } catch (e) {
      console.log("canvas screenshot skipped:", e.message);
    }
  }
}
const stats = { name: domInfo.name, pixels, wineWindows: domInfo.wineWindows };

try {
  await page.screenshot({
    path: `${OUT}/rootless.png`,
    fullPage: false,
    timeout: 10000,
    animations: "disabled",
  });
} catch (e) {
  console.log("screenshot skipped:", e.message);
}
await writeFile(`${OUT}/logs.txt`, logs.join("\n"));
await writeFile(
  `${OUT}/result.json`,
  JSON.stringify({ marks, stats, localZip: !!localZip }, null, 2),
);
console.log("RESULT", JSON.stringify({ marks, stats, localZip: !!localZip }, null, 2));
await browser.close();

const ok =
  marks.loadedZip &&
  !marks.workingDirFail &&
  marks.skiFreeCreate &&
  marks.yorewmFlush > 0 &&
  (stats.pixels?.white || 0) > 10000;
process.exit(ok ? 0 : 1);
