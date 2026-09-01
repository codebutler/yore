// Browser proof for the dependency-closed retained Table/DataTable migration (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const baseline = process.env.YORE_E2E_BASELINE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Data Tables ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  if (!baseline) {
    assert.equal(
      await page.evaluate(async () => {
        const toolkit = await import("/sdk/gui/toolkit.ts");
        const retained = await import("/sdk/gui/retained-widgets.ts");
        return toolkit.ViewToggle === retained.RViewToggle;
      }),
      true,
    );
  }
  await page.evaluate(async () => {
    const vfs = await import("/js/vfs/index.ts");
    if (!(await vfs.stat("/Home"))) await vfs.mkdir("/Home");
    await vfs.write("/Home/retained-table-proof.txt", {
      type: "text",
      name: "retained-table-proof.txt",
      body: "retained table proof",
    });
    await (await import("/js/app-registry.ts")).openApp("calc");
    await (await import("/js/apps/filer/filer-window.ts")).openFiler("/Home");
  });

  if (!baseline) {
    const filer = page.locator('.yore-window[app="filer"]');
    await filer.waitFor({ state: "visible" });
    await page.waitForTimeout(400);
    const listView = filer.getByRole("button", { name: "List view", exact: true });
    const iconView = filer.getByRole("button", { name: "Icon view", exact: true });
    const toggleMetrics = await listView.evaluate((button) => {
      const toggle = button.parentElement;
      const buttons = toggle && [...toggle.children].filter((child) => child.tagName === "BUTTON");
      if (!toggle || !buttons || buttons.length !== 2) return null;
      const toggleRect = toggle.getBoundingClientRect();
      return {
        alignItems: getComputedStyle(toggle).alignItems,
        buttons: buttons.map((item) => {
          const rect = item.getBoundingClientRect();
          const itemStyle = getComputedStyle(item);
          const iconElement = item.querySelector(".px-icon");
          const icon = iconElement?.getBoundingClientRect();
          const iconStyle = iconElement && getComputedStyle(iconElement);
          return {
            cssWidth: itemStyle.width,
            center: rect.top + rect.height / 2,
            iconCssWidth: iconStyle?.width,
            iconCssHeight: iconStyle?.height,
            iconCenter: icon && icon.top + icon.height / 2,
          };
        }),
        center: toggleRect.top + toggleRect.height / 2,
      };
    });
    assert.ok(toggleMetrics, "Filer should render the two-segment public ViewToggle");
    assert.equal(toggleMetrics.alignItems, "stretch");
    assert.deepEqual(
      toggleMetrics.buttons.map(({ cssWidth, iconCssWidth, iconCssHeight }) => ({
        cssWidth,
        iconCssWidth,
        iconCssHeight,
      })),
      [
        { cssWidth: "28px", iconCssWidth: "16px", iconCssHeight: "16px" },
        { cssWidth: "28px", iconCssWidth: "16px", iconCssHeight: "16px" },
      ],
    );
    for (const button of toggleMetrics.buttons) {
      assert.ok(Math.abs(button.center - toggleMetrics.center) <= 1);
      assert.ok(Math.abs(button.iconCenter - toggleMetrics.center) <= 1);
    }
    assert.equal(await iconView.getAttribute("aria-pressed"), "true");
    await listView.click();
    assert.equal(await listView.getAttribute("aria-pressed"), "true");
    assert.equal(await iconView.getAttribute("aria-pressed"), "false");
    await filer.getByText("retained-table-proof.txt", { exact: true }).waitFor();
    const filerTable = filer.locator("table");
    const proofRow = filerTable.locator("tbody tr", {
      hasText: "retained-table-proof.txt",
    });
    const proofGlyph = proofRow.locator(".yore-glyph");
    assert.equal(await proofGlyph.count(), 1);
    assert.deepEqual(
      await proofGlyph.evaluate((glyph) => {
        const style = getComputedStyle(glyph);
        return {
          width: style.width,
          height: style.height,
          iconSize: style.getPropertyValue("--yore-glyph-icon").trim(),
        };
      }),
      { width: "18px", height: "18px", iconSize: "18px" },
    );
    await proofRow.click({ button: "right" });
    await page.locator('yore-surface[role="menu"]').waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    assert.equal(
      await filerTable
        .locator("th")
        .first()
        .evaluate((header) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d");
          context.fillStyle = getComputedStyle(header).backgroundColor;
          context.fillRect(0, 0, 1, 1);
          return context.getImageData(0, 0, 1, 1).data[3];
        }),
      255,
    );
    await filer.screenshot({ path: `${out}/pc-950-retained-filer-table.png` });
  }

  await page.evaluate(async () => {
    await (await import("/js/app-registry.ts")).openApp("internals");
  });
  const internals = page.locator('.yore-window[app="internals"]');
  await internals.waitFor({ state: "visible" });
  await internals.getByRole("tab", { name: "Catalog", exact: true }).click();
  const idHeader = internals.locator("th", { hasText: /^ID$/ }).first();
  await idHeader.waitFor();
  const catalogTable = idHeader.locator("xpath=ancestor::table");
  assert.ok((await catalogTable.getByRole("button").count()) > 0);
  assert.ok((await catalogTable.locator(".px-icon").count()) > 0);
  await internals.screenshot({ path: `${out}/pc-950-retained-internals-table.png` });

  await internals.getByRole("tab", { name: "Processes", exact: true }).click();
  const quitButton = internals.getByRole("button", { name: "Quit", exact: true }).first();
  await quitButton.waitFor();
  const processTable = quitButton.locator("xpath=ancestor::table");
  assert.equal(await quitButton.evaluate((button) => getComputedStyle(button).height), "24px");
  assert.ok((await processTable.locator(".px-icon").count()) > 0);
  await internals.screenshot({ path: `${out}/pc-950-retained-processes-table.png` });

  if (!baseline) {
    await internals.getByRole("tab", { name: "Performance", exact: true }).click();
    await internals.getByText("CPU (frame time)", { exact: true }).waitFor();
    await internals.getByRole("tab", { name: "File System", exact: true }).click();
    await internals.getByText("Storage usage", { exact: true }).waitFor();
    await internals.getByRole("tab", { name: "Bus", exact: true }).click();
    await internals.getByRole("tab", { name: "Events", exact: true }).waitFor();
    await internals.getByRole("tab", { name: "YoreNet", exact: true }).click();
    await internals.getByRole("tab", { name: "Status", exact: true }).waitFor();
    await internals.getByRole("tab", { name: "Registry", exact: true }).click();
    await internals.getByRole("button", { name: "New Key", exact: true }).waitFor();
  }

  await page.evaluate(async () => {
    const registry = await import("/js/app-registry.ts");
    await registry.quitApp("internals");
    await registry.quitApp("filer");
    await registry.quitApp("calc");
  });
  assert.deepEqual(errors, []);
  console.log("PASS retained Filer glyph/context rows and Internals custom-cell tables");
  console.log(`SHOT ${out}/pc-950-retained-filer-table.png`);
  console.log(`SHOT ${out}/pc-950-retained-internals-table.png`);
  console.log(`SHOT ${out}/pc-950-retained-processes-table.png`);
} finally {
  await browser.close();
}
