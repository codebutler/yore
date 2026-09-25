// Fresh-main parity and interaction proof for Mail's retained split view (#950).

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
  const user = `Retained Mail Split ${Date.now().toString(36)}`;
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
    const { buildMailView } = await import("/js/apps/mail/view.ts");
    const { createMailPreview } = await import("/js/apps/mail/mail-window.ts");
    localStorage.removeItem("yore-splitter.mail.folders.w");
    localStorage.removeItem("yore-splitter.mail.list.h");
    const noop = () => {};
    const envelope = {
      msgId: "welcome",
      from: "a".repeat(64),
      fromName: "Alyx",
      to: "b".repeat(64),
      toName: "Gordon",
      subject: "Lambda Complex",
      sentAt: Date.UTC(2003, 8, 1, 17, 30),
      body: "Meet at the test chamber.\n\nBring the HEV suit.",
    };
    const mounted = await mountToolkitWindow(
      { app: "mail-split-proof", title: "Mail", width: 720, height: 440 },
      (chrome) => {
        const view = buildMailView(chrome, {
          onCompose: noop,
          onReply: noop,
          onForward: noop,
          onDelete: noop,
          onSelectFolder: noop,
          onRowClick: noop,
          onFromClick: noop,
          onCopyAddress: noop,
        });
        view.setIdentity("b".repeat(64), "Gordon");
        view.showFolder("Inbox", [{ id: "welcome", envelope }], envelope.sentAt + 60_000);
        view.setSelected("welcome");
        view.showPreview(envelope);
        if (view.previewBodyHost) createMailPreview(view.previewBodyHost).setBody(envelope);
        else
          view.withPreviewBodyHost((host) => {
            createMailPreview(host).setBody(envelope);
          });
        return view;
      },
    );
    mounted.win.setFrame?.({ left: 40, top: 50, width: 720, height: 440 });
    showWindowGroup(mounted.win);
  });

  const mail = page.locator('.yore-window[app="mail-split-proof"]');
  await mail.waitFor({ state: "visible", timeout: 20_000 });
  await mail.evaluate((element) => {
    element.style.setProperty("left", "40px", "important");
    element.style.setProperty("top", "50px", "important");
  });
  await mail.getByText("Lambda Complex", { exact: true }).first().waitFor({ timeout: 20_000 });
  await mail.getByText("Meet at the test chamber.", { exact: false }).waitFor();
  await page.waitForTimeout(300);
  await mail.screenshot({ path: `${out}/pc-950-retained-mail-split.png` });

  if (!baseline) {
    const separators = mail.getByRole("separator", { name: "Resize panes" });
    assert.equal(await separators.count(), 2);
    await separators.first().focus();
    await separators.first().press("ArrowRight");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.mail.folders.w")),
      "148",
    );
    await separators.last().focus();
    await separators.last().press("ArrowDown");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("yore-splitter.mail.list.h")),
      "208",
    );
  }

  assert.deepEqual(errors, []);
  console.log("PASS retained Mail split views, preview composition, and keyboard persistence");
  console.log(`SHOT ${out}/pc-950-retained-mail-split.png`);
} finally {
  await browser.close();
}
