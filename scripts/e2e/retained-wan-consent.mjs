// Real-select, persistence, dialog-lifecycle, and visual proof for the retained
// WAN consent prompt migrated in the #950 vertical slice.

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
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained WAN Consent ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() => {
    localStorage.removeItem("yore.vnet.uplinkOffered");
    // The uplink is on by default; the prompt only follows an explicit disable.
    localStorage.setItem(
      "yore.vnet.wan",
      JSON.stringify({ enabled: false, provider: "demo-mercury" }),
    );
    globalThis.__retainedWanConsent = import("/sdk/system/vnet/internal/wan/consent.ts").then(
      (module) => module.promptUplinkConsent("example.com"),
    );
  });

  const dialog = page.locator(".yore-window.yore-dialog");
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const provider = dialog.getByRole("combobox");
  assert.equal(await provider.inputValue(), "demo-mercury");
  await provider.selectOption("demo-anura");
  assert.equal(await provider.inputValue(), "demo-anura");
  await dialog.screenshot({ path: `${out}/pc-950-wan-consent.png` });

  await dialog.getByRole("button", { name: "Connect" }).click();
  assert.equal(await page.evaluate(() => globalThis.__retainedWanConsent), true);
  await dialog.waitFor({ state: "detached", timeout: 10_000 });
  assert.deepEqual(
    await page.evaluate(
      () => /** @type {unknown} */ (JSON.parse(localStorage.getItem("yore.vnet.wan") ?? "null")),
    ),
    {
      enabled: true,
      provider: "demo-anura",
    },
  );
  assert.equal(await page.evaluate(() => localStorage.getItem("yore.vnet.uplinkOffered")), "1");
  assert.deepEqual(errors, []);
  console.log("PASS retained WAN consent selection, persistence, and lifecycle");
} finally {
  await browser.close();
}
