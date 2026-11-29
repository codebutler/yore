// Real-input, selection, focus-paint, dialog-lifecycle, and visual proof for
// the retained SelectList consumers migrated in the #950 vertical slice.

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
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained SelectList ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("cards")),
  );

  const cards = page.locator('.yore-window[app="cards"]');
  const options = cards.getByRole("option");
  await options.first().waitFor({ timeout: 20_000 });
  assert.equal(await options.count(), 7);

  const title = cards.getByPlaceholder("Title");
  await options.filter({ hasText: "Grace Hopper" }).click();
  assert.equal(await title.inputValue(), "Grace Hopper");
  assert.equal(
    await options.filter({ hasText: "Grace Hopper" }).getAttribute("aria-selected"),
    "true",
  );

  const jump = cards.getByPlaceholder("Jump to letter…");
  await jump.fill("M");
  assert.equal(await title.inputValue(), "Margaret Hamilton");
  await jump.focus();
  assert.deepEqual(
    await jump.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      border: getComputedStyle(element).borderColor,
      height: getComputedStyle(element).height,
    })),
    {
      background: "rgb(242, 246, 250)",
      border: "rgba(40, 70, 140, 0.55)",
      height: "21px",
    },
  );

  await title.focus();
  const focusedBorder = await title.evaluate(
    (element) => getComputedStyle(element.parentElement).borderBottomColor,
  );
  await cards.getByRole("button", { name: "Add Card" }).focus();
  const blurredBorder = await title.evaluate(
    (element) => getComputedStyle(element.parentElement).borderBottomColor,
  );
  assert.notEqual(focusedBorder, blurredBorder);
  await cards.screenshot({ path: `${out}/pc-950-select-list-cards.png` });

  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => {
      registry.killApp("cards");
    }),
  );
  await cards.waitFor({ state: "detached", timeout: 10_000 });

  await page.evaluate(() => {
    globalThis.__retainedSelectListRemotePick = import("/apps/terminal/remote-picker.ts").then(
      (module) => module.pickRemoteServer(),
    );
  });
  const dialog = page.locator(".yore-window.yore-dialog");
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const connect = dialog.getByRole("button", { name: "Connect" });
  const manual = dialog.getByPlaceholder("64 hex characters");
  assert.equal(await connect.isDisabled(), true);
  await manual.fill("not-a-key");
  assert.equal(await connect.isDisabled(), true);
  await manual.fill("a".repeat(64));
  assert.equal(await connect.isEnabled(), true);
  await dialog.screenshot({ path: `${out}/pc-950-select-list-remote-picker.png` });

  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await page.evaluate(() => globalThis.__retainedSelectListRemotePick), null);
  await dialog.waitFor({ state: "detached", timeout: 10_000 });

  assert.deepEqual(errors, []);
  console.log("PASS retained SelectList browser interactions and lifecycle");
} finally {
  await browser.close();
}
