// Public Bold API identity, inline prompt geometry, permission lifetime/
// persistence, lifecycle, relative typography, and visual proof.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1120, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Script Permission ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });

  assert.deepEqual(
    await page.evaluate(async () => {
      const toolkit = await import("/sdk/gui/toolkit.ts");
      return {
        constructorName: new toolkit.Text().style("bold").getStyle(),
        oldAliasPresent: "Bold" in toolkit,
      };
    }),
    { constructorName: "bold", oldAliasPresent: false },
  );

  const onceId = `permission-once-${Date.now().toString(36)}`;
  await page.evaluate((appId) => {
    window.__scriptPermissionReady = import("/sdk/system/scripting/internal/permissions.ts").then(
      (module) => {
        const gate = module.createScriptPermissionGate();
        window.__scriptPermissionOnceGate = gate;
        window.__scriptPermissionOnceResult = gate.check(appId, "launch", "Regression App").then(
          () => ({ allowed: true }),
          /** @param {unknown} error */
          (error) => ({
            allowed: false,
            code:
              error !== null && typeof error === "object" && "code" in error
                ? error.code
                : undefined,
          }),
        );
      },
    );
  }, onceId);

  const dialog = page.locator('.yore-window.yore-dialog[name="Script Permission"]');
  await dialog.getByText("Allow scripts to control", { exact: false }).waitFor({ timeout: 20_000 });
  await page.evaluate(() => window.__scriptPermissionReady);
  const appLabel = dialog.getByText("Regression App", { exact: true });
  await appLabel.waitFor();
  await page.waitForFunction(() => {
    const windowElement = document.querySelector(
      '.yore-window.yore-dialog[name="Script Permission"]',
    );
    return windowElement && Number.parseFloat(getComputedStyle(windowElement).opacity) >= 0.9;
  });
  await page.waitForTimeout(250);
  const promptState = await appLabel.evaluate((element) => {
    const parent = element.parentElement;
    const children = parent ? [...parent.children] : [];
    const tops = children.map((child) => child.getBoundingClientRect().top);
    return {
      tagName: element.tagName,
      fontWeight: getComputedStyle(element).fontWeight,
      text: parent?.textContent,
      sameLine: tops.length > 0 && Math.max(...tops) - Math.min(...tops) < 1,
    };
  });
  assert.equal(promptState.tagName, "SPAN");
  assert.ok(promptState.fontWeight === "bold" || promptState.fontWeight === "700");
  assert.equal(promptState.text, "Allow scripts to control “Regression App”?");
  assert.equal(promptState.sameLine, true);
  const note = dialog.getByText(
    "“Always” and “Never” are remembered — change them later in Security settings.",
    { exact: true },
  );
  const noteStyle = await note.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      fontSize: Number.parseFloat(style.fontSize),
      marginTop: style.marginTop,
      maxWidth: style.maxWidth,
    };
  });
  assert.ok(noteStyle.fontSize > 14 && noteStyle.fontSize < 15);
  assert.equal(noteStyle.marginTop, "8px");
  assert.equal(noteStyle.maxWidth, "340px");
  await dialog.screenshot({ path: `${out}/pc-950-retained-script-permission.png` });

  await dialog.getByRole("button", { name: "Once", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__scriptPermissionOnceResult), {
    allowed: true,
  });
  await dialog.waitFor({ state: "detached", timeout: 10_000 });

  const onceAgain = await page.evaluate(
    (appId) =>
      window.__scriptPermissionOnceGate?.check(appId, "quit", "Regression App").then(
        () => ({ allowed: true }),
        /** @param {unknown} error */
        (error) => ({
          allowed: false,
          code:
            error !== null && typeof error === "object" && "code" in error ? error.code : undefined,
        }),
      ),
    onceId,
  );
  assert.deepEqual(onceAgain, { allowed: true });
  assert.equal(await dialog.count(), 0);

  const neverId = `permission-never-${Date.now().toString(36)}`;
  await page.evaluate((appId) => {
    window.__scriptPermissionNeverReady =
      import("/sdk/system/scripting/internal/permissions.ts").then((module) => {
        const gate = module.createScriptPermissionGate();
        window.__scriptPermissionNeverGate = gate;
        window.__scriptPermissionNeverResult = gate.check(appId, "launch", "Denied App").then(
          () => ({ allowed: true }),
          /** @param {unknown} error */
          (error) => ({
            allowed: false,
            code:
              error !== null && typeof error === "object" && "code" in error
                ? error.code
                : undefined,
          }),
        );
      });
  }, neverId);
  await dialog.getByText("Denied App", { exact: true }).waitFor({ timeout: 20_000 });
  await page.evaluate(() => window.__scriptPermissionNeverReady);
  await dialog.getByRole("button", { name: "Never", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__scriptPermissionNeverResult), {
    allowed: false,
    code: "PERMISSION_DENIED",
  });
  await dialog.waitFor({ state: "detached", timeout: 10_000 });

  const neverAgain = await page.evaluate(
    (appId) =>
      window.__scriptPermissionNeverGate?.check(appId, "quit", "Denied App").then(
        () => ({ allowed: true }),
        /** @param {unknown} error */
        (error) => ({
          allowed: false,
          code:
            error !== null && typeof error === "object" && "code" in error ? error.code : undefined,
        }),
      ),
    neverId,
  );
  assert.deepEqual(neverAgain, { allowed: false, code: "PERMISSION_DENIED" });
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS retained script permission prompt, decisions, persistence, and lifecycle");
} finally {
  await browser.close();
}
