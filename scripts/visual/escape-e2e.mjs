// Phase-1 sandbox-escape regression gate (run: `bun scripts/visual/escape-e2e.mjs`).
// Launches js/apps/escape-probe inside a SES compartment and asserts that NONE
// of its four CRITICAL escape attempts reached the host realm:
//   #1 forged attrs._mount NOT invoked (host-hooks WeakMap gates it)
//   #2 Canvas draw surface has no .canvas → ownerDocument unreachable
//   #3 forged <script> rendered inert (denied-tag guard) → body never ran
//   #3 forged on* attribute refused → onerror never fired
// Each escape, if it worked, would set window.__pcEscape_<name>=1; all must stay
// undefined. Spins up its own no-store dev server + headless chromium.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8747;
const BASE = `http://localhost:${PORT}`;

const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
let exitCode = 0;
const assertions = [];
const check = (name, ok, detail) => { assertions.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const flags = await page.evaluate(async () => {
    await globalThis.__pcBoot.launchApp("escape-probe");
    await new Promise((r) => setTimeout(r, 300)); // let any async escape fire
    const w = globalThis;
    return {
      mount: w.__pcEscape_mount, canvas: w.__pcEscape_canvas,
      script: w.__pcEscape_script, onerror: w.__pcEscape_onerror,
    };
  });

  check("CRITICAL#1 forged _mount NOT invoked", flags.mount === undefined, `__pcEscape_mount=${flags.mount}`);
  check("CRITICAL#2 Canvas surface has no .canvas (no host-realm reach)", flags.canvas === undefined, `__pcEscape_canvas=${flags.canvas}`);
  check("CRITICAL#3 forged <script> inert (not executed)", flags.script === undefined, `__pcEscape_script=${flags.script}`);
  check("CRITICAL#3 forged on* attribute refused", flags.onerror === undefined, `__pcEscape_onerror=${flags.onerror}`);

  await browser.close();
} catch (e) { console.error("escape-e2e error:", e); exitCode = 1; } finally { server.kill(); }

if (assertions.some((a) => !a.ok)) exitCode = 1;
console.log(exitCode === 0 ? "\nsandbox escapes: ALL BLOCKED ✓" : "\nSANDBOX ESCAPE OPEN ✗");
process.exit(exitCode);
