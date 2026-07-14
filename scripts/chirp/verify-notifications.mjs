// scripts/chirp/verify-notifications.mjs
// Playwright harness for Task 5: Notifications tab + view.
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Notifme&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector(':is(cb-window, .tk-window)[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(400);

// Post one of MY posts, then craft a foreign reply + like targeting it and
// push them through the store + the running app's onEvent via the `evt`
// loopback path. Easiest deterministic injection: call net.post for mine,
// then simulate inbound by writing to seen and re-hydrating the feed.
const counts = await page.evaluate(async () => {
  const net = await import("/js/chirp/net.js");
  const proto = await import("/js/chirp/protocol.js");
  const store = await import("/js/chirp/store.js");
  const id = await import("/js/identity.js");
  const me = await id.loadOrCreate();
  const mine = await net.post("original post for notifs");
  // throwaway author
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const them = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
  const reply = await proto.makeEvent({ kind: "post", author: them, ts: Date.now(), text: "nice!", replyTo: mine.id }, kp.privateKey);
  const likeEv = await proto.makeEvent({ kind: "like", author: them, ts: Date.now() + 1, target: mine.id }, kp.privateKey);
  // Verify the derivation directly.
  const notifs = await import("/js/chirp/notifications.js");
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
  const reg = await import("/js/app-registry.js");
  reg.killApp("chirp");
});
await page.waitForTimeout(300);
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector(':is(cb-window, .tk-window)[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(500);
await page.locator(':is(cb-window, .tk-window)[app="chirp"] [role="tab"][data-value="notifications"]').click();
await page.waitForSelector(':is(cb-window, .tk-window)[app="chirp"] .chirp-notif', { timeout: 5000 });
const rows = await page.locator(':is(cb-window, .tk-window)[app="chirp"] .chirp-notif').count();
if (rows < 2) throw new Error("expected >=2 notification rows, got " + rows);

await page.locator(':is(cb-window, .tk-window)[app="chirp"]').screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-notifications.png" });
console.log("NOTIFICATIONS OK", rows);
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
