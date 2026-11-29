// Tabs, retained lifecycle, and visual proof for Wire's primary window.

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Wire Main ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content: "#grid { visibility: hidden !important; } body { background: #dce8ef !important; }",
  });
  await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("wire"));

  const win = page.locator('.yore-window[app="wire"]');
  await win.getByRole("tab", { name: "Search", exact: true }).waitFor({ timeout: 30_000 });
  await win.getByPlaceholder("Search for file name, title, or artist…").waitFor();
  await page.waitForTimeout(800);

  const phase = referenceOnly ? "before" : "after";
  const shot = `${out}/pc-950-wire-main-${phase}.png`;
  await win.screenshot({ path: shot, animations: "disabled" });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [760, 520]);

  if (!referenceOnly) {
    assert.equal(
      await win.evaluate((node) =>
        Boolean(window.__pcE2E?.root(node)?.querySelector('[data-yore-recipe="window"]')),
      ),
      true,
    );
    for (const name of ["Hot List", "Library", "Transfer", "Lobby", "Search"]) {
      const tab = win.getByRole("tab", { name, exact: true });
      await tab.click();
      assert.equal(await tab.getAttribute("aria-selected"), "true");
    }
  }

  await page.evaluate(async () => {
    (await import("/sdk/system/apps.ts")).killApp("wire");
  });
  await win.waitFor({ state: "detached", timeout: 10_000 });
  assert.deepEqual(errors, []);
  console.log(`PASS Wire main ${referenceOnly ? "reference render" : "tabs and disposal"}`);
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
