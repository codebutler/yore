// End-to-end smoke for the Buzz scripting composer hook (issue #58, item 2):
// drives the REAL chat-room composer — not the public maybeRunAlias API —
// by joining a room under ?mocknet=1 (Trystero's room handle is returned
// synchronously; relay connections happen in background, so no peers are
// needed), typing slash-commands into the textarea, and asserting on the
// rendered log.
//
// Run from the repo root (playwright resolves from the root node_modules):
//   python3 dev-server.py 8077 &
//   node scripts/buzz-smoke/composer-smoke.mjs [port]
import { chromium } from "playwright";

const port = process.argv[2] || "8077";
const url = `http://localhost:${port}/?user=tester&mocknet=1`;
const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(() => {
  localStorage["cb.boot.mobileWarningDismissed"] = "1";
});
await page.goto(url);
await page.waitForTimeout(1500);

// Boot the scripting layer + join a room + open its window, the same way
// the app does on launch (skipping only the sign-on lobby, which needs
// real peers). The app entry must load first (registry order) so the
// chat-room-view / index.js import cycle resolves as it does in the app.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.loadAppModule("buzz");
  const scripts = await import("/js/apps/buzz/scripts/index.js");
  await scripts.init();
  const view = await import("/js/apps/buzz/chat-room-view.js");
  await view.openFor("testroom");
});

const composer = page.locator(':is(cb-window, .tk-window)[app="buzz"] .cb-buzz-room-textarea');
await composer.waitFor({ state: "visible", timeout: 5000 });
const log = page.locator(':is(cb-window, .tk-window)[app="buzz"] .cb-buzz-room-log');

// --- 1. /slap through the composer (seed script's alias) ---
await composer.fill("/slap eric");
await composer.press("Enter");
await page.waitForTimeout(800);
const logText1 = await log.innerText();
if (!logText1.includes("slaps eric around a bit with a large trout"))
  throw new Error("FAIL: /slap via composer did not render. Log:\n" + logText1);
if (logText1.includes("/slap eric"))
  throw new Error("FAIL: literal /slap line leaked into the log:\n" + logText1);
console.log("PASS: /slap eric via real composer rendered the action line");

// --- 2. Chat.echo: install a script, reload, run via composer ---
await page.evaluate(async () => {
  const vfs = await import("/js/vfs/index.js");
  const src = 'Chat.alias("etest") {\n  Chat.echo(Chat.chan, "echo works locally")\n}\n';
  await vfs.write("/Home/Library/Buzz/Scripts/etest.wren", { type: "note", body: src });
  const scripts = await import("/js/apps/buzz/scripts/index.js");
  await scripts.reload();
});
await composer.fill("/etest");
await composer.press("Enter");
await page.waitForTimeout(800);
const logText2 = await log.innerText();
if (!logText2.includes("echo works locally"))
  throw new Error("FAIL: Chat.echo line did not render. Log:\n" + logText2);
console.log("PASS: Chat.echo via /etest alias rendered a local line");

// --- 3. Echo must be local-only: the emitted message event carries
// local: true + fromSelf: true (fromSelf keeps it out of script dispatch;
// local marks it as never having hit the wire).
const sawLocal = await page.evaluate(async () => {
  const rooms = await import("/js/apps/buzz/rooms.js");
  let local = null;
  const un = rooms.onAnyRoomEvent((slug, event, data) => {
    if (event === "message" && data?.local) local = data;
  });
  const scripts = await import("/js/apps/buzz/scripts/index.js");
  await scripts.maybeRunAlias("testroom", "/etest");
  un();
  return local ? { text: local.body?.text, fromSelf: local.fromSelf } : null;
});
if (!sawLocal || sawLocal.text !== "echo works locally" || !sawLocal.fromSelf)
  throw new Error("FAIL: echo event missing local/fromSelf flags: " + JSON.stringify(sawLocal));
console.log("PASS: echo emits message event with local: true + fromSelf: true");

if (process.env.SHOT) {
  await page.locator(':is(cb-window, .tk-window)[app="buzz"]').screenshot({ path: process.env.SHOT });
}
await browser.close();
console.log("ALL PASS");
