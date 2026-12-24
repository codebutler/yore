// scripts/chirp/verify-blocking.mjs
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
await page.goto(`http://localhost:${port}/?user=Blocker&mocknet=1&mocknostr=1`, {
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

// Craft + persist a foreign post, re-open so it hydrates into the firehose.
const them = await page.evaluate(async () => {
  const proto = await import("/apps/chirp/service/protocol.ts");
  const store = await import("/apps/chirp/service/store.ts");
  const id = await import("/sdk/system/identity/internal/keys.ts");
  const themKp = id.generateKeypair();
  const pk = themKp.nostrPubkey;
  const ev = await proto.makeEvent(
    { kind: "post", author: pk, ts: Date.now(), text: "spam from blockee" },
    (m) => id.signBytes(themKp.nostrPrivKey, m),
  );
  await store.putSeen(ev);
  return pk;
});
await page.evaluate(async () => {
  (await import("/sdk/system/apps.ts")).killApp("chirp");
});
await page.waitForTimeout(250);
await page.evaluate(async () => {
  await (await import("/sdk/system/apps.ts")).openApp("chirp");
});
await page.waitForSelector(
  '.yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post',
  { timeout: 5000 },
);
const before = await page
  .locator('.yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post')
  .count();
if (before < 1) throw new Error("foreign post not in firehose before block");

// Block them; the firehose should drop their post.
await page.evaluate(async (pk) => {
  const lists = await import("/apps/chirp/service/lists.ts");
  await lists.block(pk, "Blockee");
}, them);
await page.waitForTimeout(500);
const after = await page
  .locator('.yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post')
  .count();
if (after >= before)
  throw new Error(`block did not hide post (before=${String(before)} after=${String(after)})`);
const stillBlocked = await page.evaluate(
  async (pk) => (await import("/apps/chirp/service/lists.ts")).isBlocked(pk),
  them,
);
if (!stillBlocked) throw new Error("isBlocked false after block");

await page
  .locator('.yore-window[app="chirp"]')
  .screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-blocking.png" });

// Unblock → posts reappear.
await page.evaluate(async (pk) => {
  await (await import("/apps/chirp/service/lists.ts")).unblock(pk);
}, them);
await page.waitForTimeout(500);
const restored = await page
  .locator('.yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post')
  .count();
if (restored < before)
  throw new Error(
    `unblock did not restore (before=${String(before)} restored=${String(restored)})`,
  );
console.log("BLOCKING OK", JSON.stringify({ before, after, restored }));
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
