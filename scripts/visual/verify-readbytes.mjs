// Live verification of pc-os/vfs.readBytes via the readbytes-probe app (dev :8000).
// Drives the probe with a real click: it writes a known note then readBytes it
// back, and we confirm the returned value crossed the SES membrane as a genuine
// inert Uint8Array of plain numbers (a shared intrinsic — no host object).
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("readbytes-probe"));
await page.waitForFunction(() => !!globalThis.__pcBoot.winRoot("[data-rb-report]"), null, { timeout: 15000 });
await page.waitForTimeout(300);

const report = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-rb-report]")?.querySelector("[data-rb-report]")?.textContent ?? "");
const clickIn = async (sel) => {
  const pt = await page.evaluate((s) => {
    const el = globalThis.__pcBoot.winRoot("[data-rb-report]")?.querySelector(s);
    const r = el?.getBoundingClientRect();
    return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  }, sel);
  if (pt) await page.mouse.click(pt.x, pt.y);
  return !!pt;
};

await clickIn("[data-rb-run]");
await page.waitForTimeout(400);
const rep = await report();
ok("readBytes returns an inert Uint8Array of the written bytes", /u8=true len=24 first=80 typeofFirst=number/.test(rep), `report=${JSON.stringify(rep)}`);
ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
