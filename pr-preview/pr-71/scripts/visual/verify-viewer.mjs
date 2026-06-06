// Live functional verification of the Viewer app (dev :8000). Seeds welcome.pdf
// into /Home, launches Viewer, drives the REAL open flow (empty-overlay "Open
// PDF…" → file picker → select → Open) with real clicks, then exercises page
// navigation + zoom, asserting the rendered canvas + statusbar reflect each.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1100, height: 820 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });

// Seed welcome.pdf at the picker's default-start folder (/Home), as a data: URL note.
const seeded = await page.evaluate(async () => {
  const res = await fetch("documents/welcome.pdf");
  if (!res.ok) return `fetch ${res.status}`;
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
  await globalThis.__pcBoot.vfs.write("/Home/welcome.pdf", { type: "note", name: "welcome.pdf", body: "data:application/pdf;base64," + btoa(bin) });
  return `bytes=${buf.length}`;
});
ok("seeded /Home/welcome.pdf", /^bytes=\d+/.test(seeded), seeded);

await page.evaluate(() => globalThis.__pcBoot.launchApp("viewer"));
await page.locator("[data-viewer-open]").first().waitFor({ timeout: 15000 });

const statusText = () => page.locator("[data-viewer-status]").first().textContent().catch(() => "");
const zoomText = () => page.locator("[data-viewer-zoom-status]").first().textContent().catch(() => "");
const canvasCount = () => page.locator("[data-pdf-view] canvas").count().catch(() => 0);

// ── open via the picker (real clicks, shadow-piercing locators) ───────────────
await page.locator("[data-viewer-open]").first().click();
await page.locator("[data-path='/Home/welcome.pdf']").first().waitFor({ timeout: 15000 }).catch(() => {});
await page.locator("[data-path='/Home/welcome.pdf']").first().click();
await page.locator("[data-dialog-default]").first().click(); // the "Open" button
await page.locator("[data-pdf-view] canvas").first().waitFor({ timeout: 20000 }).catch(() => {});
await page.waitForTimeout(500);

const st1 = await statusText();
const z1 = await zoomText();
const c1 = await canvasCount();
ok("opening a PDF renders a canvas", c1 > 0, `canvas=${c1}`);
ok("statusbar shows 'Page 1 of 2'", /Page 1 of 2/.test(st1 ?? ""), `status=${JSON.stringify(st1)}`);
ok("zoom status shows a percentage", /^\d+%$/.test((z1 ?? "").trim()), `zoom=${JSON.stringify(z1)}`);

// ── next page → statusbar follows ─────────────────────────────────────────────
await page.locator("[data-viewer='next']").first().click();
await page.waitForTimeout(500);
const st2 = await statusText();
ok("Next advances to 'Page 2 of 2'", /Page 2 of 2/.test(st2 ?? ""), `status=${JSON.stringify(st2)}`);

// ── zoom in → zoom% increases ─────────────────────────────────────────────────
const zBefore = parseInt((await zoomText() ?? "0").trim(), 10);
await page.locator("[data-viewer='zoom-in']").first().click();
await page.waitForTimeout(500);
const zAfter = parseInt((await zoomText() ?? "0").trim(), 10);
ok("Zoom-in increases the zoom percentage", Number.isFinite(zAfter) && zAfter > zBefore, `before=${zBefore}% after=${zAfter}%`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
