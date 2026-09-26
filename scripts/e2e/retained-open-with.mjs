// Real selection, cancel lifecycle, and visual proof for the retained
// “Open With…” dialog migrated in the #950 vertical slice.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1120, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Open With ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() => {
    globalThis.__retainedOpenWith = import("/shell/file-manager/open-with-dialog.ts").then(
      (module) =>
        module.openWithDialog({
          path: "/Home/mystery.bin",
          name: "mystery.bin",
          label: "mystery.bin",
          type: "file",
        }),
    );
  });

  const dialog = page.locator(".yore-window.yore-open-with");
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const rows = dialog.locator('[aria-selected="false"]');
  assert.ok((await rows.count()) > 1);
  const next = await rows.nth(1).elementHandle();
  assert.ok(next);
  await next.click();
  assert.equal(await next.getAttribute("aria-selected"), "true");
  await dialog.screenshot({ path: `${out}/pc-950-open-with.png` });

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.evaluate(() => globalThis.__retainedOpenWith);
  await dialog.waitFor({ state: "detached", timeout: 10_000 });
  assert.deepEqual(errors, []);
  console.log("PASS retained Open With selection and cancel lifecycle");
} finally {
  await browser.close();
}
