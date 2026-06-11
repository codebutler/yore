// survives-close.mjs — verifies the §13.1 lifecycle on the real desktop: the
// singleton kernel survives a window close (tray icon stays), reopening lands a
// new window on the same kernel, and tray "Shut Down" tears it down (tray icon
// gone). DOM-asserted; needs a kernel boot, so it tolerates #108 (re-run on a
// boot panic → exit 2).
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun survives-close.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8195);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
page.on("pageerror", (e) => { if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message); });
await page.addInitScript(() => { try { localStorage.setItem("cb.boot.mobileWarningDismissed", "1"); } catch {} });
await page.goto(`http://localhost:${port}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("cb-taskbar", { timeout: 20000 });

const winCount = () => page.evaluate(() => document.querySelectorAll('cb-window[app="linux"]').length);
const trayShown = () => page.evaluate(() => !!document.querySelector('cb-tray-icon[data-id="linux"]'));
const panicked = () => page.evaluate(() =>
  [...document.querySelectorAll('cb-window[app="linux"] .xterm-rows, cb-window[app="linux"]')].some((e) => /panic/i.test(e.textContent || "")));

const openLinux = () => page.evaluate(async () => { const r = await import("/js/app-registry.js"); await r.openApp("linux"); });

await openLinux();
await new Promise((r) => setTimeout(r, 20000)); // boot
if (await panicked()) { console.log("[survives-close] INCONCLUSIVE — boot panic (#108); re-run"); await browser.close(); stop(); process.exit(2); }

let pass = true;
const check = (cond, label) => { console.log(`  ${cond ? "ok " : "FAIL"} ${label}`); pass = cond && pass; };
check((await winCount()) === 1, "launch → one Linux window");
check(await trayShown(), "tray icon present");

// Close the window — kernel must survive (tray icon stays).
await page.evaluate(async () => {
  const r = await import("/js/window-actions.js");
  r.closeWindow(document.querySelector('cb-window[app="linux"]'));
});
await new Promise((r) => setTimeout(r, 1500));
check((await winCount()) === 0, "after close → no Linux windows");
check(await trayShown(), "after close → tray icon STILL present (kernel survives)");

// Relaunch → a new window on the same kernel.
await openLinux();
await new Promise((r) => setTimeout(r, 4000));
check((await winCount()) === 1, "relaunch → new window on the same kernel");

// Shut Down (what the tray menu's item calls).
await page.evaluate(async () => { const r = await import("/js/app-registry.js"); await r.quitApp("linux"); });
await new Promise((r) => setTimeout(r, 2000));
check((await winCount()) === 0, "Shut Down → no Linux windows");
check(!(await trayShown()), "Shut Down → tray icon gone");

await browser.close();
stop();
console.log("\n[survives-close] " + (pass ? "PASS" : "FAIL") + " — service survives close, relaunch, Shut Down");
process.exit(pass ? 0 : 1);
