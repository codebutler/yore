/** @import {Locator} from "playwright" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Real-input, popup-anchor, lifecycle, and visual proof for Mail's retained compose window (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1050, height: 740 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

/** @param {Locator} locator */
async function waitForStableBounds(locator) {
  /** @type {Awaited<ReturnType<Locator["boundingBox"]>>} */
  let previous = null;
  let stableSamples = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    const current = await locator.boundingBox();
    if (current && previous) {
      /** @type {(keyof NonNullable<typeof current>)[]} */
      const dimensions = ["x", "y", "width", "height"];
      const moving = dimensions.some((key) => Math.abs(current[key] - previous[key]) > 0.05);
      stableSamples = moving ? 0 : stableSamples + 1;
      if (stableSamples >= 3) return;
    }
    previous = current;
    await page.waitForTimeout(50);
  }
  throw new Error("compose window bounds did not settle");
}

try {
  const user = `Retained Mail Compose ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { loadMailApp } = await import("/scripts/e2e/lib/mail-app.ts");
    const mail = await loadMailApp();
    await mail.show();
  });
  const mail = page.locator('.yore-window[app="mail"][name="Mail"]');
  const composeButton = mail.getByRole("button").first();
  await composeButton.waitFor({ timeout: 30_000 });
  const openCompose = () => composeButton.click();
  await openCompose();

  let compose = page.locator('.yore-window[app="mail"][name^="mail:compose-"]:visible');
  let subject = compose.getByRole("textbox", { name: "Subject" });
  let body = compose.getByRole("textbox", { name: "Message body" });
  await body.waitFor({ timeout: 30_000 });
  await waitForStableBounds(compose);

  assert.equal(await subject.evaluate((element) => getComputedStyle(element).height), "26px");
  assert.equal(await compose.getByRole("button", { name: "Choose recipient" }).count(), 1);
  assert.equal(await compose.getByRole("button", { name: "Discard" }).count(), 1);
  assert.equal(await compose.getByRole("button", { name: "Send" }).count(), 1);

  await subject.fill("Retained compose proof");
  await body.fill("The compose owner keeps native input identity and caret state.");
  await body.evaluate((input) => {
    if (!(input instanceof HTMLTextAreaElement)) throw new Error("Mail body is not a textarea");
    window.__retainedMailBody = input;
  });
  assert.deepEqual(
    await body.evaluate((input) => {
      if (!(input instanceof HTMLTextAreaElement)) throw new Error("Mail body is not a textarea");
      const root = input.getRootNode();
      return {
        same: input === window.__retainedMailBody,
        focused:
          (root instanceof Document || root instanceof ShadowRoot) && root.activeElement === input,
        value: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
      };
    }),
    {
      same: true,
      focused: true,
      value: "The compose owner keeps native input identity and caret state.",
      start: 62,
      end: 62,
    },
  );

  // The semantic recipient button forwards its retained bounds to the shared menu engine.
  const recipient = compose.getByRole("button", { name: "Choose recipient" });
  const recipientBox = await recipient.boundingBox();
  assert.ok(recipientBox);
  await recipient.click();
  const menu = page.locator('.yore-surface[role="menu"]:visible');
  await menu.waitFor();
  const menuPosition = await menu.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("Menu is not HTML");
    return {
      left: Number.parseFloat(element.style.left),
      top: Number.parseFloat(element.style.top),
    };
  });
  assert.ok(
    // The attached window can advance a few subpixels between the pre-click
    // sample and menu placement under parallel load. The old child-bounds bug
    // was a full 9px inset and remains covered exactly by the DOM contract.
    Math.abs(menuPosition.left - recipientBox.x) <= 4,
    `${String(recipientBox.x)} -> ${String(menuPosition.left)}`,
  );
  assert.ok(
    Math.abs(menuPosition.top - (recipientBox.y + recipientBox.height + 2)) <= 4,
    `${String(recipientBox.y + recipientBox.height + 2)} -> ${String(menuPosition.top)}`,
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await body.focus();

  await compose.screenshot({ path: `${out}/pc-950-retained-mail-compose.png` });
  await compose.evaluate((windowElement) => {
    window.__retainedMailComposeRoot = window.__pcE2E?.root(windowElement);
  });

  // Discard is the app-driven one-shot close path: it must release the retained owner.
  await compose.getByRole("button", { name: "Discard" }).click();
  await compose.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__retainedMailComposeRoot?.isConnected), false);

  // A second launch owns a fresh tree and clean controls; native close releases that owner too.
  await openCompose();
  compose = page.locator('.yore-window[app="mail"][name^="mail:compose-"]:visible');
  subject = compose.getByRole("textbox", { name: "Subject" });
  body = compose.getByRole("textbox", { name: "Message body" });
  await body.waitFor();
  assert.equal(await subject.inputValue(), "");
  assert.equal(await body.inputValue(), "");
  assert.equal(
    await compose.evaluate(
      (windowElement) => window.__pcE2E?.root(windowElement) === window.__retainedMailComposeRoot,
    ),
    false,
  );
  await compose.evaluate((windowElement) => {
    window.__retainedMailComposeSecondRoot = window.__pcE2E?.root(windowElement);
  });
  await compose.locator(".yore-close").click();
  await compose.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => window.__retainedMailComposeSecondRoot?.isConnected),
    false,
  );

  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.quitApp("mail")),
  );
  await mail.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Mail retained compose input, popup bounds, fresh launch, and disposal");
  console.log(`SHOT ${out}/pc-950-retained-mail-compose.png`);
} finally {
  await browser.close();
}
