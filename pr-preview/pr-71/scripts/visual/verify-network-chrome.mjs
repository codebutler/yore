// v2 network chrome live verify (dial-up modal + tray). Under ?mocknet=1, launches
// the network-escape-probe (its ensureOnline drives networkState offline→connecting
// →online). Asserts the dial-up modal mounts during connect, shows the connect
// status + a state-appropriate button, then AUTO-CLOSES shortly after online.
// Reuses dev :8099.
import { chromium } from "playwright";

const URL = "http://localhost:8099/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

const modal = () => page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot?.("[data-net-modal]");
  if (!root) return null;
  const status = root.querySelector("[data-net-status]")?.textContent || "";
  const buttons = ["connect", "cancel", "disconnect"].filter((b) => root.querySelector(`[data-net-${b}]`));
  return { status, buttons };
});

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });

// Launch the network probe — its ensureOnline drives the connect (and thus the modal).
await page.evaluate(() => globalThis.__pcBoot.launchApp("network-escape-probe"));

// The modal mounts on networkState→connecting.
await page.waitForFunction(() => !!globalThis.__pcBoot.winRoot?.("[data-net-modal]"), null, { timeout: 15000 }).catch(() => {});
const shown = await modal();
ok("dial-up modal mounts during connect", !!shown, shown ? `status="${shown.status}" buttons=[${shown.buttons.join(",")}]` : "no modal");
ok("modal shows a connect status line", !!shown && shown.status.length > 0, shown ? `"${shown.status}"` : "");
ok("modal shows a state-appropriate button (cancel/disconnect/connect)", !!shown && shown.buttons.length > 0, shown ? shown.buttons.join(",") : "");

// Capture it (likely the online state — Connected + stats + Disconnect — within the
// auto-close window).
await page.locator("[data-net-modal]").first().screenshot({ path: "scripts/visual/network-modal-v2.png" }).catch(() => {});

// Auto-close: a few seconds after reaching online the modal disposes itself.
await page.waitForFunction(() => !globalThis.__pcBoot.winRoot?.("[data-net-modal]"), null, { timeout: 8000 }).then(() => true).catch(() => false);
const after = await modal();
ok("modal auto-closes after reaching online", after === null, after ? `still showing "${after.status}"` : "");

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
