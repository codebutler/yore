// Live verification of the Tasks app (dev server :8000). Real mouse/keyboard.
// Confirms it boots clean (no re-render loop), then exercises every interaction:
// add · toggle-done · due-menu · filter tabs · inline rename · clear completed.
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
// clear any persisted tasks from prior runs so counts are deterministic
await page.evaluate(() => { try { for (const k of Object.keys(localStorage)) if (/tasks/i.test(k)) localStorage.removeItem(k); } catch {} });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("tasks"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-tasks-input]"), null, { timeout: 15000 });
await page.waitForTimeout(500);

const rows = () => page.evaluate(() => {
  const r = (globalThis).__pcBoot.winRoot("[data-tasks-input]");
  return Array.from(r?.querySelectorAll("[data-task-row]") ?? []).map((row) => ({
    text: row.querySelector("[data-task-text]")?.textContent ?? row.querySelector("[data-task-edit]")?.value ?? "",
    done: row.hasAttribute("data-done"),
    due: row.querySelector("[data-task-due]")?.textContent?.trim() ?? "",
  }));
});

// ── 0. booted clean (no infinite re-render loop) ──────────────────────────────
ok("tasks booted (window + input present)", await page.evaluate(() => !!(globalThis).__pcBoot.winRoot("[data-tasks-input]")?.querySelector("[data-tasks-input]")));
const ping1 = await page.evaluate(() => 1 + 1);
ok("page responsive after launch (no loop)", ping1 === 2 && errs.length === 0, `errs=${errs.length}`);

// helper: click an element inside the shadow by selector
const clickIn = async (sel, idx = 0) => {
  const pt = await page.evaluate(([s, i]) => {
    const el = (globalThis).__pcBoot.winRoot("[data-tasks-input]")?.querySelectorAll(s)[i];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, [sel, idx]);
  if (pt) await page.mouse.click(pt.x, pt.y);
  return !!pt;
};

// ── 1. add two tasks ──────────────────────────────────────────────────────────
await clickIn("[data-tasks-input]");
await page.keyboard.type("Buy milk");
await page.keyboard.press("Enter");
await page.waitForTimeout(150);
await page.keyboard.type("Walk dog");
await page.keyboard.press("Enter");
await page.waitForTimeout(200);
let r = await rows();
ok("add: two tasks appear", r.length === 2 && r.some((x) => x.text === "Buy milk") && r.some((x) => x.text === "Walk dog"), JSON.stringify(r.map((x) => x.text)));

// ── 2. toggle done on the first task ──────────────────────────────────────────
await clickIn("[data-task-toggle]", 0);
await page.waitForTimeout(200);
r = await rows();
const doneCount = r.filter((x) => x.done).length;
ok("toggle: one task marked done", doneCount === 1, `done=${doneCount}`);

// ── 3. due menu: set Today on an active task ──────────────────────────────────
// click the due chip of the active task (the one NOT done — after sort, active first)
await clickIn("[data-task-due]", 0);
await page.waitForTimeout(300);
const setToday = page.getByRole("menuitem").filter({ hasText: "Today" });
const hadMenu = (await setToday.count()) > 0;
if (hadMenu) { await setToday.first().click(); await page.waitForTimeout(250); }
r = await rows();
ok("due menu: a task shows 'Today'", hadMenu && r.some((x) => x.due === "Today"), `dues=${JSON.stringify(r.map((x) => x.due))}`);

// ── 4. filter tabs: Completed shows only the done task ────────────────────────
const clickTab = async (name) => { const t = page.getByRole("tab").filter({ hasText: name }); if (await t.count()) await t.first().click(); };
await clickTab("Completed");
await page.waitForTimeout(250);
r = await rows();
ok("filter Completed: only done tasks", r.length === 1 && r[0].done, `rows=${r.length} done=${r[0]?.done}`);
await clickTab("All");
await page.waitForTimeout(200);

// ── 5. inline rename (dblclick → edit → Enter) ────────────────────────────────
const txtPt = await page.evaluate(() => {
  const el = (globalThis).__pcBoot.winRoot("[data-tasks-input]")?.querySelector("[data-task-text]");
  const r2 = el?.getBoundingClientRect();
  return r2 ? { x: r2.x + r2.width / 2, y: r2.y + r2.height / 2 } : null;
});
if (txtPt) {
  await page.mouse.dblclick(txtPt.x, txtPt.y);
  await page.waitForTimeout(200);
  const hasEdit = await page.evaluate(() => !!(globalThis).__pcBoot.winRoot("[data-tasks-input]")?.querySelector("[data-task-edit]"));
  // select-all + retype
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Renamed task");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  r = await rows();
  ok("inline rename works", hasEdit && r.some((x) => x.text === "Renamed task"), `edit=${hasEdit} texts=${JSON.stringify(r.map((x) => x.text))}`);
} else { ok("inline rename works", false, "no task-text found"); }

// ── 6. clear completed ────────────────────────────────────────────────────────
const clearBtn = page.locator("[data-tasks-clear]");
const hadClear = (await clearBtn.count()) > 0;
if (hadClear) {
  await page.evaluate(() => { const b = (globalThis).__pcBoot.winRoot("[data-tasks-input]")?.querySelector("[data-tasks-clear]"); const r3 = b?.getBoundingClientRect(); (globalThis).__clearPt = r3 ? { x: r3.x + r3.width / 2, y: r3.y + r3.height / 2 } : null; });
  const cp = await page.evaluate(() => (globalThis).__clearPt);
  if (cp) await page.mouse.click(cp.x, cp.y);
  await page.waitForTimeout(250);
  r = await rows();
  ok("clear completed removes done tasks", !r.some((x) => x.done), `rows=${JSON.stringify(r.map((x) => x.text + (x.done ? "✓" : "")))}`);
} else { ok("clear-completed button present (a task was done)", false, "no clear button"); }

await page.screenshot({ path: "tasks-v2.png" });
await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${errs.length ? "  PAGEERRORS: " + JSON.stringify(errs.slice(0, 3)) : ""}`);
if (failed.length || errs.length) process.exit(1);
