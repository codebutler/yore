// Groove (drum machine) live structural verify (#82). Confirms the 8×16 grid +
// transport render, a cell toggles on a real click (data-on), Play starts the
// pc-os/time scheduler + advances the audio-clock playhead (data-current moves
// past column 0), and Stop clears it. The AUDIBLE check is the PR preview (Eric);
// here we run Chromium with autoplay allowed so the AudioContext clock advances.
// Reuses dev :8099.
import { chromium } from "playwright";

const URL = "http://localhost:8099/index.html?user=test&mocknet=1";
const browser = await chromium.launch({ args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });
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

// Read the groove window's content root (the app body shadow root).
const cellInfo = () => page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot?.("[data-groove-bpm]");
  if (!root) return null;
  const cells = [...root.querySelectorAll("[data-groove-cell]")];
  const on = cells.filter((c) => c.hasAttribute("data-on")).map((c) => c.getAttribute("data-groove-cell"));
  const current = cells.filter((c) => c.hasAttribute("data-current")).map((c) => Number(c.getAttribute("data-groove-cell").split(":")[1]));
  const beat = cells.filter((c) => c.hasAttribute("data-beat")).length;
  const playEl = root.querySelector("[data-groove-play]");
  const readoutEls = [...root.querySelectorAll("span")].map((s) => (s.textContent || "").trim());
  return { count: cells.length, on, current, beat, playing: playEl?.getAttribute("data-groove-play") || "", readout: readoutEls.find((t) => /^\d+\/16$/.test(t)) || "" };
});

await boot();
await page.evaluate(() => globalThis.__pcBoot.launchApp("groove"));
await page.waitForFunction(() => {
  const root = globalThis.__pcBoot.winRoot?.("[data-groove-bpm]");
  return !!root && root.querySelectorAll("[data-groove-cell]").length === 128;
}, null, { timeout: 15000 });

const initial = await cellInfo();
ok("grid renders 8 voices × 16 steps = 128 cells", initial.count === 128, `count=${initial.count}`);
ok("beat columns tinted (every 4th step → 8 rows × 4 = 32)", initial.beat === 32, `beat=${initial.beat}`);
ok("readout starts at 1/16 while stopped", initial.readout === "1/16", `readout="${initial.readout}"`);
ok("no cells lit on a fresh pattern", initial.on.length === 0, `on=${initial.on.length}`);

// ── toggle a cell via a real click ───────────────────────────────────────────
await page.locator('[data-groove-cell="0:0"]').first().click();
await page.waitForTimeout(120);
const afterToggle = await cellInfo();
ok("clicking a cell lights it (data-on)", afterToggle.on.includes("0:0"), `on=[${afterToggle.on.join(",")}]`);

// Light a few more so playback is audible/visible.
for (const sel of ['[data-groove-cell="0:4"]', '[data-groove-cell="2:2"]', '[data-groove-cell="4:8"]']) {
  await page.locator(sel).first().click();
}
await page.waitForTimeout(80);

// ── Play: scheduler + audio-clock playhead advance ───────────────────────────
await page.locator("[data-groove-play]").first().click();
await page.waitForTimeout(60);
const playingState = await cellInfo();
ok("Play sets the play button to the playing state (px-stop)", playingState.playing === "playing", `state="${playingState.playing}"`);

// Poll up to ~3s for the playhead to advance past column 0 (proves the audio
// clock ticks + the per-cell data-current effect tracks it).
let advanced = false, seen = -1, readoutMoved = false;
for (let i = 0; i < 30; i++) {
  const s = await cellInfo();
  const maxCur = s.current.length ? Math.max(...s.current) : -1;
  if (maxCur > seen) seen = maxCur;
  if (maxCur > 0) advanced = true;
  if (s.readout && s.readout !== "1/16") readoutMoved = true;
  if (advanced && readoutMoved) break;
  await page.waitForTimeout(100);
}
ok("playhead advances past column 0 over time (audio-clock scheduler)", advanced, `maxStepSeen=${seen}`);
ok("readout tracks the playhead (N/16 moves off 1/16)", readoutMoved, "");

// ── Stop: clears the playhead ────────────────────────────────────────────────
await page.locator("[data-groove-play]").first().click();
await page.waitForTimeout(150);
const stopped = await cellInfo();
ok("Stop clears the playhead + resets the button", stopped.current.length === 0 && stopped.playing === "", `current=${stopped.current.length} state="${stopped.playing}"`);
ok("pattern survives stop (toggled cells stay lit)", stopped.on.includes("0:0"), `on=[${stopped.on.join(",")}]`);

await page.locator("[data-wm-key]").first().screenshot({ path: "scripts/visual/groove-v2.png" }).catch((e) => console.log("  [screenshot]", String(e).slice(0, 80)));

console.log(`\n${pass} pass, ${fail} fail`);
await browser.close();
process.exit(fail ? 1 : 0);
