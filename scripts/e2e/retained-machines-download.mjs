/** @import {Locator} from "playwright" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Prompt, progress, error, lifecycle, and visual proof for Machines' download sheet.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
/** @param {Locator} button */
const activate = async (button) => {
  await button.focus();
  await page.keyboard.press("Enter");
};

try {
  const user = `Retained Machines Download ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { mountToolkitWindow, onWindowClose } =
      await import("/sdk/system/windows/toolkit-app.ts");
    const { buildDownloadView } = await import("/apps/machines/download-view.ts");
    const { closeWindow } = await import("/sdk/system/windows.ts");
    /** @type {NonNullable<Window["__machinesDownloadProof"]>} */
    const proof = { downloads: 0, cancels: 0, views: [] };
    window.__machinesDownloadProof = proof;
    window.__openMachinesDownloadProof = async () => {
      const result = await mountToolkitWindow(
        {
          app: "machines-download-proof",
          title: "Download Proof Disk",
          noTaskButton: true,
          width: 440,
          height: 190,
          minWidth: 360,
          minHeight: 160,
        },
        (chrome) =>
          buildDownloadView(chrome, {
            imageName: "Proof Disk",
            size: 100 * 1024 * 1024,
            resumeBytes: 25 * 1024 * 1024,
            onCancel: () => {
              proof.cancels++;
              void closeWindow(result.win);
            },
            onDownload: () => proof.downloads++,
          }),
      );
      if (!result.value) throw new Error("Download view is missing");
      const view = result.value;
      proof.views.push(view);
      proof.current = view;
      proof.win = result.win;
      onWindowClose(result.win, () => result.value?.dispose());
    };
    await window.__openMachinesDownloadProof();
  });

  let sheet = page.locator('.yore-window[app="machines-download-proof"]');
  await sheet.getByText("Proof Disk", { exact: true }).waitFor({ timeout: 30_000 });
  await sheet.getByText("100 MB disk image", { exact: true }).waitFor();
  await sheet
    .getByText("Resuming — 25 MB of 100 MB is already downloaded.", { exact: true })
    .waitFor();
  await page.waitForTimeout(400);
  const shot = `${out}/pc-950-machines-download-${referenceOnly ? "before" : "after"}.png`;
  await sheet.screenshot({ path: shot });

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Machines download reference render");
    console.log(`SHOT ${shot}`);
  } else {
    await sheet.evaluate((windowElement) => {
      window.__retainedMachinesDownloadRoot = window.__pcE2E?.root(windowElement);
    });
    assert.equal(await page.evaluate(() => Boolean(window.__retainedMachinesDownloadRoot)), true);

    const download = sheet.getByRole("button", { name: "Download", exact: true });
    const cancel = sheet.getByRole("button", { name: "Cancel", exact: true });
    assert.equal(await download.isEnabled(), true);
    assert.equal(await cancel.isEnabled(), true);
    await activate(download);
    assert.equal(await page.evaluate(() => window.__machinesDownloadProof?.downloads), 1);

    await page.evaluate(() => {
      const view = window.__machinesDownloadProof?.current?.handle;
      if (!view) throw new Error("Download view is missing");
      view.setPhase("downloading");
      view.setProgress({
        loaded: 50 * 1024 * 1024,
        total: 100 * 1024 * 1024,
        partsDone: 2,
        partsTotal: 4,
      });
    });
    await sheet.getByText("Downloading…", { exact: true }).waitFor();
    await sheet.getByText("50%", { exact: true }).waitFor();
    await sheet.getByText("50 MB of 100 MB · part 2 of 4", { exact: true }).waitFor();
    assert.equal(await download.isDisabled(), true);
    const progress = sheet.getByRole("progressbar");
    assert.equal(await progress.getAttribute("aria-valuenow"), "50");

    await page.evaluate(() =>
      window.__machinesDownloadProof?.current?.handle.setError("Network proof failed"),
    );
    await sheet.getByText("Network proof failed", { exact: true }).waitFor();
    assert.equal(await download.isEnabled(), true);
    assert.equal(await sheet.getByText("Downloading…", { exact: true }).isHidden(), true);

    await sheet.locator(".yore-close").click();
    await sheet.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual(
      await page.evaluate(() => ({
        connected: window.__retainedMachinesDownloadRoot?.isConnected,
        lifecycle: window.__machinesDownloadProof?.views.at(0)?.handle.root.lifecycle,
        cancels: window.__machinesDownloadProof?.cancels,
      })),
      { connected: false, lifecycle: "disposed", cancels: 0 },
    );

    await page.evaluate(() => {
      const open = window.__openMachinesDownloadProof;
      if (!open) throw new Error("Download opener is missing");
      return open();
    });
    sheet = page.locator('.yore-window[app="machines-download-proof"]');
    await sheet.getByRole("button", { name: "Cancel", exact: true }).waitFor();
    assert.equal(
      await sheet.evaluate(
        (windowElement) =>
          window.__pcE2E?.root(windowElement) === window.__retainedMachinesDownloadRoot,
      ),
      false,
    );
    await activate(sheet.getByRole("button", { name: "Cancel", exact: true }));
    await sheet.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual(
      await page.evaluate(() => ({
        lifecycle: window.__machinesDownloadProof?.views.at(1)?.handle.root.lifecycle,
        cancels: window.__machinesDownloadProof?.cancels,
      })),
      { lifecycle: "disposed", cancels: 1 },
    );

    assert.deepEqual(errors, []);
    console.log(
      "PASS Machines retained download prompt, progress, error, controls, reopen, and disposal",
    );
    console.log(`SHOT ${shot}`);
  }
} finally {
  await browser.close();
}
