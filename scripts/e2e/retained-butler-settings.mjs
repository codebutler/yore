/** @import {Locator} from "playwright" */
/** @import {ButlerSettingsHandle} from "../../apps/butler/settings-view.ts" */
/** @import {mountToolkitWindow} from "../../sdk/system/windows/toolkit-app.ts" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Controls, cached-window lifecycle, and visual proof for B.U.T.L.E.R. Settings.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 920, height: 680 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
/** @param {Locator} button */
const activate = async (button) => {
  await button.focus();
  await page.keyboard.press("Enter");
};

try {
  const user = `Retained Butler Settings ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(
    async ({ reference }) => {
      const { mountToolkitWindow, onWindowClose } =
        await import("/sdk/system/windows/toolkit-app.ts");
      const { closeWindow, showWindowGroup } = await import("/sdk/system/windows.ts");
      const viewModule = reference
        ? await import("/apps/butler/view.ts")
        : await import("/apps/butler/settings-view.ts");
      if (
        !("buildButlerSettingsView" in viewModule) ||
        typeof viewModule.buildButlerSettingsView !== "function"
      )
        throw new Error("Butler Settings builder is unavailable in this revision");
      const build = viewModule.buildButlerSettingsView;
      /** @type {NonNullable<Window["__butlerSettingsProof"]>} */
      const proof = { calls: [], views: [] };
      window.__butlerSettingsProof = proof;
      window.__openButlerSettingsProof = async () => {
        /** @type {Awaited<ReturnType<typeof mountToolkitWindow<ButlerSettingsHandle>>>|undefined} */
        let result;
        result = await mountToolkitWindow(
          {
            app: "butler-settings-proof",
            title: "B.U.T.L.E.R. Settings",
            utility: true,
            noMinimize: true,
            noMaximize: true,
            noTaskButton: true,
            noResize: true,
            width: 320,
            height: 420,
          },
          (chrome) =>
            build(chrome, {
              modelOptions: [
                { value: "tiny", label: "Tiny Butler — 500 MB" },
                { value: "large", label: "Large Butler — 2.5 GB" },
              ],
              engineOptions: [
                { header: "Local voices" },
                { value: "sam", label: "SAM" },
                { value: "piper", label: "Piper", trailingIcon: "px-star-solid" },
              ],
              proactiveOptions: [
                { value: "off", label: "Off" },
                { value: "tray", label: "Tray attention only" },
                { value: "tips", label: "Tips (character)" },
              ],
              onModel: (value) => proof.calls.push(`model:${value}`),
              onTools: (value) => proof.calls.push(`tools:${String(value)}`),
              onEngine: (value) => proof.calls.push(`engine:${value}`),
              onVoice: (value) => proof.calls.push(`voice:${String(value)}`),
              onProactive: (value) => proof.calls.push(`proactive:${value}`),
              onProactiveVoice: (value) => proof.calls.push(`proactiveVoice:${String(value)}`),
              onResetDismissed: () => proof.calls.push("reset"),
              onClose: () => {
                if (!result) throw new Error("Butler Settings window is not initialized");
                void closeWindow(result.win);
              },
            }),
        );
        const view = result.value;
        if (!view) throw new Error("Butler Settings view was not mounted");
        view.handle.refresh({
          model: "large",
          tools: true,
          engine: "piper",
          voice: false,
          proactive: "tray",
          proactiveVoice: true,
        });
        proof.views.push(view);
        proof.current = view;
        proof.win = result.win;
        if (!reference)
          onWindowClose(result.win, () => {
            view.dispose();
          });
        showWindowGroup(result.win);
      };
      await window.__openButlerSettingsProof();
    },
    { reference: referenceOnly },
  );

  let settings = page.locator('.yore-window[app="butler-settings-proof"]');
  await settings.getByText("Model", { exact: true }).waitFor({ timeout: 30_000 });
  await settings.getByText("Proactive tips", { exact: true }).waitFor();
  await settings.getByRole("button", { name: "Done", exact: true }).waitFor();
  await page.waitForTimeout(400);
  const shot = `${out}/pc-950-butler-settings-${referenceOnly ? "before" : "after"}.png`;
  await settings.screenshot({ path: shot });

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS B.U.T.L.E.R. Settings reference render");
    console.log(`SHOT ${shot}`);
  } else {
    const doneGeometry = await settings
      .getByRole("button", { name: "Done", exact: true })
      .evaluate((button) => {
        const footer = button.parentElement;
        const spacer = button.previousElementSibling;
        if (!footer || !spacer) return null;
        const footerRect = footer.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const spacerStyle = getComputedStyle(spacer);
        return {
          footerRight: footerRect.right,
          buttonRight: buttonRect.right,
          spacerWidth: spacer.getBoundingClientRect().width,
          spacerFlex: spacerStyle.flex,
        };
      });
    assert.ok(doneGeometry, "Done footer should contain its public Spacer");
    assert.ok(Math.abs(doneGeometry.footerRight - doneGeometry.buttonRight) <= 1);
    assert.ok(doneGeometry.spacerWidth > 100);
    assert.equal(doneGeometry.spacerFlex, "1 1 auto");

    await settings.evaluate((windowElement) => {
      window.__retainedButlerSettingsRoot = window.__pcE2E?.root(windowElement);
    });
    assert.equal(await page.evaluate(() => Boolean(window.__retainedButlerSettingsRoot)), true);

    const selects = settings.getByRole("combobox");
    const checks = settings.getByRole("checkbox");
    assert.equal(await selects.count(), 3);
    assert.equal(await checks.count(), 3);
    assert.deepEqual(
      await selects.evaluateAll((items) =>
        items.map((item) => {
          if (!(item instanceof HTMLSelectElement))
            throw new Error("Butler selector is not a select element");
          return item.value;
        }),
      ),
      ["large", "piper", "tray"],
    );
    assert.deepEqual(
      await checks.evaluateAll((items) =>
        items.map((item) => {
          if (!(item instanceof HTMLInputElement))
            throw new Error("Butler checkbox is not an input");
          return item.checked;
        }),
      ),
      [true, false, true],
    );
    await checks.nth(0).click();
    await checks.nth(1).click();
    await checks.nth(2).click();
    await selects.nth(0).selectOption("tiny");
    await selects.nth(1).selectOption("sam");
    await selects.nth(2).selectOption("tips");
    assert.deepEqual(
      await checks.evaluateAll((items) =>
        items.map((item) => {
          if (!(item instanceof HTMLInputElement))
            throw new Error("Butler checkbox is not an input");
          return item.checked;
        }),
      ),
      [false, true, false],
    );
    await activate(settings.getByRole("button", { name: "Reset dismissed tips", exact: true }));
    assert.deepEqual(await page.evaluate(() => window.__butlerSettingsProof?.calls), [
      "tools:false",
      "voice:true",
      "proactiveVoice:false",
      "model:tiny",
      "engine:sam",
      "proactive:tips",
      "reset",
    ]);

    await activate(settings.getByRole("button", { name: "Done", exact: true }));
    await settings.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual(
      await page.evaluate(() => ({
        connected: window.__retainedButlerSettingsRoot?.isConnected,
        lifecycle: window.__butlerSettingsProof?.views.at(0)?.handle.root.lifecycle,
      })),
      { connected: false, lifecycle: "disposed" },
    );

    await page.evaluate(() => {
      const open = window.__openButlerSettingsProof;
      if (!open) throw new Error("Butler Settings opener is unavailable");
      return open();
    });
    settings = page.locator('.yore-window[app="butler-settings-proof"]');
    await settings.getByRole("button", { name: "Done", exact: true }).waitFor();
    assert.equal(
      await settings.evaluate(
        (windowElement) =>
          window.__pcE2E?.root(windowElement) === window.__retainedButlerSettingsRoot,
      ),
      false,
    );
    await settings.locator(".yore-close").click();
    await settings.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(
      await page.evaluate(() => window.__butlerSettingsProof?.views.at(1)?.handle.root.lifecycle),
      "disposed",
    );

    assert.deepEqual(errors, []);
    console.log("PASS retained B.U.T.L.E.R. Settings controls, callbacks, reopen, and disposal");
    console.log(`SHOT ${shot}`);
  }
} finally {
  await browser.close();
}
