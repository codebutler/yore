// Flick (ASCIImation player) live verify (#81) — also the end-to-end SeekBar check.
// Loads the bundled movies/starwars via pc-os/assets, renders frames, scrubs via
// the SeekBar (real mouse drag → frame changes + fill moves), toggles the progress
// readout, and plays (frames advance via pc-os/time). Reuses dev :8129.
import { chromium } from "playwright";

const URL = "http://localhost:8129/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
page.on("console", (m) => { if (m.type() === "error") console.log("  [console.error]", m.text()); });

let pass = 0, fail = 0;
const ok = (label, cond, extra = "") => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? "  — " + extra : ""}`); };

const boot = async () => {
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
};
const screenText = () => page.evaluate(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-flick-screen]")?.querySelector("[data-flick-screen]");
  return el ? (el.textContent || "") : "";
});
const progressText = () => page.evaluate(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-flick-progress]")?.querySelector("[data-flick-progress]");
  return el ? (el.textContent || "").trim() : "";
});

await boot();
await page.evaluate(() => globalThis.__pcBoot.launchApp("flick"));
// Frame 0 renders once the asset loads + parses.
await page.waitForFunction(() => {
  const el = globalThis.__pcBoot.winRoot?.("[data-flick-screen]")?.querySelector("[data-flick-screen]");
  return (el?.textContent || "").includes("\n");
}, null, { timeout: 15000 });

const frame0 = await screenText();
ok("loads movies/starwars via pc-os/assets + renders a 13-row frame", frame0.split("\n").length === 13, `rows=${frame0.split("\n").length}`);

// ── SeekBar scrub (the end-to-end SeekBar verification) ──────────────────────
const slider = page.locator('[role="slider"]').first();
const box = await slider.boundingBox();
ok("transport has a SeekBar (role=slider)", !!box, box ? `w=${Math.round(box.width)}` : "no slider");
if (box) {
  // Real mouse drag from ~10% → ~65% of the track → seek to a later frame.
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const seeked = await screenText();
  ok("SeekBar drag scrubs to a different frame (frame render follows idx)", seeked !== frame0 && seeked.split("\n").length === 13, `changed=${seeked !== frame0}`);
}

// ── progress readout toggle (time ↔ frames) ──────────────────────────────────
const p1 = await progressText();
await page.locator("[data-flick-progress]").first().click();
await page.waitForTimeout(150);
const p2 = await progressText();
// "time" shows "m:ss / m:ss" (has ':'); "frames" shows "N / M" (no ':').
ok("progress readout toggles time ↔ frames format", p1 !== p2 && (p1.includes(":") !== p2.includes(":")), `"${p1}" → "${p2}"`);

// ── play advances frames (pc-os/time scheduler) ──────────────────────────────
const before = await progressText();
await page.locator("[data-flick-play]").first().click();
// Poll up to 3.5s for the frame to advance (most asciimation dwells are ~133–200ms;
// a seeked-onto long pause frame is the only way this wouldn't move in the window).
let advanced = false, after = before;
for (let i = 0; i < 24; i++) { after = await progressText(); if (after !== before) { advanced = true; break; } await page.waitForTimeout(150); }
ok("Play advances frames over time (pc-os/time scheduler)", advanced, `"${before}" → "${after}"`);
await page.locator("[data-flick-play]").first().click(); // pause

// Capture the rendered window (warm state — the frame is up, so this is reliable
// where a cold-boot capture races the SW + 2MB asset fetch). flick is the only
// window (singleton key "singleton:Flick"), so select the generic window frame.
await page.locator("[data-wm-key]").first().screenshot({ path: "scripts/visual/flick.png" }).catch((e) => console.log("  [screenshot]", String(e).slice(0, 80)));

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
