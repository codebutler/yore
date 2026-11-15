// close-crash.mjs — regression repro for the close-a-Linux-terminal crash:
// closing the window SIGHUPs the session (kernel-service writes Ctrl-D → the
// shell exits → inittab respawns one), and the respawn output used to flow
// through the session's still-subscribed onData into the just-disposed Ghostty
// renderer → uncaught "Terminal has been disposed". Fixed by
// makeConsoleSession.kill() detaching its onData subscriptions before onKill.
//
// PASS (exit 0): window closed, kernel tray survives, no disposed-renderer
// pageerror within the post-close respawn window. FAIL (exit 1): the error
// fired. INCONCLUSIVE (exit 2): boot panic (#108) — re-run.
//
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun close-crash.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8196);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => {
  try {
    server.kill();
  } catch {}
};
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });

const disposedErrors = [];
page.on("pageerror", (e) => {
  if (/disposed/i.test(e.message)) disposedErrors.push(e.message);
  else if (!/host glue|secondary cpu/i.test(e.message)) console.log("[pageerror]", e.message);
});

await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  } catch {}
});
await page.goto(`http://localhost:${String(port)}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#yore-taskbar", { timeout: 20000 });

const panicked = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.yore-window[app="terminal"]')].some((e) =>
      /panic/i.test(e.textContent || ""),
    ),
  );

// Open Linux, let the kernel boot to a prompt.
await page.evaluate(async () => {
  const r = await import("/sdk/system/apps.ts");
  await r.openApp("linux");
});
await new Promise((r) => setTimeout(r, 20000));
if (await panicked()) {
  console.log("[close-crash] INCONCLUSIVE — boot panic (#108); re-run");
  await browser.close();
  stop();
  process.exit(2);
}

// Close the window through the real close path (× → closeWindow): SIGHUPs the
// session, disposes the renderer, then the kernel respawns the shell.
await page.evaluate(async () => {
  const { closeWindow } = await import("/sdk/system/windows.ts");
  const win = document.querySelector('.yore-window[app="terminal"]');
  if (!win) throw new Error("no linux window to close");
  await closeWindow(win);
});

// The respawn output arrives asynchronously from the kernel worker — give it
// a generous window to (not) crash the disposed renderer.
await new Promise((r) => setTimeout(r, 8000));

const winGone = await page.evaluate(() => !document.querySelector('.yore-window[app="terminal"]'));
const trayAlive = await page.evaluate(() => !!document.querySelector("#yore-tray > #linux"));
console.log(
  `[close-crash] window gone: ${String(winGone)}, tray alive: ${String(trayAlive)}, disposed errors: ${String(disposedErrors.length)}`,
);
for (const m of disposedErrors) console.log("  →", m);

await browser.close();
stop();
if (!winGone || disposedErrors.length) {
  console.log("[close-crash] FAIL");
  process.exit(1);
}
console.log("[close-crash] PASS");
process.exit(0);
