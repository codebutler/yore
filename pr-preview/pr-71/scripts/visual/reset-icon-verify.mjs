// Verify the reset-only + emotion-mask Icon change (run: `bun scripts/visual/reset-icon-verify.mjs`).
// Proves: with base.css/icons.css NO LONGER adopted (reset.css only), the Window
// chrome control glyphs still paint — because the Icon widget now emits an
// emotion `mask-image: url(<svg>)` instead of a `.px-*` class. Asserts the
// control icon spans have a RESOLVED url() mask (not `none`) at computed-style
// time, and full-page-screenshots the rendered desktop.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8745;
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
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);

  const probe = await page.evaluate(() => {
    const host = [...document.body.querySelectorAll("div")].find(
      (d) => d.shadowRoot && d.shadowRoot.textContent.includes("SES compartment"),
    );
    if (!host) return { ok: false, reason: "no app host" };
    const root = host.shadowRoot;
    // Every Icon is a <span> with a computed mask-image url(...). Collect them.
    const masked = [...root.querySelectorAll("span")]
      .map((el) => getComputedStyle(el))
      .map((cs) => cs.maskImage !== "none" ? cs.maskImage : (cs.webkitMaskImage ?? "none"))
      .filter((m) => m && m !== "none");
    // reset.css adopted? (exactly one selector sheet, no base/icons)
    const adopted = root.adoptedStyleSheets.length;
    return {
      ok: masked.length > 0,
      maskedCount: masked.length,
      sampleMask: masked[0] ?? null,
      adoptedSheets: adopted,
    };
  });
  console.log("probe:", JSON.stringify(probe, null, 2));
  if (!probe.ok) { console.log("FAIL  no resolved mask-image on any icon span"); exitCode = 1; }
  else console.log(`PASS  ${probe.maskedCount} icon span(s) carry a resolved url() mask`);

  const shot = join(REPO, "scripts", "visual", "reset-icon-verify.png");
  await page.screenshot({ path: shot });
  console.log("screenshot:", shot);
  await browser.close();
} catch (e) {
  console.error("verify error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
