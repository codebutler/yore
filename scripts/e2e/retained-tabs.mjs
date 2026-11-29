// Stable Tabs API, keyboard behavior, geometry, and visual proof for #950.

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Tabs ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  if (!referenceOnly) {
    assert.equal(
      await page.evaluate(async () => {
        const toolkit = await import("/sdk/gui/toolkit.ts");
        return typeof toolkit.Tabs === "function" && !("RTabs" in toolkit);
      }),
      true,
    );
  }

  await page.evaluate(async () => {
    await (await import("/sdk/system/apps.ts")).openApp("internals");
  });
  const win = page.locator('.yore-window[app="internals"]');
  await win.waitFor({ state: "visible", timeout: 30_000 });

  const performance = win.getByRole("tab", { name: "Performance", exact: true });
  await performance.focus();
  await page.keyboard.press("Space");
  assert.equal(await performance.getAttribute("aria-selected"), "true");

  const catalog = win.getByRole("tab", { name: "Catalog", exact: true });
  await catalog.click();
  assert.equal(await catalog.getAttribute("aria-selected"), "true");
  await win.locator("th", { hasText: /^ID$/ }).first().waitFor();

  const metrics = await win.evaluate((windowElement) => {
    const inspection = window.__pcE2E;
    const root = inspection?.root(windowElement);
    if (!root || !inspection) throw new Error("Window inspection root is unavailable");
    const selected = root.querySelector('[role="tab"][aria-selected="true"]');
    const tablist = selected?.parentElement;
    if (!tablist) throw new Error("Tabs container is missing");
    /** @param {Element|null|undefined} element */
    const describe = (element) => {
      if (!element) throw new Error("Tab geometry target is missing");
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        rect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        },
        display: style.display,
        alignItems: style.alignItems,
        gap: style.gap,
        padding: style.padding,
        marginBottom: style.marginBottom,
        border: style.border,
        borderBottom: style.borderBottom,
        backgroundColor: style.backgroundColor,
        color: style.color,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        fontWeight: style.fontWeight,
        whiteSpace: style.whiteSpace,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
      };
    };
    return {
      tablist: describe(tablist),
      selected: describe(selected),
      tabs: [...tablist.children].map((tab) => ({
        label: tab.textContent,
        ...describe(tab),
      })),
    };
  });

  assert.deepEqual(
    {
      display: metrics.tablist.display,
      gap: metrics.tablist.gap,
      padding: metrics.tablist.padding,
      borderBottom: metrics.tablist.borderBottom,
      overflowX: metrics.tablist.overflowX,
      overflowY: metrics.tablist.overflowY,
    },
    {
      display: "flex",
      gap: "2px",
      padding: "4px 6px 0px",
      borderBottom: "1px solid rgba(40, 70, 140, 0.4)",
      overflowX: "auto",
      overflowY: "hidden",
    },
  );
  assert.deepEqual(
    {
      display: metrics.selected.display,
      alignItems: metrics.selected.alignItems,
      padding: metrics.selected.padding,
      marginBottom: metrics.selected.marginBottom,
      borderBottom: metrics.selected.borderBottom,
      fontFamily: metrics.selected.fontFamily,
      fontSize: metrics.selected.fontSize,
      lineHeight: metrics.selected.lineHeight,
      fontWeight: metrics.selected.fontWeight,
      whiteSpace: metrics.selected.whiteSpace,
    },
    {
      display: "flex",
      alignItems: "center",
      padding: "4px 14px 5px",
      marginBottom: "-1px",
      borderBottom: "1px solid rgba(40, 70, 140, 0.16)",
      fontFamily: "VT323, monospace",
      fontSize: "14px",
      lineHeight: "normal",
      fontWeight: "600",
      whiteSpace: "nowrap",
    },
  );
  assert.ok(metrics.tabs.every((tab) => Math.abs(tab.rect.top - metrics.selected.rect.top) < 0.01));
  assert.ok(
    metrics.tabs.every((tab) => Math.abs(tab.rect.height - metrics.selected.rect.height) < 0.01),
  );

  const shot = `${out}/pc-950-${referenceOnly ? "before" : "after"}-tabs.png`;
  await win.screenshot({ path: shot });
  assert.deepEqual(errors, []);
  console.log("PASS stable Tabs identity, keyboard activation, geometry, and lifecycle");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
