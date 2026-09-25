// Capture Surf+Gecko screenshots for the OS-chrome work.
// Uses the published v4 disc (engine callbacks for menus/popups need v5).
// The Yore context menu shot is the host chrome (showContextMenu), which is
// what disc v5 will call.
//
//   node scripts/e2e/surf-chrome-shots.mjs

import { chromium } from "playwright";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const BASE = process.env.BASE || "http://127.0.0.1:8000";
const ISO = process.env.GECKO_ISO || "/tmp/gecko-4.iso";
const EXPECT_SHA =
  process.env.GECKO_SHA || "df80baa345f4f15bc74c1a3a9cc258f9d46906f82d74a3957aca2755be7250ce";
const OUT = process.env.OUT || "/opt/cursor/artifacts";

if (!existsSync(ISO)) {
  console.error("missing ISO at", ISO);
  process.exit(1);
}
const isoBuf = readFileSync(ISO);
const sha = createHash("sha256").update(isoBuf).digest("hex");
if (sha !== EXPECT_SHA) {
  console.error("ISO sha mismatch", sha);
  process.exit(1);
}

const latest = JSON.stringify({
  version: 4,
  image: {
    url: "https://pc-previews.eric-c6b.workers.dev/packages/gecko/4.iso",
    bytes: isoBuf.length,
    sha256: EXPECT_SHA,
  },
});

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => {
  const t = m.text();
  if (t.includes("[gecko]") || t.includes("[gecko-chrome]") || m.type() === "error") {
    console.log("console:", t.slice(0, 220));
  }
});

await page.route("**/packages/gecko/**", async (route) => {
  const url = route.request().url();
  if (url.includes("latest.json")) {
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: latest,
      headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
    });
  }
  if (url.includes(".iso") || url.endsWith("/gecko.iso")) {
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: isoBuf,
      headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
    });
  }
  return route.continue();
});

await page.goto(`${BASE}/?user=Eric&saver=0&mocknet=1`, {
  waitUntil: "networkidle",
  timeout: 120_000,
});
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60_000 });
await page.waitForTimeout(1200);

await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  const mkdirp = async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (cur === "/Home") continue;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
    }
  };
  await mkdirp("/Home/Documents");
  const fileHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Gecko File Probe</title>
<style>
  html,body{margin:0;height:100%;background:#0a1628;color:#ffffff;
    font:28px/1.3 system-ui,sans-serif;display:grid;place-items:center}
  h1{margin:0;padding:24px 32px;background:#1a6cff;border-radius:8px}
  a{color:#9cf;font-size:18px}
</style></head><body>
<h1 id="probe">Rendered by Gecko from file://</h1>
<p><a id="ex" href="https://example.com/from-gecko">example.com link</a></p>
</body></html>`;
  await vfs.write("/Home/Documents/gecko-probe.html", {
    type: "webpage",
    name: "gecko-probe.html",
    title: "Gecko File Probe",
    body: fileHtml,
  });
});

await page.evaluate(async () => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const surf = await loadAppModule("surf");
  await surf.show();
  await surf.open({ url: "about:flags?gecko=1" });
});
await page.waitForSelector('.yore-window[app="surf"]', { timeout: 60_000 });
await page.waitForTimeout(800);

await page.screenshot({ path: `${OUT}/chrome-about-flags.png`, fullPage: true });
await page.locator('.yore-window[app="surf"]').screenshot({
  path: `${OUT}/chrome-about-flags-win.png`,
});
console.log("wrote about:flags shots");

await page.evaluate(async () => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const surf = await loadAppModule("surf");
  void surf.open({ url: "file:///Home/Documents/gecko-probe.html" });
});

async function clickInstallerNext() {
  const next = page.locator('.yore-window[app="installer"] [aria-label="Installer next"]');
  try {
    if (!(await next.count())) return false;
    const btn = next.first();
    if (!(await btn.isVisible().catch(() => false))) return false;
    if (await btn.isDisabled().catch(() => true)) return false;
    await btn.click({ force: true, timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

const deadline = Date.now() + 10 * 60_000;
while (Date.now() < deadline) {
  await clickInstallerNext();
  const title = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    return win?.querySelector?.(".yore-title-label")?.textContent?.trim() || "";
  });
  const vis = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    const canvas = win?.querySelector(".yore-window-body")?.shadowRoot?.querySelector("canvas");
    return canvas ? getComputedStyle(canvas).visibility : "missing";
  });
  console.log("title:", title, "canvas:", vis);
  if (/Error:/i.test(title)) throw new Error(title);
  if (vis === "visible" && !/Installing|Starting|Loading|Error/i.test(title)) break;
  if (/Gecko File Probe/i.test(title)) break;
  await page.waitForTimeout(2500);
}
await page.waitForTimeout(2000);

await page.screenshot({ path: `${OUT}/chrome-gecko-file-desktop.png`, fullPage: true });
await page.locator('.yore-window[app="surf"]').screenshot({
  path: `${OUT}/chrome-gecko-file.png`,
});
console.log("wrote file:// shots");

// Host chrome: open the real Yore context menu over the Surf window
// (this is what geckoOnContextMenu will call once disc v5 ships).
const opened = await page.evaluate(async () => {
  const win = document.querySelector('.yore-window[app="surf"]');
  const canvas = win?.querySelector(".yore-window-body")?.shadowRoot?.querySelector("canvas");
  if (!canvas) return { ok: false, why: "no canvas" };
  const r = canvas.getBoundingClientRect();
  const { showContextMenu } = await import("/sdk/lib/gecko/chrome.ts");
  showContextMenu(
    {
      x: 40,
      y: 40,
      pageUrl: "file:///Home/Documents/gecko-probe.html",
      canBack: true,
      canForward: false,
      flags: { link: true },
      linkUrl: "https://example.com/from-gecko",
    },
    canvas,
    {
      back: () => {},
      forward: () => {},
      reload: () => {},
      selectAll: () => {},
      copyText: () => {},
      cut: () => {},
      paste: () => {},
      navigate: () => {},
      newWindow: () => {},
      saveUrl: () => {},
    },
    { w: Math.max(1, canvas.width || r.width), h: Math.max(1, canvas.height || r.height) },
  );
  return { ok: true, x: r.left + 40, y: r.top + 40 };
});
console.log("menu open:", opened);
await page.waitForTimeout(400);
const menu = page.locator(".yore-context-menu");
const menuCount = await menu.count();
console.log("yore-context-menu count:", menuCount);
await page.screenshot({ path: `${OUT}/chrome-yore-menu-desktop.png`, fullPage: true });
if (menuCount) {
  await menu.first().screenshot({ path: `${OUT}/chrome-yore-menu.png` });
}
console.log("wrote menu shots");

await browser.close();
console.log("done");
