// Live verification of the Text non-deferred parity fixes (run against a
// no-store dev server on :8000). Drives the real app headless with REAL
// mouse/keyboard (never dispatchEvent) and asserts each fixed behavior:
//   focus-on-open · debounced write · followById rename · duplicate dirty-flag
//   · read-only classification · Undo/Redo + Recents-submenu title menu.
// The whole window (chrome + editor) lives in ONE body-level shadow host, so
// chrome selectors are queried INSIDE winRoot("[data-code-editor]").
import { chromium } from "playwright";

const URL = "http://localhost:8000/index.html?user=test";
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("text"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector(".cm-content"), null, { timeout: 15000 });
await page.waitForTimeout(450);

// ── 1. focus-on-open: the CM editable holds focus right after launch ──────────
const focused = await page.evaluate(() => {
  const root = (globalThis).__pcBoot.winRoot("[data-code-editor]");
  return !!root?.activeElement && root.activeElement.classList.contains("cm-content");
});
ok("focus-on-open (cm-content active)", focused);

// the Text window's title + dirty, read INSIDE the window shadow
const frameInfo = () => page.evaluate(() => {
  const root = (globalThis).__pcBoot.winRoot("[data-code-editor]");
  const frame = root?.querySelector("[data-wm-key]");
  const label = root?.querySelector("[data-title-label]")?.textContent ?? null;
  return { hasFrame: !!frame, label, dirty: !!frame?.hasAttribute("data-dirty") };
});
const before = await frameInfo();
ok("window frame + title resolved", before.hasFrame && before.label === "Draft", `label=${JSON.stringify(before.label)} dirty=${before.dirty}`);

// ── 2. type → dirty flips + debounced write lands in the VFS ──────────────────
const editorPt = await page.evaluate(() => {
  const cm = (globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector(".cm-content");
  const r = cm?.getBoundingClientRect();
  return r ? { x: r.x + 20, y: r.y + 14 } : null;
});
await page.mouse.click(editorPt.x, editorPt.y);
await page.keyboard.type("hello world from parity check");
await page.waitForTimeout(120);
ok("first edit flips dirty (red close tint)", (await frameInfo()).dirty);

const draftPath = await page.evaluate(async () => {
  const list = await (globalThis).__pcBoot.vfs.list("/Home/Library/Text/Drafts").catch(() => []);
  return list.find((e) => /Draft/.test(e.path))?.path ?? null;
});
await page.waitForTimeout(550); // > SAVE_DEBOUNCE_MS so the coalesced write fires
const persisted = draftPath ? await page.evaluate(async (p) => await (await (globalThis).__pcBoot.vfs.readBlob(p)).text(), draftPath) : "";
ok("debounced write persisted the edit", persisted.includes("hello world from parity check"), `path=${draftPath}`);

// ── 3. followById: external rename updates the window title live ──────────────
if (draftPath) {
  const np = draftPath.slice(0, draftPath.lastIndexOf("/")) + "/Renamed Externally";
  await page.evaluate(async ([p, n]) => (globalThis).__pcBoot.vfs.rename(p, n), [draftPath, np]);
  await page.waitForTimeout(450); // followById onPath → setPath → reactive label
  const after = await frameInfo();
  ok("followById: title tracks external rename", after.label === "Renamed Externally", `label=${JSON.stringify(after.label)} (expected "Renamed Externally")`);
}

// ── 4. title menu: real click opens it with Undo/Redo + Recents-submenu ───────
// Playwright getByRole pierces nested open shadow roots (menu rows live in a
// shadow the menu component creates) — the manual one-level walk can't reach them.
const titlePt = await page.evaluate(() => {
  const region = (globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector("[data-document-title]");
  const r = region?.getBoundingClientRect();
  return r ? { x: r.x + 10, y: r.y + r.height / 2 } : null;
});
await page.mouse.click(titlePt.x, titlePt.y);
await page.waitForTimeout(380); // 250ms single/double-click disambiguation
const txts = await page.getByRole("menuitem").allTextContents();
ok("title menu has Undo + Redo", txts.some((t) => /Undo/.test(t)) && txts.some((t) => /Redo/.test(t)), txts.join(" | "));
ok("title menu has Recents submenu (▸)", txts.some((t) => /Recents▸|Recents\s*▸|Recents/.test(t) && /▸/.test(t)), txts.join(" | "));
await page.screenshot({ path: "scripts/visual/text-menu-v2-fixes.png" });

// ── 5. duplicate inherits dirty (data-loss fix) ───────────────────────────────
const dupRow = page.getByRole("menuitem").filter({ hasText: "Duplicate" });
if (await dupRow.count()) {
  await dupRow.first().click(); // real click
  await page.waitForTimeout(550); // duplicate → load(dup, wasDirty) settles
  const afterDup = await frameInfo();
  ok("duplicate of a DIRTY doc opens DIRTY (no silent delete on close)", afterDup.dirty, `label=${JSON.stringify(afterDup.label)} dirty=${afterDup.dirty}`);
} else {
  ok("duplicate menu item present", false, "Duplicate row not found");
}

// ── 6. read-only classification (the source applyReadOnly wires) ──────────────
const roClass = await page.evaluate(() => {
  const w = (globalThis).__pcBoot.vfs.isWritablePath;
  return { home: w("/Home"), system: w("/System"), network: w("/Network") };
});
ok("isWritablePath: /Home writable, /System+/Network read-only", roClass.home === true && roClass.system === false && roClass.network === false, JSON.stringify(roClass));

await page.screenshot({ path: "scripts/visual/text-v2-fixes.png" });
await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) { console.log("FAILED:", failed.map((f) => f.name).join("; ")); process.exit(1); }
