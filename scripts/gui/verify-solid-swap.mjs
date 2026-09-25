// Headless verification that the Solid-backed reactive seam drives the toolkit
// correctly end-to-end: calc computes + shows pending/selected state, and tasks
// adds/toggles/filters reactively. Run: node scripts/gui/verify-solid-swap.mjs
import { chromium } from "playwright";

const PORT = process.env.PORT || "8111";
// Fresh identity per run — a reused user accumulates persisted tasks across
// runs, which eventually slows the add path past the fixed waits (flake).
const URL = `http://localhost:${PORT}/index.html?user=V${Date.now().toString(36)}&saver=0&welcome=0`;

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
await page.goto(URL, { waitUntil: "networkidle" });
await page.evaluate(() => localStorage.setItem("yore.boot.mobileWarningDismissed", "1"));

const results = [];
const ok = (name, cond, extra = "") =>
  results.push(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);

// ── calc ──
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("calc");
});
await page.waitForSelector('.yore-window[app="calc"]', { timeout: 5000 });
await page.waitForTimeout(150);

// 7 + 6 = 13  (drives signals: display bindText, pending op selected style)
async function clickKey(label) {
  await page.evaluate((lbl) => {
    const win = document.querySelector('.yore-window[app="calc"]');
    const root = win.$root;
    const btn = [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === lbl);
    btn?.click();
  }, label);
  await page.waitForTimeout(30);
}
for (const k of ["7", "+", "6", "="]) await clickKey(k);
const calcDisplay = await page.evaluate(() => {
  const root = document.querySelector('.yore-window[app="calc"]').$root;
  return root.querySelector('[aria-label="Calculator display"]')?.textContent.trim() || "";
});
ok("calc 7+6=13", calcDisplay === "13", `display=${calcDisplay}`);

// pending-op selected highlight: press an operator, that op button should carry
// the selected refinement (accent bg). Then it composes over hover.
await clickKey("C");
await clickKey("8");
await clickKey("+");
const pendingHighlighted = await page.evaluate(() => {
  const root = document.querySelector('.yore-window[app="calc"]').$root;
  const plus = [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === "+");
  const minus = [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === "−");
  const plusStyle = getComputedStyle(plus);
  const minusStyle = getComputedStyle(minus);
  const bg = plusStyle.backgroundColor;
  // selected pending op = accent(0.28); should not be the resting faint accent
  return {
    bg,
    hasBg: bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent",
    preservesBorder:
      plusStyle.borderWidth === minusStyle.borderWidth &&
      plusStyle.borderStyle === minusStyle.borderStyle &&
      plusStyle.borderColor === minusStyle.borderColor,
  };
});
ok("calc pending-op selected highlight", pendingHighlighted.hasBg, `bg=${pendingHighlighted.bg}`);
ok("calc selected refinement preserves base border", pendingHighlighted.preservesBorder);

await page
  .screenshot({
    path: "/tmp/solid-calc.png",
    clip: await page.evaluate(() => {
      const w = document.querySelector('.yore-window[app="calc"]').getBoundingClientRect();
      return { x: w.x, y: w.y, width: w.width, height: w.height };
    }),
  })
  .catch(() => {});

// ── tasks ──
await page.evaluate(() => import("/sdk/system/apps.ts").then((m) => m.openApp("tasks")));
await page.waitForSelector('.yore-window[app="tasks"]', { timeout: 5000 });
await page.waitForTimeout(150);

async function addTask(text) {
  await page.evaluate((t) => {
    const root = document.querySelector('.yore-window[app="tasks"]').$root;
    const input = root.querySelector('input[aria-label="New task"]') || root.querySelector("input");
    input.focus();
    input.value = t;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, text);
  // The add persists through the async VFS (IndexedDB) before the row renders —
  // wait for the row, don't sleep a fixed interval (the write can take >100ms
  // when other windows share the IDB connection).
  await page
    .waitForFunction(
      (t) => document.querySelector('.yore-window[app="tasks"]').$root.textContent.includes(t),
      text,
      { timeout: 3000 },
    )
    .catch(() => {});
}
await addTask("Alpha task");
await addTask("Beta task");
await addTask("Gamma task");

const shown = await page.evaluate(() => {
  const t = document.querySelector('.yore-window[app="tasks"]').$root.textContent;
  return ["Alpha task", "Beta task", "Gamma task"].every((s) => t.includes(s));
});
ok("tasks: 3 tasks rendered after add", shown);

// toggle Alpha done, filter Active → Alpha hides, Beta stays (reactive re-derive)
await page.evaluate(() => {
  const root = document.querySelector('.yore-window[app="tasks"]').$root;
  const alphaLabel = [...root.querySelectorAll("*")].find((el) =>
    [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === "Alpha task"),
  );
  let row = alphaLabel;
  for (let i = 0; i < 4 && row && !row.querySelector("button"); i++) row = row.parentElement;
  row?.querySelector("button")?.click();
});
await page.waitForTimeout(80);
await page.evaluate(() => {
  const root = document.querySelector('.yore-window[app="tasks"]').$root;
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === "Active")?.click();
});
await page.waitForTimeout(80);
const filtered = await page.evaluate(() => {
  const t = document.querySelector('.yore-window[app="tasks"]').$root.textContent;
  return { alpha: t.includes("Alpha task"), beta: t.includes("Beta task") };
});
ok(
  "tasks: toggle+filter Active re-derives (Alpha hidden, Beta shown)",
  !filtered.alpha && filtered.beta,
  JSON.stringify(filtered),
);

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
await browser.close();
process.exit(failed ? 1 : 0);
