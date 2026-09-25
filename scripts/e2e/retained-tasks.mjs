// Real-input acceptance proof for the Tasks migration in #950.
// Run against `python3 dev-server.py 8000`.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Tasks ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(() =>
    import("/sdk/system/apps.ts").then((registry) => registry.openApp("tasks")),
  );

  const win = page.locator('.yore-window[app="tasks"]');
  const addInput = win.getByRole("textbox", { name: "New task" });
  await addInput.waitFor({ state: "visible" });

  await addInput.fill("Retained Alpha");
  await addInput.press("Enter");
  await win.getByText("Retained Alpha", { exact: true }).waitFor();

  // An unrelated keyed-row insertion must not touch the focused input's
  // identity or caret/selection.
  await addInput.fill("Caret draft");
  await addInput.evaluate((input) => input.setSelectionRange(2, 6, "forward"));
  await page.evaluate(async () => {
    const store = await import("/js/apps/tasks/store.ts");
    await store.createTask({ text: "Retained Neighbor" });
  });
  await win.getByText("Retained Neighbor", { exact: true }).waitFor();
  assert.deepEqual(
    await addInput.evaluate((input) => ({
      focused: input.getRootNode().activeElement === input,
      start: input.selectionStart,
      end: input.selectionEnd,
      value: input.value,
    })),
    { focused: true, start: 2, end: 6, value: "Caret draft" },
  );

  await win.getByRole("button", { name: "Add task" }).click();
  await win.getByText("Caret draft", { exact: true }).waitFor();

  // Filtering reorders/reconciles the same keyed active rows in place.
  const identity = await win
    .locator('[data-yore-recipe="list-row"]')
    .filter({ hasText: "Retained Neighbor" })
    .evaluate((row) => {
      window.__retainedTasksIdentity = row;
      return true;
    });
  assert.equal(identity, true);
  await win.getByRole("button", { name: "Active", exact: true }).click();
  assert.equal(
    await win
      .locator('[data-yore-recipe="list-row"]')
      .filter({ hasText: "Retained Neighbor" })
      .evaluate((row) => row === window.__retainedTasksIdentity),
    true,
  );

  const alphaRow = win
    .locator('[data-yore-recipe="list-row"]')
    .filter({ hasText: "Retained Alpha" });
  await alphaRow.getByRole("checkbox").click();
  await alphaRow.waitFor({ state: "detached" });
  await win.getByRole("button", { name: "All", exact: true }).click();
  await win.getByText("Retained Alpha", { exact: true }).waitFor();

  // Edit-slot replacement is retained and commits from the typed key sample.
  const neighborLabel = win.getByText("Retained Neighbor", { exact: true });
  await neighborLabel.evaluate((label) => {
    window.__retainedTasksClickDetails = [];
    label.addEventListener("click", (event) =>
      window.__retainedTasksClickDetails.push(event.detail),
    );
  });
  await neighborLabel.dblclick();
  const editor = win.getByRole("textbox", { name: "Edit task" });
  await editor.waitFor({ state: "visible", timeout: 5_000 }).catch(async () => {
    throw new Error(
      `retained edit slot did not open; click details ${JSON.stringify(await page.evaluate(() => window.__retainedTasksClickDetails))}`,
    );
  });
  await editor.fill("Retained Neighbor renamed");
  await editor.press("Enter");
  await win.getByText("Retained Neighbor renamed", { exact: true }).waitFor();

  await win.screenshot({ path: `${out}/pc-950-retained-tasks.png` });

  // Fill the viewport and prove scrolling survives another keyed insertion.
  await page.evaluate(async () => {
    const store = await import("/js/apps/tasks/store.ts");
    for (let index = 0; index < 18; index++) {
      await store.createTask({ text: `Scroll proof ${String(index).padStart(2, "0")}` });
    }
  });
  await win.getByText("Scroll proof 17", { exact: true }).waitFor();
  const scrollState = await win.evaluate((windowElement) => {
    const root = windowElement.$root;
    const scroller = [...root.querySelectorAll("div")].find((element) => {
      const style = getComputedStyle(element);
      return style.overflowY === "auto" && element.scrollHeight > element.clientHeight;
    });
    if (!scroller) throw new Error("retained Tasks scroller not found");
    scroller.scrollTop = 47;
    window.__retainedTasksScroller = scroller;
    return { top: scroller.scrollTop, height: scroller.scrollHeight };
  });
  assert.equal(scrollState.top, 47);
  await page.evaluate(async () => {
    const store = await import("/js/apps/tasks/store.ts");
    await store.createTask({ text: "Scroll preservation insertion" });
  });
  await win.getByText("Scroll preservation insertion", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__retainedTasksScroller.scrollTop), 47);
  await win.screenshot({ path: `${out}/pc-950-retained-tasks-scrolled.png` });

  await win.locator(".yore-close").click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    `PASS retained Tasks input, caret, keyed rows, controls, edit, scroll, close lifecycle`,
  );
  console.log(`SHOT ${out}/pc-950-retained-tasks.png`);
  console.log(`SHOT ${out}/pc-950-retained-tasks-scrolled.png`);
} finally {
  await browser.close();
}
