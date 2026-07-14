// scripts/chirp/verify-blocking.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Blocker&mocknet=1`, { waitUntil: "load" });
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector(':is(cb-window, .tk-window)[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(400);

// Craft + persist a foreign post, re-open so it hydrates into the firehose.
const them = await page.evaluate(async () => {
  const proto = await import("/js/chirp/protocol.js");
  const store = await import("/js/chirp/store.js");
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pk = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ev = await proto.makeEvent({ kind: "post", author: pk, ts: Date.now(), text: "spam from blockee" }, kp.privateKey);
  await store.putSeen(ev);
  return pk;
});
await page.evaluate(async () => { (await import("/js/app-registry.js")).killApp("chirp"); });
await page.waitForTimeout(250);
await page.evaluate(async () => { await (await import("/js/app-registry.js")).openApp("chirp"); });
await page.waitForSelector(':is(cb-window, .tk-window)[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post', { timeout: 5000 });
const before = await page.locator(':is(cb-window, .tk-window)[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post').count();
if (before < 1) throw new Error("foreign post not in firehose before block");

// Block them; the firehose should drop their post.
await page.evaluate(async (pk) => {
  const lists = await import("/js/chirp/lists.js");
  await lists.block(pk, "Blockee");
}, them);
await page.waitForTimeout(500);
const after = await page.locator(':is(cb-window, .tk-window)[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post').count();
if (after >= before) throw new Error(`block did not hide post (before=${before} after=${after})`);
const stillBlocked = await page.evaluate(async (pk) => (await import("/js/chirp/lists.js")).isBlocked(pk), them);
if (!stillBlocked) throw new Error("isBlocked false after block");

await page.locator(':is(cb-window, .tk-window)[app="chirp"]').screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-blocking.png" });

// Unblock → posts reappear.
await page.evaluate(async (pk) => { await (await import("/js/chirp/lists.js")).unblock(pk); }, them);
await page.waitForTimeout(500);
const restored = await page.locator(':is(cb-window, .tk-window)[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post').count();
if (restored < before) throw new Error(`unblock did not restore (before=${before} restored=${restored})`);
console.log("BLOCKING OK", JSON.stringify({ before, after, restored }));
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
