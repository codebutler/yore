import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Trusted document rendering, navigation, tabs, tree, lifecycle, and visual proof for Help.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1120, height: 800 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Help ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("help")),
  );

  const win = page.locator('.yore-window[app="help"]');
  await win.getByRole("heading", { name: "Help", exact: true }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(400);
  const shot = `${out}/pc-950-help-${referenceOnly ? "before" : "after"}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [820, 560]);
  if (process.env.YORE_E2E_MEASURE === "1") {
    const measurements = await win.evaluate((node) => {
      const root = window.__pcE2E?.root(node);
      if (!root) throw new Error("Help root is missing");
      /** @param {Element|null|undefined} element */
      const describe = (element) => {
        if (!(element instanceof HTMLElement)) return null;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          padding: style.padding,
          border: style.border,
          background: style.backgroundColor,
          color: style.color,
          font: style.font,
        };
      };
      const documentHost = [...root.querySelectorAll("*")].find((element) =>
        element.shadowRoot?.querySelector(".md-doc"),
      );
      const documentRoot = documentHost?.shadowRoot;
      return {
        back: describe(root.querySelector('[aria-label="Back"]')),
        home: describe(root.querySelector('[aria-label="Home"]')),
        tabs: [...root.querySelectorAll('[role="tab"]')].map(describe),
        tree: describe(root.querySelector('[role="tree"]')),
        treeItems: [...root.querySelectorAll('[role="treeitem"]')].slice(0, 3).map(describe),
        document: {
          host: describe(documentHost),
          container: describe(documentRoot?.querySelector(".md-doc")),
          heading: describe(documentRoot?.querySelector("h1")),
        },
      };
    });
    console.log(`MEASURE ${JSON.stringify(measurements)}`);
  }

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Help reference render");
  } else {
    assert.equal(await win.locator(".yore-window-body").count(), 1);
    assert.equal(await win.getByRole("tree").count(), 1);
    assert.equal(await win.getByRole("tab").count(), 2);
    assert.deepEqual(
      await win
        .getByRole("tab")
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height)),
      [25, 25],
    );
    assert.deepEqual(
      await win.getByRole("tree").evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width };
      }),
      { x: 121, y: 161, width: 209 },
    );

    await win.getByRole("link", { name: "Application Index", exact: true }).first().click();
    await win
      .getByRole("heading", { name: "Application Index", exact: true })
      .waitFor({ timeout: 10_000 });
    assert.equal(await win.getByRole("button", { name: "Back" }).isEnabled(), true);
    await win.getByRole("button", { name: "Back" }).click();
    await win.getByRole("heading", { name: "Help", exact: true }).waitFor();

    await win.getByRole("tab", { name: "Index", exact: true }).click();
    await win.getByText("Scripting Reference", { exact: true }).last().click();
    await win
      .getByRole("heading", { name: "Scripting Reference", exact: true })
      .waitFor({ timeout: 10_000 });
    await win.getByRole("tab", { name: "Contents", exact: true }).click();
    await win.getByRole("button", { name: "Home" }).click();
    await win.getByRole("heading", { name: "Help", exact: true }).waitFor();

    await win.evaluate((node) => {
      window.__retainedHelpRoot = node;
    });
    await win.locator(".yore-close").click();
    await win.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await page.evaluate(() => window.__retainedHelpRoot?.isConnected), false);
    assert.deepEqual(errors, []);
    console.log("PASS retained Help document links, navigation, tabs, tree, and disposal");
  }
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
