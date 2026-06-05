import { chromium } from "playwright";
const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errs = []; page.on("pageerror", (e) => errs.push(e.message));
await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("rich-text-probe"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]"), null, { timeout: 15000 });
await page.waitForTimeout(400);

// inert controller report (set in controllerRef probe())
const rep = await page.evaluate(() => { try { return JSON.parse((globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rt-report]")?.textContent ?? "{}"); } catch { return {}; } });
ok("controller is frozen + all-functions + scalar returns + no el handle", rep.frozen === true && rep.allFunctions === true && rep.getHtmlIsString === true && rep.queryIsBool === true && rep.noElHandle === true, JSON.stringify(rep));

// functional: select all in the editor, click Bold (preserves selection), check bold markup
const edPt = await page.evaluate(() => { const el = (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]"); const r = el?.getBoundingClientRect(); return r ? { x: r.x + 20, y: r.y + 14 } : null; });
await page.mouse.click(edPt.x, edPt.y);
await page.keyboard.press("Control+a");
const boldPt = await page.evaluate(() => { const b = (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rt-bold]"); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
await page.mouse.click(boldPt.x, boldPt.y);
await page.waitForTimeout(200);
const html = await page.evaluate(() => (globalThis).__pcBoot.winRoot("[data-rich-text]")?.querySelector("[data-rich-text]")?.innerHTML ?? "");
ok("exec('bold') applied bold markup to the selection", /<(b|strong)\b/i.test(html) || /font-weight\s*:\s*(bold|700)/i.test(html), `html=${JSON.stringify(html.slice(0, 120))}`);

// no host-realm reach via the controller escape walk
const leaks = await page.evaluate(() => Object.keys(globalThis).filter((k) => k.startsWith("__pcEscape_rt_")));
ok("no host-realm leak via the controller (escape walk)", leaks.length === 0, `leaks=${JSON.stringify(leaks)}`);
ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
