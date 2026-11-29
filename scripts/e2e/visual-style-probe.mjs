// Dump computed element geometry/styles for one application window.
// Used to compare a retained migration against a known-good server.

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import { chromium } from "playwright";

/** @param {string} name @param {string} fallback @returns {string} */
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1]
    ? (process.argv.at(index + 1) ?? fallback)
    : fallback;
};

const base = arg("url", "http://127.0.0.1:8000").replace(/\/$/, "");
const app = arg("app", "tasks");
const match = arg("match", "");
const limit = Number(arg("limit", "100"));
const settleMs = Number(arg("settle", "250"));
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-gpu"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
await page.addInitScript(installBrowserInspection);
await page.goto(`${base}/?user=Style%20Probe&welcome=0&saver=0`, {
  waitUntil: "domcontentloaded",
});
await page.evaluate(() => navigator.serviceWorker.ready);
if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
  await page.reload({ waitUntil: "domcontentloaded" });
}
// Playwright polls synchronously; an async predicate is immediately truthy.
// Wait for the composed shell before invoking the application registry.
await page.waitForSelector("#yore-taskbar", { timeout: 30_000 });

const freeze =
  "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}";
await page.addStyleTag({ content: freeze });
await page.evaluate(async (id) => {
  const registry = await import("/sdk/system/apps.ts");
  await registry.openApp(id);
}, app);
const windowLocator = page.locator(`.yore-window[app="${app}"]`).first();
await windowLocator.waitFor({ state: "visible" });
await windowLocator.evaluate((win, css) => {
  const root = window.__pcE2E?.root(win);
  if (!(root instanceof ShadowRoot)) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}, freeze);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(settleMs);

const result = await windowLocator.evaluate(
  (win, options) => {
    const { filter, limit: resultLimit } = options;
    const root = window.__pcE2E?.root(win);
    if (!root) throw new Error("window has no body root");
    /** @type {(keyof CSSStyleDeclaration)[]} */
    const fields = [
      "display",
      "position",
      "boxSizing",
      "flex",
      "flexDirection",
      "alignItems",
      "justifyContent",
      "width",
      "height",
      "minWidth",
      "minHeight",
      "padding",
      "margin",
      "gap",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "letterSpacing",
      "color",
      "backgroundColor",
      "border",
      "overflowX",
      "overflowY",
    ];
    const windowStyle = getComputedStyle(win);
    const windowRect = win.getBoundingClientRect();
    const elements = [...root.querySelectorAll("*")]
      .filter((element) => {
        if (element.tagName === "STYLE") return false;
        if (!filter) return true;
        return (
          element.matches(filter) ||
          element.textContent.trim().toLowerCase().includes(filter.toLowerCase())
        );
      })
      .slice(0, Number.isFinite(resultLimit) ? resultLimit : 100)
      .map((element, index) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const previous = element.previousElementSibling;
        const previousStyle = previous ? getComputedStyle(previous) : null;
        const previousRect = previous?.getBoundingClientRect();
        return {
          index,
          tag: element.tagName.toLowerCase(),
          recipe: element.getAttribute("data-yore-recipe"),
          className: element.className,
          text: element.childElementCount === 0 ? element.textContent.trim() : undefined,
          focused: root instanceof ShadowRoot && root.activeElement === element,
          previous:
            previous && previousStyle && previousRect
              ? {
                  tag: previous.tagName.toLowerCase(),
                  text: previous.textContent.trim(),
                  rect: {
                    x: Number(previousRect.x.toFixed(3)),
                    y: Number(previousRect.y.toFixed(3)),
                    width: Number(previousRect.width.toFixed(3)),
                    height: Number(previousRect.height.toFixed(3)),
                  },
                  fontFamily: previousStyle.fontFamily,
                  fontSize: previousStyle.fontSize,
                  lineHeight: previousStyle.lineHeight,
                  letterSpacing: previousStyle.letterSpacing,
                }
              : undefined,
          rect: {
            x: Number(rect.x.toFixed(3)),
            y: Number(rect.y.toFixed(3)),
            width: Number(rect.width.toFixed(3)),
            height: Number(rect.height.toFixed(3)),
          },
          style: Object.fromEntries(fields.map((field) => [field, style[field]])),
        };
      });
    return {
      window: {
        rect: {
          x: Number(windowRect.x.toFixed(3)),
          y: Number(windowRect.y.toFixed(3)),
          width: Number(windowRect.width.toFixed(3)),
          height: Number(windowRect.height.toFixed(3)),
        },
        transform: windowStyle.transform,
        zoom: windowStyle.zoom,
      },
      elements,
    };
  },
  { filter: match, limit },
);

console.log(JSON.stringify(result, null, 2));
await browser.close();
