// boxedwine-rootless.mjs — X11→PCWM bridge: SkiFree CREATE + rootless snow.
// Usage: node scripts/e2e/boxedwine-rootless.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-rootless";
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const logs = [];
let showingWindow = false;
let pcwmCreate = false;
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (/Showing Window/i.test(t)) showingWindow = true;
  if (/pcwm:\s*CREATE/i.test(t)) pcwmCreate = true;
  if (/pcwm:|bw-pcwm host|Showing Window|BoxedWine|fatal|Failed/i.test(t)) {
    console.log("CONSOLE", t.slice(0, 240));
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

await page.goto(`${BASE}/?user=boxedwine-rootless-e2e&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(async () => {
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.tips.disabled", "1");
  localStorage.setItem("cb.wine.engine", "boxed");
  localStorage.setItem("cb.wine.bwWmDebug", "1");
  // Fresh wasm/JS after emulator rebuilds.
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("cb-taskbar", { timeout: 60000 });

await page.evaluate(async () => {
  for (const w of [...document.querySelectorAll(".tk-window")]) {
    const app = w.getAttribute("app") || "";
    if (app === "stickies" || app === "tips") w.querySelector("cb-close,.cb-close")?.click();
  }
  const vfs = await import("/js/vfs/index.ts");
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
  const wine = await (await import("/js/app-registry.ts")).loadAppModule("wine");
  await wine.openExe("/Home/Library/Wine/Programs/ski32/.boxed", { demoId: "ski32" });
});

const deadline = Date.now() + 120000;
while (Date.now() < deadline && !(showingWindow && pcwmCreate)) {
  await page.waitForTimeout(250);
}
await page.waitForTimeout(3000);

// SkiFree needs a click before the slope paints into the X window buffer.
const box = await page.evaluate(() => {
  const w = document.querySelector('.tk-window[app="wine"]');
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

const stats = await page.evaluate(() => {
  const wineWins = [...document.querySelectorAll('.tk-window[app="wine"]')];
  const w = wineWins.find((el) => !el.classList.contains("minimized")) || wineWins[0];
  const c = w?.$root?.querySelector("canvas");
  let pixels = null;
  if (c) {
    const ctx = c.getContext("2d");
    if (ctx) {
      const img = ctx.getImageData(0, 0, c.width, c.height);
      let white = 0,
        yellow = 0,
        sky = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        const r = img.data[i],
          g = img.data[i + 1],
          b = img.data[i + 2];
        if (r > 250 && g > 250 && b > 250) white++;
        if (r > 240 && g > 240 && b < 40) yellow++;
        if (r > 40 && r < 80 && g > 90 && g < 130 && b > 140 && b < 190) sky++;
      }
      pixels = { w: c.width, h: c.height, white, yellow, sky };
    }
  }
  return {
    wineWindowCount: wineWins.length,
    titles: wineWins.map((el) => el.getAttribute("name") || ""),
    minimized: wineWins.map((el) => el.classList.contains("minimized")),
    pixels,
  };
});

const shotPath = `${OUT}/after.png`;
await page.screenshot({ path: shotPath, fullPage: false });

const snowOk =
  stats.pixels &&
  stats.pixels.white > 10000 &&
  (stats.pixels.sky > 50 || stats.pixels.yellow > 20);
const ok = showingWindow && pcwmCreate && !!stats.pixels && snowOk;
const result = {
  ok,
  showingWindow,
  pcwmCreate,
  stats,
  createLogs: logs.filter((l) => /pcwm:\s*CREATE|bw-pcwm host CREATE/i.test(l)).slice(0, 10),
};
await writeFile(`${OUT}/result.json`, JSON.stringify(result, null, 2));
console.log("status", result);

await browser.close();
if (!ok) {
  console.error("FAIL: expected CREATE + SkiFree snow on rootless canvas");
  process.exit(1);
}
console.log("OK", shotPath);
process.exit(0);
