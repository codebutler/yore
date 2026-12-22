// Real-input and visual-parity proof for the Tips migration in #950.
// Run against `python3 dev-server.py 8000`.

import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-tips.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

/** Poll the async VFS-backed preference; Playwright predicates are synchronous.
 * @param {boolean} expected */
async function waitForStartup(expected) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const actual = await page.evaluate(async () =>
      (await import("/apps/tips/store.ts")).isStartupEnabled(),
    );
    if (actual === expected) return;
    assert.ok(Date.now() < deadline, "Tips Startup preference did not persist");
    await page.waitForTimeout(50);
  }
}

try {
  const user = `Retained Tips ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("tips")),
  );

  const win = page.locator('.yore-window[app="tips"]');
  await win.getByText("Did You Know…", { exact: true }).waitFor();
  const next = win.getByRole("button", { name: "Next Tip", exact: true });
  const before = await win.evaluate(async (windowElement) => {
    const { tipsHere } = await import("/apps/tips/tips.ts");
    const root = window.__pcE2E?.root(windowElement);
    if (!root) throw new Error("Tips inspection root is unavailable");
    return tipsHere({ hasApp: () => true, yoreHome: true }).find((tip) =>
      root.textContent.includes(tip),
    );
  });
  assert.ok(before);
  await next.click();
  const tips = await page.evaluate(async () =>
    (await import("/apps/tips/tips.ts")).tipsHere({ hasApp: () => true, yoreHome: true }),
  );
  await page.waitForFunction(
    ({ selector, previous, tips }) => {
      const root = window.__pcE2E?.root(document.querySelector(selector));
      return tips.some((tip) => tip !== previous && (root?.textContent ?? "").includes(tip));
    },
    { selector: '.yore-window[app="tips"]', previous: before, tips },
  );
  const visual = await win.evaluate((windowElement) => {
    const root = window.__pcE2E?.root(windowElement);
    if (!root) throw new Error("Tips inspection root is unavailable");
    const icon = root.querySelector(".px-lightbulb");
    const close = [...root.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Close",
    );
    const actions = close?.parentElement;
    const footer = actions?.parentElement;
    const banner = icon?.parentElement;
    const iconRect = icon?.getBoundingClientRect();
    return {
      iconWidth: iconRect?.width ?? 0,
      iconHeight: iconRect?.height ?? 0,
      iconBackground: icon ? getComputedStyle(icon).backgroundColor : "",
      actionGap: actions ? getComputedStyle(actions).gap : "",
      bannerBorder: banner ? getComputedStyle(banner).borderRightWidth : "",
      footerBorder: footer ? getComputedStyle(footer).borderTopWidth : "",
    };
  });
  assert.ok(visual.iconWidth >= 40 && visual.iconHeight >= 40, JSON.stringify(visual));
  assert.notEqual(visual.iconBackground, "rgba(0, 0, 0, 0)");
  assert.equal(visual.actionGap, "8px");
  assert.equal(visual.bannerBorder, "1px");
  assert.equal(visual.footerBorder, "1px");

  const checkbox = win.getByRole("checkbox", { name: "Show Tips on StartUp" });
  await checkbox.check();
  await waitForStartup(true);
  await checkbox.uncheck();
  await waitForStartup(false);

  await win.screenshot({ path: `${out}/${shot}` });
  await win.getByRole("button", { name: "Close", exact: true }).click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("PASS Tips next action, labeled checkbox persistence, close lifecycle");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
