// Sticky chrome parity capture (Eric's PR-preview regression: stickies showed the
// STANDARD titlebar/frame). Verifies v1 behaviour: inactive = quiet paper with NO
// titlebar; active = compact 14px close-only titlebar; frame border/active titlebar
// tint to the note's paper accent + retint live on a colour change.
// Reuses a dev server on :8129. Real mouse + measurements, screenshots to scripts/visual/.
import { chromium } from "playwright";

const URL = "http://localhost:8129/index.html?user=test&mocknet=1";
const DIR = "/Home/Library/Stickies";
const OUT = "scripts/visual";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

const boot = async () => {
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
};
const frame = () => page.locator('[data-stickies] [data-wm-key]').first();
const titlebar = () => page.locator('[data-stickies] [data-titlebar]').first();
const count = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0);
const waitCount = (n) => page.waitForFunction((k) => (globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelectorAll("[data-wm-key]").length ?? 0) === k, n, { timeout: 8000 }).catch(() => {});

await boot();
// Clear the store for a deterministic single note.
await page.evaluate(async (dir) => {
  try { const items = await globalThis.__pcBoot.vfs.list(dir); for (const it of items) if (it.type !== "folder") await globalThis.__pcBoot.vfs.remove(it.path); } catch {}
}, DIR);

await page.evaluate(() => globalThis.__pcBoot.launchApp("stickies"));
await waitCount(1);
ok("one sticky auto-created", await count() === 1);

// Type a couple of lines so the ruled paper + text position read clearly.
await page.locator("[data-note-body] textarea").first().click();
await page.keyboard.type("Buy milk\nCall Eric\nShip stickies");
await page.waitForTimeout(300);

// ── ACTIVE state — the note is focused (just typed into it). ─────────────────
const tbVisibleActive = await titlebar().isVisible();
const tbBox = await titlebar().boundingBox();
ok("ACTIVE: compact titlebar is visible", tbVisibleActive);
ok("ACTIVE: titlebar height ≈ 14px (v1 compact)", tbBox && Math.abs(tbBox.height - 14) <= 1, `h=${tbBox?.height}`);
const closeCount = await page.locator('[data-stickies] [data-chrome="close"]').count();
const minMaxCount = await page.locator('[data-stickies] [data-chrome="minimize"], [data-stickies] [data-chrome="maximize"], [data-stickies] [data-chrome="collapse"]').count();
ok("ACTIVE: close button present", closeCount === 1, `close=${closeCount}`);
ok("ACTIVE: NO minimize/maximize/collapse (close-only)", minMaxCount === 0, `mmc=${minMaxCount}`);
// Frame border tinted to the yellow paper accent (rgb 200 168 0), not theme blue.
const borderActive = await frame().evaluate((el) => getComputedStyle(el).borderTopColor);
ok("ACTIVE: frame border tinted to yellow paper accent", /200,\s*168,\s*0/.test(borderActive.replace(/\s/g, "")) || borderActive.includes("200, 168, 0"), `border=${borderActive}`);
await frame().screenshot({ path: `${OUT}/sticky-active.png` });

// ── INACTIVE state — click empty desktop to deactivate. ──────────────────────
await page.mouse.click(840, 600); // far corner, desktop
await page.waitForTimeout(250);
const tbVisibleInactive = await titlebar().isVisible();
ok("INACTIVE: titlebar is HIDDEN (pure paper, v1 parity)", !tbVisibleInactive);
const opacityInactive = await frame().evaluate((el) => getComputedStyle(el).opacity);
ok("INACTIVE: note stays full opacity (readable, no 0.92 dim)", opacityInactive === "1", `opacity=${opacityInactive}`);
await frame().screenshot({ path: `${OUT}/sticky-inactive.png` });

// ── COLOUR change retints the frame live. ────────────────────────────────────
await page.locator("[data-note-body] textarea").first().click(); // reactivate
await page.waitForTimeout(150);
await page.locator("[data-note-body]").first().click({ button: "right" });
await page.waitForTimeout(250);
const pink = page.getByRole("menuitemradio", { name: /pink/i }).or(page.getByRole("menuitem", { name: /pink/i })).first();
const pinkSeen = await pink.count();
if (pinkSeen) {
  await pink.click();
  await page.waitForTimeout(300);
  const borderPink = await frame().evaluate((el) => getComputedStyle(el).borderTopColor);
  ok("COLOUR: frame border retints to pink accent (215 96 144)", borderPink.replace(/\s/g, "").includes("215,96,144"), `border=${borderPink}`);
  const bodyBg = await page.evaluate(() => { const b = globalThis.__pcBoot.winRoot("[data-stickies]")?.querySelector("[data-note-body]"); return b ? getComputedStyle(b).backgroundColor : ""; });
  ok("COLOUR: body paper is pink", bodyBg.replace(/\s/g, "").includes("255,208,224"), `bg=${bodyBg}`);
  await frame().screenshot({ path: `${OUT}/sticky-pink.png` });
} else {
  ok("COLOUR: colour menu opened", false, "pink item not found");
}

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
