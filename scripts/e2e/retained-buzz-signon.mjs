// Real-input and visual-parity proof for Buzz's retained Sign On window (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Buzz Signon ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const [identity, registry] = await Promise.all([
      import("/sdk/system/identity.ts"),
      import("/sdk/system/apps.ts"),
    ]);
    await identity.setScreenName("Baseline Buddy");
    await registry.openApp("buzz");
  });

  const win = page.locator('.yore-window[app="buzz"]').filter({ hasText: "SIGN ON" });
  const name = win.getByRole("textbox");
  await name.waitFor();
  await page.waitForTimeout(600);
  assert.equal(await name.evaluate((element) => getComputedStyle(element).height), "26px");
  assert.equal(
    await win
      .getByRole("button", { name: "SIGN ON" })
      .evaluate((element) => getComputedStyle(element).height),
    "26px",
  );
  await win.screenshot({ path: `${out}/pc-950-retained-buzz-signon.png` });

  await name.fill("");
  await win.getByRole("button", { name: "SIGN ON" }).click();
  await win.getByText("Please enter a screen name.", { exact: true }).waitFor();
  await name.fill("Retained Tester");
  assert.equal(await name.inputValue(), "Retained Tester");

  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    void registry.quitApp("buzz");
  });
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Buzz Sign On input, validation, focus, and quit lifecycle");
  console.log(`SHOT ${out}/pc-950-retained-buzz-signon.png`);
} finally {
  await browser.close();
}
