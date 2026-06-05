// Phase 0 acceptance gate (run: `bun scripts/visual/hello-e2e.mjs`).
// Standalone Playwright script — named *-e2e (not *.spec/*.test) so `bun test`
// doesn't auto-launch a browser during unit tests.
// Proves the full pipeline: .tsx → SW transpile → SES Compartment → Solid
// universal renderer → per-window Shadow DOM → visible text, with DOM
// unreachable from the app. Launches its own no-store dev server + headless
// Chromium, asserts, screenshots the rendered hello window.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8744;
const BASE = `http://localhost:${PORT}`;

function startServer() {
  const proc = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
  return proc;
}
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/index.html`);
      if (r.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("dev server did not start");
}

const assertions = [];
function check(name, cond, detail) {
  assertions.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

const server = startServer();
let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const consoleErrors = [];
  // SES emits intrinsic-removal warnings on lockdown; only true errors count.
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push("PAGEERROR: " + e.message));

  // Cold load registers SW + reloads; settle, then load the controlled page.
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  // Boot now lands on the desktop shell (taskbar), not a lone hello window —
  // launch hello explicitly to exercise the Phase-0 SES→spec→shadow pipeline.
  await page.evaluate(() => globalThis.__pcBoot.launchApp("hello"));
  await page.waitForTimeout(250);

  // 1. Greeting visible through the full pipeline.
  const probe = await page.evaluate(() => {
    const host = [...document.body.querySelectorAll("div")].find((d) => d.shadowRoot);
    const root = host?.shadowRoot;
    return {
      text: root ? root.textContent : "(no shadow host)",
      styleInShadow: root ? !!root.querySelector("style[data-emotion]") : false,
      hashedClass: root ? /class="pcui-[a-z0-9]+"/.test(root.innerHTML) : false,
    };
  });
  check("greeting text renders", probe.text.includes("Hello from a SES compartment"), JSON.stringify(probe.text));
  check("emotion <style> lands inside the shadow root", probe.styleInShadow);
  check("hashed emotion class applied", probe.hashedClass);

  // 2. Zero console errors during boot.
  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  // Screenshot the rendered hello window (before the evil app mounts a second
  // host below it).
  const shotPath = join(REPO, "scripts", "visual", "hello-phase0.png");
  const box = await page.evaluate(() => {
    const host = [...document.body.querySelectorAll("div")].find((d) => d.shadowRoot && d.shadowRoot.textContent.includes("SES compartment"));
    if (!host) return null;
    const r = host.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await page.screenshot({ path: shotPath, clip: box ? { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16 } : undefined });
  console.log("screenshot:", shotPath);

  // 3. DOM ban holds at runtime: load the evil app inside a compartment and
  //    confirm its App() reports document is sealed (undefined).
  const evil = await page.evaluate(async () => {
    // SES rejects dynamic import() in evaluated strings, so reach the host
    // launcher through the boot debug hook. The evil app's Label text encodes
    // whether `globalThis.document` leaked inside its compartment.
    await globalThis.__pcBoot.launchApp("hello-evil");
    await new Promise((r) => requestAnimationFrame(r));
    // a hello window is already open, so resolve the evil window by its
    // distinctive sealed-document readout (NOT launchApp's host return).
    const host = [...document.body.children].find((d) => d.shadowRoot && /sealed/.test(d.shadowRoot.textContent || ""));
    return host ? host.shadowRoot.textContent : "(evil window not found)";
  });
  check("evil app sees document as sealed (undefined)", evil.includes("undefined (sealed)"), evil);

  await browser.close();
} catch (e) {
  console.error("spec error:", e);
  exitCode = 1;
} finally {
  server.kill();
}

if (assertions.some((a) => !a.ok)) exitCode = 1;
process.exit(exitCode);
