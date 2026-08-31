// Real-input and visual-parity proof for the Sync migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-sync.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Sync ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const store = await import("/js/folder-sync/store.ts");
    await store.saveShare({
      id: "retained-proof",
      name: "Documents Sync",
      secret: "retained-sync-proof-secret",
      roomId: "retained-sync-proof-room",
      creatorPubkey: "a".repeat(64),
      localRoot: "/Home/Documents",
      createdAt: 1,
      vectorClock: {},
      localSeq: 0,
      synced: {},
      lastSyncAt: null,
    });
    const registry = await import("/js/app-registry.ts");
    await registry.openApp("settings-sync");
  });

  const win = page.locator('.yore-window[app="settings-sync"]');
  await win.getByText("Documents Sync", { exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-sync"]',
  );
  await win.screenshot({ path: `${out}/${shot}` });

  await win.getByRole("button", { name: "Pause", exact: true }).click();
  await win.getByText("Documents Sync (paused)", { exact: true }).waitFor();

  const join = win.getByPlaceholder("sync:join?s=…&k=…");
  await join.fill("not a sync link");
  await win.getByRole("button", { name: "Join", exact: true }).click();
  await win.getByText("That doesn’t look like a sync:join link.", { exact: true }).waitFor();

  await win.getByRole("button", { name: "Leave", exact: true }).click();
  await win.getByText("No synced folders yet.", { exact: true }).waitFor();
  await win.getByText("Left share.", { exact: true }).waitFor();

  await join.press("Escape");
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Sync keyed row actions, text input status, empty state, escape lifecycle");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
