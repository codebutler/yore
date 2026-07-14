// Headless verification for sdk/gui/window-surface.ts (shell-migration epic
// Phase 3a). Nothing in the app constructs a WindowSurface yet, so this
// script drives it directly: constructs one, exercises drag/resize/collapse/
// activate, screenshots it, then constructs a REAL <cb-window> with matching
// attributes/size/position and screenshots that too, so the two frames can
// be pixel-diffed with scripts/visual/png-diff.mjs.
//
// Run: node scripts/gui/windowsurface-spike.mjs [port] [outDir]
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const PORT = process.argv[2] || process.env.PORT || "8947";
const OUT =
  process.argv[3] ||
  "/tmp/claude-0/-home-user/cfe51f19-a364-5515-bc65-55bd7561c98f/scratchpad/windowsurface-shots";
const TK_DIR = join(OUT, "toolkit");
const CB_DIR = join(OUT, "cbwindow");
await mkdir(TK_DIR, { recursive: true });
await mkdir(CB_DIR, { recursive: true });

const URL = `http://localhost:${PORT}/index.html?user=WS${Date.now().toString(36)}&mocknet=1`;

const results = [];
const ok = (name, cond, extra = "") =>
  results.push(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

// ── Freeze animations inside a root so screenshots are deterministic, and
// hide every other window so only our test target composites. ──
async function freezeAndIsolate(page, selectorToKeep) {
  await page.evaluate((keep) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      "*, *::before, *::after { animation: none !important; transition: none !important; }",
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    for (const w of document.querySelectorAll(":is(cb-window, .tk-window)")) {
      if (!w.matches(keep)) w.style.display = "none";
    }
  }, selectorToKeep);
}

// ════════════════════════════════════════════════════════════════════════
// Phase A — WindowSurface
// ════════════════════════════════════════════════════════════════════════
const pageA = await browser.newPage();
pageA.on("pageerror", (e) => console.log("PAGEERROR(A):", e.message));
await pageA.goto(URL, { waitUntil: "networkidle" });
await pageA.evaluate(() => localStorage.setItem("cb.boot.mobileWarningDismissed", "1"));
await pageA.waitForFunction(() => document.fonts.status === "loaded");

const constructResult = await pageA.evaluate(async () => {
  const mod = await import("/sdk/gui/window-surface.ts");
  const tk = await import("/sdk/gui/toolkit.ts");
  const w = new mod.WindowSurface({
    name: "wstest",
    label: "Test Window",
    width: 400,
    height: 300,
    left: 200,
    top: 150,
  });
  w.mountToContent();
  w.body(new tk.Box().text("Hello from WindowSurface").padX(12).padY(12));
  w.el.classList.add("visible");
  window.__ws = w;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const r = w.el.getBoundingClientRect();
  return {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    opacity: getComputedStyle(w.el).opacity,
  };
});
ok(
  "WindowSurface constructed + mounted",
  constructResult.width > 0 && constructResult.height > 0,
  JSON.stringify(constructResult),
);
ok(
  "WindowSurface paints at opacity 1 after .visible",
  constructResult.opacity === "1",
  `opacity=${constructResult.opacity}`,
);

await freezeAndIsolate(pageA, '[data-name="wstest"]');
await pageA.waitForTimeout(50);
await pageA
  .locator('.tk-window[data-name="wstest"]')
  .screenshot({ path: join(TK_DIR, "01-resting.png") });

// Drag: REAL pointer-drag (Playwright's page.mouse, not synthetic
// PointerEvents — Widget.draggable() calls setPointerCapture(), which
// Chromium refuses for a pointerId with no genuine active OS pointer
// session, so a dispatchEvent()-only synthetic drag silently no-ops the
// capture and produces flaky results). Drag the titlebar by an off-grid
// (43, 27) delta so the CELL=10 snap is actually exercised.
const tbBox = await pageA.locator(".tk-window-titlebar").boundingBox();
// Start from the titlebar's CENTER (the title-label area) — the left third
// is covered by the close/minimize/maximize buttons, which are excluded
// from the drag surface (matching cb-window's own ignore list).
const dragStartX = tbBox.x + tbBox.width / 2;
const dragStartY = tbBox.y + tbBox.height / 2;
await pageA.mouse.move(dragStartX, dragStartY);
await pageA.mouse.down();
await pageA.mouse.move(dragStartX + 43, dragStartY + 27, { steps: 5 });
const midRect = await pageA.evaluate(() => window.__ws.el.getBoundingClientRect().left);
await pageA.mouse.up();
await pageA.waitForTimeout(250);
const dragResult = await pageA.evaluate(() => {
  const w = window.__ws;
  const settled = w.el.getBoundingClientRect();
  return {
    settledLeft: settled.left,
    settledTop: settled.top,
    dragging: w.el.classList.contains("dragging"),
  };
});
dragResult.midLeft = midRect;
ok(
  "drag moved the window off its starting position",
  Math.abs(dragResult.settledLeft - constructResult.left) > 20,
  `start=${constructResult.left} settled=${dragResult.settledLeft}`,
);
ok("drag class cleared after settle", dragResult.dragging === false, JSON.stringify(dragResult));
await freezeAndIsolate(pageA, '[data-name="wstest"]');
await pageA
  .locator('.tk-window[data-name="wstest"]')
  .screenshot({ path: join(TK_DIR, "02-dragged.png") });

// Resize: real pointer-drag the resize handle by (60, 40).
const rzBox = await pageA.locator(".tk-window-resize").boundingBox();
const before = await pageA.evaluate(() => ({
  w: window.__ws.el.offsetWidth,
  h: window.__ws.el.offsetHeight,
}));
await pageA.mouse.move(rzBox.x + 5, rzBox.y + 5);
await pageA.mouse.down();
await pageA.mouse.move(rzBox.x + 5 + 60, rzBox.y + 5 + 40, { steps: 5 });
await pageA.mouse.up();
await pageA.waitForTimeout(250);
const resizeResult = await pageA.evaluate(
  (before) => ({
    before,
    after: { w: window.__ws.el.offsetWidth, h: window.__ws.el.offsetHeight },
  }),
  before,
);
ok(
  "resize grew the window",
  resizeResult.after.w > resizeResult.before.w && resizeResult.after.h > resizeResult.before.h,
  JSON.stringify(resizeResult),
);
await freezeAndIsolate(pageA, '[data-name="wstest"]');
await pageA
  .locator('.tk-window[data-name="wstest"]')
  .screenshot({ path: join(TK_DIR, "03-resized.png") });

// Collapse.
const collapseResult = await pageA.evaluate(async () => {
  const w = window.__ws;
  const before = w.el.offsetHeight;
  w.toggleCollapse();
  await new Promise((r) => setTimeout(r, 300));
  const collapsed = w.el.classList.contains("collapsed");
  const afterCollapse = w.el.offsetHeight;
  w.toggleCollapse();
  await new Promise((r) => setTimeout(r, 300));
  const afterExpand = w.el.offsetHeight;
  return { before, collapsed, afterCollapse, afterExpand };
});
ok(
  "collapse shrinks then expand restores height",
  collapseResult.collapsed &&
    collapseResult.afterCollapse < collapseResult.before &&
    collapseResult.afterExpand === collapseResult.before,
  JSON.stringify(collapseResult),
);

// Activate: mark it inactive first (simulating another window having focus),
// then call activate() and check .active + z-index bump.
const activateResult = await pageA.evaluate(async () => {
  const w = window.__ws;
  w.setActive(false);
  const zBefore = w.el.style.zIndex;
  w.activate();
  await new Promise((r) => setTimeout(r, 30));
  const zAfter = w.el.style.zIndex;
  return { activeAfter: w.el.classList.contains("active"), zBefore, zAfter };
});
ok(
  "activate() marks .active and raises z",
  activateResult.activeAfter && activateResult.zAfter !== activateResult.zBefore,
  JSON.stringify(activateResult),
);

// $root / setTitle / setKeyHandler API parity smoke.
const apiResult = await pageA.evaluate(() => {
  const w = window.__ws;
  const isShadowRoot = w.$root instanceof ShadowRoot;
  w.setTitle("Renamed");
  const titleText = w.el.querySelector(".tk-window-title").textContent;
  let handlerRan = false;
  w.setKeyHandler(() => {
    handlerRan = true;
    return true;
  });
  const stored = typeof w._keyHandler === "function";
  w._keyHandler(new KeyboardEvent("keydown", { key: "a" }));
  return { isShadowRoot, titleText, stored, handlerRan };
});
ok("$root is the body shadow root", apiResult.isShadowRoot, JSON.stringify(apiResult));
ok(
  "setTitle updates the rendered label",
  apiResult.titleText.includes("Renamed"),
  apiResult.titleText,
);
ok(
  "setKeyHandler stores + is callable",
  apiResult.stored && apiResult.handlerRan,
  JSON.stringify(apiResult),
);

await pageA.close();

// ════════════════════════════════════════════════════════════════════════
// Phase B — a real <cb-window> with matching attrs/size/position, for the
// pixel-diff baseline.
// ════════════════════════════════════════════════════════════════════════
const pageB = await browser.newPage();
pageB.on("pageerror", (e) => console.log("PAGEERROR(B):", e.message));
await pageB.goto(URL.replace("WS", "CB"), { waitUntil: "networkidle" });
await pageB.evaluate(() => localStorage.setItem("cb.boot.mobileWarningDismissed", "1"));
await pageB.waitForFunction(() => document.fonts.status === "loaded");

await pageB.evaluate(async () => {
  const win = document.createElement("cb-window");
  win.setAttribute("name", "cbtest");
  win.setAttribute("label", "Test Window");
  win.style.left = "200px";
  win.style.top = "150px";
  win.style.width = "400px";
  win.style.height = "300px";
  document.getElementById("content").appendChild(win);
  win.$root.innerHTML = '<div style="padding:12px">Hello from WindowSurface</div>';
  win.classList.add("visible");
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
});
await freezeAndIsolate(pageB, 'cb-window[name="cbtest"]');
await pageB.waitForTimeout(50);
await pageB
  .locator('cb-window[name="cbtest"]')
  .screenshot({ path: join(CB_DIR, "01-resting.png") });

await pageB.close();
await browser.close();

for (const r of results) console.log(r);
const failed = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
console.log(`Screenshots: ${TK_DIR}, ${CB_DIR}`);
if (failed.length) process.exit(1);
