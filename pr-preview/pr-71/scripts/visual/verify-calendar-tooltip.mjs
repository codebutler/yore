// Live verification of audit #4: native tooltips on the month cell, month chip,
// timeline block, and mini-month day (v1 .title). v2 rides spec.host.tooltip →
// the tooltip manager sets el.__cbTooltip (checked directly — no hover flake).
import { chromium } from "playwright";
const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const b = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await b.newContext({ viewport: { width: 1200, height: 880 } });
const page = await ctx.newPage();
const errs = []; page.on("pageerror", (e) => errs.push(e.message));
await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("calendar"));
await page.locator("[data-cal-month]").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(400);
const title = await page.evaluate(() => globalThis.__pcBoot.winRoot("[data-cal-sidebar]")?.querySelector("[data-cal-title]")?.textContent ?? "");
const mName = title.split(" ")[0];
const tip = (sel) => page.evaluate((s) => { const r = globalThis.__pcBoot.winRoot("[data-cal-sidebar]"); const el = r?.querySelector(s); return el ? el.__cbTooltip ?? null : "no-el"; }, sel);
ok("month cell has a date tooltip", (await tip("[data-cal-day]") ?? "").includes(mName), `tip=${JSON.stringify(await tip("[data-cal-day]"))}`);
ok("mini-month day has a date tooltip", typeof (await tip("[data-cal-mini-day]")) === "string", `tip=${JSON.stringify(await tip("[data-cal-mini-day]"))}`);
// Seed an event → chip + timeline-block tooltips.
const M = ["January","February","March","April","May","June","July","August","September","October","November","December"];
await page.evaluate(async ({ y, mi }) => { const s = new Date(y, mi, 2, 14, 0, 0, 0).getTime(); await globalThis.__pcBoot.vfs.write("/Home/Library/Calendar/Sync", { type: "event", creator: "calendar", name: "Sync", body: JSON.stringify({ id: "tt1", title: "Sync", dtStart: s, dtEnd: s + 3600_000, category: "work", location: "Room 5" }) }); }, { y: Number(title.split(" ")[1]), mi: M.indexOf(mName) });
await page.waitForTimeout(600);
ok("month chip tooltip carries title + location", (await tip("[data-cal-chip]") ?? "").includes("Sync") && (await tip("[data-cal-chip]") ?? "").includes("Room 5"), `tip=${JSON.stringify(await tip("[data-cal-chip]"))}`);
await page.locator('[data-value="week"]').first().click();
await page.waitForTimeout(400);
ok("timeline block tooltip carries title + time range", /Sync\n.*–/.test(await tip("[data-cal-tl-event]") ?? ""), `tip=${JSON.stringify(await tip("[data-cal-tl-event]"))}`);
ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));
await b.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
