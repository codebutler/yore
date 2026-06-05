// Verify the sandbox console (run: `bun scripts/visual/console-e2e.mjs`).
// Launches console-probe (App() calls console.log/warn). Asserts: the window
// mounts with its content (no BrokenAppFrame — i.e. console.* did NOT throw),
// and the host console received the app-id-prefixed message.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8755;
const BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dev server did not start");
}
const checks = [];
const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const hostLogs = [];
  page.on("console", (m) => hostLogs.push(m.text()));
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const text = await page.evaluate(async () => {
    await globalThis.__pcBoot.launchApp("console-probe");
    await new Promise((r) => requestAnimationFrame(r));
    return globalThis.__pcBoot.winRoot("[data-window-body]").textContent;
  });
  check("app mounted (no BrokenAppFrame → console.* did not throw)",
    text.includes("console ok") && !text.includes("Something went wrong"), JSON.stringify(text));
  check("host console received the app-id-prefixed log",
    hostLogs.some((l) => l.includes("[console-probe]") && l.includes("hi from app")),
    hostLogs.filter((l) => l.includes("console-probe")).join(" | "));
  check("no uncaught page error", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
} catch (e) {
  console.error("verify error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
if (checks.some((c) => !c)) exitCode = 1;
process.exit(exitCode);
