/** @import { SearchFieldKeySnapshot } from "./fixtures/browser-globals.d.ts" */
// Stable SearchField API, key compatibility, focus, clear, and visual proof for #950.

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
const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained SearchField ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  if (!referenceOnly) {
    assert.equal(
      await page.evaluate(async () => {
        const toolkit = await import("/sdk/gui/toolkit.ts");
        return typeof toolkit.SearchField === "function" && !("RSearchField" in toolkit);
      }),
      true,
    );
  }

  await page.evaluate(async () => {
    const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
    const { showWindowGroup } = await import("/sdk/system/windows.ts");
    const { Window, Box, Text, SearchField, signal } = await import("/sdk/gui/toolkit.ts");
    const query = signal("");
    /** @type {SearchFieldKeySnapshot[]} */
    const keys = [];
    const search = new SearchField({ placeholder: "Find application" })
      .bindValue(query)
      .onInput((value) => {
        query.set(value);
      })
      .w(260)
      .onKeys((key) => {
        if (key.kind !== "down") return;
        keys.push({
          key: key.key,
          code: key.code,
          keyCode: key.keyCode,
          location: key.location,
          shift: key.shift,
          alt: key.alt,
          ctrl: key.ctrl,
          meta: key.meta,
          inText: key.inText,
          composing: key.composing,
        });
        if (key.key === "Enter") key.preventDefault();
      });
    const mounted = await mountToolkitWindow(
      {
        app: "search-field-proof",
        title: "SearchField",
        width: 420,
        height: 180,
      },
      (chrome) => ({
        root: new Window(chrome)
          .fill()
          .child(
            new Box()
              .flexCol()
              .gap(10)
              .p(18)
              .child(new Text().text("Application filter"))
              .child(search),
          ),
      }),
    );
    showWindowGroup(mounted.win);
    window.__retainedSearchField = { query, keys, search, mounted };
  });

  const win = page.locator('.yore-window[app="search-field-proof"]');
  const input = win.getByRole("textbox", { name: "Find application", exact: true });
  const clear = win.getByRole("button", { name: "Clear", exact: true });
  await input.waitFor();
  assert.equal(await clear.count(), 0);

  await page.evaluate(() => {
    window.__retainedSearchField?.query.set("Needle");
  });
  assert.equal(await input.inputValue(), "Needle");
  await clear.waitFor();
  await page.evaluate(() => {
    window.__retainedSearchField?.search.focus();
  });
  assert.deepEqual(
    await input.evaluate((element) => {
      if (!(element instanceof HTMLInputElement))
        throw new Error("SearchField editor is not an input");
      const root = element.getRootNode();
      if (!(root instanceof Document || root instanceof ShadowRoot))
        throw new Error("SearchField editor has no document root");
      return {
        focused: root.activeElement === element,
        start: element.selectionStart,
        end: element.selectionEnd,
      };
    }),
    { focused: true, start: 0, end: 6 },
  );

  await input.fill("Catalog");
  assert.equal(await page.evaluate(() => window.__retainedSearchField?.query.get()), "Catalog");
  await input.press("Shift+Enter");
  assert.deepEqual(await page.evaluate(() => window.__retainedSearchField?.keys.at(-1)), {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    location: 0,
    shift: true,
    alt: false,
    ctrl: false,
    meta: false,
    inText: true,
    composing: false,
  });

  const metrics = await input.evaluate((element) => {
    const root = element.parentElement;
    const icon = root?.querySelector(".px-search");
    const clearButton = root?.querySelector('button[aria-label="Clear"]');
    /** @param {Element|null|undefined} node */
    const describe = (node) => {
      if (!node) throw new Error("SearchField geometry target is missing");
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        rect: { width: rect.width, height: rect.height, top: rect.top, left: rect.left },
        display: style.display,
        width: style.width,
        height: style.height,
        gap: style.gap,
        padding: style.padding,
        border: style.border,
        backgroundColor: style.backgroundColor,
        color: style.color,
        font: style.font,
      };
    };
    return {
      root: describe(root),
      input: describe(element),
      icon: describe(icon),
      clear: describe(clearButton),
    };
  });
  assert.equal(metrics.root.display, "flex");
  assert.equal(metrics.root.gap, "6px");
  assert.equal(metrics.root.padding, "4px 8px");
  assert.equal(metrics.input.height, "20px");
  assert.equal(metrics.icon.width, "14px");
  assert.equal(metrics.icon.height, "14px");
  assert.equal(metrics.clear.width, "16px");
  assert.equal(metrics.clear.height, "16px");

  const shot = `${out}/pc-950-${referenceOnly ? "before" : "after"}-search-field.png`;
  await win.screenshot({ path: shot });
  await clear.click();
  assert.equal(await input.inputValue(), "");
  assert.equal(await page.evaluate(() => window.__retainedSearchField?.query.get()), "");
  assert.deepEqual(errors, []);
  console.log("PASS stable SearchField keys, focus, clear, geometry, and lifecycle");
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
