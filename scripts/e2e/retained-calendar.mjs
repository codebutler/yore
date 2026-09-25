// Fresh-main parity and interaction proof for Calendar's retained root (#950).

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
  const user = `Retained Calendar ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}",
  });

  await page.evaluate(async () => {
    const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
    const { showWindowGroup } = await import("/sdk/system/windows.ts");
    const { buildCalendarView } = await import("/js/apps/calendar/view.ts");
    const { createCalendarDriver } = await import("/js/apps/calendar/calendar-window.ts");
    const { buildView } = await import("/js/apps/calendar/views/index.ts");
    const { headerFor } = await import("/js/apps/calendar/calendar-model.ts");

    localStorage.removeItem("yore-splitter.calendar.rail.w");
    const focusDate = new Date(2003, 8, 1, 12, 0, 0, 0);
    const events = [
      {
        id: "holiday",
        title: "Labor Day",
        category: "holiday",
        allDay: true,
        dtStart: new Date(2003, 8, 1, 0, 0, 0, 0).getTime(),
        dtEnd: new Date(2003, 8, 2, 0, 0, 0, 0).getTime(),
      },
      {
        id: "planning",
        title: "Planning",
        location: "Conference Room",
        category: "work",
        dtStart: new Date(2003, 8, 1, 9, 0, 0, 0).getTime(),
        dtEnd: new Date(2003, 8, 1, 10, 0, 0, 0).getTime(),
      },
      {
        id: "review",
        title: "Design Review",
        category: "personal",
        dtStart: new Date(2003, 8, 2, 13, 30, 0, 0).getTime(),
        dtEnd: new Date(2003, 8, 2, 15, 0, 0, 0).getTime(),
      },
      {
        id: "flight",
        title: "Flight to City 17",
        category: "travel",
        dtStart: new Date(2003, 8, 4, 17, 0, 0, 0).getTime(),
        dtEnd: new Date(2003, 8, 4, 19, 0, 0, 0).getTime(),
      },
    ];
    const noop = () => {};
    let view;
    let activeView = "month";
    const render = (name) => {
      activeView = name;
      if (!view) return;
      view.setActiveView(name);
      view.setTitle(headerFor(name, focusDate));
      view.setViewContent(
        buildView(name, {
          focusDate,
          events,
          onCreate: noop,
          onEdit: noop,
        }),
      );
    };
    const driverOpts = { onPickDay: noop, getFocus: () => focusDate };
    let driver = createCalendarDriver.length === 1 ? createCalendarDriver(driverOpts) : null;
    const mounted = await mountToolkitWindow(
      { app: "calendar-proof", title: "Calendar", width: 820, height: 540 },
      (chrome) => {
        view = buildCalendarView(chrome, {
          ...(driver ? { miniMonth: driver.root } : {}),
          onSelectView: render,
          onToday: noop,
          onNewEvent: noop,
          onFilterChange: noop,
        });
        if (!driver && view.withMiniMonthHost) {
          view.withMiniMonthHost((host) => {
            driver = createCalendarDriver(host, driverOpts);
          });
        }
        render(activeView);
        return view;
      },
    );
    mounted.win.setFrame?.({ left: 40, top: 50, width: 820, height: 540 });
    showWindowGroup(mounted.win);
  });

  const calendar = page.locator('.yore-window[app="calendar-proof"]');
  await calendar.waitFor({ state: "visible", timeout: 20_000 });
  await calendar.evaluate((element) => {
    element.style.setProperty("left", "40px", "important");
    element.style.setProperty("top", "50px", "important");
  });
  await calendar.getByText("September 2003", { exact: true }).first().waitFor();
  await calendar.getByText(/Planning/).waitFor();
  await page.waitForTimeout(300);
  await calendar.screenshot({ path: `${out}/pc-950-retained-calendar-month.png` });

  await calendar.getByText("Week", { exact: true }).click();
  await calendar.getByText(/Design Review/).waitFor();
  await page.waitForTimeout(300);
  await calendar.screenshot({ path: `${out}/pc-950-retained-calendar-week.png` });

  await page.evaluate(async () => {
    const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
    const { showWindowGroup } = await import("/sdk/system/windows.ts");
    const { createEditorDriver } = await import("/js/apps/calendar/calendar-editor-window.ts");
    const { buildCalendarEditorView } = await import("/js/apps/calendar/editor-view.ts");
    const noop = () => {};
    const editorSeed = {
      id: "review",
      title: "Design Review",
      location: "Conference Room",
      notes: "Review the retained Calendar migration.",
      category: "work",
      allDay: false,
      dtStart: new Date(2003, 8, 2, 13, 30, 0, 0).getTime(),
      dtEnd: new Date(2003, 8, 2, 15, 0, 0, 0).getTime(),
      recur: null,
      exdates: [],
      overrides: {},
      attendees: [],
    };
    let editorDriver = createEditorDriver.length === 1 ? createEditorDriver(editorSeed) : null;
    const editorMounted = await mountToolkitWindow(
      {
        app: "calendar-editor-proof",
        title: "Calendar Editor",
        label: "EDIT EVENT",
        width: 520,
        height: 620,
        utility: true,
      },
      (chrome) =>
        buildCalendarEditorView(chrome, {
          ...(editorDriver ? { form: editorDriver.root } : {}),
          isNew: false,
          onSave: noop,
          onCancel: noop,
          onDelete: noop,
        }),
    );
    if (!editorDriver && editorMounted.value?.withFormHost) {
      editorMounted.value.withFormHost((host) => {
        editorDriver = createEditorDriver(host, editorSeed);
      });
    }
    editorMounted.win.setFrame?.({ left: 620, top: 80, width: 520, height: 620 });
    showWindowGroup(editorMounted.win);
  });

  const editor = page.locator('.yore-window[app="calendar-editor-proof"]');
  await editor.waitFor({ state: "visible", timeout: 20_000 });
  await editor.evaluate((element) => {
    element.style.setProperty("left", "620px", "important");
    element.style.setProperty("top", "80px", "important");
  });
  const titleInput = editor.locator("input").first();
  await titleInput.waitFor();
  assert.equal(await titleInput.inputValue(), "Design Review");
  await page.waitForTimeout(300);
  await editor.screenshot({ path: `${out}/pc-950-retained-calendar-editor.png` });

  if (!baseline) {
    const separator = calendar.getByRole("separator", { name: "Resize panes" });
    assert.equal(await separator.count(), 1);
    await separator.focus();
    await separator.press("ArrowRight");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.calendar.rail.w")),
      "208",
    );
  }

  assert.deepEqual(errors, []);
  console.log("PASS retained Calendar root, views, splitter keyboard persistence, and rendering");
  console.log(`SHOT ${out}/pc-950-retained-calendar-month.png`);
  console.log(`SHOT ${out}/pc-950-retained-calendar-week.png`);
  console.log(`SHOT ${out}/pc-950-retained-calendar-editor.png`);
} finally {
  await browser.close();
}
