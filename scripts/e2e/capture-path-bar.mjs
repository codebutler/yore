// Capture Filer's normal and completion-open PathBar states on any revision.

import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const label = process.env.YORE_E2E_LABEL || "capture";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1380, height: 920 } });

try {
  await page.goto(`${base}/?user=PathBar%20Visual%20Reference&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { mkdir } = await import("/sdk/system/files.ts");
    await mkdir("/Home/PathBarVisual");
    for (const name of ["Alpha", "Beta", "Delta", "Gamma", "Kappa", "Sigma", "Theta", "Zeta"]) {
      await mkdir(`/Home/PathBarVisual/${name}`);
    }
    const { openApp } = await import("/sdk/system/apps.ts");
    await openApp("filer");
  });
  const filer = page.locator('.yore-window[app="filer"]').last();
  await filer.getByRole("button", { name: "Type a path" }).waitFor();
  await page.waitForTimeout(300);
  await filer.screenshot({ path: `${out}/${label}-filer-path-bar.png` });

  await filer.getByRole("button", { name: "Type a path" }).click();
  const input = filer.locator("input:visible").first();
  await input.fill("/Home/PathBarVisual/");
  const popup = page.locator(
    '[data-yore-retained-portal] [role="listbox"]:visible, yore-surface:visible',
  );
  await popup.last().waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${out}/${label}-filer-completions.png` });
  console.log(`CAPTURED ${label}`);
} finally {
  await browser.close();
}
