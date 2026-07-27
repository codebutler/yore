// boxedwine-wine11-winepc.mjs — boot Wine-11.0-winepc.zip + SkiFree; expect winepc CREATE.
// Usage: node scripts/e2e/boxedwine-wine11-winepc.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-wine11-winepc";
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const logs = [];
const marks = {
  loadedZip: false,
  launching: false,
  showingWindow: false,
  pcwmCreate: false,
  pcwmFlush: 0,
  winepc: false,
  skiFreeCreate: false,
  workingDirFail: false,
  fatal: null,
};
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (/Loaded Wine-11\.0-winepc\.zip/i.test(t)) marks.loadedZip = true;
  if (/Launching/i.test(t)) marks.launching = true;
  if (/Showing Window/i.test(t)) marks.showingWindow = true;
  if (/pcwm:\s*CREATE/i.test(t)) marks.pcwmCreate = true;
  if (/pcwm:\s*CREATE.*SkiFree/i.test(t)) marks.skiFreeCreate = true;
  if (/winepc/i.test(t)) marks.winepc = true;
  if (/could not open working directory/i.test(t)) marks.workingDirFail = true;
  if (
    (/didn.t open a window|Failed to start/i.test(t) || /\bfatal\b/i.test(t)) &&
    !/winebth|fixme:|err:ntoskrnl/i.test(t) &&
    !marks.fatal
  ) {
    marks.fatal = t.slice(0, 200);
  }
  if (/pcwm:\s*FLUSH/i.test(t)) marks.pcwmFlush = (marks.pcwmFlush || 0) + 1;
  if (
    /pcwm:|bw-pcwm|winepc|Showing Window|Loaded Wine|Launching|working directory|fatal|Failed|Graphics/i.test(
      t,
    )
  ) {
    console.log("CONSOLE", t.slice(0, 280));
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

await page.goto(`${BASE}/?user=boxedwine-wine11-e2e&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(async () => {
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.tips.disabled", "1");
  localStorage.setItem("cb.wine.engine", "boxed");
  localStorage.setItem("cb.wine.bwWmDebug", "1");
  localStorage.setItem("cb.wine.boxedRootZip", "Wine-11.0-winepc.zip");
  localStorage.setItem("cb.wine.wineDebug", "+winepc");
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

const deadline = Date.now() + 180000;
while (
  Date.now() < deadline &&
  !(marks.showingWindow || marks.pcwmCreate || marks.workingDirFail)
) {
  await page.waitForTimeout(500);
}
await page.waitForTimeout(8000);

const box = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.tk-window[app="wine"]')];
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

const stats = await page.evaluate(() => {
  const wineWins = [...document.querySelectorAll('.tk-window[app="wine"]')];
  return wineWins.map((w) => {
    const c = w?.$root?.querySelector("canvas");
    let pixels = null;
    if (c) {
      const ctx = c.getContext("2d");
      if (ctx && c.width && c.height) {
        const img = ctx.getImageData(0, 0, c.width, c.height);
        let white = 0,
          yellow = 0,
          nonblack = 0;
        for (let i = 0; i < img.data.length; i += 4) {
          const r = img.data[i],
            g = img.data[i + 1],
            b = img.data[i + 2];
          if (r > 250 && g > 250 && b > 250) white++;
          if (r > 240 && g > 240 && b < 40) yellow++;
          if (r + g + b > 30) nonblack++;
        }
        pixels = { w: c.width, h: c.height, white, yellow, nonblack };
      }
    }
    return {
      name: w.getAttribute("name"),
      minimized: w.classList.contains("minimized"),
      pixels,
    };
  });
});

try {
  await page.screenshot({
    path: `${OUT}/wine11.png`,
    fullPage: false,
    timeout: 10000,
    animations: "disabled",
  });
} catch (e) {
  console.log("screenshot skipped:", e.message);
  try {
    await page.screenshot({ path: `${OUT}/wine11.png`, fullPage: false, timeout: 5000 });
  } catch {
    /* ignore */
  }
}
await writeFile(`${OUT}/logs.txt`, logs.join("\n"));
await writeFile(`${OUT}/result.json`, JSON.stringify({ marks, stats }, null, 2));
console.log("RESULT", JSON.stringify({ marks, stats }, null, 2));
await browser.close();

const ok = marks.loadedZip && !marks.workingDirFail && marks.skiFreeCreate && marks.pcwmFlush > 0;
process.exit(ok ? 0 : 1);
