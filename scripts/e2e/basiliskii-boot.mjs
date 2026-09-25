// Boot System 7.5 via Basilisk II and screenshot the VM window.
import { chromium } from "playwright";
import { mkdirSync } from "fs";

const PORT = process.argv[2] || process.env.PORT || "8765";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.OUT || "/opt/cursor/artifacts/screenshots/basiliskii-sys75.png";
mkdirSync("/opt/cursor/artifacts/screenshots", { recursive: true });

function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => {
  const t = m.text();
  if (/basilisk|workerApi|Error|abort|Failed/i.test(t)) console.log(`[console] ${t}`);
});
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));

await page.goto(`${BASE}/?user=BasiliskE2E&mocknet=1`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 30_000 });
await page.waitForTimeout(1500);

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      await reg.killApp(id);
    } catch {
      /* not running */
    }
  }
});

await page.evaluate(async () => {
  const store = await import("/js/apps/machines/store.ts");
  await store.createVm({
    name: "E2E System 7.5",
    backendId: "basiliskii",
    profileId: "sys75",
  });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
});

const nukeTips = () =>
  page.evaluate(() => {
    for (const w of document.querySelectorAll(
      '.yore-window[app="tips"], .yore-window[app="stickies"]',
    ))
      w.remove();
  });
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
async function clickInManager(text, exact) {
  for (let i = 0; i < 10; i++) {
    await nukeTips();
    try {
      await manager.getByText(text, { exact }).first().click({ timeout: 3000 });
      return;
    } catch {
      await page.waitForTimeout(400);
    }
  }
  fail(`could not click ${JSON.stringify(text)} in the manager`);
}

await manager.waitFor({ timeout: 30_000 });
await clickInManager("E2E System 7.5", false);
await clickInManager("Start", true);
console.log("Start clicked; waiting for VM canvas…");

// Wait for a second machines window (the VM) with a canvas.
let painted = false;
let lastInfo = [];
for (let i = 0; i < 120; i++) {
  await page.waitForTimeout(2000);
  lastInfo = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="machines"]')];
    return wins.map((w) => {
      const root = w.$root || w.shadowRoot;
      const cv = root?.querySelector?.("canvas");
      if (!cv)
        return { name: w.getAttribute("name"), label: w.getAttribute("label"), canvas: false };
      const ctx = cv.getContext("2d");
      const sampleW = Math.min(80, cv.width);
      const sampleH = Math.min(80, cv.height);
      const d = ctx.getImageData(0, 0, sampleW, sampleH).data;
      let nonzero = 0;
      let colors = new Set();
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] || d[i + 1] || d[i + 2]) {
          nonzero++;
          colors.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
        }
      }
      return {
        name: w.getAttribute("name"),
        label: w.getAttribute("label"),
        w: cv.width,
        h: cv.height,
        nonzero,
        uniqueColors: colors.size,
      };
    });
  });
  console.log(`t=${i * 2}s`, JSON.stringify(lastInfo));
  const ready = lastInfo.find((x) => x.w >= 640 && x.nonzero > 50 && (x.uniqueColors || 0) >= 15);
  if (ready) {
    // Give the desktop a few more seconds to finish drawing Finder icons.
    if (i >= 5 || (ready.uniqueColors || 0) >= 25) {
      painted = true;
      break;
    }
  }
  // Fallback: accept any substantial paint after 40s
  if (i >= 20 && lastInfo.some((x) => x.w >= 640 && x.nonzero > 20)) {
    painted = true;
    break;
  }
}

const vmWin = page
  .locator('.yore-window[app="machines"]')
  .filter({ hasNotText: "Machines" })
  .last();
try {
  await vmWin.screenshot({ path: OUT });
} catch {
  await page.screenshot({ path: OUT, fullPage: true });
}
console.log("screenshot:", OUT, "painted:", painted, "last:", JSON.stringify(lastInfo));
await browser.close();
process.exit(painted ? 0 : 2);
