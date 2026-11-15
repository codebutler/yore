import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Toolbar, master/detail, selection, resize, lifecycle, and visual proof for Machines manager.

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
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Machines Manager ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const store = await import("/apps/machines/store.ts");
    await store.createVm({ name: "Alpha Proof VM", backendId: "v86", profileId: "freedos" });
    await store.createVm({ name: "Beta Proof VM", backendId: "v86", profileId: "freedos" });
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("machines");
  });

  let manager = page.locator('.yore-window[app="machines"][name="Machines"]');
  const alphaName = manager.getByText("Alpha Proof VM", { exact: true }).first();
  const betaName = manager.getByText("Beta Proof VM", { exact: true }).first();
  await alphaName.waitFor({ timeout: 30_000 });
  await betaName.waitFor();
  await alphaName.click();
  await manager.getByText("General", { exact: true }).waitFor();
  await manager.getByText("FreeDOS", { exact: true }).waitFor();
  await page.waitForTimeout(400);
  const shot = `${out}/pc-950-machines-manager-${referenceOnly ? "before" : "after"}.png`;
  await manager.screenshot({ path: shot });

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Machines manager reference render");
    console.log(`SHOT ${shot}`);
  } else {
    await manager.evaluate((windowElement) => {
      window.__retainedMachinesManagerRoot = window.__pcE2E?.root(windowElement);
    });
    assert.equal(
      await manager.evaluate(
        (windowElement) =>
          window.__pcE2E?.root(windowElement) === window.__retainedMachinesManagerRoot,
      ),
      true,
    );

    const toolbar = manager.getByRole("toolbar");
    const buttons = toolbar.getByRole("button");
    assert.equal(await buttons.count(), 6);
    assert.deepEqual(
      await buttons.evaluateAll((items) =>
        items.map((button) => {
          const icon = button.children.item(0),
            label = button.children.item(1);
          const br = button.getBoundingClientRect();
          const ir = icon?.getBoundingClientRect();
          const lr = label?.getBoundingClientRect();
          return {
            name: button.getAttribute("aria-label"),
            iconWidth: ir?.width,
            iconHeight: ir?.height,
            iconCentered: ir
              ? Math.abs(ir.left + ir.width / 2 - (br.left + br.width / 2)) < 1
              : false,
            labelBelow: ir && lr ? lr.top >= ir.bottom : false,
          };
        }),
      ),
      ["New", "Settings", "Start", "Power Off", "Remove", "Images"].map((name) => ({
        name,
        iconWidth: 22,
        iconHeight: 22,
        iconCentered: true,
        labelBelow: true,
      })),
    );

    const settings = toolbar.getByRole("button", { name: "Settings", exact: true });
    assert.equal(await settings.isEnabled(), true);
    assert.equal(await manager.getByText("2 machines", { exact: true }).count(), 1);

    const alphaRow = alphaName.locator("..").locator("..");
    await alphaRow.evaluate((row) => (window.__retainedMachinesAlphaRow = row));
    assert.equal(await alphaRow.getAttribute("aria-selected"), "true");
    const selectedColors = await alphaRow.evaluate((row) => {
      const content = row.children.item(1);
      const secondary = content?.children.item(1);
      return {
        row: getComputedStyle(row).color,
        secondary: secondary ? getComputedStyle(secondary).color : null,
      };
    });
    assert.equal(selectedColors.secondary, selectedColors.row);
    await betaName.click();
    const betaRow = betaName.locator("..").locator("..");
    assert.equal(await betaRow.getAttribute("aria-selected"), "true");
    assert.equal(await alphaRow.getAttribute("aria-selected"), "false");
    assert.equal(await alphaRow.evaluate((row) => row === window.__retainedMachinesAlphaRow), true);

    const divider = manager.getByRole("separator", { name: "Resize panes" });
    const paneWidth = () =>
      divider.evaluate((element) => {
        const sibling = element.previousElementSibling;
        if (!sibling) throw new Error("Master pane is missing");
        return sibling.getBoundingClientRect().width;
      });
    assert.ok(Math.abs((await paneWidth()) - 200) < 1);
    const box = await divider.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.ok(Math.abs((await paneWidth()) - 260) < 2);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.machines.sidebar.w")),
      "260",
    );
    assert.equal(await alphaRow.evaluate((row) => row === window.__retainedMachinesAlphaRow), true);

    const moved = await divider.boundingBox();
    assert.ok(moved);
    await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
    await page.mouse.down();
    await page.mouse.move(moved.x + moved.width / 2 - 60, moved.y + moved.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.ok(Math.abs((await paneWidth()) - 200) < 2);

    await manager.locator(".yore-close").click();
    await manager.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(
      await page.evaluate(() => window.__retainedMachinesManagerRoot?.isConnected),
      false,
    );

    await page.evaluate(() =>
      import("/sdk/system/apps.ts").then((registry) => registry.openApp("machines")),
    );
    manager = page.locator('.yore-window[app="machines"][name="Machines"]');
    await manager.getByText("Alpha Proof VM", { exact: true }).first().waitFor({ timeout: 30_000 });
    assert.equal(
      await manager.evaluate(
        (windowElement) =>
          window.__pcE2E?.root(windowElement) === window.__retainedMachinesManagerRoot,
      ),
      false,
    );
    await manager.locator(".yore-close").click();
    await manager.waitFor({ state: "detached", timeout: 5_000 });

    assert.deepEqual(errors, []);
    console.log(
      "PASS Machines retained manager toolbar, selection, split resize, reopen, and disposal",
    );
    console.log(`SHOT ${shot}`);
  }
} finally {
  await browser.close();
}
