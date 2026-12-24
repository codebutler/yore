// scripts/chirp/verify-store.mjs
// Drives store.js in a real browser (IndexedDB) and asserts behavior.
// Run against a no-store dev server: python3 dev-server.py 8099
import { chromium } from "playwright";

const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => {
  console.log("[page]", m.text());
});
await page.goto(`http://localhost:${PORT}/?user=Tester&mocknet=1&mocknostr=1`);
// Wait for the app boot sequence (which includes vfs.init) to settle
// before exercising VFS-backed modules. Store tests use their own IDB
// and don't need this; the follows tests write via the VFS path layer
// which requires /Home/Library to already exist.
await page.waitForLoadState("networkidle");

const ok = await page.evaluate(async () => {
  const s = await import("/apps/chirp/service/store.ts");
  // round-trip mine
  await s.putMyEvent({ id: "a", kind: "post", author: "me", ts: 10, text: "first" });
  await s.putMyEvent({ id: "b", kind: "post", author: "me", ts: 20, text: "second" });
  const since = await s.getMyEventsSince(10);
  if (since.length !== 1 || since[0].id !== "b") throw new Error("getMyEventsSince wrong");
  // seen dedupe + newest-first
  await s.putSeen({ id: "x", author: "u", ts: 1, text: "old" });
  await s.putSeen({ id: "y", author: "u", ts: 2, text: "new" });
  await s.putSeen({ id: "y", author: "u", ts: 2, text: "new" }); // dup id
  const seen = await s.getSeen({ limit: 10 });
  if (seen.length !== 2 || seen[0].id !== "y") throw new Error("getSeen wrong");
  return true;
});
console.log("store verify:", ok ? "PASS" : "FAIL");
if (!ok) process.exit(1);

const okFollows = await page.evaluate(async () => {
  const L = await import("/apps/chirp/service/lists.ts");
  await L.follow("pubA", "Alice");
  await L.follow("pubA", "Alice"); // idempotent
  await L.follow("pubB", "Bob");
  if (!(await L.isFollowing("pubA"))) throw new Error("isFollowing A failed");
  await L.unfollow("pubA");
  const f = await L.getFollows();
  if (f.length !== 1 || f[0].pubkey !== "pubB") throw new Error("follows wrong");
  return true;
});
console.log("lists verify:", okFollows ? "PASS" : "FAIL");
await browser.close();
if (!okFollows) process.exit(1);
