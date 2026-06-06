// Phase-1 ErrorBoundary regression gate (run: `bun scripts/visual/errorboundary-e2e.mjs`).
// Spec §"Sandbox failure modes" row 3: the Solid root running an app's tree has
// an error boundary at the top; a caught throw renders an in-window error
// placeholder (BrokenAppFrame + a Reload button), and OTHER apps' windows are
// unaffected.
//
// Drives the running desktop headless:
//   1. Launch js/test-apps/throw-probe — its App() builds, then a createEffect throws
//      AFTER the synchronous build pass (the case the old sync-only try/catch
//      missed). Assert its window shows "Something went wrong" + a Reload button
//      (NOT the app's own Label, NOT a blank/escaped crash).
//   2. The already-mounted `hello` window must still show its greeting (a sibling
//      app's window is unaffected by the throwing app).
//   3. No pageerror escaped (the throw was caught, not uncaught).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8749;
const BASE = `http://localhost:${PORT}`;

const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
let exitCode = 0;
const assertions = [];
const check = (name, ok, detail) => {
  assertions.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const result = await page.evaluate(async () => {
    // A sibling window must already be up so we can assert the throw is ISOLATED
    // to the throwing window (the test's premise — see header). Launch hello first.
    await globalThis.__pcBoot.launchApp("hello");
    await new Promise((r) => setTimeout(r, 150));
    await globalThis.__pcBoot.launchApp("throw-probe");
    await new Promise((r) => setTimeout(r, 300));
    // A throwing app renders the ErrorBoundary fallback (role=alert) IN PLACE OF
    // the normal window body, so resolve the window root by the alert frame.
    const root = globalThis.__pcBoot.winRoot('[role="alert"]');
    const helloHost = [...document.body.querySelectorAll("div")].find(
      (d) => d.shadowRoot && d.shadowRoot.textContent.includes("SES compartment"),
    );
    return {
      throwText: root ? root.textContent : "(no shadow host)",
      hasAlert: root ? !!root.querySelector('[role="alert"]') : false,
      hasReload: root
        ? [...root.querySelectorAll("button")].some((b) => /reload/i.test(b.textContent))
        : false,
      helloAlive: !!helloHost && helloHost.shadowRoot.textContent.includes("Hello from a SES compartment"),
    };
  });

  check("throwing app renders the error frame", result.throwText.includes("Something went wrong"), JSON.stringify(result.throwText));
  check("error frame is role=alert", result.hasAlert);
  check("error frame has a Reload button", result.hasReload);
  check("app's own Label was NOT rendered", !result.throwText.includes("this text should be replaced"), result.throwText);
  check("sibling hello window unaffected", result.helloAlive);
  check("no uncaught pageerror escaped", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
} catch (e) {
  console.error("errorboundary-e2e error:", e);
  exitCode = 1;
} finally {
  server.kill();
}

if (assertions.some((a) => !a.ok)) exitCode = 1;
console.log(exitCode === 0 ? "\nErrorBoundary: CATCHES reactive throw, isolates window ✓" : "\nERRORBOUNDARY GATE FAILED ✗");
process.exit(exitCode);
