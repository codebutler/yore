// scripts/chirp/verify-store.mjs
// Drives store.js in a real browser (IndexedDB) and asserts behavior.
// Run against a no-store dev server: python3 dev-server.py 8099
import { chromium } from "playwright";

const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => console.log("[page]", m.text()));
await page.goto(`http://localhost:${PORT}/?user=Tester`);

const ok = await page.evaluate(async () => {
  const s = await import("/js/chirp/store.js");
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
await browser.close();
if (!ok) process.exit(1);
