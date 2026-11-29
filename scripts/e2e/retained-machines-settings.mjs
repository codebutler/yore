import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Dynamic-form, persistence, lifecycle, and visual proof for Machines' retained Settings sheet.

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
const page = await browser.newPage({ viewport: { width: 1050, height: 740 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
/** @import {Locator} from "playwright" */
/** @param {Locator} button */
const activate = async (button) => {
  await button.focus();
  await page.keyboard.press("Enter");
};

try {
  const user = `Retained Machines Settings ${Date.now().toString(36)}`;
  const originalName = "Settings Proof VM";
  const renamed = "Retained Settings Proof";
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.evaluate(
    async ({ name }) => {
      const store = await import("/apps/machines/store.ts");
      await store.createVm({ name, backendId: "v86", profileId: "freedos" });
      const registry = await import("/sdk/system/apps.ts");
      await registry.openApp("machines");
    },
    { name: originalName },
  );

  const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
  await manager.getByText(originalName, { exact: true }).click();
  const settingsButton = manager.getByRole("button", { name: "Settings", exact: true });
  await settingsButton.waitFor({ timeout: 30_000 });
  await settingsButton.click();

  const settingsSelector = `.yore-window[app="machines"][name="${originalName} — Settings"]`;
  let sheet = page.locator(settingsSelector);
  const nameInput = sheet.getByRole("textbox");
  const selects = sheet.getByRole("combobox");
  const acpi = sheet.getByRole("checkbox");
  await nameInput.waitFor({ timeout: 30_000 });
  assert.equal(await nameInput.inputValue(), originalName);
  await sheet.getByText("General", { exact: true }).waitFor();
  await sheet.getByText("System", { exact: true }).waitFor();
  await sheet.getByText("Storage", { exact: true }).waitFor();
  if (referenceOnly) {
    await page.addStyleTag({
      content:
        '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.yore-window[app="machines"][name="Machines"]{visibility:hidden!important}.yore-window[app="machines"]:not([name="Machines"]){left:100px!important;top:100px!important}',
    });
  }
  await page.waitForTimeout(400);
  const shot = `${out}/pc-950-machines-settings-${referenceOnly ? "before" : "after"}.png`;
  await sheet.screenshot({ path: shot });

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Machines Settings reference render");
    console.log(`SHOT ${shot}`);
  } else {
    assert.equal(await selects.count(), 3);
    assert.equal(await acpi.isChecked(), false);
    await sheet.evaluate((windowElement) => {
      window.__retainedMachinesSettingsRoot = window.__pcE2E?.root(windowElement);
    });
    assert.equal(
      await sheet.evaluate(
        (windowElement) =>
          window.__pcE2E?.root(windowElement) === window.__retainedMachinesSettingsRoot,
      ),
      true,
    );

    await nameInput.fill(renamed);
    await selects.nth(0).selectOption({ label: "64 MB" });
    await selects.nth(1).selectOption({ label: "16 MB" });
    await selects.nth(2).selectOption({ label: "Hard Disk, Floppy, CD-ROM" });
    await acpi.uncheck();
    await activate(sheet.getByRole("button", { name: "OK", exact: true }));
    await sheet.waitFor({ state: "detached", timeout: 5_000 });
    await manager.getByText(renamed, { exact: true }).first().waitFor();

    const saved = await page.evaluate(async () => {
      const store = await import("/apps/machines/store.ts");
      return (await store.listVms()).find((vm) => vm.name === "Retained Settings Proof");
    });
    assert.deepEqual(saved?.overrides, {
      memory_size: 64 * 1024 * 1024,
      vga_memory_size: 16 * 1024 * 1024,
      boot_order: 0x312,
    });

    // Reopening reads persisted values into a fresh owner. Cancelling Reset
    // leaves that owner alive; native close disposes it and resets the guard.
    await settingsButton.click();
    sheet = page.locator(`.yore-window[app="machines"][name="${renamed} — Settings"]`);
    await sheet.getByRole("textbox").waitFor();
    assert.equal(await sheet.getByRole("textbox").inputValue(), renamed);
    assert.equal(await sheet.getByRole("combobox").nth(0).inputValue(), String(64 * 1024 * 1024));
    assert.equal(await sheet.getByRole("combobox").nth(1).inputValue(), String(16 * 1024 * 1024));
    assert.equal(await sheet.getByRole("combobox").nth(2).inputValue(), String(0x312));

    await activate(sheet.getByRole("button", { name: "Reset Hard Disk…", exact: true }));
    const confirm = page.locator('.yore-window[app="dialog"]:visible').last();
    await confirm.getByText(/Reset this machine's hard disk/).waitFor();
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await confirm.waitFor({ state: "hidden" });
    await sheet.getByRole("textbox").waitFor();

    await sheet.evaluate((windowElement) => {
      window.__retainedMachinesSettingsReopenRoot = window.__pcE2E?.root(windowElement);
    });
    await sheet.getByRole("textbox").focus();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(
      await page.evaluate(() => window.__retainedMachinesSettingsReopenRoot?.isConnected),
      false,
    );

    await settingsButton.click();
    sheet = page.locator(`.yore-window[app="machines"][name="${renamed} — Settings"]`);
    await sheet.getByRole("button", { name: "Cancel", exact: true }).waitFor();
    assert.equal(
      await sheet.evaluate(
        (windowElement) =>
          window.__pcE2E?.root(windowElement) === window.__retainedMachinesSettingsReopenRoot,
      ),
      false,
    );
    await activate(sheet.getByRole("button", { name: "Cancel", exact: true }));
    await sheet.waitFor({ state: "detached", timeout: 5_000 });

    await manager.locator(".yore-close").click();
    await manager.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log(
      "PASS Machines retained Settings controls, persistence, reset cancel, reopen, and disposal",
    );
    console.log(`SHOT ${shot}`);
  }
} finally {
  await browser.close();
}
