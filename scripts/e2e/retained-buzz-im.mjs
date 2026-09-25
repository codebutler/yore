// Message rendering, composer interactions, lifecycle, and visual proof for Buzz IM.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const referenceOnly = process.env.YORE_E2E_REFERENCE === "1";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 860, height: 660 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Buzz IM ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("yore-taskbar, #yore-taskbar", { timeout: 20_000 });
  await page.addStyleTag({
    content: "#grid { visibility: hidden !important; } body { background: #dce8ef !important; }",
  });
  await page.evaluate(async () => {
    const { signal } = await import("/sdk/std/signal.ts");
    const { mountToolkitWindow, onWindowClose } =
      await import("/sdk/system/windows/toolkit-app.ts");
    const { closeWindow, showWindowGroup } = await import("/sdk/system/windows.ts");
    const { buildImView } = await import("/js/apps/buzz/im-window-view.ts");
    const proof = (window.__buzzImProof = { calls: [], entry: null });
    const messages = signal([
      {
        key: 1,
        msgId: "in-1",
        direction: "in",
        screenName: "Alyx",
        body: { text: "Meet me by the test chamber :)" },
        ts: 1,
      },
      {
        key: 2,
        msgId: "out-1",
        direction: "out",
        screenName: "Gordon",
        body: { text: "On my way.", style: { bold: true, color: "#315ca8" } },
        ts: 2,
        state: "read",
      },
      {
        key: 3,
        msgId: "system-1",
        direction: "in",
        screenName: "Alyx",
        body: {},
        ts: 3,
        system: "Alyx is now available",
      },
    ]);
    const convo = {
      pubkey: "alyx-key",
      screenName: signal("Alyx"),
      messages,
      typing: signal("Alyx is typing…"),
      lastStatus: "available",
      pendingRead: new Set(),
      loaded: true,
      typingHideTimer: null,
    };
    const avatar =
      "data:image/svg+xml;utf8," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" rx="4" fill="#4263a9"/><text x="22" y="29" text-anchor="middle" fill="white" font-size="20">A</text></svg>',
      );
    let buddy = false;
    const store = {
      imConvo: () => convo,
      sendIm: async (pubkey, text, style) =>
        proof.calls.push({ name: "send", pubkey, text, style }),
      sendTyping: async (pubkey) => proof.calls.push({ name: "typing", pubkey }),
      emitReadReceipts: async (pubkey) => proof.calls.push({ name: "read", pubkey }),
      identiconUri: async () => avatar,
      isBuddy: () => buddy,
      addBuddy: async (pubkey, name) => {
        buddy = true;
        proof.calls.push({ name: "add", pubkey, screenName: name });
      },
      removeBuddy: async (pubkey) => {
        buddy = false;
        proof.calls.push({ name: "remove", pubkey });
      },
    };
    const call = (name) => (pubkey) => proof.calls.push({ name, pubkey });
    const result = await mountToolkitWindow(
      {
        app: "buzz-im-proof",
        title: "Alyx",
        label: "Alyx",
        noMaximize: true,
        width: 440,
        height: 380,
      },
      (chrome) =>
        buildImView(chrome, {
          store,
          pubkey: "alyx-key",
          cb: { onWarn: call("warn"), onBlock: call("block"), onGetInfo: call("info") },
        }),
    );
    proof.entry = { win: result.win, view: result.value };
    proof.close = () => closeWindow(result.win);
    onWindowClose(result.win, () => result.value.dispose());
    showWindowGroup(result.win);
  });

  const win = page.locator('.yore-window[app="buzz-im-proof"]');
  await win.getByText("Meet me by the test chamber", { exact: false }).waitFor({ timeout: 30_000 });
  await win.getByText("Alyx is typing…", { exact: true }).waitFor();
  await win.locator('img[src^="data:image/svg+xml"]').waitFor();
  await page.waitForTimeout(800);

  const phase = referenceOnly ? "before" : "after";
  const shot = `${out}/pc-950-buzz-im-${phase}.png`;
  await win.screenshot({ path: shot });
  const png = readFileSync(shot);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [440, 380]);

  if (referenceOnly) {
    assert.deepEqual(errors, []);
    console.log("PASS Buzz IM reference render");
  } else {
    assert.equal(
      await win.evaluate((node) =>
        Boolean(node.$root.querySelector('[data-yore-recipe="window"]')),
      ),
      true,
    );
    await win.locator("button").first().click();
    await win.locator("textarea").fill("Crowbar ready");
    await win.locator('button[title="Send"]').click();
    await win.locator('button[title="Warn"]').click();
    await win.getByText("Add Contact", { exact: true }).click();
    const calls = await page.evaluate(() => window.__buzzImProof.calls);
    assert.equal(
      calls.some(
        (call) =>
          call.name === "send" &&
          call.pubkey === "alyx-key" &&
          call.text === "Crowbar ready" &&
          call.style.bold === true,
      ),
      true,
    );
    assert.equal(
      calls.some((call) => call.name === "warn" && call.pubkey === "alyx-key"),
      true,
    );
    assert.equal(
      calls.some((call) => call.name === "add" && call.pubkey === "alyx-key"),
      true,
    );
    await page.evaluate(() => window.__buzzImProof.close());
    await win.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(
      await page.evaluate(() => window.__buzzImProof.entry.view.root.lifecycle),
      "disposed",
    );
    assert.deepEqual(errors, []);
    console.log("PASS retained Buzz IM interactions and disposal");
  }
  console.log(`SHOT ${shot}`);
} finally {
  await browser.close();
}
