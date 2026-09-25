// Real-input, persistence, identity, and visual proof for Groove's #950 migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Groove ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  const open = () =>
    page.evaluate(() =>
      import("/sdk/system/apps.ts").then((registry) => registry.openApp("groove")),
    );
  await open();

  let win = page.locator('.yore-window[app="groove"]');
  const toolbar = win.getByRole("toolbar");
  await toolbar.waitFor();
  assert.equal(await win.getByRole("button", { name: / step \d+$/ }).count(), 128);

  const kick = win.getByRole("button", { name: "KICK step 1", exact: true });
  await kick.evaluate((button) => (window.__retainedGrooveStep = button));
  await kick.click();
  assert.equal(await kick.getAttribute("aria-pressed"), "true");
  assert.equal(await kick.evaluate((button) => button === window.__retainedGrooveStep), true);

  const bpm = win.getByRole("spinbutton", { name: "BPM" });
  assert.equal(await bpm.getAttribute("min"), "40");
  assert.equal(await bpm.getAttribute("max"), "240");
  await bpm.fill("999");
  await bpm.press("Tab");
  assert.equal(await bpm.inputValue(), "240");

  const play = win.getByRole("button", { name: "Play or stop" });
  await play.click();
  assert.equal(await play.getAttribute("aria-pressed"), "true");
  await page.waitForTimeout(180);
  assert.match(await toolbar.textContent(), /\d+\/16/);
  await play.click();
  assert.equal(await play.getAttribute("aria-pressed"), "false");

  await win.locator(".yore-titlebar").click({ position: { x: 240, y: 10 } });
  await page.keyboard.press("Space");
  assert.equal(await play.getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Space");
  assert.equal(await play.getAttribute("aria-pressed"), "false");

  await win.screenshot({ path: `${out}/pc-950-retained-groove.png` });
  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });

  await open();
  win = page.locator('.yore-window[app="groove"]');
  await win.getByRole("toolbar").waitFor();
  assert.equal(
    await win
      .getByRole("button", { name: "KICK step 1", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await win.getByRole("spinbutton", { name: "BPM" }).inputValue(), "240");
  await win.getByRole("button", { name: "CLEAR", exact: true }).click();
  assert.equal(await win.locator('button[aria-label*=" step "][aria-pressed="true"]').count(), 0);

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS Groove retained toolbar, steps, transport, identity, persistence, and disposal",
  );
  console.log(`SHOT ${out}/pc-950-retained-groove.png`);
} finally {
  await browser.close();
}
