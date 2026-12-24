/** @import {ChirpEvent} from "../../apps/chirp/store.ts" */
// scripts/chirp/verify-net.mjs — single-peer wiring: start, post, loopback.
import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("console", (m) => {
  console.log("[page]", m.text());
});
await page.goto(`http://localhost:${PORT}/?user=NetTester&mocknet=1&mocknostr=1`);

const ok = await page.evaluate(async () => {
  const net = await import("/apps/chirp/service/net.ts");
  /** @type {ChirpEvent[]} */
  const received = [];
  await net.start({ onEvent: (e) => received.push(e), onRoster: () => {}, onProfile: () => {} });
  const ev = await net.post("hello from net");
  // loopback delivered our own event:
  if (!received.find((e) => e.id === ev.id)) throw new Error("no loopback");
  if (received[0].text !== "hello from net") throw new Error("bad text");
  // roster includes self after hello (self-entry not guaranteed in mocknet; skip)
  return true;
});
console.log("net verify:", ok ? "PASS" : "FAIL");
await browser.close();
if (!ok) process.exit(1);
