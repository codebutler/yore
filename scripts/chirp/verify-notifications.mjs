// scripts/chirp/verify-notifications.mjs
// Playwright harness for Task 5: Notifications tab + view.
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
/** @type {string[]} */
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Notifme&mocknet=1&mocknostr=1`, {
  waitUntil: "load",
});
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
});
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(400);

// Post one of MY posts, then craft a foreign reply + like targeting it and
// push them through the store + the running app's onEvent via the `evt`
// loopback path. Easiest deterministic injection: call net.post for mine,
// then simulate inbound by writing to seen and re-hydrating the feed.
const counts = await page.evaluate(async () => {
  const net = await import("/apps/chirp/service/net.ts");
  const proto = await import("/apps/chirp/service/protocol.ts");
  const store = await import("/apps/chirp/service/store.ts");
  const id = await import("/sdk/system/identity/internal/keys.ts");
  const me = await id.loadOrCreate();
  const mine = await net.post("original post for notifs");
  // throwaway author
  const themKp = id.generateKeypair();
  const them = themKp.nostrPubkey;
  const reply = await proto.makeEvent(
    { kind: "post", author: them, ts: Date.now(), text: "nice!", replyTo: mine.id },
    (m) => id.signBytes(themKp.nostrPrivKey, m),
  );
  const likeEv = await proto.makeEvent(
    { kind: "like", author: them, ts: Date.now() + 1, target: mine.id },
    (m) => id.signBytes(themKp.nostrPrivKey, m),
  );
  // Verify the derivation directly.
  const notifs = await import("/apps/chirp/service/notifications.ts");
  const events = [mine, reply, likeEv];
  const derived = notifs.notificationsFor(events, me.signingPubkey, me.screenName || "");
  // Persist so a re-open would render them, and resolve.
  await store.putSeen(reply);
  await store.putSeen(likeEv);
  return { derived: derived.length, kinds: derived.map((n) => n.kind) };
});
if (counts.derived < 2) throw new Error("derivation wrong: " + JSON.stringify(counts));

// Re-open so the app hydrates the crafted events from `seen`, then view the tab.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  reg.killApp("chirp");
});
await page.waitForTimeout(300);
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
});
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(500);
await page.locator('.yore-window[app="chirp"] [role="tab"][data-value="notifications"]').click();
await page.waitForSelector('.yore-window[app="chirp"] .chirp-notif', { timeout: 5000 });
const rows = await page.locator('.yore-window[app="chirp"] .chirp-notif').count();
if (rows < 2) throw new Error("expected >=2 notification rows, got " + String(rows));

await page
  .locator('.yore-window[app="chirp"]')
  .screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-notifications.png" });
console.log("NOTIFICATIONS OK", rows);
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
