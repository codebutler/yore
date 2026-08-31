// Browser proof for the stable toolkit Link's retained implementation (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Links ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  assert.equal(
    await page.evaluate(async () => {
      const toolkit = await import("/sdk/gui/toolkit.ts");
      const retained = await import("/sdk/gui/retained-widgets.ts");
      return toolkit.Link === retained.RLink;
    }),
    true,
  );

  await page.evaluate(async () => {
    await (await import("/js/app-registry.ts")).openApp("glyphs");
  });
  const glyphs = page.locator('.yore-window[app="glyphs"]');
  await glyphs.waitFor({ state: "visible", timeout: 30_000 });
  await glyphs.getByText("Icons v2", { exact: true }).click();

  const link = glyphs.getByRole("link", { name: "Pixelarticons v2", exact: true });
  await link.waitFor();
  const details = await link.evaluate((anchor) => ({
    href: anchor.getAttribute("href"),
    target: anchor.getAttribute("target"),
    rel: anchor.getAttribute("rel"),
    color: getComputedStyle(anchor).color,
    parentColor: getComputedStyle(anchor.parentElement).color,
  }));
  assert.deepEqual(
    { href: details.href, target: details.target, rel: details.rel },
    {
      href: "https://pixelarticons.com/",
      target: "_blank",
      rel: "noopener noreferrer",
    },
  );
  assert.equal(details.color, details.parentColor);

  const shot = `${out}/pc-950-retained-links.png`;
  await glyphs.screenshot({ path: shot });
  assert.deepEqual(errors, []);
  console.log("PASS stable Link identity, external navigation, and inherited status color");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
