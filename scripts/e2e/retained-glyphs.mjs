// Fresh-main parity and interaction proof for the retained Glyphs split view (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const baseline = process.env.YORE_E2E_BASELINE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Glyphs ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}",
  });
  await page.evaluate(async () => {
    localStorage.removeItem("yore-splitter.glyphs.sidebar.w");
    await (await import("/sdk/system/apps.ts")).openApp("glyphs");
  });

  const glyphs = page.locator('.yore-window[app="glyphs"]');
  await glyphs.waitFor({ state: "visible", timeout: 30_000 });
  await glyphs.getByRole("button", { name: "All 2456", exact: true }).waitFor({ timeout: 30_000 });
  await glyphs.getByPlaceholder("Filter by name…").fill("arrow");
  await glyphs.getByText('111 of 2456 icons match "arrow"', { exact: true }).waitFor();

  await glyphs.screenshot({ path: `${out}/pc-950-retained-glyphs.png` });

  if (!baseline) {
    const separator = glyphs.getByRole("separator", { name: "Resize panes" });
    assert.equal(await separator.count(), 1);
    await separator.focus();
    await separator.press("ArrowRight");
    await page.waitForTimeout(50);
    assert.equal(await separator.getAttribute("aria-valuenow"), "167");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.glyphs.sidebar.w")),
      "167",
    );
    await separator.press("ArrowLeft");
  }

  assert.deepEqual(errors, []);
  console.log("PASS retained Glyphs parity, filtering, keyboard resize, and persistence");
  console.log(`SHOT ${out}/pc-950-retained-glyphs.png`);
} finally {
  await browser.close();
}
