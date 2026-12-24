// Public API identity, interaction, geometry, visual parity, and lifecycle
// proof for the retained paragraph migration (#950).

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
/** @type {string[]} */
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1120, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Paragraph ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });

  assert.deepEqual(
    await page.evaluate(async () => {
      const toolkit = await import("/sdk/gui/toolkit.ts");
      return {
        sameConstructor: new toolkit.Text().getStyle() === "body",
        constructorName: toolkit.Text.name,
        oldAliasPresent: "Paragraph" in toolkit || "Para" in toolkit,
      };
    }),
    { sameConstructor: true, constructorName: "Text", oldAliasPresent: false },
  );

  await page.evaluate(() => {
    window.__retainedParagraphModuleReady = import("/shell/boot-session.ts").then((module) => {
      window.__retainedParagraphDialogResult = module.showLogOffDialog().then(() => true);
    });
  });

  const dialog = page.locator('.yore-window.yore-dialog[name="Log Off Yore"]');
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  await page.evaluate(() => window.__retainedParagraphModuleReady);
  await page.waitForFunction(() => {
    const windowElement = document.querySelector('.yore-window.yore-dialog[name="Log Off Yore"]');
    return windowElement && Number.parseFloat(getComputedStyle(windowElement).opacity) >= 0.9;
  });
  await page.waitForTimeout(250);

  const intro = dialog.getByText("What do you want the computer to do?", { exact: true });
  const select = dialog.locator('[role="button"][tabindex="0"]');
  await intro.waitFor();
  await select.waitFor();
  assert.equal(await select.textContent(), "Log off");

  assert.equal(await intro.evaluate((element) => element.tagName), "P");
  await intro.evaluate((element) => {
    window.__retainedParagraph = element;
  });

  await select.click();
  const menu = page.locator('.yore-surface[role="menu"]:visible');
  await menu.waitFor();
  await menu.getByText("Lock", { exact: true }).click();
  assert.equal(await select.textContent(), "Lock");

  assert.equal(await dialog.locator("p").count(), 1);
  assert.equal(await dialog.getByRole("button", { name: "Cancel", exact: true }).count(), 1);
  assert.equal(await dialog.getByRole("button", { name: "OK", exact: true }).count(), 1);
  const selectBounds = await select.boundingBox();
  const introBounds = await intro.boundingBox();
  assert.ok(selectBounds);
  assert.ok(introBounds);
  assert.ok(introBounds.y + introBounds.height <= selectBounds.y);

  await dialog.screenshot({ path: `${out}/pc-950-retained-paragraphs.png` });

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__retainedParagraphDialogResult), true);
  await dialog.waitFor({ state: "detached", timeout: 10_000 });
  await page.waitForFunction(() => !document.querySelector(".boot-curtain"));
  assert.equal(await page.evaluate(() => window.__retainedParagraph?.isConnected), false);
  assert.deepEqual(errors, []);
  console.log("PASS retained paragraph public API, Log Off interaction, geometry, and lifecycle");
} finally {
  await browser.close();
}
