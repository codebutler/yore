// Text app e2e + capture (run: `bun scripts/visual/text-e2e.mjs`).
// Phase 4 — the single-window document lifecycle end to end over the Window
// document seams + the pc-os/documents facade:
//   • launch → a draft is created, titlebar shows the file glyph + "Draft"
//   • type → statusbar word/char counts update; the close button goes dirty
//   • title click → the document menu (New / Open… / Save… / Duplicate)
//   • reload → restoreDrafts reopens the draft with its content + edited state
// Captures editor-with-text and the open document menu for the visual check.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8785, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() { for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); } throw new Error("no server"); }
const checks = []; const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
let exitCode = 0;

const launchText = (page) => page.evaluate(async () => {
  await globalThis.__pcBoot.launchApp("text");
  // wait for the async restoreDrafts/createDraft → load to settle
  for (let i = 0; i < 40; i++) {
    const ta = globalThis.__pcBoot.winRoot("[data-window-body]").querySelector("textarea");
    const lbl = globalThis.__pcBoot.winRoot("[data-window-body]").querySelector("[data-title-label]");
    if (ta && lbl && (lbl.textContent || "").trim() && (lbl.textContent || "") !== "Untitled") break;
    await new Promise(r => setTimeout(r, 50));
  }
});
const read = (page) => page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-window-body]");
  const frame = root.querySelector("[data-wm-key]");
  const label = root.querySelector("[data-title-label]");
  const ta = root.querySelector("textarea");
  const status = root.querySelector("[data-statusbar]");
  const icon = root.querySelector("[data-document-title] span"); // file glyph
  const r = frame ? frame.getBoundingClientRect() : null;
  return {
    label: label ? label.textContent : null,
    value: ta ? ta.value : null,
    status: status ? status.textContent.replace(/\s+/g, " ").trim() : null,
    dirty: frame ? frame.hasAttribute("data-dirty") : null,
    hasIcon: !!icon,
    rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
  };
});
const clip = (r) => ({ x: Math.max(0, r.x - 4), y: Math.max(0, r.y - 4), width: r.w + 8, height: r.h + 8 });

try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 720, height: 540 } });
  const errs = [];
  page.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
  page.on("pageerror", e => errs.push("PE:" + e.message));
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(800);

  // --- 1. launch → draft created, titlebar + statusbar ----------------------
  await launchText(page);
  const r0 = await read(page);
  check("launches with a draft (file glyph + non-uppercased 'Draft')", r0.hasIcon && r0.label === "Draft", `label=${r0.label}`);
  check("editor empty, statusbar shows 0 words / 0 chars", r0.value === "" && (r0.status || "").includes("0 words") && (r0.status || "").includes("0 chars"), `status=${r0.status}`);
  check("starts clean (no [data-dirty])", r0.dirty === false);

  // --- 2. type → counts update + close button goes dirty --------------------
  await page.locator("textarea").fill("Hello v2 world");
  await page.waitForTimeout(120);
  const r1 = await read(page);
  check("typing updates word/char counts", (r1.status || "").includes("3 words") && (r1.status || "").includes("14 chars"), `status=${r1.status}`);
  check("first edit marks the draft dirty ([data-dirty])", r1.dirty === true);
  if (r1.rect) await page.screenshot({ path: join(REPO, "scripts", "visual", "text-v2.png"), clip: clip(r1.rect) });

  // --- 3. title click → document menu (dispatched at the title's real point so
  //         the menu anchors under it, as in real use) -----------------------
  await page.evaluate(() => {
    const zone = globalThis.__pcBoot.winRoot("[data-window-body]").querySelector("[data-document-title]");
    const r = zone.getBoundingClientRect();
    zone.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + r.width / 2, clientY: r.bottom }));
  });
  await page.waitForTimeout(330);
  const menu = await page.evaluate(() => {
    const float = document.querySelector("[data-pcui-float]");
    return float ? float.textContent : null;
  });
  const hasItems = menu && ["New", "Open", "Save", "Duplicate"].every(w => menu.includes(w));
  check("title click opens the document menu (New/Open/Save/Duplicate)", !!hasItems, `menu=${JSON.stringify(menu)}`);
  if (r1.rect) await page.screenshot({ path: join(REPO, "scripts", "visual", "text-menu-v2.png"), clip: { x: Math.max(0, r1.rect.x - 4), y: Math.max(0, r1.rect.y - 4), width: r1.rect.w + 8, height: 240 } });
  await page.keyboard.press("Escape");

  // --- 4. reload → the edited draft is restored with its content ------------
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" }); await page.waitForTimeout(700);
  await launchText(page);
  const r2 = await read(page);
  check("reload restores the draft content (persisted via the facade)", r2.value === "Hello v2 world", `value=${JSON.stringify(r2.value)}`);
  check("restored edited draft is dirty again", r2.dirty === true);

  check("no console/page errors", errs.length === 0, errs.join(" | "));
  await browser.close();
} catch (e) { console.error("err:", e); exitCode = 1; } finally { server.kill(); }
if (checks.some(c => !c)) exitCode = 1;
process.exit(exitCode);
