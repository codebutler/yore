// Public CodeBlock API identity plus Flick's live ASCIImation typography,
// stable-node updates, geometry, visual parity, and close lifecycle (#950).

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
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained CodeBlock ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });

  assert.deepEqual(
    await page.evaluate(async () => {
      const toolkit = await import("/sdk/gui/toolkit.ts");
      return {
        constructorName: new toolkit.Text().style("codeBlock").getStyle(),
        oldAliasPresent: "CodeBlock" in toolkit,
      };
    }),
    { constructorName: "codeBlock", oldAliasPresent: false },
  );

  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("flick");
  });

  const win = page.locator('.yore-window[app="flick"]');
  await win.waitFor({ state: "visible", timeout: 20_000 });
  const screen = win.locator("pre");
  await screen.waitFor();
  await page.waitForFunction(() => {
    const flick = document.querySelector('.yore-window[app="flick"]');
    const pre = flick?.$root?.querySelector("pre");
    return pre && pre.textContent && pre.textContent !== "LOADING…";
  });
  await page.waitForTimeout(250);

  const initialText = await screen.textContent();
  assert.ok(initialText && initialText.length > 20);
  const style = await screen.evaluate((element) => {
    window.__retainedCodeBlockScreen = element;
    const computed = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return {
      tagName: element.tagName,
      fontFamily: computed.fontFamily,
      fontSize: Number.parseFloat(computed.fontSize),
      color: computed.color,
      whiteSpace: computed.whiteSpace,
      margin: computed.margin,
      width: bounds.width,
      height: bounds.height,
    };
  });
  assert.equal(style.tagName, "PRE");
  assert.match(style.fontFamily, /Courier/);
  assert.ok(style.fontSize >= 6 && style.fontSize <= 28);
  assert.equal(style.color, "rgb(182, 255, 182)");
  assert.equal(style.whiteSpace, "pre");
  assert.equal(style.margin, "0px");
  assert.ok(style.width > 250);
  assert.ok(style.height > 50);

  await page.waitForFunction(
    (before) => window.__retainedCodeBlockScreen.textContent !== before,
    initialText,
    { timeout: 10_000 },
  );
  assert.equal(
    await screen.evaluate((element) => element === window.__retainedCodeBlockScreen),
    true,
  );
  await win.screenshot({ path: `${out}/pc-950-retained-code-blocks.png` });

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(await page.evaluate(() => window.__retainedCodeBlockScreen.isConnected), false);
  assert.deepEqual(errors, []);
  console.log(
    "PASS retained CodeBlock API, Flick live updates, typography, geometry, and lifecycle",
  );
} finally {
  await browser.close();
}
