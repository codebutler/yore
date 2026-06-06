// Multi-window-per-app + initial-position (P3/P4) e2e. Proves one App() mount can
// return a For/array of Windows that ALL register with the WM, each honoring its
// x/y props (the geometry-IN restore path stickies needs). Reuses the dev server
// on :8000.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 820 } })).newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test&mocknet=1", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });

await page.evaluate(() => globalThis.__pcBoot.launchApp("multiwin-probe"));
await page.waitForFunction(() => !!globalThis.__pcBoot.winRoot("[data-mw]"), null, { timeout: 12000 }).catch(() => {});
await page.waitForTimeout(400);

const info = await page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-mw]");
  const frames = root ? [...root.querySelectorAll("[data-wm-key]")] : [];
  const posOf = (mw) => {
    const body = root?.querySelector(`[data-mw="${mw}"]`);
    let el = body;
    while (el && el.parentElement && !el.hasAttribute?.("data-wm-key")) el = el.parentElement;
    return el ? { left: el.style.left, top: el.style.top, key: el.getAttribute("data-wm-key") } : null;
  };
  return {
    hasRoot: !!root,
    count: frames.length,
    keys: frames.map((f) => f.getAttribute("data-wm-key")).sort(),
    pos1: posOf("1"),
    pos2: posOf("2"),
  };
});

ok("one App() mount registers TWO windows (P4 multi-window)", info.count === 2 && info.keys[0] === "mw-1" && info.keys[1] === "mw-2", JSON.stringify({ count: info.count, keys: info.keys }));
ok("window 1 restored to its x/y props (P3 geometry-IN)", info.pos1?.left === "120px" && info.pos1?.top === "90px", JSON.stringify(info.pos1));
ok("window 2 restored to its OWN x/y props", info.pos2?.left === "420px" && info.pos2?.top === "260px", JSON.stringify(info.pos2));
ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
