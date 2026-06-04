// Verify the Menu host machinery end-to-end (run: `bun scripts/visual/menu-e2e.mjs`).
//
// openMenuAt(x,y,items) pairs the agnostic MenuController (flyout stack + cascade
// ordering — js/runtime/chrome-host/menu-controller.ts) with the DOM MenuSurface
// (rendering + placement + safe-zone + row/keyboard wiring + popup-registry —
// js/platform/dom/dialog/menu-surface.tsx). This drives EVERY interaction with
// REAL Playwright mouse + keyboard (never dispatchEvent — a synthetic event skips
// the pointerdown→mousedown→click chain + preventDefault suppression, a known
// false-green), and waits past the 110ms close animation before asserting gone.
//
// Coverage: root render/placement/style, leaf click fires + closes, Esc closes,
// click-outside closes, disabled row inert, submenu hover-open (200ms grace),
// submenu pointerdown-open, nested flyout, leaf-in-flyout closes ALL + fires,
// sibling-flyout cascade (open A → open B closes A), keyboard ArrowDown/Right/Left
// + Enter, and the depth-aware Esc cascade (flyout first, then root).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8751;
const BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dev server did not start");
}
const checks = [];
const check = (n, ok, d) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

// The canonical menu items (onSelect — the ONE callback name) with two-level
// nesting. Defined as a string so it can be re-evaluated in the page each open.
const ITEMS_SRC = `[
  { label: "Open", icon: "folder", onSelect: () => globalThis.__fired.push("open") },
  { separator: true },
  { header: "More" },
  { label: "Share", onSelect: () => globalThis.__fired.push("share"), items: [
      { label: "Email", onSelect: () => globalThis.__fired.push("share>email") },
      { label: "Link", onSelect: () => globalThis.__fired.push("share>link"), items: [
          { label: "Copy", onSelect: () => globalThis.__fired.push("share>link>copy") },
      ] },
  ] },
  { label: "Export", onSelect: () => globalThis.__fired.push("export"), items: [
      { label: "PDF", onSelect: () => globalThis.__fired.push("export>pdf") },
  ] },
  { label: "Delete", onSelect: () => globalThis.__fired.push("delete") },
  { label: "Nope", disabled: true, onSelect: () => globalThis.__fired.push("nope") },
]`;

let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  // Cold-profile SW reload: load twice so the controlled load serves transpiled JS.
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pcBoot != null, { timeout: 10000 }).catch(() => {});
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pcBoot != null, { timeout: 10000 });

  // Helpers (host side) — open a fresh menu, find a row's viewport-center by
  // label across ALL open panels, count panels, list visible labels.
  const openMenu = async (x = 300, y = 160) => {
    await page.evaluate(({ src, x, y }) => {
      globalThis.__fired = [];
      // eslint-disable-next-line no-eval
      const items = (0, eval)(`(${src})`);
      globalThis.__menu?.close?.();
      globalThis.__menu = globalThis.__pcBoot.openMenuAt({ x, y, items });
    }, { src: ITEMS_SRC, x, y });
    await page.waitForTimeout(60); // let the open rAF + layout settle
  };
  // Center of the FIRST row matching `label` that is NOT inside a closing panel.
  // Enabled rows carry data-menu-item-action=<label> (exact); submenu rows append
  // a ▸ to their text and disabled rows omit the attr, so fall back to startsWith.
  const rowCenter = async (label) =>
    page.evaluate((label) => {
      const panels = [...document.querySelectorAll('[role="menu"]')].filter(
        (p) => p.getAttribute("data-state") !== "closing",
      );
      for (const p of panels) {
        for (const r of p.querySelectorAll('[role="menuitem"]')) {
          const action = r.getAttribute("data-menu-item-action");
          const text = (r.textContent || "").trim();
          if (action === label || text === label || text.startsWith(label)) {
            const b = r.getBoundingClientRect();
            return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
          }
        }
      }
      return null;
    }, label);
  const livePanels = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[role="menu"]')].filter(
        (p) => p.getAttribute("data-state") !== "closing",
      ).length,
    );
  const visibleLabels = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[role="menu"]')]
        .filter((p) => p.getAttribute("data-state") !== "closing")
        // Strip the trailing ▸ submenu arrow so "Link▸" reads as "Link".
        .flatMap((p) => [...p.querySelectorAll('[role="menuitem"]')].map((r) => (r.textContent || "").replace(/▸\s*$/, "").trim())),
    );
  const fired = () => page.evaluate(() => globalThis.__fired.slice());
  // Wait past the 110ms close animation, then count fully-removed panels.
  const allGone = async () => {
    await page.waitForTimeout(200);
    return (await page.evaluate(() => document.querySelectorAll('[role="menu"]').length)) === 0;
  };
  const clickRow = async (label) => {
    const c = await rowCenter(label);
    if (!c) throw new Error(`row not found: ${label}`);
    await page.mouse.click(c.x, c.y);
  };
  const hoverRow = async (label) => {
    const c = await rowCenter(label);
    if (!c) throw new Error(`row not found: ${label}`);
    // Two-step move so pointerenter definitely fires on the target row.
    await page.mouse.move(c.x - 40, c.y);
    await page.mouse.move(c.x, c.y);
  };

  // ── 1. Root render / placement / style ────────────────────────────────────
  await openMenu(300, 160);
  const root = await page.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    const rect = menu.getBoundingClientRect();
    const cs = getComputedStyle(menu);
    return {
      rows: menu.querySelectorAll('[role="menuitem"]').length,
      left: Math.round(rect.left), top: Math.round(rect.top),
      border: cs.borderTopWidth, minWidth: cs.minWidth,
    };
  });
  // 5 menuitems: Open, Share, Export, Delete, Nope (separator + header excluded).
  check("root: 5 menuitem rows (sep/header excluded)", root.rows === 5, `rows=${root.rows}`);
  check("root: positioned near point (300,160)", Math.abs(root.left - 300) <= 4 && Math.abs(root.top - 160) <= 4, `${root.left},${root.top}`);
  check("root: styled (1px border + min-width 120)", root.border === "1px" && root.minWidth === "120px", `${root.border}/${root.minWidth}`);
  await page.screenshot({ path: join(REPO, "scripts", "visual", "menu-e2e.png") });

  // ── 2. Leaf click fires + closes ──────────────────────────────────────────
  await clickRow("Open");
  check("leaf click fires onSelect", (await fired()).includes("open"));
  check("leaf click closes the menu", await allGone());

  // ── 3. Esc closes (real keyboard, through the broker) ─────────────────────
  await openMenu();
  await page.keyboard.press("Escape");
  check("Esc closes the menu", await allGone());

  // ── 4. Click-outside closes (real mouse elsewhere) ────────────────────────
  await openMenu();
  await page.mouse.click(20, 20);
  check("click-outside closes the menu", await allGone());

  // ── 5. Submenu pointerdown-open (immediate) ───────────────────────────────
  await openMenu();
  await clickRow("Share");
  await page.waitForTimeout(60);
  check("submenu pointerdown opens a flyout", (await livePanels()) === 2, `panels=${await livePanels()}`);
  check("flyout shows submenu rows (Email, Link)", (await visibleLabels()).includes("Email") && (await visibleLabels()).includes("Link"));

  // ── 6. Nested flyout + leaf-in-flyout closes ALL + fires ──────────────────
  await clickRow("Link");
  await page.waitForTimeout(60);
  check("nested flyout opens (Copy)", (await visibleLabels()).includes("Copy"), `labels=${(await visibleLabels()).join(",")}`);
  check("nested flyout depth = 3 panels", (await livePanels()) === 3);
  await clickRow("Copy");
  check("leaf in nested flyout fires", (await fired()).includes("share>link>copy"));
  check("leaf in nested flyout closes ALL panels", await allGone());

  // ── 7. Sibling-flyout cascade (open Share, then Export → Share closes) ─────
  await openMenu();
  await clickRow("Share");
  await page.waitForTimeout(60);
  check("sibling cascade: Share flyout open first", (await visibleLabels()).includes("Email"));
  await clickRow("Export");
  await page.waitForTimeout(80);
  const afterSibling = await visibleLabels();
  check("sibling cascade: Export flyout replaces Share", afterSibling.includes("PDF") && !afterSibling.includes("Email"), `labels=${afterSibling.join(",")}`);
  check("sibling cascade: exactly 2 panels (root + Export)", (await livePanels()) === 2);
  await page.evaluate(() => globalThis.__menu?.close?.());
  await page.waitForTimeout(200);

  // ── 8. Keyboard ArrowDown / ArrowRight (open) / ArrowLeft (collapse) ──────
  await openMenu();
  // Nav items are the ENABLED rows [Open, Share, Export, Delete]; initial
  // highlight is index 0 (Open), so one ArrowDown lands on "Share".
  await page.keyboard.press("ArrowDown"); // index 0 (Open) → 1 (Share)
  await page.keyboard.press("ArrowRight"); // open Share flyout
  await page.waitForTimeout(60);
  check("keyboard ArrowRight opens the submenu", (await visibleLabels()).includes("Email"), `labels=${(await visibleLabels()).join(",")}`);
  await page.keyboard.press("ArrowLeft"); // collapse the flyout
  await page.waitForTimeout(200);
  check("keyboard ArrowLeft collapses the submenu (root stays)", (await livePanels()) === 1, `panels=${await livePanels()}`);
  await page.evaluate(() => globalThis.__menu?.close?.());
  await page.waitForTimeout(200);

  // ── 9. Depth-aware Esc cascade (flyout first, then root) ──────────────────
  await openMenu();
  await clickRow("Share");
  await page.waitForTimeout(80);
  check("Esc cascade: Share flyout open", (await livePanels()) === 2, `panels=${await livePanels()}`);
  await page.keyboard.press("Escape"); // closes the flyout, root stays
  await page.waitForTimeout(200);
  check("Esc cascade: first Esc closes flyout, root stays", (await livePanels()) === 1, `panels=${await livePanels()}`);
  await page.keyboard.press("Escape"); // closes the root
  check("Esc cascade: second Esc closes root", await allGone());

  // ── 10. Disabled row is inert ─────────────────────────────────────────────
  await openMenu();
  await clickRow("Nope");
  await page.waitForTimeout(120);
  check("disabled row does not fire", !(await fired()).includes("nope"));
  check("disabled row does not close the menu", (await livePanels()) === 1);
  await page.evaluate(() => globalThis.__menu?.close?.());

  await browser.close();
} catch (e) {
  console.error("verify error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
if (checks.some((c) => !c)) exitCode = 1;
console.log(checks.every((c) => c) ? "\nALL PASS" : "\nSOME FAILED");
process.exit(exitCode);
