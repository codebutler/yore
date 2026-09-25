// Browser acceptance coverage for the YoreUI DOM-public-API removal plan.
//
// Run against the repository dev server (which supplies the required
// COOP/COEP + no-cache headers):
//   python3 dev-server.py 8000
//   bun scripts/e2e/yoreui-dom-public-api-removal.mjs

// This deliberately drives the public, semantic APIs in page code. DOM reads
// below are assertions made by the external test driver, not app call sites.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const ONLY = process.env.YORE_E2E_ONLY || "";
const results = [];
const pageErrors = [];

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.setDefaultTimeout(12_000);
page.on("pageerror", (error) => pageErrors.push(String(error?.stack || error?.message || error)));
await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  } catch {}
});

async function step(name, fn) {
  if (ONLY && !name.toLowerCase().includes(ONLY.toLowerCase())) return;
  await fn();
  results.push(name);
  console.log(`PASS ${name}`);
}

async function waitForDesktop() {
  await page.goto(`${BASE}/?user=YoreUI%20E2E&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { state: "visible", timeout: 20_000 });
  await page.waitForFunction(
    async () => {
      try {
        const registry = await import("/sdk/system/apps.ts");
        return registry.appsByKind("app").length > 0;
      } catch {
        return false;
      }
    },
    null,
    { timeout: 20_000 },
  );
  await page.evaluate(() => document.fonts.ready);
}

function menuRows() {
  return page.locator('.yore-surface[role="menu"]');
}

try {
  await waitForDesktop();

  await step("menu keyboard, lazy submenu, disabled/radio/keepOpen", async () => {
    await page.evaluate(async () => {
      const { openMenu } = await import("/sdk/gui/menu.ts");
      window.__yoreMenuProbe = { actions: [], closes: 0 };
      window.__yoreMenuKeys = [];
      const keyboard = (
        await import("/sdk/system/environment/internal/ui-environment.ts")
      ).desktopEnvironment().services.keyboard;
      const push = keyboard.push;
      let registration = 0;
      keyboard.push = (name, handler) => {
        const id = ++registration;
        window.__yoreMenuKeys.push({ register: id, name });
        const off = push(name, (event) => {
          const result = handler(event);
          window.__yoreMenuKeys.push({ id, key: event.key, kind: event.kind, result });
          return result;
        });
        return () => {
          window.__yoreMenuKeys.push({ remove: id });
          off();
        };
      };
      openMenu(
        {
          x: 180,
          y: 150,
          onClose: () => window.__yoreMenuProbe.closes++,
          items: [
            { label: "Alpha", action: () => window.__yoreMenuProbe.actions.push("alpha") },
            {
              label: "Disabled",
              disabled: true,
              action: () => window.__yoreMenuProbe.actions.push("disabled"),
            },
            {
              label: "Lazy",
              items: async () => [
                { label: "Child", action: () => window.__yoreMenuProbe.actions.push("child") },
              ],
            },
            {
              label: "Radio A",
              current: true,
              indicator: "radio",
              radioGroup: "mode",
              keepOpen: true,
              action: () => window.__yoreMenuProbe.actions.push("radio-a"),
            },
            {
              label: "Radio B",
              indicator: "radio",
              radioGroup: "mode",
              keepOpen: true,
              action: () => window.__yoreMenuProbe.actions.push("radio-b"),
            },
            {
              label: "Keep",
              keepOpen: true,
              action: () => window.__yoreMenuProbe.actions.push("keep"),
            },
            { label: "Zulu", action: () => window.__yoreMenuProbe.actions.push("zulu") },
          ],
        },
        (await import("/sdk/system/environment/internal/ui-environment.ts")).desktopEnvironment(),
      );
    });
    await menuRows().first().waitFor({ state: "visible" });

    // Current radio is the initial keyboard selection; Home/End prove the
    // absorbed navigation policy, and disabled never enters the key rows.
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () => document.querySelectorAll('.yore-surface[role="menu"]').length === 2,
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelectorAll('.yore-surface[role="menu"]').length === 0,
    );
    assert.deepEqual(await page.evaluate(() => window.__yoreMenuProbe.actions), ["child"]);

    await page.evaluate(async () => {
      const { openMenu } = await import("/sdk/gui/menu.ts");
      openMenu(
        {
          x: 180,
          y: 150,
          items: [
            {
              label: "Radio A",
              current: true,
              indicator: "radio",
              radioGroup: "mode",
              keepOpen: true,
              action: () => window.__yoreMenuProbe.actions.push("radio-a"),
            },
            {
              label: "Radio B",
              indicator: "radio",
              radioGroup: "mode",
              keepOpen: true,
              action: () => window.__yoreMenuProbe.actions.push("radio-b"),
            },
            {
              label: "Keep",
              keepOpen: true,
              action: () => window.__yoreMenuProbe.actions.push("keep"),
            },
            { label: "Zulu", action: () => window.__yoreMenuProbe.actions.push("zulu") },
          ],
        },
        (await import("/sdk/system/environment/internal/ui-environment.ts")).desktopEnvironment(),
      );
    });
    await menuRows().first().waitFor({ state: "visible" });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal(await menuRows().count(), 1, "radio keepOpen should retain the menu");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    assert.equal(await menuRows().count(), 1, "command keepOpen should retain the menu");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelectorAll('.yore-surface[role="menu"]').length === 0,
    );
    assert.deepEqual(await page.evaluate(() => window.__yoreMenuProbe.actions), [
      "child",
      "radio-b",
      "keep",
      "zulu",
    ]);
  });

  await step("popover placement, Escape/outside dismissal, one-time disposal", async () => {
    await page.evaluate(async () => {
      const { Box, openPopover } = await import("/sdk/gui/toolkit.ts");
      window.__yorePopoverProbe = { dismisses: 0, disposes: 0 };
      class Probe extends Box {
        dispose() {
          window.__yorePopoverProbe.disposes++;
          super.dispose();
        }
      }
      window.__yorePopoverHandle = openPopover(
        {
          anchor: {
            left: innerWidth - 12,
            right: innerWidth - 4,
            top: innerHeight - 12,
            bottom: innerHeight - 4,
          },
          placement: "bottom-end",
          content: new Probe().w(180).h(90).text("Popover probe"),
          onDismiss: () => window.__yorePopoverProbe.dismisses++,
        },
        (await import("/sdk/system/environment/internal/ui-environment.ts")).desktopEnvironment(),
      );
    });
    const popover = page.locator(".yore-popup").filter({ hasText: "Popover probe" });
    await popover.waitFor({ state: "visible" });
    const rect = await popover.boundingBox();
    assert.ok(rect && rect.x >= 8 && rect.y >= 8);
    assert.ok(rect.x + rect.width <= 1272 && rect.y + rect.height <= 852);
    await page.keyboard.press("Escape");
    await popover.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.__yorePopoverProbe), {
      dismisses: 1,
      disposes: 1,
    });

    await page.evaluate(async () => {
      const { Box, openPopover } = await import("/sdk/gui/toolkit.ts");
      openPopover(
        {
          anchor: { left: 300, right: 340, top: 200, bottom: 220 },
          content: new Box().text("Outside probe"),
          onDismiss: () => window.__yorePopoverProbe.dismisses++,
        },
        (await import("/sdk/system/environment/internal/ui-environment.ts")).desktopEnvironment(),
      );
    });
    const outside = page.locator(".yore-popup").filter({ hasText: "Outside probe" });
    await outside.waitFor({ state: "visible" });
    await page.mouse.click(5, 5);
    await outside.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__yorePopoverProbe.dismisses), 2);
  });

  await step(
    "semantic window and taskbar centering, drag, resize, minimize/maximize/close",
    async () => {
      await page.evaluate(async () => {
        const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
        const { Box } = await import("/sdk/gui/toolkit.ts");
        const { showWindowGroup } = await import("/sdk/system/windows.ts");
        const { win } = await mountToolkitWindow(
          { app: "yore-e2e", title: "Semantic Window", width: 420, height: 300 },
          (appWindow) => appWindow.child(new Box().text("Semantic body")),
        );
        win.setGeometry({ left: 250, top: 160, width: 420, height: 300 });
        win.setIcon("px-calculator");
        showWindowGroup(win);
        window.__yoreWindowProbe = win;
      });
      const win = page.locator('.yore-window[app="yore-e2e"]');
      await win.waitFor({ state: "visible" });
      await win.getByText("Semantic body").waitFor({ state: "visible" });
      await page.locator("#yore-quick-launch [aria-label]").first().waitFor({ state: "visible" });
      const taskbarGeometry = await page.evaluate(() => {
        const bar = document.querySelector("#yore-taskbar");
        if (!bar) return null;
        const barRect = bar.getBoundingClientRect();
        const center = barRect.top + barRect.height / 2;
        const startButton = document.querySelector("#yore-start-button");
        const startStyle = startButton ? getComputedStyle(startButton) : null;
        const visible = (node) => node.getBoundingClientRect().width > 0;
        const describe = (node) => {
          const rect = node.getBoundingClientRect();
          return { height: rect.height, centerDelta: rect.top + rect.height / 2 - center };
        };
        return {
          barHeight: barRect.height,
          startBackground: startStyle
            ? {
                color: startStyle.backgroundColor,
                image: startStyle.backgroundImage,
              }
            : null,
          startGlyphs: [...document.querySelectorAll("#yore-start-button .px-icon")]
            .filter(visible)
            .map(describe),
          quickGlyphs: [...document.querySelectorAll("#yore-quick-launch .px-icon")]
            .filter(visible)
            .map(describe),
          taskButtons: [...document.querySelectorAll('#yore-tasks [id^="yore-task-button-"]')]
            .filter(visible)
            .map(describe),
          taskGlyphs: [
            ...document.querySelectorAll('#yore-tasks [id^="yore-task-button-"] .px-icon'),
          ]
            .filter(visible)
            .map(describe),
        };
      });
      assert.ok(taskbarGeometry);
      assert.equal(taskbarGeometry.barHeight, 28);
      assert.ok(taskbarGeometry.startBackground);
      assert.notEqual(
        taskbarGeometry.startBackground.color,
        "rgba(0, 0, 0, 0)",
        `Start button lost its resting background: ${JSON.stringify(taskbarGeometry)}`,
      );
      assert.notEqual(
        taskbarGeometry.startBackground.image,
        "none",
        `Start button lost its resting tint: ${JSON.stringify(taskbarGeometry)}`,
      );
      assert.equal(taskbarGeometry.startGlyphs.length, 1);
      assert.ok(taskbarGeometry.quickGlyphs.length > 0);
      assert.ok(taskbarGeometry.taskButtons.length > 0);
      assert.ok(taskbarGeometry.taskGlyphs.length > 0);
      assert.ok(
        taskbarGeometry.startGlyphs.every(
          ({ height, centerDelta }) =>
            Math.abs(height - 16) < 0.1 && Math.abs(centerDelta - 0.5) < 0.1,
        ),
        `Start button glyph changed size or vertical center: ${JSON.stringify(taskbarGeometry)}`,
      );
      assert.ok(
        taskbarGeometry.quickGlyphs.every(
          ({ height, centerDelta }) =>
            Math.abs(height - 16) < 0.1 && Math.abs(centerDelta - 0.5) < 0.1,
        ),
        `Quick Launch glyphs changed size or vertical center: ${JSON.stringify(taskbarGeometry)}`,
      );
      assert.ok(
        taskbarGeometry.taskButtons.every(
          ({ height, centerDelta }) =>
            Math.abs(height - 23) < 0.1 && Math.abs(centerDelta - 0.5) < 0.1,
        ),
        `window buttons changed height or vertical center: ${JSON.stringify(taskbarGeometry)}`,
      );
      assert.ok(
        taskbarGeometry.taskGlyphs.every(
          ({ height, centerDelta }) =>
            Math.abs(height - 14) < 0.1 && Math.abs(centerDelta - 0.5) < 0.1,
        ),
        `window-button glyphs changed size or vertical center: ${JSON.stringify(taskbarGeometry)}`,
      );
      const beforeDrag = await win.boundingBox();
      const titlebar = win.locator(".yore-titlebar");
      const tb = await titlebar.boundingBox();
      assert.ok(beforeDrag && tb);
      await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
      await page.mouse.down();
      await page.mouse.move(tb.x + tb.width / 2 + 64, tb.y + tb.height / 2 + 40, { steps: 6 });
      await page.mouse.up();
      const afterDrag = await win.boundingBox();
      assert.ok(afterDrag && afterDrag.x > beforeDrag.x + 40 && afterDrag.y > beforeDrag.y + 20);

      const grip = win.locator(".yore-resize");
      const gr = await grip.boundingBox();
      assert.ok(gr);
      await page.mouse.move(gr.x + gr.width / 2, gr.y + gr.height / 2);
      await page.mouse.down();
      await page.mouse.move(gr.x + gr.width / 2 + 56, gr.y + gr.height / 2 + 32, { steps: 6 });
      await page.mouse.up();
      const afterResize = await win.boundingBox();
      assert.ok(
        afterResize &&
          afterResize.width > afterDrag.width + 30 &&
          afterResize.height > afterDrag.height + 15,
      );

      await page.evaluate(async () => {
        const { minimizeWindow } = await import("/sdk/system/windows.ts");
        minimizeWindow(window.__yoreWindowProbe);
      });
      await page.waitForFunction(() =>
        document.querySelector('.yore-window[app="yore-e2e"]')?.classList.contains("minimized"),
      );
      await page.evaluate(async () => {
        const { restoreWindow } = await import("/sdk/system/windows.ts");
        restoreWindow(window.__yoreWindowProbe);
      });
      await page.waitForFunction(
        () =>
          !document.querySelector('.yore-window[app="yore-e2e"]')?.classList.contains("minimized"),
      );

      const floating = await win.boundingBox();
      await page.evaluate(async () => {
        const { maximizeWindow } = await import("/sdk/system/windows.ts");
        maximizeWindow(window.__yoreWindowProbe);
      });
      await page.waitForFunction(() =>
        document.querySelector('.yore-window[app="yore-e2e"]')?.classList.contains("maximized"),
      );
      const maximized = await win.boundingBox();
      assert.ok(floating && maximized && maximized.width > floating.width);
      await page.evaluate(async () => {
        const { unmaximizeWindow } = await import("/sdk/system/windows.ts");
        unmaximizeWindow(window.__yoreWindowProbe);
      });
      await page.waitForFunction(
        () =>
          !document.querySelector('.yore-window[app="yore-e2e"]')?.classList.contains("maximized"),
      );
      const restored = await win.boundingBox();
      assert.ok(restored && Math.abs(restored.width - floating.width) < 3);
      await page.waitForFunction(
        () =>
          !document.querySelector('.yore-window[app="yore-e2e"]')?.hasAttribute("data-animating"),
      );

      const closed = await page.evaluate(async () => {
        const { closeWindow } = await import("/sdk/system/windows.ts");
        return closeWindow(window.__yoreWindowProbe);
      });
      assert.equal(closed, true);
      await win.waitFor({ state: "detached" });
    },
  );

  await step("Butler prompt icon preserves main geometry", async () => {
    await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("butler"));
    const butler = page.locator('.yore-window[app="butler"]');
    await butler.waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const win = document.querySelector('.yore-window[app="butler"]');
      if (!win) return false;
      const transform = getComputedStyle(win).transform;
      return transform === "none" || transform === "matrix(1, 0, 0, 1, 0, 0)";
    });
    const promptIcon = butler.locator(".px-icon.px-chevron-right");
    await promptIcon.waitFor({ state: "visible" });
    const promptGeometry = await promptIcon.evaluate((icon) => {
      const host = icon.parentElement;
      if (!host) throw new Error("Butler prompt icon has no text-run parent");
      const iconStyle = getComputedStyle(icon);
      const iconRect = icon.getBoundingClientRect();
      const hostStyle = getComputedStyle(host);
      const hostRect = host.getBoundingClientRect();
      return {
        iconWidth: iconStyle.width,
        iconHeight: iconStyle.height,
        iconColor: iconStyle.color,
        width: iconRect.width,
        height: iconRect.height,
        promptWidth: hostRect.width,
        promptHeight: hostRect.height,
        promptColor: hostStyle.color,
      };
    });
    assert.equal(promptGeometry.iconWidth, "14px");
    assert.equal(promptGeometry.iconHeight, "14px");
    assert.ok(Math.abs(promptGeometry.width - 14) < 0.1);
    assert.ok(Math.abs(promptGeometry.height - 14) < 0.1);
    assert.ok(Math.abs(promptGeometry.promptWidth - 14) < 0.1);
    assert.ok(Math.abs(promptGeometry.promptHeight - 15.25) < 0.1);
    assert.equal(promptGeometry.iconColor, "rgba(40, 60, 120, 0.7)");
    assert.equal(promptGeometry.promptColor, "rgba(40, 60, 120, 0.7)");
    await page.evaluate(async () => (await import("/sdk/system/apps.ts")).quitApp("butler"));
    await butler.waitFor({ state: "detached" });
  });

  await step("dialog widget ownership and Start Menu keyboard parity", async () => {
    await page.evaluate(async () => {
      const { Box } = await import("/sdk/gui/toolkit.ts");
      const { customDialog } = await import("/sdk/system/dialog.ts");
      window.__yoreDialogProbe = { disposes: 0, result: null };
      class Probe extends Box {
        dispose() {
          window.__yoreDialogProbe.disposes++;
          super.dispose();
        }
      }
      customDialog({
        title: "Widget Dialog",
        body: new Probe().text("Owned dialog widget"),
        okLabel: "Accept",
      }).then((result) => (window.__yoreDialogProbe.result = result));
    });
    const dialog = page.locator('.yore-window.yore-dialog[name="Widget Dialog"]');
    await dialog.waitFor({ state: "visible" });
    await dialog.getByRole("button", { name: "Accept" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(
      () => window.__yoreDialogProbe.result === true && window.__yoreDialogProbe.disposes === 1,
    );
    assert.deepEqual(await page.evaluate(() => window.__yoreDialogProbe), {
      disposes: 1,
      result: true,
    });

    await page.locator("#yore-start-button").click();
    const start = page.locator("#yore-start-menu");
    await start.waitFor({ state: "visible" });
    const geometry = await start.evaluate((host) => {
      const content = host.firstElementChild;
      const sidebarText = content?.firstElementChild?.querySelector("span");
      const list = content?.lastElementChild;
      const sideRect = sidebarText?.getBoundingClientRect();
      return {
        rowHeights: list
          ? [...list.children]
              .map((row) => row.getBoundingClientRect().height)
              .filter((height) => height > 1)
          : [],
        sidebar: sideRect ? { width: sideRect.width, height: sideRect.height } : null,
        iconBoxes: list
          ? [...list.querySelectorAll(".yore-glyph")].map((icon) => {
              const rect = icon.getBoundingClientRect();
              return { width: rect.width, height: rect.height };
            })
          : [],
        paintedIconCount: list
          ? list.querySelectorAll(
              ".yore-glyph > .px-icon, .yore-glyph > img, .yore-glyph > .yore-glyph-inside",
            ).length
          : 0,
      };
    });
    assert.ok(geometry.rowHeights.length > 10);
    assert.ok(
      geometry.rowHeights.every((height) => Math.abs(height - 24) < 0.5),
      `desktop Start Menu rows changed height: ${geometry.rowHeights.join(", ")}`,
    );
    assert.ok(
      geometry.sidebar && geometry.sidebar.height > geometry.sidebar.width,
      `Start Menu sidebar text is not vertical: ${JSON.stringify(geometry.sidebar)}`,
    );
    assert.ok(geometry.iconBoxes.length > 10);
    assert.equal(geometry.paintedIconCount, geometry.iconBoxes.length);
    assert.ok(
      geometry.iconBoxes.every(
        ({ width, height }) => Math.abs(width - 16) < 0.5 && Math.abs(height - 16) < 0.5,
      ),
      `desktop Start Menu icon boxes changed size: ${JSON.stringify(geometry.iconBoxes)}`,
    );
    // Its keyboard broker is loaded lazily after the async VFS-backed menu
    // construction; visible layout can precede that registration by a turn.
    await page.waitForTimeout(100);
    await page.keyboard.press("End");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await start.waitFor({ state: "detached" });
  });

  await step("desktop switcher preserves legacy cell colors", async () => {
    const cells = page.locator('#yore-desktop-buzz [role="radio"]');
    await cells.first().waitFor({ state: "visible" });
    assert.equal(await cells.count(), 4);
    const colors = await cells.evaluateAll((items) =>
      items.map((item) => ({
        checked: item.getAttribute("aria-checked"),
        background: getComputedStyle(item).backgroundColor,
      })),
    );
    assert.deepEqual(colors, [
      { checked: "true", background: "rgba(40, 70, 140, 0.95)" },
      { checked: "false", background: "rgba(40, 60, 120, 0.25)" },
      { checked: "false", background: "rgba(40, 60, 120, 0.25)" },
      { checked: "false", background: "rgba(40, 60, 120, 0.25)" },
    ]);
    await cells.first().hover();
    assert.equal(
      await cells.first().evaluate((item) => getComputedStyle(item).backgroundColor),
      "rgb(40, 70, 140)",
    );
    await cells.nth(1).focus();
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () =>
        document
          .querySelectorAll('#yore-desktop-buzz [role="radio"]')[1]
          ?.getAttribute("aria-checked") === "true",
    );
    assert.equal(
      await cells.nth(1).evaluate((item) => getComputedStyle(item).backgroundColor),
      "rgba(40, 70, 140, 0.95)",
    );
    await cells.first().click();
  });

  await step("mobile Start Menu submenu isolates Quick Launch", async () => {
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const mobileErrors = [];
    mobile.on("pageerror", (error) => mobileErrors.push(String(error?.message || error)));
    try {
      await mobile.addInitScript(() => {
        localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
      });
      await mobile.goto(
        `${BASE}/?user=YoreUI%20Mobile%20E2E&saver=0&welcome=0&mocknet=1&mobile=1`,
        { waitUntil: "domcontentloaded" },
      );
      await mobile.locator("#yore-start-button").waitFor({ state: "visible", timeout: 20_000 });
      await mobile.locator("#yore-start-button").click();
      await mobile.locator("#yore-start-menu").waitFor({ state: "visible" });
      await mobile.getByText("Accessories", { exact: true }).click();
      await mobile.waitForFunction(() => {
        const quickLaunch = document.querySelector("#yore-quick-launch");
        return quickLaunch && getComputedStyle(quickLaunch).display === "none";
      });
      await mobile.keyboard.press("Escape");
      await mobile.waitForFunction(() => {
        const quickLaunch = document.querySelector("#yore-quick-launch");
        return quickLaunch && getComputedStyle(quickLaunch).display !== "none";
      });
      assert.equal(await mobile.locator("#yore-start-menu").count(), 1);
      assert.deepEqual(mobileErrors, []);
    } finally {
      await mobile.close();
    }
  });

  await step("listbox outside-dismissal veto and retained row lifecycle", async () => {
    await page.evaluate(async () => {
      const { Box, openListbox } = await import("/sdk/gui/toolkit.ts");
      window.__yoreListboxProbe = { activated: [], dismissed: 0 };
      const handle = openListbox(
        {
          anchor: { left: 220, right: 420, top: 260, bottom: 290 },
          placement: "bottom-start",
          matchWidth: true,
          renderRow: (item) => new Box().padX(6).padY(6).text(item),
          onActivate: (item) => window.__yoreListboxProbe.activated.push(item),
          canDismissOutside: ({ x }) => x > 50,
          onDismiss: () => window.__yoreListboxProbe.dismissed++,
        },
        (await import("/sdk/system/environment/internal/ui-environment.ts")).desktopEnvironment(),
      );
      handle.setItems(["First suggestion", "Second suggestion"]);
      handle.setHighlight(1);
      window.__yoreListboxHandle = handle;
    });
    const listbox = page.getByRole("listbox").filter({ hasText: "First suggestion" }).last();
    await listbox.waitFor({ state: "visible" });
    await listbox.getByText("First suggestion").click();
    assert.deepEqual(await page.evaluate(() => window.__yoreListboxProbe.activated), [
      "First suggestion",
    ]);
    await page.mouse.click(5, 5);
    assert.equal(await listbox.count(), 1, "value-only veto should retain the listbox");
    await page.mouse.click(1000, 50);
    await listbox.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__yoreListboxProbe.dismissed), 1);
  });

  await step("Quick Look, shortcut help, and Gecko popup hosts", async () => {
    await page.evaluate(async () => {
      const vfs = await import("/sdk/system/files.ts");
      const quickLook = await import("/shell/file-manager/quick-look.ts");
      await quickLook.openQuickLook(await vfs.stat("/Home/Documents"));
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".yore-surface")].some((host) =>
        host.shadowRoot?.textContent?.includes("Documents"),
      ),
    );
    await page.evaluate(() => {
      const host = [...document.querySelectorAll(".yore-surface")].find((candidate) =>
        candidate.shadowRoot?.textContent?.includes("Documents"),
      );
      host?.setAttribute("data-yore-e2e", "quick-look");
    });
    const quickLook = page.locator('.yore-surface[data-yore-e2e="quick-look"]');
    await quickLook.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await quickLook.waitFor({ state: "detached" });

    await page.evaluate(async () => (await import("/shell/window-shortcuts.ts")).toggleHelp());
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".yore-surface")].some((host) =>
        host.shadowRoot?.textContent?.includes("KEYBOARD SHORTCUTS"),
      ),
    );
    await page.evaluate(() => {
      const host = [...document.querySelectorAll(".yore-surface")].find((candidate) =>
        candidate.shadowRoot?.textContent?.includes("KEYBOARD SHORTCUTS"),
      );
      host?.setAttribute("data-yore-e2e", "shortcut-help");
    });
    const help = page.locator('.yore-surface[data-yore-e2e="shortcut-help"]');
    await help.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "detached" });

    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 300;
      Object.assign(canvas.style, {
        position: "fixed",
        left: "100px",
        top: "100px",
        width: "400px",
        height: "300px",
      });
      document.body.appendChild(canvas);
      window.__yoreGeckoProbe = { rollups: 0 };
      const { createPopupHost } = await import("/sdk/platform/vendors/gecko-popup-host.ts");
      const host = createPopupHost({
        canvas,
        engineSize: () => ({ w: 400, h: 300 }),
        engine: () => ({ rollup: () => window.__yoreGeckoProbe.rollups++ }),
      });
      host.sync([
        {
          id: 7,
          x: 20,
          y: 30,
          w: 24,
          h: 16,
          pixels: new Uint8Array(24 * 16 * 4).fill(180),
        },
      ]);
      window.__yoreGeckoHost = host;
      window.__yoreGeckoCanvas = canvas;
    });
    const geckoPopup = page.locator('body > div[style*="z-index: 110000"] > canvas').last();
    await geckoPopup.waitFor({ state: "visible" });
    const popupRect = await geckoPopup.boundingBox();
    assert.ok(popupRect && popupRect.x >= 100 && popupRect.y >= 100);
    await page.mouse.click(900, 80);
    await page.waitForFunction(() => window.__yoreGeckoProbe.rollups === 1);
    await geckoPopup.waitFor({ state: "detached" });
    await page.evaluate(() => {
      window.__yoreGeckoHost.destroy();
      window.__yoreGeckoCanvas.remove();
    });
  });

  await step("Run, Properties, Network, Filer path, and parented sheet flows", async () => {
    await page.evaluate(async () => (await import("/shell/run-dialog.ts")).openRunDialog("te"));
    const run = page.locator('.yore-window[app="run"]');
    await run.waitFor({ state: "visible" });
    await run.locator("input").fill("te");
    const suggestions = page
      .getByRole("listbox")
      .filter({ hasText: /Text|Terminal/ })
      .last();
    await suggestions.waitFor({ state: "visible" });
    const inputRect = await run.locator("input").boundingBox();
    assert.ok(inputRect);
    await page.mouse.click(inputRect.x + inputRect.width / 2, inputRect.y + inputRect.height / 2);
    assert.equal(await suggestions.count(), 1, "Run owns clicks inside its window");
    await page.mouse.click(1100, 100);
    await suggestions.waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await run.waitFor({ state: "detached" });

    await page.evaluate(async () => {
      window.__yoreLogOffDone = false;
      (await import("/shell/boot-session.ts"))
        .showLogOffDialog()
        .then(() => (window.__yoreLogOffDone = true));
    });
    const logOff = page.locator('.yore-window[name="Log Off Yore"]');
    await logOff.waitFor({ state: "visible" });
    await logOff.getByRole("button", { name: "Cancel" }).click();
    await logOff.waitFor({ state: "detached" });
    await page.waitForFunction(() => window.__yoreLogOffDone === true);

    await page.evaluate(async () => {
      const vfs = await import("/sdk/system/files.ts");
      await (
        await import("/shell/file-manager/properties-window.ts")
      ).showProperties(await vfs.stat("/Home/Documents"));
      await (await import("/shell/tray/yorenet.ts")).openNetworkStatus();
      await (await import("/sdk/system/apps.ts")).openApp("filer");
    });
    const properties = page.locator('.yore-window[app="properties"]');
    const network = page.locator('.yore-window[app="network"]');
    const filer = page.locator('.yore-window[app="filer"]');
    await properties.waitFor({ state: "visible" });
    await network.waitFor({ state: "visible" });
    await filer.waitFor({ state: "visible" });
    assert.ok(await filer.getByText(/Home|Computer/).count(), "Filer path UI should mount");
    if (pageErrors.length) {
      throw new Error(`system flow page error: ${pageErrors.join(" | ")}`);
    }

    await page.evaluate(async () => {
      const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
      const { Box } = await import("/sdk/gui/toolkit.ts");
      const { showWindowGroup } = await import("/sdk/system/windows.ts");
      const { customDialog } = await import("/sdk/system/dialog.ts");
      const { win } = await mountToolkitWindow(
        { app: "yore-sheet-parent", title: "Sheet Parent", width: 440, height: 300 },
        (appWindow) => appWindow.child(new Box().text("Parent body")),
      );
      showWindowGroup(win);
      window.__yoreSheetParent = win;
      window.__yoreSheetResult = null;
      customDialog({
        title: "Attached Sheet",
        body: new Box().text("Sheet body"),
        parent: win,
      }).then((result) => (window.__yoreSheetResult = result));
    });
    const parent = page.locator('.yore-window[app="yore-sheet-parent"]');
    const sheet = page.locator('.yore-window.yore-dialog-sheet[name="Attached Sheet"]');
    await sheet.waitFor({ state: "visible" });
    assert.equal(await parent.locator(".yore-window-body").getAttribute("inert"), "");
    await sheet.getByRole("button", { name: "OK" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.equal(await parent.locator(".yore-window-body").getAttribute("inert"), null);

    await page.evaluate(async () => {
      const { closeWindow } = await import("/sdk/system/windows.ts");
      const { windowHandle } = await import("/sdk/platform/window.ts");
      const wins = [
        ...document.querySelectorAll(
          '.yore-window[app="properties"],.yore-window[app="network"],.yore-window[app="filer"]',
        ),
      ];
      for (const win of wins) await closeWindow(windowHandle(win));
      await closeWindow(window.__yoreSheetParent);
    });
  });

  await step("cluster carry and document title/dirty/history semantics", async () => {
    await page.evaluate(async () => {
      const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
      const { Box } = await import("/sdk/gui/toolkit.ts");
      const { showWindowGroup } = await import("/sdk/system/windows.ts");
      const make = (manifest, text) =>
        mountToolkitWindow(manifest, (appWindow) => appWindow.child(new Box().text(text)));
      const lead = await make(
        {
          app: "yore-cluster",
          title: "Cluster Lead",
          group: "yore-e2e-cluster",
          groupLead: true,
          width: 320,
          height: 220,
        },
        "Lead body",
      );
      const child = await make(
        {
          app: "yore-cluster",
          title: "Cluster Child",
          group: "yore-e2e-cluster",
          dockTo: "Cluster Lead",
          dockSide: "right",
          width: 240,
          height: 220,
        },
        "Child body",
      );
      lead.win.setGeometry({ left: 180, top: 180, width: 320, height: 220 });
      child.win.setGeometry({ left: 500, top: 180, width: 240, height: 220 });
      showWindowGroup(lead.win);
      window.__yoreClusterLead = lead.win;
    });
    const lead = page.locator('.yore-window[app="yore-cluster"][group-lead]');
    const child = page.locator('.yore-window[app="yore-cluster"]:not([group-lead])');
    await lead.waitFor({ state: "visible" });
    await child.waitFor({ state: "visible" });
    await page.waitForTimeout(150);
    const leadBefore = await lead.boundingBox();
    const childBefore = await child.boundingBox();
    const title = await lead.locator(".yore-titlebar").boundingBox();
    assert.ok(leadBefore && childBefore && title);
    await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(title.x + title.width / 2 + 72, title.y + title.height / 2 + 48, {
      steps: 8,
    });
    await page.mouse.up();
    const leadAfter = await lead.boundingBox();
    const childAfter = await child.boundingBox();
    assert.ok(leadAfter && childAfter);
    assert.ok(Math.abs(leadAfter.x - leadBefore.x - (childAfter.x - childBefore.x)) < 3);
    assert.ok(Math.abs(leadAfter.y - leadBefore.y - (childAfter.y - childBefore.y)) < 3);

    await page.evaluate(async () => {
      const registry = await import("/sdk/system/apps.ts");
      const text = await registry.loadAppModule("text");
      await text.newDoc({ text: "browser document probe" });
    });
    const doc = page.locator('.yore-window[app="text"][document]');
    await doc.waitFor({ state: "visible" });
    assert.equal(await doc.getAttribute("data-dirty"), "1");
    const documentState = await page.evaluate(async () => {
      const { windowHandle } = await import("/sdk/platform/window.ts");
      const handle = windowHandle(document.querySelector('.yore-window[app="text"][document]'));
      const { getWindowHistory } =
        await import("/sdk/system/windows/internal/window-policy-state.ts");
      const history = getWindowHistory(handle);
      history?.undo();
      history?.redo();
      return {
        title: handle.label(),
        canUndo: history?.canUndo(),
        hasUndo: typeof history?.undo === "function",
        hasRedo: typeof history?.redo === "function",
      };
    });
    assert.ok(documentState.title.length > 0);
    assert.equal(typeof documentState.canUndo, "boolean");
    assert.equal(documentState.hasUndo, true);
    assert.equal(documentState.hasRedo, true);

    await page.evaluate(async () => {
      const { closeWindow, setWindowDirty } = await import("/sdk/system/windows.ts");
      setWindowDirty(window.__yoreClusterLead, false);
      await closeWindow(window.__yoreClusterLead);
    });
    await lead.waitFor({ state: "detached" });
  });

  await step("Wayland CSD and Wine native guest-window boundaries", async () => {
    await page.evaluate(async () => {
      const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
      const { Box } = await import("/sdk/gui/toolkit.ts");
      const { showWindowGroup } = await import("/sdk/system/windows.ts");
      const body = new Box().text("Guest-owned frame").w("100%").h("100%");
      const { win } = await mountToolkitWindow(
        {
          app: "wine-e2e",
          title: "Native Guest",
          width: 340,
          height: 280,
        },
        (window) => window.child(body),
      );
      showWindowGroup(win);
      win.appearance({ clientDecorated: true });
      window.__yoreNativeGuest = win;
      window.__yoreNativeBody = body;
    });
    const native = page.locator('.yore-window[app="wine-e2e"]');
    await native.waitFor({ state: "visible" });
    assert.ok(await native.evaluate((el) => el.classList.contains("wl-csd")));
    await page.waitForFunction(() => {
      const titlebar = document.querySelector('.yore-window[app="wine-e2e"] .yore-titlebar');
      return !!titlebar && getComputedStyle(titlebar).display === "none";
    });
    assert.equal(
      await native.locator(".yore-titlebar").evaluate((el) => getComputedStyle(el).display),
      "none",
    );

    await page.evaluate(async () => {
      const { createWineRootlessHost } = await import("/js/apps/wine/rootless-host.ts");
      window.__yoreWineProbe = { adopted: 0, outbound: 0 };
      const host = createWineRootlessHost({
        mode: "native",
        appId: "wine-e2e",
        getPrimaryHost: () => window.__yoreNativeBody,
        getPrimaryWin: () => window.__yoreNativeGuest,
        onHostToGuest: () => window.__yoreWineProbe.outbound++,
        onAdopted: () => window.__yoreWineProbe.adopted++,
      });
      host.handleGuestMessage({
        type: "CREATE",
        hwnd: 0x101,
        parent: 0,
        style: 0x10cf0000,
        exstyle: 0,
        x: 120,
        y: 110,
        w: 320,
        h: 240,
        title: "Wine Native Probe",
      });
      host.handleGuestMessage({
        type: "SURFACE_FLUSH",
        hwnd: 0x101,
        x: 0,
        y: 0,
        w: 320,
        h: 240,
        format: 1,
        pitch: 320 * 4,
        pixels: new Uint8Array(320 * 240 * 4).fill(90),
      });
      window.__yoreWineHost = host;
    });
    await page.waitForFunction(() => window.__yoreWineProbe.adopted === 1);
    await native.locator("canvas").waitFor({ state: "visible" });
    await page.evaluate(async () => {
      window.__yoreWineHost.dispose();
      const { closeWindow } = await import("/sdk/system/windows.ts");
      await closeWindow(window.__yoreNativeGuest);
    });
    await native.waitFor({ state: "detached" });
  });

  assert.deepEqual(pageErrors, [], `page errors:\n${pageErrors.join("\n")}`);
  console.log(`\n${results.length} browser acceptance groups passed.`);
} catch (error) {
  console.error(
    "UI contract failure state",
    await page.evaluate(() => ({
      menus: [...document.querySelectorAll('.yore-surface[role="menu"]')].map((node) => ({
        visibility: getComputedStyle(node).visibility,
        opacity: getComputedStyle(node).opacity,
        text: node.shadowRoot?.textContent?.slice(-300) ?? node.textContent,
      })),
      probe: window.__yoreMenuProbe,
      keys: window.__yoreMenuKeys?.slice(-30),
    })),
  );
  throw error;
} finally {
  await browser.close();
}
