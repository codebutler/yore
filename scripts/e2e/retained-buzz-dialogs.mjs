/** @import {Locator} from "playwright" */
/** @import {Window as ToolkitWindow} from "../../sdk/gui/toolkit.ts" */
/** @import {mountToolkitWindow} from "../../sdk/system/windows/toolkit-app.ts" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Controls, callbacks, lifecycle, and visual proof for Buzz's utility dialogs.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
/** @type {string[]} */
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 780 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));
/** @param {Locator} control */
const activate = async (control) => {
  await control.focus();
  await page.keyboard.press("Enter");
};

try {
  const user = `Retained Buzz Dialogs ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async (reference) => {
    const { mountToolkitWindow, onWindowClose } =
      await import("/sdk/system/windows/toolkit-app.ts");
    const { closeWindow, showWindowGroup } = await import("/sdk/system/windows.ts");
    const dialogs = await import("/apps/buzz/dialogs.ts");
    /** @type {NonNullable<Window["__buzzDialogsProof"]>} */
    const proof = { calls: [], entries: {} };
    window.__buzzDialogsProof = proof;

    /** @param {string} name @param {string} title @param {{left:number,top:number}} frame
     * @param {(window:ToolkitWindow,close:()=>void)=>{root:ToolkitWindow,dispose:()=>void}} build */
    async function mount(name, title, frame, build) {
      /** @type {Awaited<ReturnType<typeof mountToolkitWindow<{root:ToolkitWindow,dispose:()=>void}>>>|undefined} */
      let result;
      result = await mountToolkitWindow(
        {
          app: `buzz-${name}-proof`,
          title,
          label: title,
          utility: true,
          noMinimize: true,
          noMaximize: true,
          noTaskButton: true,
          noResize: true,
        },
        (chrome) =>
          build(chrome, () => {
            if (!result) throw new Error("Dialog is not initialized");
            void closeWindow(result.win);
          }),
      );
      const view = result.value;
      if (!view) throw new Error("Dialog view is missing");
      proof.entries[name] = { win: result.win, view };
      onWindowClose(result.win, () => {
        view.dispose();
      });
      result.win.move(frame.left, frame.top);
      showWindowGroup(result.win);
      return result;
    }

    await mount("prefs", "Buzz Preferences", { left: 20, top: 45 }, (chrome, close) =>
      reference
        ? dialogs.buildPrefsView(chrome, { onClose: close })
        : dialogs.buildPrefsView(chrome, {
            read: () => ({
              screenName: "Buzz Proof",
              autoConnect: false,
              shareMeetings: false,
              awayDuringMeetings: false,
              profile: "Retained profile proof",
              soundsEnabled: true,
              sendReadReceipts: true,
              shareActivity: true,
            }),
            onSave: (next) => {
              proof.calls.push(`save:${next.screenName}:${String(next.soundsEnabled)}`);
              close();
            },
            onClose: close,
          }),
    );
    await mount("away", "Edit Away Message", { left: 345, top: 45 }, (chrome, close) =>
      reference
        ? dialogs.buildAwayView(chrome, { onClose: close })
        : dialogs.buildAwayView(chrome, {
            read: () => "I am away from my computer right now.",
            onConfirm: (message) => {
              proof.calls.push(`away:${message}`);
              close();
            },
            onClose: close,
          }),
    );
    await mount("getinfo", "Get Info", { left: 755, top: 45 }, (chrome) =>
      reference
        ? dialogs.buildGetinfoView(chrome, { pubkey: "a".repeat(64) })
        : dialogs.buildGetinfoView(chrome, {
            pubkey: "a".repeat(64),
            iconSvg: Promise.resolve(
              '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#31a33b"/></svg>',
            ),
            warningLevel: Promise.resolve(0),
          }),
    );
    await mount("invite", "Chat Invitation", { left: 345, top: 385 }, (chrome, close) =>
      dialogs.buildInviteView(chrome, {
        fromName: "Alyx",
        roomSlug: "retained-lounge",
        password: "secret",
        onAccept: ({ roomSlug, password }) =>
          proof.calls.push(`accept:${roomSlug}:${String(password)}`),
        onClose: close,
      }),
    );
    await mount("join", "Join a Chat", { left: 755, top: 385 }, (chrome, close) =>
      dialogs.buildJoinChatView(chrome, {
        onJoin: (slug, password) => proof.calls.push(`join:${slug}:${String(password)}`),
        onClose: close,
      }),
    );
  }, referenceOnly);

  const prefs = page.locator('.yore-window[app="buzz-prefs-proof"]');
  const away = page.locator('.yore-window[app="buzz-away-proof"]');
  const getinfo = page.locator('.yore-window[app="buzz-getinfo-proof"]');
  const invite = page.locator('.yore-window[app="buzz-invite-proof"]');
  const join = page.locator('.yore-window[app="buzz-join-proof"]');
  await prefs.getByText("Preferences", { exact: true }).waitFor({ timeout: 30_000 });
  await away.locator("span").getByText("Edit Away Message", { exact: true }).waitFor();
  await getinfo.getByText("Warning Level", { exact: true }).waitFor();
  await invite.locator("span").getByText("Chat Invitation", { exact: true }).waitFor();
  await join.locator("span").getByText("Join a Chat", { exact: true }).waitFor();
  await page.waitForTimeout(500);

  const phase = referenceOnly ? "before" : "after";
  const shots = Object.fromEntries(
    await Promise.all(
      /** @type {[string,Locator][]} */ ([
        ["preferences", prefs],
        ["away", away],
        ["get-info", getinfo],
        ["invitation", invite],
        ["join", join],
      ]).map(async ([name, dialog]) => {
        const path = `${out}/pc-950-buzz-${name}-${phase}.png`;
        await dialog.screenshot({ path });
        /** @type {[string,string]} */
        const entry = [name, path];
        return entry;
      }),
    ),
  );
  /** @type {Partial<Record<string,[number,number]>>} */
  const expectedSizes = {
    preferences: [302, 300],
    away: [382, 259],
    "get-info": [302, 238],
    invitation: [302, 130],
    join: [302, 202],
  };
  for (const [name, path] of Object.entries(shots)) {
    const png = readFileSync(path);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], expectedSizes[name]);
  }

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Buzz dialogs reference render");
    for (const path of Object.values(shots)) console.log(`SHOT ${path}`);
  } else {
    for (const dialog of [prefs, away, getinfo, invite, join]) {
      assert.equal(await dialog.evaluate((win) => Boolean(window.__pcE2E?.root(win))), true);
    }

    assert.equal(await prefs.getByRole("textbox").count(), 2);
    assert.equal(await prefs.getByRole("checkbox").count(), 3);
    await prefs.getByRole("textbox").nth(0).fill("Buzz Proof Saved");
    await prefs.getByRole("textbox").nth(1).fill("Retained profile proof");
    await prefs.getByRole("checkbox").nth(0).focus();
    await page.keyboard.press("Space");
    await activate(prefs.getByRole("button", { name: "Save", exact: true }));
    await prefs.waitFor({ state: "detached", timeout: 5_000 });

    const awayArea = away.getByRole("textbox");
    assert.match(await awayArea.evaluate((el) => getComputedStyle(el).fontFamily), /Comic Neue/);
    await awayArea.fill("At lunch");
    await activate(away.getByRole("button", { name: "I'm Away", exact: true }));
    await away.waitFor({ state: "detached", timeout: 5_000 });

    assert.equal(await getinfo.locator("img").count(), 1);
    assert.match(await getinfo.locator("img").getAttribute("src"), /^data:image\/svg\+xml/);
    await getinfo.locator(".yore-close").click();
    await getinfo.waitFor({ state: "detached", timeout: 5_000 });

    await activate(invite.getByRole("button", { name: "Accept", exact: true }));
    await invite.waitFor({ state: "detached", timeout: 5_000 });

    const joinInputs = join.getByRole("textbox");
    assert.equal(await joinInputs.count(), 2);
    assert.equal(await joinInputs.nth(1).getAttribute("type"), "password");
    await joinInputs.nth(0).fill("#Retained Room");
    await joinInputs.nth(1).fill("opensesame");
    await activate(join.getByRole("button", { name: "Go Chat", exact: true }));
    await join.waitFor({ state: "detached", timeout: 5_000 });

    assert.deepEqual(await page.evaluate(() => window.__buzzDialogsProof?.calls), [
      "save:Buzz Proof Saved:false",
      "away:At lunch",
      "accept:retained-lounge:secret",
      "join:retained-room:opensesame",
    ]);
    assert.deepEqual(
      await page.evaluate(() =>
        Object.fromEntries(
          Object.entries(window.__buzzDialogsProof?.entries ?? {}).map(([name, entry]) => [
            name,
            entry?.view.root.lifecycle,
          ]),
        ),
      ),
      {
        prefs: "disposed",
        away: "disposed",
        getinfo: "disposed",
        invite: "disposed",
        join: "disposed",
      },
    );
    assert.deepEqual(errors, []);
    console.log("PASS retained Buzz dialog controls, callbacks, semantics, and disposal");
    for (const path of Object.values(shots)) console.log(`SHOT ${path}`);
  }
} finally {
  await browser.close();
}
