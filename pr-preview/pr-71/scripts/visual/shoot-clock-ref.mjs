// Re-capture the v1 clock ref with the clock FROZEN to a fixed instant, so the
// clock surface (analog hands + digital readout + month calendar — all live-time
// dependent) can be pixel-gated against v2 frozen to the same instant.
//
// v1 (the origin/main worktree on :8098) has no code-level clock mock, so we freeze
// Date at the BROWSER level via Playwright page.clock.setFixedTime — v1's
// legacy/time.js now() does `new Date()` (then pins the year to 2003), so a fixed
// Date freezes it. The instant is a 2003 value so v1's year-pin is a no-op and v2
// (?mockTime, no pin) shows the identical instant.
//
//   node scripts/visual/shoot-clock-ref.mjs            # uses :8098 (v1 worktree)
//
// Then: bun scripts/visual/parity-gate.mjs clock --port 8099 --mock-time 2003-06-15T10:10:30
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const T = "2003-06-15T10:10:30";       // MUST match the gate's --mock-time
const V1 = "http://localhost:8098";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
await page.clock.setFixedTime(new Date(T));
await page.goto(`${V1}/index.html?user=test`, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
const box = await page.evaluate(async () => {
  const m = await import("/js/app-registry.js");
  await m.openApp("clock");
  await new Promise((r) => setTimeout(r, 1200));
  const win = [...document.querySelectorAll("cb-window")].find((w) => (w.getAttribute("app") || "") === "clock");
  if (!win) return null;
  const r = win.getBoundingClientRect();
  return { x: r.x, y: r.y, w: Math.round(r.width), h: Math.round(r.height) };
});
if (!box) { console.error("clock window not found on v1"); process.exit(1); }
const out = join(HERE, "ref-v1", "clock.png");
await page.screenshot({ path: out, clip: { x: box.x, y: box.y, width: box.w, height: box.h } });
console.log(`v1 clock ref re-captured FROZEN at ${T} → ${out} (${box.w}×${box.h})`);
await browser.close();
