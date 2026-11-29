import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// Interaction, lifecycle, and visual proof for Buzz's buddy-list window.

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
const page = await browser.newPage({ viewport: { width: 760, height: 620 } });
await page.addInitScript(installBrowserInspection);
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Buzz Buddy ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const { signal } = await import("/sdk/std/signal.ts");
    const { mountToolkitWindow, onWindowClose } =
      await import("/sdk/system/windows/toolkit-app.ts");
    const { closeWindow, showWindowGroup } = await import("/sdk/system/windows.ts");
    const { buildBuddyListView } = await import("/apps/buzz/buddy-list-view.ts");
    /** @type {NonNullable<Window["__buzzBuddyProof"]>} */
    const proof = { calls: [], entry: null };
    window.__buzzBuddyProof = proof;
    const rosterVersion = signal(0);
    const buddiesVersion = signal(0);
    const identityVersion = signal(0);
    const selfStatus = signal("available");
    /** @param {string} label @param {string} color */
    const svg = (label, color) =>
      `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" rx="4" fill="${color}"/><text x="24" y="30" text-anchor="middle" fill="white" font-size="18">${label}</text></svg>`,
      )}`;
    const online = [
      {
        pubkey: "alyx-key",
        screenName: "Alyx",
        status: "available",
        nowPlaying: "Vortal Combat",
      },
    ];
    const rooms = [{ slug: "black-mesa", label: "Black Mesa", isPrivate: false, count: 7 }];
    const contacts = [
      { pubkey: "barney-key", screenName: "Barney", status: "away", playingGame: "Quake" },
    ];
    const offline = [{ pubkey: "eli-key", screenName: "Eli", status: "offline" }];
    const store = {
      rosterVersion,
      buddiesVersion,
      identityVersion,
      selfStatus,
      me: () => ({
        signingPubkey: "self-key",
        screenName: "Gordon",
        prefs: { shareActivity: false },
      }),
      identiconUri: (/** @type {string} */ pubkey) =>
        Promise.resolve(
          svg(pubkey === "self-key" ? "G" : pubkey === "alyx-key" ? "A" : "B", "#4263a9"),
        ),
      isBuddy: (/** @type {string} */ pubkey) => pubkey !== "alyx-key",
      warnLevelFor: (/** @type {string} */ pubkey) =>
        Promise.resolve(pubkey === "alyx-key" ? 20 : 0),
      onlineList: () => online,
      roomsList: () => rooms,
      savedOnline: () => contacts,
      savedOffline: () => offline,
    };
    /** @param {string} name */
    const call =
      (name) =>
      (/** @type {unknown[]} */ ...args) => {
        proof.calls.push(`${name}:${args.join(":")}`);
      };
    let result;
    result = await mountToolkitWindow(
      {
        app: "buzz-buddy-proof",
        title: "Buzz",
        label: "Buzz",
        noMaximize: true,
        minWidth: "content",
        minHeight: "content",
        width: 240,
        height: 420,
      },
      (chrome) =>
        buildBuddyListView(chrome, {
          store,
          readActivity: () => ({ music: null, game: null }),
          cb: {
            onSignOff: call("signoff"),
            onOpenIm: call("im"),
            onOpenRoom: call("room"),
            onOpenJoinChat: call("join"),
            onOpenPrefs: call("prefs"),
            onOpenGetInfo: call("info"),
            onWarn: call("warn"),
            onAddBuddy: call("add"),
            onRemoveBuddy: call("remove"),
            onBlock: call("block"),
            onAddToAddressBook: call("address"),
            onScriptsMenu: ({ left, bottom }) =>
              proof.calls.push(`scripts:${String(left)}:${String(bottom)}`),
            onSetStatus: call("status"),
            onAwayPicked: call("away"),
            onBuddyContext: call("context"),
          },
        }),
    );
    const view = result.value;
    if (!view) throw new Error("Buddy list view is missing");
    proof.entry = { win: result.win, view };
    onWindowClose(result.win, () => {
      view.dispose();
    });
    result.win.move(35, 55, 240, 420);
    showWindowGroup(result.win);
    view.showBanner("Welcome back to Buzz");
    proof.close = () => closeWindow(result.win);
  });

  const win = page.locator('.yore-window[app="buzz-buddy-proof"]');
  await win.getByText("Gordon", { exact: true }).waitFor({ timeout: 30_000 });
  await win.getByText("Alyx", { exact: true }).waitFor();
  await page.waitForTimeout(300);

  const phase = referenceOnly ? "before" : "after";
  const shot = `${out}/pc-950-buzz-buddy-list-${phase}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [240, 420]);

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Buzz buddy-list reference render");
  } else {
    assert.equal(await win.evaluate((node) => Boolean(window.__pcE2E?.root(node))), true);
    await win.getByText("Alyx", { exact: true }).dblclick();
    await win.locator("select").selectOption("away");
    await win.locator('button[title="Join a Chat"]').click();
    await win.locator('button[title="Preferences"]').click();
    assert.deepEqual(await page.evaluate(() => window.__buzzBuddyProof?.calls.slice(0, 4)), [
      "im:alyx-key",
      "away:",
      "join:",
      "prefs:",
    ]);
    await page.evaluate(() => {
      const close = window.__buzzBuddyProof?.close;
      if (!close) throw new Error("Buddy list close action is missing");
      return close();
    });
    await win.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(
      await page.evaluate(() => window.__buzzBuddyProof?.entry?.view.root.lifecycle),
      "disposed",
    );
    assert.deepEqual(errors, []);
    console.log("PASS retained Buzz buddy-list interactions and disposal");
  }
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
