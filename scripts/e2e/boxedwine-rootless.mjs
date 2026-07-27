// boxedwine-rootless.mjs — X11→PCWM bridge: SkiFree emits CREATE and the host
// adopts a rootless canvas (not framed-SDL-only).
// Usage: node scripts/e2e/boxedwine-rootless.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-rootless";
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });

const logs = [];
let showingWindow = false;
let pcwmCreate = false;
let bwWrite = false;
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (/Showing Window/i.test(t)) showingWindow = true;
  if (/pcwm:\s*CREATE/i.test(t)) pcwmCreate = true;
  if (/\[bw-pcwm\] write/i.test(t)) bwWrite = true;
  if (/pcwm:|bw-pcwm|rootless|Showing Window|BoxedWine|fatal|Failed/i.test(t)) {
    console.log("CONSOLE", t.slice(0, 240));
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

await page.goto(`${BASE}/?user=boxedwine-rootless-e2e&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(() => {
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.wine.engine", "boxed");
  localStorage.setItem("cb.wine.bwWmDebug", "1");
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("cb-taskbar", { timeout: 60000 });

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  await reg.openApp("wine");
});
const wineWin = page.locator('.tk-window[app="wine"]').first();
await wineWin.waitFor({ timeout: 30000 });
await page.waitForTimeout(1000);

const search = wineWin.locator('input[placeholder="Search programs"]');
await search.waitFor({ timeout: 10000 });
await search.fill("SkiFree");
await page.waitForTimeout(400);

const ski = wineWin.getByText("SkiFree", { exact: true }).first();
await ski.scrollIntoViewIfNeeded();
await ski.dblclick();

const deadline = Date.now() + 120000;
while (Date.now() < deadline && !showingWindow) {
  await page.waitForTimeout(500);
}
// Extra settle for CREATE + first flushes after Showing Window.
await page.waitForTimeout(6000);

const stats = await page.evaluate(() => {
  const wineWins = [...document.querySelectorAll('.tk-window[app="wine"]')];
  const canvases = wineWins.flatMap((w) => {
    const root = /** @type {any} */ (w).$root;
    if (!root) return [];
    return [...root.querySelectorAll("canvas")].map((c) => ({
      w: c.width,
      h: c.height,
      cls: c.className,
    }));
  });
  return {
    wineWindowCount: wineWins.length,
    titles: wineWins.map((w) => w.getAttribute("name") || w.getAttribute("title") || ""),
    canvases,
  };
});

const shotPath = `${OUT}/after.png`;
await page.screenshot({ path: shotPath, fullPage: false });

const ok = showingWindow && (pcwmCreate || bwWrite) && stats.wineWindowCount >= 1;
const result = { ok, showingWindow, pcwmCreate, bwWrite, stats, logHits: logs.filter((l) => /pcwm|bw-pcwm|rootless/i.test(l)).slice(0, 40) };
await writeFile(`${OUT}/result.json`, JSON.stringify(result, null, 2));
console.log("status", result);

await browser.close();
if (!ok) {
  console.error("FAIL: expected Showing Window + pcwm CREATE/write after SkiFree launch");
  process.exit(1);
}
console.log("OK", shotPath);
process.exit(0);
