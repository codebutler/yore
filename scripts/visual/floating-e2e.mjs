// Verify the body-mount seam (run: `bun scripts/visual/floating-e2e.mjs`).
// Proves mountInBody renders an inert spec into a document.body floating layer
// styled via the GLOBAL (document.head) emotion instance — so a popover/menu/
// dialog that lives OUTSIDE an app's shadow root still gets its style:{} applied
// (the window's shadow-scoped emotion <style> can't reach body content). Asserts
// the layer is body-mounted, the inner node's emotion class resolved a real
// computed color, and dispose() removes the layer.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8747;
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
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const probe = await page.evaluate(() => {
    // A hand-built inert spec (plain data — realize() consumes it directly; no
    // in-compartment import needed). Token color so we can prove global emotion
    // styled it (a resolved rgb, not transparent/empty).
    const spec = {
      _pcui: "el",
      kind: "div",
      style: { background: "rgb(var(--c-accent))", width: "60px", height: "40px" },
      attrs: { "data-floattest": "" },
    };
    const handle = globalThis.__pcBoot.mountInBody(spec);
    const layer = document.querySelector("[data-pcui-float]");
    const inner = layer ? layer.querySelector("[data-floattest]") : null;
    const result = {
      hasLayer: !!layer,
      mountedInBody: layer ? layer.parentNode === document.body : false,
      fixed: layer ? getComputedStyle(layer).position === "fixed" : false,
      hasInner: !!inner,
      innerHasEmotionClass: inner ? /pcui/.test(inner.className) : false,
      bg: inner ? getComputedStyle(inner).backgroundColor : null,
    };
    handle.dispose();
    result.goneAfterDispose = !document.querySelector("[data-pcui-float]");
    return result;
  });
  console.log("probe:", JSON.stringify(probe));
  check("layer mounted into document.body", probe.hasLayer && probe.mountedInBody);
  check("layer is fixed-positioned (floats above windows)", probe.fixed);
  check("inner node realized with a global emotion class", probe.hasInner && probe.innerHasEmotionClass);
  check("style:{} applied via head emotion (computed bg is a real color)",
    !!probe.bg && probe.bg !== "rgba(0, 0, 0, 0)" && probe.bg !== "transparent", probe.bg);
  check("dispose() removes the layer", probe.goneAfterDispose);

  await browser.close();
} catch (e) {
  console.error("verify error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
if (checks.some((c) => !c)) exitCode = 1;
process.exit(exitCode);
