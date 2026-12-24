// Real-input and visual-parity proof for the Sync migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-sync.png";
const statusShot = process.env.YORE_E2E_STATUS_SHOT_NAME || "pc-950-retained-sync-status.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Sync ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.body.innerText.includes("Trash"), null, {
    timeout: 20_000,
  });
  await page.evaluate(async () => {
    const store = await import("/sdk/system/sync/internal/store.ts");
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
    const registry = await import("/sdk/system/apps.ts");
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
  await win.getByText("This is not an invite link.", { exact: true }).waitFor();

  await win.getByRole("button", { name: "Leave", exact: true }).click();
  await page
    .locator('.yore-window[app="dialog"]:visible')
    .last()
    .getByRole("button", { name: "Leave", exact: true })
    .click();
  await win.getByText("No synced folders", { exact: true }).waitFor();
  await win.getByText("Left the folder.", { exact: true }).waitFor();

  await join.press("Escape");
  await win.waitFor({ state: "hidden" });

  await page.evaluate(async () => {
    const status = await import("/sdk/system/sync/internal/status.ts");
    status.setEnabled(true);
    status.setTransfers([
      {
        id: "transfer-1",
        shareId: "share-1",
        path: "Projects/yore.ts",
        absPath: "/Home/Documents/Projects/yore.ts",
        direction: "upload",
        peerId: "peer-1",
        peerName: "Studio",
        bytesDone: 1536,
        bytesTotal: 4096,
        status: "active",
      },
    ]);
    status.setShares([
      {
        id: "share-1",
        name: "Documents Sync",
        localRoot: "/Home/Documents",
        inviteUrl: "sync:join?s=share-1",
        peers: [{ pubkey: "a", hostname: "Studio", online: true }],
        lastSyncAt: 946684800000,
        paused: false,
      },
    ]);
    status.addConflict({
      shareId: "share-1",
      path: "Notes/todo.txt",
      absPath: "/Home/Documents/Notes/todo.txt",
      at: 946684800000,
      peerHostname: "Studio",
    });
    const statusWindow = await import("/shell/tray/sync-status.ts");
    await statusWindow.openSyncStatus();
  });

  const statusWin = page.locator('.yore-window[app="folder-sync"]');
  await statusWin.getByText("Documents Sync → /Home/Documents", { exact: true }).waitFor();
  await statusWin.getByText("Notes/todo.txt (from Studio)", { exact: true }).waitFor();
  await statusWin.screenshot({ path: `${out}/${statusShot}` });
  await statusWin.getByRole("button", { name: "Sync Settings…", exact: true }).click();
  await win.waitFor({ state: "visible" });
  await win.getByText("No synced folders", { exact: true }).waitFor();

  assert.deepEqual(errors, []);
  console.log(
    "PASS Sync keyed row actions, text input status, empty state, escape lifecycle, and retained status-window action",
  );
  console.log(`SHOT ${out}/${shot}`);
  console.log(`SHOT ${out}/${statusShot}`);
} finally {
  await browser.close();
}
