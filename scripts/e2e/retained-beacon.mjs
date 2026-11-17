// Three-pane layout, composer WebView, actions, lifecycle, and visual proof for Beacon.

/** @import { Locator } from "playwright" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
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
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => {
  errors.push(String(error.stack || error.message || error));
});

/** @param {Locator} title */
async function measureComposer(title) {
  return title.evaluate((node) => {
    const root = node.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot))
      throw new Error("Composer is outside a document or shadow root");
    /** @param {Element|null} element */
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
        color: style.color,
        background: style.backgroundColor,
        font: style.font,
      };
    };
    return {
      title: describe(node),
      tabs: [...root.querySelectorAll('[role="tab"]')].map(describe),
      body: describe(
        root.querySelector('textarea[placeholder="Write your post… Markdown supported."]'),
      ),
    };
  });
}

try {
  const user = `Retained Beacon ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("beacon")),
  );

  const win = page.locator('.yore-window[app="beacon"]');
  const search = win.getByPlaceholder("Search posts…");
  await search.waitFor({ timeout: 30_000 });
  await win.getByText("Development Blog", { exact: true }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  const shot = `${out}/pc-950-beacon-${referenceOnly ? "before" : "after"}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [720, 520]);
  if (!referenceOnly) {
    assert.deepEqual(
      await search.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          height: rect.height,
          padding: style.padding,
          color: style.color,
          font: style.font,
        };
      }),
      {
        height: 24,
        padding: "4px 6px",
        color: "rgba(40, 60, 120, 0.9)",
        font: "14px VT323, monospace",
      },
    );
  }

  if (process.env.YORE_E2E_MEASURE === "1") {
    const measurements = await win.evaluate((node) => {
      const root = window.__pcE2E?.root(node);
      if (!root) throw new Error("Beacon inspection root is unavailable");
      /** @param {Element|null} element */
      const describe = (element) => {
        if (!(element instanceof HTMLElement)) return null;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          tag: element.tagName.toLowerCase(),
          recipe: element.dataset.yoreRecipe || null,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          padding: style.padding,
          border: style.border,
          font: style.font,
        };
      };
      return {
        toolbar: describe(root.querySelector('[role="toolbar"]')),
        search: describe(root.querySelector('input[placeholder="Search posts…"]')),
        buttons: [...root.querySelectorAll("button")].map((button, index) => ({
          index,
          title: button.title,
          ariaLabel: button.getAttribute("aria-label"),
          text: button.textContent,
          ...describe(button),
        })),
        separators: [...root.querySelectorAll('[role="separator"]')].map(describe),
        status: describe(root.querySelector('[data-yore-recipe="status-bar"]')),
      };
    });
    console.log(`MEASURE ${JSON.stringify(measurements)}`);
  }

  if (referenceOnly) {
    if (process.env.YORE_E2E_COMPOSER === "1") {
      await win.evaluate((node) => {
        const buttons = window.__pcE2E?.root(node)?.querySelectorAll("button");
        [...(buttons ?? [])].at(1)?.click();
      });
      const title = win.getByPlaceholder("Post title");
      await title.waitFor();
      await search.focus();
      const composerShot = `${out}/pc-950-beacon-composer-before.png`;
      await win.screenshot({ path: composerShot });
      const composerPng = readFileSync(composerShot);
      assert.deepEqual([composerPng.readUInt32BE(16), composerPng.readUInt32BE(20)], [720, 520]);
      console.log(`COMPOSER ${JSON.stringify(await measureComposer(title))}`);
      console.log(`SHOT ${composerShot}`);
    }
    if (process.env.YORE_E2E_REFERENCE_CLOSE === "1") {
      await win.locator(".yore-close").click();
      await win.waitFor({ state: "detached", timeout: 5_000 });
    }
    assert.deepEqual(errors, []);
    console.log("PASS Beacon reference render");
  } else {
    assert.equal(
      await win.evaluate((node) =>
        Boolean(window.__pcE2E?.root(node)?.querySelector('[data-yore-recipe="window"]')),
      ),
      true,
    );
    assert.equal(await win.getByRole("separator", { name: "Resize panes" }).count(), 2);
    await search.fill("nonexistent retained proof query");
    await win.getByText("No matching posts. Try a different search.", { exact: true }).waitFor();
    await search.fill("");

    await win.getByTitle("New post to your feed").click();
    const title = win.getByPlaceholder("Post title");
    const body = win.getByPlaceholder("Write your post… Markdown supported.");
    await page.waitForTimeout(300);
    assert.equal(
      await title.count(),
      1,
      JSON.stringify({
        errors,
        buttons: await win.locator("button").evaluateAll((items) =>
          items.map((item) => ({
            title: item.getAttribute("title") ?? "",
            text: item.textContent,
          })),
        ),
      }),
    );
    assert.deepEqual(errors, [], "opening composer");
    await search.focus();
    const composerShot = `${out}/pc-950-beacon-composer-after.png`;
    await win.screenshot({ path: composerShot });
    const composerPng = readFileSync(composerShot);
    assert.deepEqual([composerPng.readUInt32BE(16), composerPng.readUInt32BE(20)], [720, 520]);
    const composer = await measureComposer(title);
    assert.deepEqual(
      {
        title: {
          height: composer.title?.height,
          padding: composer.title?.padding,
          color: composer.title?.color,
          font: composer.title?.font,
        },
        tabHeights: composer.tabs.map((tab) => tab?.height),
        body: {
          y: composer.body?.y,
          height: composer.body?.height,
          padding: composer.body?.padding,
          color: composer.body?.color,
          font: composer.body?.font,
        },
      },
      {
        title: {
          height: 24,
          padding: "4px 6px",
          color: "rgba(40, 60, 120, 0.9)",
          font: "14px VT323, monospace",
        },
        tabHeights: [20, 20],
        body: {
          y: 207,
          height: 323,
          padding: "4px 6px",
          color: "rgba(40, 60, 120, 0.9)",
          font: "14px VT323, monospace",
        },
      },
    );
    if (process.env.YORE_E2E_MEASURE === "1") {
      console.log(`COMPOSER ${JSON.stringify(composer)}`);
    }
    console.log(`SHOT ${composerShot}`);
    await title.fill("Retained Beacon proof");
    await body.fill("## Preview\n\nRenderer-owned WebView.");
    assert.deepEqual(errors, [], "editing composer");
    await win.getByText("Preview", { exact: true }).click();
    const frame = win.locator("iframe");
    await frame.waitFor();
    await page.waitForFunction((selector) => {
      const host = document.querySelector(selector);
      const iframe = window.__pcE2E?.root(host)?.querySelector("iframe");
      return Boolean(iframe?.srcdoc.includes("Renderer-owned WebView."));
    }, '.yore-window[app="beacon"]');
    assert.deepEqual(errors, [], "opening preview");
    await win.getByRole("button", { name: "Cancel", exact: true }).click();
    await title.waitFor({ state: "detached" });
    assert.deepEqual(errors, [], "closing composer");

    await win.evaluate((node) => {
      window.__retainedBeaconRoot = window.__pcE2E
        ?.root(node)
        ?.querySelector('[data-yore-recipe="window"]');
    });
    await win.locator(".yore-close").click();
    await win.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await page.evaluate(() => window.__retainedBeaconRoot?.isConnected), false);
    assert.deepEqual(errors, []);
    console.log("PASS retained Beacon search, splitters, composer WebView, and disposal");
  }
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
