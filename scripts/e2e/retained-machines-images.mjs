import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Real-data, removal, lifecycle, and visual proof for Machines' retained Disk Images sheet (#950).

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

try {
  const user = `Retained Machines Images ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });

  // Seed one complete and one partial image through the real VFS-backed store layout.
  await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    /** @param {string} path */
    const mkdirp = async (path) => {
      let current = "";
      for (const part of path.split("/").filter(Boolean)) {
        current += `/${part}`;
        if (!(await vfs.stat(current))) await vfs.mkdir(current);
      }
    };
    /** @param {string} id @param {unknown} manifest @param {number} bytes */
    const seed = async (id, manifest, bytes) => {
      const dir = `/Home/Library/Machines/${id}`;
      await mkdirp(dir);
      const json = new Blob([JSON.stringify(manifest)], { type: "application/json" });
      await vfs.write(`${dir}/image.json`, {
        type: "file",
        blob: json,
        mime: "application/json",
        size: json.size,
        origName: "image.json",
        versioning: false,
      });
      const disk = new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" });
      await vfs.write(`${dir}/disk.img`, {
        type: "file",
        blob: disk,
        mime: "application/octet-stream",
        size: disk.size,
        origName: "disk.img",
        versioning: false,
      });
    };
    const mb = 1024 * 1024;
    await seed(
      "alpha-proof",
      {
        url: "https://example.test/alpha.img",
        size: 2 * mb,
        chunkSize: mb,
        name: "Alpha Disk",
      },
      2 * mb,
    );
    await seed(
      "beta-proof",
      {
        url: "https://example.test/beta.iso",
        size: 2 * mb,
        chunkSize: mb,
        name: "Beta Disk",
      },
      mb,
    );
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("machines");
  });

  const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
  const imagesButton = manager.getByRole("button", { name: "Images", exact: true });
  const openImages = async () => {
    await imagesButton.focus();
    await page.keyboard.press("Enter");
  };
  await imagesButton.waitFor({ timeout: 30_000 });
  await openImages();

  let sheet = page.locator('.yore-window[app="machines"][name="Disk Images"]:visible');
  await sheet.getByText("Alpha Disk", { exact: true }).waitFor({ timeout: 30_000 });
  await sheet.getByText("Beta Disk", { exact: true }).waitFor();
  await sheet.getByText("Downloaded", { exact: true }).waitFor();
  await sheet.getByText(/^Partial — /).waitFor();
  assert.equal(await sheet.getByRole("button", { name: "Remove" }).count(), 2);
  assert.equal(await sheet.getByRole("button", { name: "Close" }).count(), 1);
  await page.waitForTimeout(600);
  await sheet.screenshot({ path: `${out}/pc-950-retained-machines-images.png` });

  /** @param {string} name */
  const confirmRemoval = async (name) => {
    const label = sheet.getByText(name, { exact: true });
    const row = label.locator("..").locator("..");
    const removeButton = row.getByRole("button", { name: "Remove", exact: true });
    await removeButton.focus();
    await page.keyboard.press("Enter");
    const dialog = page.locator('.yore-window[app="dialog"]:visible').last();
    await dialog.getByText(new RegExp(`Remove the downloaded image.*${name}`)).waitFor();
    await dialog.getByRole("button", { name: "OK", exact: true }).last().click();
    await label.waitFor({ state: "hidden" });
  };
  await confirmRemoval("Alpha Disk");
  await confirmRemoval("Beta Disk");
  await sheet
    .getByText(
      "No disk images downloaded — a machine that needs one offers the download on Start.",
      { exact: true },
    )
    .waitFor();
  assert.equal(await sheet.getByRole("button", { name: "Remove" }).count(), 0);

  await sheet.evaluate((windowElement) => {
    window.__retainedMachinesImagesRoot = window.__pcE2E?.root(windowElement);
  });
  const closeButton = sheet.getByRole("button", { name: "Close", exact: true });
  await closeButton.focus();
  await page.keyboard.press("Enter");
  await sheet.waitFor({ state: "hidden" });
  await sheet.waitFor({ state: "detached", timeout: 5_000 });
  assert.equal(await page.evaluate(() => window.__retainedMachinesImagesRoot?.isConnected), false);

  // The sheet-level guard resets on close and a fresh retained owner can open immediately.
  await openImages();
  sheet = page.locator('.yore-window[app="machines"][name="Disk Images"]:visible');
  await sheet.getByRole("button", { name: "Close", exact: true }).waitFor();
  assert.equal(
    await sheet.evaluate(
      (windowElement) =>
        window.__pcE2E?.root(windowElement) === window.__retainedMachinesImagesRoot,
    ),
    false,
  );
  const reopenedClose = sheet.getByRole("button", { name: "Close", exact: true });
  await reopenedClose.focus();
  await page.keyboard.press("Enter");
  await sheet.waitFor({ state: "hidden" });

  await manager.locator(".yore-close").click();
  await manager.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Machines retained image rows, removal, empty state, reopen, and disposal");
  console.log(`SHOT ${out}/pc-950-retained-machines-images.png`);
} finally {
  await browser.close();
}
