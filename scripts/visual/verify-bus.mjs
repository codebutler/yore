// pc-os/bus live verify — launches the bus-probe compartment and asserts the
// host broker delivered correctly in the real SES runtime: 2 signals seen (3rd
// after unsubscribe dropped), property log ["idle","running"] (no-op + post-
// unsubscribe set dropped), inert clone, non-cloneable rejection. Reuses dev :8099.
import { chromium } from "playwright";

const URL = "http://localhost:8099/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 700, height: 480 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("bus-probe"));
await page.waitForFunction(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-bus-report]")?.querySelector("[data-bus-report]");
  const t = el ? (el.textContent || "") : "";
  return t && t !== "running";
}, null, { timeout: 15000 });

const report = await page.evaluate(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-bus-report]")?.querySelector("[data-bus-report]");
  return el ? (el.textContent || "") : "";
});
let r = {};
try { r = JSON.parse(report); } catch { /* leave empty → fails below */ }

ok("signal delivery + unsubscribe (2 seen, 3rd dropped)", r.sigCount === 2, `sigCount=${r.sigCount}`);
ok("property bootstrap + change + no-op + unsubscribe", JSON.stringify(r.propLog) === JSON.stringify(["idle", "running"]), `propLog=${JSON.stringify(r.propLog)}`);
ok("inert clone (mutated original invisible to subscriber)", r.cloneInert === true, `cloneInert=${r.cloneInert}`);
ok("non-cloneable payload rejected at emit", r.fnRejected === true, `fnRejected=${r.fnRejected}`);

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
