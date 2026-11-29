// Fresh-main parity and interaction proof for migrated SplitView callers (#950).

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const baseline = process.env.YORE_E2E_BASELINE === "1";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Split Callers ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content:
      "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}",
  });

  await page.evaluate(async () => {
    const { signal } = await import("/sdk/std/signal.ts");
    const toolkit = await import("/sdk/gui/toolkit.ts");
    const { mountToolkitWindow } = await import("/sdk/system/windows/toolkit-app.ts");
    const { showWindowGroup } = await import("/sdk/system/windows.ts");
    const { buildRoomView } = await import("/apps/buzz/chat-room-view.ts");
    const { buildCompatView } = await import("/apps/executor/compat-view.ts");

    localStorage.removeItem("yore-splitter.buzz-room-members");
    localStorage.removeItem("yore-splitter.executor-compat");
    const svg =
      "data:image/svg+xml;utf8," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#4263a9"/></svg>',
      );
    const messages = signal([
      {
        key: 1,
        fromPubkey: "alyx-key",
        screenName: "Alyx",
        body: { text: "Meet at the test chamber." },
        ts: Date.UTC(2003, 8, 1, 17, 30),
        fromSelf: false,
      },
      {
        key: 2,
        screenName: "System",
        body: {},
        system: "Barney joined the room",
        ts: Date.UTC(2003, 8, 1, 17, 31),
        fromSelf: false,
      },
    ]);
    const members = signal([
      { pubkey: "alyx-key", screenName: "Alyx" },
      { pubkey: "barney-key", screenName: "Barney" },
    ]);
    const topic = signal("Lambda Complex");
    const store = {
      roomConvo: () => ({ slug: "black-mesa", messages, members, topic, unsub: null }),
      roomSend: () => Promise.resolve(),
      identiconUri: () => Promise.resolve(svg),
    };
    const noop = () => {};
    const buzz = await mountToolkitWindow(
      { app: "split-buzz-proof", title: "Black Mesa", width: 700, height: 430 },
      (chrome) =>
        buildRoomView(chrome, {
          store,
          slug: "black-mesa",
          cb: { onOpenIm: noop, onOpenGetInfo: noop, onSendInvite: noop },
        }),
    );
    buzz.win.move(30, 45, 700, 430);
    showWindowGroup(buzz.win);

    const entries = [
      {
        app_id: 1,
        name: "Marathon",
        rating: "HIGH",
        category: "Games",
        publisher: "Bungie",
        description: "A science-fiction action game.",
        comments: [{ tested_with: "Executor", by: "Tester", comment: "Runs well." }],
      },
      {
        app_id: 2,
        name: "ClarisWorks",
        rating: "MEDIUM",
        category: "Productivity",
        publisher: "Claris",
        comments: [],
      },
    ];
    const compat = await mountToolkitWindow(
      { app: "split-compat-proof", title: "Compatibility Database", width: 760, height: 480 },
      (chrome) => {
        const view = buildCompatView(entries);
        return {
          root: new toolkit.Window(chrome)
            .fill()
            .background(toolkit.windowColor())
            .child(view.root),
          view,
        };
      },
    );
    compat.win.move(470, 250, 760, 480);
    showWindowGroup(compat.win);
  });

  const buzz = page.locator('.yore-window[app="split-buzz-proof"]');
  const compat = page.locator('.yore-window[app="split-compat-proof"]');
  await buzz.getByText('"Lambda Complex"', { exact: true }).waitFor({ timeout: 20_000 });
  await buzz.getByText("Alyx", { exact: true }).first().waitFor();
  await compat.getByText("Marathon", { exact: true }).waitFor();
  for (const win of [buzz, compat]) {
    await win.evaluate((element) => {
      element.style.setProperty("left", "24px", "important");
      element.style.setProperty("top", "36px", "important");
    });
  }

  if (!baseline) {
    const separators = page.getByRole("separator", { name: "Resize panes" });
    assert.equal(await separators.count(), 2);
    const buzzSeparator = buzz.getByRole("separator", { name: "Resize panes" });
    await buzzSeparator.focus();
    await buzzSeparator.press("ArrowLeft");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.buzz-room-members")),
      "148",
    );
    await buzzSeparator.press("ArrowRight");
    await buzzSeparator.evaluate((element) => {
      element.blur();
    });
  }

  await compat.evaluate((element) => {
    element.style.setProperty("visibility", "hidden", "important");
  });
  await buzz.screenshot({ path: `${out}/pc-950-retained-split-buzz.png` });
  await buzz.evaluate((element) => {
    element.style.setProperty("visibility", "hidden", "important");
  });
  await compat.evaluate((element) => element.style.removeProperty("visibility"));
  await compat.screenshot({ path: `${out}/pc-950-retained-split-compat.png` });
  assert.deepEqual(errors, []);
  console.log("PASS migrated Buzz and Executor SplitView callers");
  console.log(`SHOT ${out}/pc-950-retained-split-buzz.png`);
  console.log(`SHOT ${out}/pc-950-retained-split-compat.png`);
} finally {
  await browser.close();
}
