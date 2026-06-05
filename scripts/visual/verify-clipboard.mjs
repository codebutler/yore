// Live verification of pc-os/clipboard via the clipboard-probe app (dev :8000).
// Grants clipboard permission, drives the probe with a real click, then reads
// the clipboard host-side to confirm the compartment's writeText actually copied
// — and that the returned value crossed as an inert primitive (boolean/string).
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost:8000" });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("clipboard-probe"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-clip-report]"), null, { timeout: 15000 });
await page.waitForTimeout(300);

const report = () => page.evaluate(() => (globalThis).__pcBoot.winRoot("[data-clip-report]")?.querySelector("[data-clip-report]")?.textContent ?? "");
const clickIn = async (sel) => {
  const pt = await page.evaluate((s) => { const el = (globalThis).__pcBoot.winRoot("[data-clip-report]")?.querySelector(s); const r = el?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; }, sel);
  if (pt) await page.mouse.click(pt.x, pt.y);
  return !!pt;
};

// ── writeText: real click copies the payload + returns an inert boolean ───────
await clickIn("[data-clip-write]");
await page.waitForTimeout(250);
const wRep = await report();
ok("writeText returns an inert boolean", /write typeof=boolean value=true/.test(wRep), `report=${JSON.stringify(wRep)}`);
const hostClip = await page.evaluate(() => navigator.clipboard.readText().catch(() => "ERR"));
ok("compartment writeText actually copied to the system clipboard", hostClip === "CLIP_TEST_42", `hostClipboard=${JSON.stringify(hostClip)}`);

// ── readText: returns an inert string (the payload we just wrote) ─────────────
await clickIn("[data-clip-read]");
await page.waitForTimeout(250);
const rRep = await report();
ok("readText returns an inert string (the copied payload)", /read typeof=string value=CLIP_TEST_42/.test(rRep), `report=${JSON.stringify(rRep)}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
