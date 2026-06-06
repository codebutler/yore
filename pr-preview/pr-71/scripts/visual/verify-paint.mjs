// Paint app live verify (#33 / Paint port). Launches paint, checks the toolbox /
// sizes / 28-swatch palette render, then drives real drawing through the
// CanvasController: a pencil drag mutates the bitmap (canvas.toDataURL changes),
// Ctrl+Z reverts it, the fill tool mutates it again, and selecting a tool flips
// its active state. Reads the canvas pixels via toDataURL in the window's shadow
// root. Reuses dev :8099.
import { chromium } from "playwright";

const URL = "http://localhost:8099/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

const dataUrl = () => page.evaluate(() => {
  const c = globalThis.__pcBoot.winRoot?.("[data-paint-canvas]")?.querySelector("[data-paint-canvas]");
  return c && c.toDataURL ? c.toDataURL() : "";
});
const counts = () => page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot?.("[data-paint-canvas]");
  if (!root) return null;
  return {
    tools: root.querySelectorAll("[data-paint-tool]").length,
    sizes: root.querySelectorAll("[data-paint-size]").length,
    swatches: root.querySelectorAll("[data-paint-swatch]").length,
    activeTool: root.querySelector("[data-paint-tool][data-active]")?.getAttribute("data-paint-tool") || "",
  };
});

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("paint"));
await page.waitForFunction(() => {
  const c = globalThis.__pcBoot.winRoot?.("[data-paint-canvas]")?.querySelector("[data-paint-canvas]");
  return !!c;
}, null, { timeout: 15000 });
// Let the draft load + clear-to-white settle.
await page.waitForTimeout(400);

const c0 = await counts();
ok("toolbox renders 8 tools", c0?.tools === 8, `tools=${c0?.tools}`);
ok("4 brush sizes render", c0?.sizes === 4, `sizes=${c0?.sizes}`);
ok("28-colour palette renders", c0?.swatches === 28, `swatches=${c0?.swatches}`);
ok("pencil is the default active tool", c0?.activeTool === "pencil", `active=${c0?.activeTool}`);

const blank = await dataUrl();
const cv = page.locator("[data-paint-canvas]").first();
const box = await cv.boundingBox();
ok("canvas has a layout box", !!box, box ? `${Math.round(box.width)}×${Math.round(box.height)}` : "none");

// ── Pencil drag → the bitmap changes ─────────────────────────────────────────
if (box) {
  await page.mouse.move(box.x + 30, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 90, { steps: 12 });
  await page.mouse.move(box.x + 200, box.y + 40, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(150);
}
const drawn = await dataUrl();
ok("pencil drag mutates the bitmap", drawn !== "" && drawn !== blank, `changed=${drawn !== blank}`);

// ── Ctrl+Z reverts the stroke ────────────────────────────────────────────────
await page.keyboard.down("Control");
await page.keyboard.press("KeyZ");
await page.keyboard.up("Control");
await page.waitForTimeout(150);
const undone = await dataUrl();
ok("Ctrl+Z undoes the stroke (bitmap reverts toward blank)", undone === blank, `revertedToBlank=${undone === blank}`);

// ── Fill tool → bucket-fills (bitmap changes again) ──────────────────────────
await page.locator('[data-paint-tool="fill"]').first().click();
const cFill = await counts();
ok("selecting Fill flips the active tool", cFill?.activeTool === "fill", `active=${cFill?.activeTool}`);
// Pick a colour so the fill is visible against white.
await page.locator('[data-paint-swatch="#ff0000"]').first().click();
if (box) { await page.mouse.click(box.x + 100, box.y + 100); await page.waitForTimeout(150); }
const filled = await dataUrl();
ok("Fill bucket mutates the bitmap", filled !== blank, `changed=${filled !== blank}`);

await page.locator("[data-wm-key]").first().screenshot({ path: "scripts/visual/paint-v2.png" }).catch((e) => console.log("  [screenshot]", String(e).slice(0, 80)));

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
