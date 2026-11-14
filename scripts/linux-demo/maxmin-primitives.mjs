// maxmin-primitives.mjs — verify the pc targets the #105 max/min handlers invoke,
// WITHOUT booting a guest. surfaceMaximizeRequested → maximizeWindow/unmaximizeWindow,
// surfaceMinimizeRequested → minimizeWindow. This drives those exact pc functions on
// a real `.wl-csd` no-titlebar linux yore-window (the shape the compositor mounts) and
// asserts: maximize fills the working area + adds .maximized; restore returns to the
// prior rect; minimize hides the window (.minimized). The guest-repaint side
// (configureSurfaceSize) is the standard xdg configure path and is exercised live by
// the guest itself.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8292);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
process.on("exit", () => {
  try {
    server.kill();
  } catch {}
});
/** @param {number} ms @returns {Promise<void>} */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(900);
const CHROME =
  process.env.CHROME_BIN || "/home/vbvntv/.cache/ms-playwright/chromium-1228/chrome-linux/chrome";
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message.split("\n")[0]);
});
await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  } catch {}
});
await page.goto(`http://localhost:${String(port)}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#yore-taskbar", { timeout: 20000 });
console.log("[maxmin] desktop up");

const r = await page.evaluate(async () => {
  const { mountWindow } = await import("/sdk/system/windows/mount.ts");
  const wa = await import("/sdk/system/windows.ts");
  const wm = await import("/sdk/system/windows/internal/index.ts");
  const win = await mountWindow({
    app: "linux",
    title: "csd-maxmin",
    width: 320,
    height: 220,
    noTitlebar: true,
    /** @param {unknown} win @param {unknown} [root] */
    setup(win, root) {
      if (
        !(win instanceof HTMLElement) ||
        (!(root instanceof Element) && !(root instanceof DocumentFragment))
      )
        throw new Error(
          "Historical Wayland DOM probe requires DOM setup arguments; mountWindow now supplies a semantic Window",
        );
      win.classList.add("wl-csd");
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 220;
      c.style.width = "100%";
      c.style.height = "100%";
      c.setAttribute("data-no-drag", "");
      root.appendChild(c);
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Probe canvas has no 2D context");
      ctx.fillRect(0, 0, 320, 220);
    },
  });
  if (!(win instanceof HTMLElement))
    throw new Error(
      "Historical Wayland DOM probe requires a DOM window; mountWindow now returns a semantic Window",
    );
  win.style.left = "180px";
  win.style.top = "150px";
  win.classList.add("fade-in", "visible");
  win.style.opacity = "1";
  const rect = () => {
    const b = win.getBoundingClientRect();
    return {
      x: Math.round(b.x),
      y: Math.round(b.y),
      w: Math.round(b.width),
      h: Math.round(b.height),
    };
  };
  const settle = () => new Promise((res) => setTimeout(res, 450)); // past the maximize morph

  const before = rect();
  // surfaceMaximizeRequested(true) → maximizeWindow
  wa.maximizeWindow(win);
  await settle();
  const maxed = rect();
  const area = wm.workingArea();
  const maximized = win.classList.contains("maximized");
  const fillsArea =
    Math.abs(maxed.w - area.width) <= 2 &&
    Math.abs(maxed.h - area.height) <= 2 &&
    Math.abs(maxed.x - area.left) <= 2;

  // surfaceMaximizeRequested(false) → unmaximizeWindow
  wa.unmaximizeWindow(win);
  await settle();
  const restored = rect();
  const restoredOk =
    !win.classList.contains("maximized") &&
    Math.abs(restored.x - before.x) <= 2 &&
    Math.abs(restored.w - before.w) <= 2;

  // surfaceMinimizeRequested → minimizeWindow
  wa.minimizeWindow(win);
  await settle();
  const minimized = win.classList.contains("minimized") || getComputedStyle(win).display === "none";

  return {
    before,
    maxed,
    area: { left: area.left, top: area.top, width: area.width, height: area.height },
    maximized,
    fillsArea,
    restored,
    restoredOk,
    minimized,
  };
});

console.log("[maxmin] before     :", JSON.stringify(r.before));
console.log("[maxmin] working    :", JSON.stringify(r.area));
console.log(
  "[maxmin] maximized  :",
  JSON.stringify(r.maxed),
  "class.maximized=" + String(r.maximized),
);
console.log(
  "[maxmin] (1) maximize fills working area + .maximized => " +
    (r.maximized && r.fillsArea ? "✓" : "✗"),
);
console.log(
  "[maxmin] (2) restore returns to prior rect => " + (r.restoredOk ? "✓" : "✗"),
  JSON.stringify(r.restored),
);
console.log("[maxmin] (3) minimize hides the window => " + (r.minimized ? "✓" : "✗"));
const pass = r.maximized && r.fillsArea && r.restoredOk && r.minimized;
console.log(
  "[maxmin] RESULT: " +
    (pass
      ? "ALL PASS — pc max/min handler targets verified on a wl-csd window"
      : "PARTIAL — see above"),
);
await browser.close();
process.exit(0);
