// boxedwine-any-exe.mjs — BoxedWine launches a non-packaged catalog PE (Notepad)
// via zip-on-the-fly (not vendor/ski32.zip).
// Usage: node scripts/e2e/boxedwine-any-exe.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-any-exe";
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
const logs = [];
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (/boxedwine|status|Fatal|Failed|notepad|Mounted app/i.test(t)) {
    console.log("CON:", t.slice(0, 200));
  }
});

await page.goto(`${BASE}/?user=boxedany&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.waitForFunction(
  () => !!document.querySelector("#yore-taskbar") && !!navigator.serviceWorker?.controller,
  null,
  { timeout: 90000 },
);
await page.evaluate(() => {
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(
  () => !!document.querySelector("#yore-taskbar") && !!navigator.serviceWorker?.controller,
  null,
  { timeout: 90000 },
);

await page.evaluate(async () => {
  const { openApp } = await import("/sdk/system/apps.ts");
  await openApp("wine");
});
await page.waitForSelector('.yore-window[app="wine"]', { timeout: 30000 });
await page.waitForTimeout(600);

// Double-click Notepad in the catalog table (not SkiFree — forces zip-on-the-fly).
await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="wine"]');
  const root = win.$root;
  const cells = [...root.querySelectorAll("*")].filter(
    (el) => (el.textContent || "").trim() === "Notepad" && el.children.length < 3,
  );
  const cell = cells[0];
  if (!cell) throw new Error("Notepad row not found");
  cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
});

const t0 = Date.now();
while (Date.now() - t0 < 180000) {
  if (logs.some((l) => /Showing Window/i.test(l))) break;
  if (logs.some((l) => /Fatal:|Boot failed/i.test(l))) break;
  await page.waitForTimeout(500);
}

const showing = logs.some((l) => /Showing Window/i.test(l));
const mountedApp = logs.some((l) => /Mounted app\.zip|File created: \/app\.zip/i.test(l));
const launching = logs.some((l) => /Launching.*notepad\.exe/i.test(l));
await page.screenshot({ path: `${OUT}/after.png`, fullPage: false });
await writeFile(`${OUT}/logs.txt`, logs.join("\n"));

console.log(JSON.stringify({ showing, mountedApp, launching, ms: Date.now() - t0 }));
await browser.close();
if (!showing || !mountedApp || !launching) process.exit(1);
