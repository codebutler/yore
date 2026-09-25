// Real engine-driven chrome shots: right-click a Gecko-rendered page and
// capture the Yore context menu the engine asked for (geckoOnContextMenu).
// Does NOT call showContextMenu from the test.
//
//   GECKO_ISO=/tmp/gecko-5.iso node scripts/e2e/surf-real-contextmenu.mjs

import { chromium } from "playwright";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const BASE = process.env.BASE || "http://127.0.0.1:8000";
const ISO = process.env.GECKO_ISO || "/tmp/gecko-5.iso";
const EXPECT_SHA =
  process.env.GECKO_SHA || "f67ded6ad140c2e4f36221f5419eb236cca4b9b9c5764b774fd4cc26411d3d28";
const OUT = process.env.OUT || "/opt/cursor/artifacts";

if (!existsSync(ISO)) {
  console.error("missing ISO", ISO);
  process.exit(1);
}
const isoBuf = readFileSync(ISO);
const sha = createHash("sha256").update(isoBuf).digest("hex");
if (sha !== EXPECT_SHA) {
  console.error("ISO sha mismatch", sha, "!=", EXPECT_SHA);
  process.exit(1);
}
console.log("ISO v5 ok", isoBuf.length, sha.slice(0, 12) + "…");

const latest = JSON.stringify({
  version: 5,
  image: {
    url: "https://pc-previews.eric-c6b.workers.dev/packages/gecko/5.iso",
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
  if (
    t.includes("[gecko]") ||
    t.includes("[gecko-chrome]") ||
    t.includes("geckoOnContextMenu") ||
    m.type() === "error"
  ) {
    console.log("console:", t.slice(0, 280));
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
await page.waitForTimeout(800);

await page.evaluate(async () => {
  try {
    localStorage.setItem("yore.gecko.chromeDebug", "1");
  } catch {
    /* ignore */
  }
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
  // Known hit target: a big link at (40,80) in the page so a right-click
  // at canvas-local ~80,110 lands on the <a>.
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Gecko Link Probe</title>
<style>
  html,body{margin:0;height:100%;background:#0a1628;color:#fff}
  a#hit{position:absolute;left:40px;top:80px;font:22px/1.3 system-ui,sans-serif;
    padding:18px 28px;background:#1a6cff;color:#fff;text-decoration:none;border-radius:8px}
</style></head><body>
<a id="hit" href="https://example.com/from-gecko">Right-click this link</a>
</body></html>`;
  await vfs.write("/Home/Documents/gecko-link.html", {
    type: "webpage",
    name: "gecko-link.html",
    title: "Gecko Link Probe",
    body: html,
  });
});

await page.evaluate(async () => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const surf = await loadAppModule("surf");
  await surf.show();
  await surf.open({ url: "about:flags?gecko=1" });
  void surf.open({ url: "file:///Home/Documents/gecko-link.html" });
});
await page.waitForSelector('.yore-window[app="surf"]', { timeout: 60_000 });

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

const deadline = Date.now() + 12 * 60_000;
while (Date.now() < deadline) {
  await clickInstallerNext();
  const st = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    const canvas = win?.querySelector(".yore-window-body")?.shadowRoot?.querySelector("canvas");
    return {
      title: win?.querySelector(".yore-title-label")?.textContent?.trim() || "",
      vis: canvas ? getComputedStyle(canvas).visibility : "missing",
    };
  });
  console.log("boot:", st);
  if (/Error:/i.test(st.title)) throw new Error(st.title);
  if (st.vis === "visible" && /Gecko Link Probe|Done/i.test(st.title)) break;
  await page.waitForTimeout(2500);
}
await page.waitForTimeout(2500);

await page.locator('.yore-window[app="surf"]').screenshot({
  path: `${OUT}/real-gecko-link-page.png`,
});

const hit = await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="surf"]');
  const canvas = win?.querySelector(".yore-window-body")?.shadowRoot?.querySelector("canvas");
  if (!canvas) return null;
  const r = canvas.getBoundingClientRect();
  // Page CSS px (40,80) + padding into the link box.
  const sx = r.width / Math.max(1, canvas.width);
  const sy = r.height / Math.max(1, canvas.height);
  return {
    x: r.left + 80 * sx,
    y: r.top + 110 * sy,
    cw: canvas.width,
    ch: canvas.height,
    rw: r.width,
    rh: r.height,
  };
});
console.log("hit:", hit);
if (!hit) throw new Error("no canvas to right-click");

await page.mouse.click(hit.x, hit.y, { button: "right" });
await page.waitForTimeout(600);

const menuCount = await page.locator(".yore-context-menu").count();
const labels = await page
  .locator(".yore-context-menu")
  .innerText()
  .catch(() => "");
console.log("yore-context-menu count:", menuCount);
console.log("menu text:", labels.slice(0, 400));

await page.screenshot({ path: `${OUT}/real-rightclick-desktop.png`, fullPage: true });
if (menuCount) {
  await page
    .locator(".yore-context-menu")
    .first()
    .screenshot({
      path: `${OUT}/real-rightclick-menu.png`,
    });
}

if (!menuCount) {
  // Evidence dump: was the callback wired?
  const dump = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    const canvas = win?.querySelector(".yore-window-body")?.shadowRoot?.querySelector("canvas");
    return {
      canvasVis: canvas ? getComputedStyle(canvas).visibility : "missing",
      menus: document.querySelectorAll(".yore-context-menu").length,
    };
  });
  console.error("NO YORE MENU after engine right-click", dump);
  await browser.close();
  process.exit(1);
}

await browser.close();
console.log("ok — real engine right-click opened a Yore menu");
