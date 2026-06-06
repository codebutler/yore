// Live verification of the cross-app launch-argument seam (launchApp(id, arg) +
// pc-os/lifecycle.onOpen): launching the Viewer WITH a path opens that file
// directly (no picker), and re-launching the running singleton with a different
// path retargets it (v1 openFile → show).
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
// Seed two PDFs (same bytes, different paths) so the retarget is observable.
await page.evaluate(async () => {
  const r = await fetch("documents/welcome.pdf");
  const b = new Uint8Array(await r.arrayBuffer());
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  const body = "data:application/pdf;base64," + btoa(s);
  await globalThis.__pcBoot.vfs.write("/Home/a.pdf", { type: "note", name: "a.pdf", body });
  await globalThis.__pcBoot.vfs.write("/Home/b.pdf", { type: "note", name: "b.pdf", body });
});

const status = () => page.locator("[data-viewer-status]").first().textContent().catch(() => "");
const emptyOverlayVisible = () => page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-viewer-status]");
  return !!root?.querySelector("[data-viewer-open]");
});

// ── launch WITH an argument → opens that file directly (no picker) ────────────
await page.evaluate(() => globalThis.__pcBoot.launchApp("viewer", "/Home/a.pdf"));
await page.locator("[data-pdf-view] canvas").first().waitFor({ timeout: 20000 }).catch(() => {});
await page.waitForTimeout(400);
ok("launchApp('viewer', path) renders the file directly (no picker)", await page.locator("[data-pdf-view] canvas").count() > 0, `canvas=${await page.locator("[data-pdf-view] canvas").count()}`);
ok("the empty 'No document open' overlay is gone (doc loaded via onOpen)", !(await emptyOverlayVisible()), `overlayOpenBtn=${await emptyOverlayVisible()}`);
ok("statusbar shows the opened doc (Page 1 of 2)", /Page 1 of 2/.test(await status() ?? ""), `status=${JSON.stringify(await status())}`);

// ── navigate away, then re-launch with a DIFFERENT path → retargets ───────────
await page.locator("[data-viewer='next']").first().click();
await page.waitForTimeout(400);
ok("navigated to page 2 (pre-retarget)", /Page 2 of 2/.test(await status() ?? ""), `status=${JSON.stringify(await status())}`);
await page.evaluate(() => globalThis.__pcBoot.launchApp("viewer", "/Home/b.pdf"));
await page.waitForTimeout(800);
ok("re-launch with a new path retargets the running viewer (fresh load → Page 1)", /Page 1 of 2/.test(await status() ?? ""), `status=${JSON.stringify(await status())}`);

// only one viewer window exists (singleton, retargeted not duplicated)
const viewerWins = await page.evaluate(() => [...document.body.children].map((d) => d.shadowRoot).filter((sr) => sr && sr.querySelector("[data-viewer-status]")).length);
ok("still a single viewer window (singleton retarget, not a duplicate)", viewerWins === 1, `viewerWindows=${viewerWins}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
