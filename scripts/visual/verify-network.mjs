// pc-os/network live verify (run under ?mocknet=1 so ensureOnline resolves with
// no real relays). Launches the network-escape-probe compartment and asserts the
// inert room facade (string-only peer ids, function send/recv, symbol SELF) AND a
// real SELF-loopback send→recv roundtrip. Real multi-peer exchange is Eric's
// PR-preview check. Reuses dev :8099.
import { chromium } from "playwright";

const URL = "http://localhost:8099/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 760, height: 520 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("network-escape-probe"));
await page.waitForFunction(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-network-report]")?.querySelector("[data-network-report]");
  const t = el ? (el.textContent || "") : "";
  return t && t !== "running";
}, null, { timeout: 20000 });

const report = await page.evaluate(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-network-report]")?.querySelector("[data-network-report]");
  return el ? (el.textContent || "") : "";
});
let r = {};
try { r = JSON.parse(report); } catch { /* leave empty → fails below */ }
console.log("  report:", report);

ok("ensureOnline resolves online (mocknet)", r.online === true, `online=${r.online}`);
ok("room facade inert: getPeers() is a string array (no RTCPeerConnection)", r.peersIsArray === true && r.peersAllStrings === true);
ok("makeAction → function send/recv + SELF is a symbol", r.sendIsFn === true && r.recvIsFn === true && r.selfIsSymbol === true);
ok("SELF loopback delivers the inert-cloned payload (non-vacuous send→recv)", r.loopbackOk === true && r.loopbackPeerSelf === true);
ok("room.leave() works", r.leaveOk === true, r.err ? `err=${r.err}` : "");

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
