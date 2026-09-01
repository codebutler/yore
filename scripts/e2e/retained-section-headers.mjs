// Public API, typography, and mixed-control alignment proof for SectionHeader (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const baseline = process.env.YORE_E2E_BASELINE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
page.on("pageerror", (error) => {
  const message = String(error?.stack || error?.message || error);
  errors.push(message);
  console.error(`BROWSER ${message}`);
});

try {
  const user = `Retained Section Headers ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}",
  });
  if (!baseline) {
    assert.equal(
      await page.evaluate(async () => {
        const toolkit = await import("/sdk/gui/toolkit.ts");
        const retained = await import("/sdk/gui/retained-widgets.ts");
        return toolkit.SectionHeader === retained.RSectionHeader;
      }),
      true,
    );
  }

  await page.evaluate(async () => {
    await (await import("/js/app-registry.ts")).openApp("calendar");
  });
  const calendar = page.locator('.yore-window[app="calendar"]');
  await calendar.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(500);
  const categories = calendar.getByText("Categories", { exact: true });
  await categories.waitFor();
  assert.deepEqual(
    await categories.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        fontSize: style.fontSize,
        textTransform: style.textTransform,
        letterSpacing: style.letterSpacing,
      };
    }),
    { fontSize: "12px", textTransform: "uppercase", letterSpacing: "0.72px" },
  );
  await calendar.screenshot({ path: `${out}/pc-950-retained-section-header-calendar.png` });

  await page.evaluate(async () => {
    const toolkit = await import("/sdk/gui/toolkit.ts");
    const { mountToolkitWindow } = await import("/js/gui-app.ts");
    const { showWindowGroup } = await import("/js/window-actions.ts");
    const { createPanelsView } = await import("/js/apps/burst/panels.ts");
    const { addObject, createRect, newDoc } = await import("/js/apps/burst/model.ts");
    const callbacks = new Proxy(
      {},
      {
        get: () => () => {},
      },
    );
    const doc = newDoc();
    const rect = createRect(doc, 20, 20, 120, 80);
    rect.effects = [{ type: "shadow", color: "#000000", blur: 4, dx: 2, dy: 2 }];
    addObject(doc, rect);
    let result;
    result = await mountToolkitWindow(
      { app: "burst-panels-proof", title: "Burst Panels", width: 280, height: 650 },
      (chrome) => {
        const panels = createPanelsView(callbacks);
        panels.renderProps([rect], doc);
        panels.renderLayers(doc, rect.id, doc.layers[0].id);
        return { root: new toolkit.Window(chrome).fill().child(panels.root), panels };
      },
    );
    showWindowGroup(result.win);
  });
  const burst = page.locator('.yore-window[app="burst-panels-proof"]');
  await burst.waitFor({ state: "visible" });
  await page.waitForTimeout(500);
  const addEffect = burst.getByRole("button", { name: "+ Add", exact: true });
  await addEffect.waitFor({ state: "attached" });
  await addEffect.scrollIntoViewIfNeeded();
  if (!baseline) {
    const effects = burst.getByText("Effects", { exact: true });
    await effects.waitFor({ state: "attached" });
    const alignment = await addEffect.evaluate((control) => {
      const row = control.parentElement;
      const header = row && [...row.children].find((child) => child.textContent === "Effects");
      if (!row || !header) return null;
      const rowStyle = getComputedStyle(row);
      const headerStyle = getComputedStyle(header);
      const rowRect = row.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      const controlRect = control.getBoundingClientRect();
      return {
        display: rowStyle.display,
        alignItems: rowStyle.alignItems,
        headerTransform: headerStyle.textTransform,
        headerCenter: headerRect.top + headerRect.height / 2,
        controlCenter: controlRect.top + controlRect.height / 2,
        rowHeight: rowRect.height,
      };
    });
    assert.ok(alignment, "Effects caption and Add select should share a row");
    assert.deepEqual(
      {
        display: alignment.display,
        alignItems: alignment.alignItems,
        headerTransform: alignment.headerTransform,
      },
      { display: "flex", alignItems: "center", headerTransform: "uppercase" },
    );
    assert.ok(alignment.rowHeight > 0);
    assert.ok(
      Math.abs(alignment.headerCenter - alignment.controlCenter) <= 1,
      JSON.stringify(alignment),
    );
  }
  await burst.screenshot({ path: `${out}/pc-950-retained-section-header-burst.png` });

  assert.deepEqual(errors, []);
  console.log("PASS retained SectionHeader API, Calendar typography, and Burst alignment");
  console.log(`SHOT ${out}/pc-950-retained-section-header-calendar.png`);
  console.log(`SHOT ${out}/pc-950-retained-section-header-burst.png`);
} finally {
  await browser.close();
}
