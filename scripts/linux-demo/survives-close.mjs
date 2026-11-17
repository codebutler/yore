// survives-close.mjs — verifies the §13.1 lifecycle on the real desktop. Since
// the Terminal-owns-windows split (issue #74 follow-up): Linux owns NO windows;
// launching it opens a Terminal window (app:"terminal") whose first tab is a
// Linux console. The singleton kernel survives a window close (tray icon
// stays), reopening lands a new window on the same kernel, and tray "Shut Down"
// kills the kernel + tray while a still-open window's tab gets the hangup
// notice ("[Linux has shut down]"). DOM-asserted; needs a kernel boot, so it
// tolerates #108 (re-run on a boot panic → exit 2).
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
const stop = () => {
  try {
    server.kill();
  } catch {}
};
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

/** @import {LaunchOptions} from "playwright" */
/** @type {LaunchOptions} */
const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
page.on("pageerror", (e) => {
  if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message);
});
await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
    // xterm.js renderer: DOM rows (readable textContent) — Ghostty is canvas.
    localStorage.setItem("yore.term.defaults", JSON.stringify({ shell: "ash" }));
    localStorage.setItem("yore.terminal.backend", "xterm");
  } catch {}
});
await page.goto(`http://localhost:${String(port)}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#yore-taskbar", { timeout: 20000 });

const winCount = () =>
  page.evaluate(() => document.querySelectorAll('.yore-window[app="terminal"]').length);
const trayShown = () => page.evaluate(() => !!document.querySelector("#yore-tray > #linux"));
const termText = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.yore-window[app="terminal"]')]
      .map((w) => {
        /** @type {unknown} */ const root = Reflect.get(w, "$root");
        if (root != null && !(root instanceof Element) && !(root instanceof DocumentFragment))
          throw new TypeError("Linux lifecycle probe requires a DOM window root");
        return root?.textContent || w.textContent || "";
      })
      .join("\n"),
  );
const panicked = async () => /panic/i.test(await termText());

const openLinux = () =>
  page.evaluate(async () => {
    const r = await import("/sdk/system/apps.ts");
    await r.openApp("linux");
  });

await openLinux();
await new Promise((r) => setTimeout(r, 20000)); // boot
if (await panicked()) {
  console.log("[survives-close] INCONCLUSIVE — boot panic (#108); re-run");
  await browser.close();
  stop();
  process.exit(2);
}

let pass = true;
/** @param {boolean} cond @param {string} label */
const check = (cond, label) => {
  console.log(`  ${cond ? "ok " : "FAIL"} ${label}`);
  pass = cond && pass;
};
check((await winCount()) === 1, "launch → one Terminal window (Linux tab)");
check(await trayShown(), "tray icon present");

// Close the window — kernel must survive (tray icon stays).
await page.evaluate(async () => {
  const r = await import("/sdk/system/windows.ts");
  const apps = await import("/sdk/system/apps.ts");
  const win = apps.appWindows("terminal").at(-1);
  if (!win) throw new Error("Linux Terminal window is absent");
  await r.closeWindow(win);
});
await new Promise((r) => setTimeout(r, 1500));
check((await winCount()) === 0, "after close → no Terminal windows");
check(await trayShown(), "after close → tray icon STILL present (kernel survives)");

// Relaunch → a new window on the same kernel.
await openLinux();
await new Promise((r) => setTimeout(r, 4000));
check((await winCount()) === 1, "relaunch → new window on the same kernel");

// Shut Down (what the tray menu's item calls) — with the window still open:
// the kernel + tray go away; the Terminal window STAYS, its tab hung up.
await page.evaluate(async () => {
  const r = await import("/sdk/system/apps.ts");
  await r.quitApp("linux");
});
await new Promise((r) => setTimeout(r, 2000));
check((await winCount()) === 1, "Shut Down → Terminal window stays open");
check(/Linux has shut down/.test(await termText()), "Shut Down → tab shows the hangup notice");
check(!(await trayShown()), "Shut Down → tray icon gone");

await browser.close();
stop();
/** @returns {boolean} */
const passed = () => pass;
console.log(
  "\n[survives-close] " +
    (passed() ? "PASS" : "FAIL") +
    " — service survives close, relaunch, Shut Down",
);
process.exit(passed() ? 0 : 1);
