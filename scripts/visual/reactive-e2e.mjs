// Reactivity determination (run: `bun scripts/visual/reactive-e2e.mjs`).
// Launches the reactive-probe app, reads the count Label, clicks the increment
// button, and re-reads. If the count changes, the renderer propagates Solid
// signal changes to the DOM (reactive). If it stays, the renderer is eager —
// function-accessor children are called once and never re-run (a foundation gap
// that blocks ListView + every dynamic app). Reports the verdict; does NOT fail
// the build either way (it is a diagnostic).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8749;
const BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dev server did not start");
}

let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("PAGEERROR: " + e.message));
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const result = await page.evaluate(async () => {
    await globalThis.__pcBoot.launchApp("reactive-probe");
    await new Promise((r) => requestAnimationFrame(r));
    const root = globalThis.__pcBoot.winRoot("[data-window-body]");
    const before = root.textContent;
    // Click the "inc" button specifically — NOT the first [role="button"], which
    // in a Window is the close CHROME control (clicking it closes the window and
    // looks like a "wipe"). Match by its label text.
    const btn = [...root.querySelectorAll('[role="button"]')].find((b) =>
      (b.textContent || "").includes("inc"),
    );
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r, 30));
    const after = root.textContent;
    return { before, after, hadButton: !!btn };
  });

  const reBefore = (result.before.match(/count:(\d+)/) || [])[1];
  const reAfter = (result.after.match(/count:(\d+)/) || [])[1];
  console.log("RAW before:", JSON.stringify(result.before));
  console.log("RAW after: ", JSON.stringify(result.after));
  console.log("count before click:", reBefore, "| after click:", reAfter);
  console.log("button found:", result.hadButton, "| console errors:", consoleErrors.length);
  if (reAfter !== reBefore && reAfter != null) {
    console.log("VERDICT: REACTIVE ✓ — signal change propagated to the DOM");
  } else {
    console.log("VERDICT: EAGER ✗ — function-accessor child did NOT re-run on signal change (renderer needs reactive insert wiring)");
  }

  await browser.close();
} catch (e) {
  console.error("probe error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
