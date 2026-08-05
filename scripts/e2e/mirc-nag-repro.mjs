// mirc-nag-repro.mjs — reproduce "main window unresponsive after closing the
// mIRC 'please register' nag" under BoxedWine. Ad-hoc investigation script
// (not part of CI), modeled on scripts/e2e/boxedwine-rootless.mjs.
// Usage: node scripts/e2e/mirc-nag-repro.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/mirc-nag-repro";
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

const logs = [];
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (
    /pcwm:|bw-pcwm|winepc|wine-input|Loaded boxedwine|Launching|working directory|fatal|Failed|BoxedWine Wine FS|Installing/i.test(
      t,
    )
  ) {
    console.log("CONSOLE", t.slice(0, 300));
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

async function clickSetupNext(timeoutMs = 600000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const clicked = await page.evaluate(() => {
      const win = document.querySelector('.yore-window[app="installer"]');
      if (!win || win.classList.contains("minimized")) return false;
      const btn =
        win.querySelector("button.setup-next") ||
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

await page.goto(`${BASE}/?user=mirc-repro&mocknet=1&saver=0`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(async () => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.wine.bwWmDebug", "1");
  localStorage.setItem("yore.wine.bwInputDebug", "1");
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("yore-taskbar", { timeout: 60000 });

const openPromise = page.evaluate(async () => {
  for (const w of [...document.querySelectorAll(".yore-window")]) {
    const app = w.getAttribute("app") || "";
    if (app === "stickies" || app === "tips") w.querySelector("yore-close,.yore-close")?.click();
  }
  const vfs = await import("/js/vfs/index.ts");
  for (const d of [
    "/Home/Library",
    "/Home/Library/Wine",
    "/Home/Library/Wine/Programs",
    "/Home/Library/Wine/Programs/mirc",
  ]) {
    try {
      await vfs.mkdir(d);
    } catch {
      /* exists */
    }
  }
  await vfs.write("/Home/Library/Wine/Programs/mirc/.boxed", {
    type: "file",
    blob: new Blob([new Uint8Array([0])]),
    mime: "application/octet-stream",
    size: 1,
    origName: ".boxed",
  });
  const wine = await (await import("/js/app-registry.ts")).loadAppModule("wine");
  await wine.openExe("/Home/Library/Wine/Programs/mirc/.boxed", { demoId: "mirc" });
});

console.log("Waiting for BoxedWine Wine FS Setup…");
if (!(await clickSetupNext(120000))) {
  console.log("WARN: no Choose Components Next (already installed?)");
}
void (async () => {
  const ok = await clickSetupNext(900000);
  console.log(ok ? "Clicked Setup Finish" : "WARN: no Finish click");
})();

await openPromise.catch((e) => console.log("openExe error:", e.message));

// Wait for at least 2 wine windows (main + nag) to show up.
const deadline = Date.now() + 600000;
let windowCount = 0;
while (Date.now() < deadline) {
  windowCount = await page.evaluate(
    () => document.querySelectorAll('.yore-window[app="wine"]').length,
  );
  if (windowCount >= 2) break;
  await page.waitForTimeout(1000);
}
console.log("wine window count:", windowCount);
await page.waitForTimeout(4000);

await page.screenshot({ path: `${OUT}/1-before-close-nag.png`, fullPage: false });
console.log("Screenshot 1: before closing nag");

// Dump window titles/labels/sizes for orientation.
const winInfo = await page.evaluate(() =>
  [...document.querySelectorAll('.yore-window[app="wine"]')].map((w) => ({
    name: w.getAttribute("name"),
    label: w.getAttribute("label"),
    minimized: w.classList.contains("minimized"),
    active: w.classList.contains("active"),
    rect: w.getBoundingClientRect(),
  })),
);
console.log("windows:", JSON.stringify(winInfo, null, 2));

await writeFile(`${OUT}/logs-before.txt`, logs.join("\n"));
await writeFile(`${OUT}/windows-before.json`, JSON.stringify(winInfo, null, 2));

console.log("Leaving browser open for manual follow-up — inspect at", OUT);
console.log("Now attempting to click the nag's Continue/OK-ish button…");

// Try to find and click a button in the frontmost (non-primary, likely
// topmost/smallest) wine window that looks like a dismiss button.
const clickResult = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="wine"]')].filter(
    (w) => !w.classList.contains("minimized"),
  );
  // Heuristic: the nag is usually the smaller, most-recently-created window.
  wins.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return ra.width * ra.height - rb.width * rb.height;
  });
  const nag = wins[0];
  if (!nag) return { ok: false, reason: "no windows" };
  const c = nag.$root?.querySelector("canvas");
  if (!c) return { ok: false, reason: "no canvas" };
  const r = c.getBoundingClientRect();
  return { ok: true, name: nag.getAttribute("name"), rect: r };
});
console.log("nag candidate:", JSON.stringify(clickResult));

await writeFile(`${OUT}/nag-candidate.json`, JSON.stringify(clickResult, null, 2));
await writeFile(`${OUT}/logs-final.txt`, logs.join("\n"));

console.log("DONE — leaving browser + page open is not possible headless; closing.");
await browser.close();
