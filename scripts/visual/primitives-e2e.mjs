// Phase 1 Task 2 — native-behavior gate for the 10 primitives (run:
// `bun scripts/visual/primitives-e2e.mjs`). Mounts the prim-probe app and
// verifies the DOM-only behaviors bun can't: Input typing fires onChange,
// Checkbox/Radio toggle, Range emits a number, NativeSelect emits the value,
// Box pointer-capture via controllerRef, Box scrollbar variant applies.
// Standalone Playwright (named *-e2e so `bun test` doesn't launch a browser).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8745;
const BASE = `http://localhost:${PORT}`;

function startServer() {
  return spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
}
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/index.html`);
      if (r.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("dev server did not start");
}

const assertions = [];
function check(name, cond, detail) {
  assertions.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

const server = startServer();
let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("PAGEERROR: " + e.message));

  // Cold load registers the SW + reloads; settle, then mount the probe app.
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);

  const host = await page.evaluateHandle(async () => {
    await globalThis.__pcBoot.launchApp("prim-probe");
    await new Promise((r) => requestAnimationFrame(r));
    // prim-probe renders bare primitives (no Window chrome), so resolve its
    // shadow root by the first probe element rather than [data-window-body].
    return globalThis.__pcBoot.winRoot(".probe-input");
  });

  const root = (sel) => host.evaluate((h, s) => {
    const el = h.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, sel);

  // The active marker's class identifies which app handler last ran (each
  // handler focuses its marker Box via the BoxController — the only
  // reactivity-free observable in the one-shot Phase-0 renderer).
  const activeMarker = () => host.evaluate((h) => h.activeElement?.className ?? "(none)");
  const nativeProp = (sel, prop) => host.evaluate((h, a) => {
    const el = h.querySelector(a[0]);
    return el ? el[a[1]] : null;
  }, [sel, prop]);

  // Dispatch a native event on a probe element programmatically so the app's
  // handler runs WITHOUT a real click (which would steal focus from the marker
  // the handler focuses — the reactivity-free side-effect we observe).
  const dispatch = (sel, evType, setup) => host.evaluate((h, a) => {
    const el = h.querySelector(a[0]);
    if (a[2]) new Function("el", a[2])(el);
    el.dispatchEvent(new Event(a[1], { bubbles: true }));
  }, [sel, evType, setup ?? ""]);

  // Input typing → native value updates (browser-owned).
  {
    const b = await root(".probe-input");
    await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2);
    await page.keyboard.type("hi");
    check("Input native value reflects typing", (await nativeProp(".probe-input", "value")) === "hi", await nativeProp(".probe-input", "value"));
  }
  // Input change → onChange handler runs (focuses marker-input).
  {
    await dispatch(".probe-input", "change", "el.value='done'");
    await page.waitForTimeout(40);
    check("Input onChange handler ran", (await activeMarker()).includes("marker-input"), await activeMarker());
  }

  // Checkbox toggle → native checked + onChange handler.
  {
    const cb = await root(".probe-checkbox");
    await page.mouse.click(cb.x + cb.w / 2, cb.y + cb.h / 2);
    await page.waitForTimeout(40);
    check("Checkbox is natively checked after click", (await nativeProp(".probe-checkbox", "checked")) === true, String(await nativeProp(".probe-checkbox", "checked")));
    await dispatch(".probe-checkbox", "change");
    await page.waitForTimeout(40);
    check("Checkbox onChange handler ran", (await activeMarker()).includes("marker-checkbox"), await activeMarker());
  }

  // Radio toggle → onChange handler.
  {
    await dispatch(".probe-radio", "change", "el.checked=true");
    await page.waitForTimeout(40);
    check("Radio onChange handler ran", (await activeMarker()).includes("marker-radio"), await activeMarker());
  }

  // Range: focus + keyboard arrow → native value + onChange handler. Click the
  // CENTER (not the left edge — clicking near min resets the value to 0, which
  // made the post-arrow value < 2 and failed spuriously).
  {
    const rng = await root(".probe-range");
    await page.mouse.click(rng.x + rng.w / 2, rng.y + rng.h / 2);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(40);
    check("Range native value changed by arrow", Number(await nativeProp(".probe-range", "value")) >= 2, String(await nativeProp(".probe-range", "value")));
    await dispatch(".probe-range", "change");
    await page.waitForTimeout(40);
    check("Range onChange handler ran", (await activeMarker()).includes("marker-range"), await activeMarker());
  }

  // Range clamp-order: min/max apply BEFORE value, so a value above the default
  // 0–100 range survives. probe-range-clamp is min=200/max=300/value=250 — if
  // value were applied first the browser would clamp it to 100 permanently.
  {
    const v = Number(await nativeProp(".probe-range-clamp", "value"));
    check("Range value not clamped (min/max applied before value)", v === 250, String(v));
  }

  // NativeSelect: built options + change → onChange handler.
  {
    const optCount = await host.evaluate((h) => h.querySelector(".probe-select").options.length);
    check("NativeSelect built <option> children from options", optCount === 2, String(optCount));
    await dispatch(".probe-select", "change", "el.value='b'");
    await page.waitForTimeout(40);
    check("NativeSelect onChange handler ran", (await activeMarker()).includes("marker-select"), await activeMarker());
  }

  // Box pointer-capture via controllerRef. We verify the FULL cycle through the
  // release path: lostpointercapture only fires if setPointerCapture succeeded,
  // which only happens inside the onPointerDown handler — so "released" firing
  // proves onPointerDown fired AND controllerRef.setPointerCapture worked AND
  // onLostPointerCapture projected. (We don't assert focus right after
  // mousedown: the browser's default mousedown-focus steals focus back to the
  // clicked box after the handler, which is a harness quirk, not a primitive
  // bug.)
  {
    const cap = await root(".probe-capture");
    await page.mouse.move(cap.x + cap.w / 2, cap.y + cap.h / 2);
    await page.mouse.down();
    await page.waitForTimeout(30);
    await page.mouse.up();
    await page.waitForTimeout(30);
    check(
      "Box pointer-capture cycle (down→setPointerCapture→lostpointercapture) via controllerRef",
      (await activeMarker()).includes("marker-released"),
      await activeMarker(),
    );
  }

  // Box scrollbar="slim" variant applies (data-scrollbar marker + scrollbar-width).
  {
    const sb = await host.evaluate((h) => {
      const el = h.querySelector(".probe-capture");
      return { ds: el.dataset.scrollbar, sw: getComputedStyle(el).scrollbarWidth };
    });
    check("Box scrollbar variant applies", sb.ds === "slim", JSON.stringify(sb));
  }

  check("zero console errors", consoleErrors.length === 0, consoleErrors.join(" | "));

  const shot = join(REPO, "scripts", "visual", "primitives-phase1.png");
  const box = await root(".probe-input");
  await page.screenshot({
    path: shot,
    clip: box ? { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 60), width: 320, height: 320 } : undefined,
  });
  console.log("screenshot:", shot);

  await browser.close();
} catch (e) {
  console.error("spec error:", e);
  exitCode = 1;
} finally {
  server.kill();
}

if (assertions.some((a) => !a.ok)) exitCode = 1;
process.exit(exitCode);
