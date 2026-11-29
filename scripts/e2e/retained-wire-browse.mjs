import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Breadcrumb navigation, offline state, lifecycle, and visual proof for Wire browse.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 660 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Wire Browse ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content: "#grid { visibility: hidden !important; } body { background: #dce8ef !important; }",
  });
  await page.evaluate(async () => {
    const peerState = await import("/apps/wire/peer-state.ts");
    const { openBrowse } = await import("/apps/wire/browse-window.ts");
    peerState.upsert("wire-peer-id", {
      pubkey: "wire-peer-key",
      screenName: "Alyx",
      libCount: 3,
    });
    await openBrowse("wire-peer-key");
    window.__wireBrowseProof = { peerState };
  });

  const win = page.locator('.yore-window[app="wire"]').filter({ hasText: "Error: EOFFLINE" });
  await win.getByText("Error: EOFFLINE", { exact: true }).waitFor({ timeout: 30_000 });
  await win.getByText("⌂", { exact: true }).waitFor();
  await page.waitForTimeout(800);

  const phase = referenceOnly ? "before" : "after";
  const shot = `${out}/pc-950-wire-browse-${phase}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [460, 360]);

  if (!referenceOnly) {
    assert.equal(await win.evaluate((node) => Boolean(window.__pcE2E?.root(node))), true);
    await win.getByText("⌂", { exact: true }).click();
    await win.getByText("Error: EOFFLINE", { exact: true }).waitFor();
  }

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "detached", timeout: 5_000 });
  await page.evaluate(() => window.__wireBrowseProof?.peerState.reset());
  assert.deepEqual(errors, []);
  console.log(`PASS Wire browse ${referenceOnly ? "reference render" : "interactions and close"}`);
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
