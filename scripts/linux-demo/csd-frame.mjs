// csd-frame.mjs — verify the #105 follow-up white-box fix WITHOUT booting a guest.
// A guest GTK CSD app draws its own frame + drop-shadow inside its buffer, which
// carries TRANSPARENT margins. The window must contribute no chrome of its own
// (background / border / box-shadow), or the host frame shows through those margins
// as a white "double frame" around the guest window. The compositor tags such
// windows `.wl-csd`; WindowSurface's own `FRAME_CSS` (sdk/gui/window-surface.ts)
// zeroes the chrome for them.
//
// This harness mounts two linux windows over a known-color backdrop, each with a
// canvas painted with a 24px fully-transparent margin + opaque inner: a `.wl-csd`
// window (the fix) and a plain control (old behavior). It asserts the computed
// frame styles and screenshots both so the difference (backdrop showing through vs
// white frame) is visible.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8291);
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
const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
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
console.log("[csd] desktop up");

const out = await page.evaluate(async () => {
  const { mountWindow } = await import("/sdk/system/windows/mount.ts");
  /** @param {string} title @param {number} left @param {number} top @param {boolean} csd */
  async function mk(title, left, top, csd) {
    const win = await mountWindow({
      app: "linux",
      title,
      width: 300,
      height: 200,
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
        if (csd) win.classList.add("wl-csd");
        const c = document.createElement("canvas");
        c.width = 300;
        c.height = 200;
        c.style.width = "100%";
        c.style.height = "100%";
        c.className = "probe-canvas";
        c.setAttribute("data-no-drag", "");
        root.appendChild(c);
        const ctx = c.getContext("2d");
        if (!ctx) throw new Error("Probe canvas has no 2D context");
        // Transparent 24px margin + opaque blue inner (the "guest window" body).
        ctx.clearRect(0, 0, 300, 200);
        ctx.fillStyle = "#1565ff";
        ctx.fillRect(24, 24, 300 - 48, 200 - 48);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(24, 24, 300 - 48, 28); // a fake headerbar strip
      },
    });
    if (!(win instanceof HTMLElement))
      throw new Error(
        "Historical Wayland DOM probe requires a DOM window; mountWindow now returns a semantic Window",
      );
    win.style.left = String(left) + "px";
    win.style.top = String(top) + "px";
    win.dataset.probe = title;
    // Force past the fonts-load fade-in gate so the screenshot shows the windows,
    // and sit above the backdrop (z 5) so the transparent margin reveals it.
    win.classList.add("fade-in", "visible");
    win.style.opacity = "1";
    win.style.zIndex = "50";
    return win;
  }
  // The desktop wallpaper IS the backdrop: a transparent window margin reveals it.
  const ctrl = await mk("ctrl", 100, 140, false);
  const csd = await mk("csd", 560, 140, true);

  /** @param {HTMLElement} w */
  const read = (w) => {
    const cs = getComputedStyle(w);
    const r = w.getBoundingClientRect();
    /** @type {unknown} */
    const legacyRoot = Reflect.get(w, "$root");
    if (
      legacyRoot != null &&
      !(legacyRoot instanceof Element) &&
      !(legacyRoot instanceof DocumentFragment)
    )
      throw new TypeError("Probe DOM root is unavailable");
    const c = legacyRoot?.querySelector(".probe-canvas");
    if (c && !(c instanceof HTMLCanvasElement))
      throw new TypeError("Probe canvas is not an HTML canvas");
    let centerPx = null;
    if (c) {
      const cx = c.getContext("2d");
      if (!cx) throw new Error("Probe canvas has no 2D context");
      const d = cx.getImageData(150, 100, 1, 1).data;
      centerPx = [d[0], d[1], d[2], d[3]];
    }
    return {
      background: cs.backgroundColor,
      borderTopWidth: cs.borderTopWidth,
      boxShadow: cs.boxShadow,
      rect: {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
      },
      connected: w.isConnected,
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      parent: w.parentElement?.tagName,
      centerPx,
    };
  };
  return { ctrl: read(ctrl), csd: read(csd) };
});

/** @param {string} c */
const isTransparent = (c) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
const csdOk =
  isTransparent(out.csd.background) &&
  out.csd.borderTopWidth === "0px" &&
  (out.csd.boxShadow === "none" || out.csd.boxShadow === "");
const ctrlHasFrame = !isTransparent(out.ctrl.background); // control still paints bg
console.log("[csd] control frame styles:", JSON.stringify(out.ctrl));
console.log("[csd] wl-csd  frame styles:", JSON.stringify(out.csd));
console.log(
  "[csd] wl-csd chrome zeroed (bg transparent, no border, no shadow) => " + (csdOk ? "✓" : "✗"),
);
console.log(
  "[csd] control still draws a frame (proves the rule is the difference) => " +
    (ctrlHasFrame ? "✓" : "✗"),
);

await sleep(300);
// Per-window element screenshots: each yore-window box rendered over the desktop
// wallpaper. The 24px margin around the blue inner shows WHITE for the control
// (the bug) and the wallpaper for the .wl-csd window (fixed). Element screenshots
// crop to the window box and composite what's beneath the transparent margin.
await page.locator('.yore-window[data-probe="ctrl"]').screenshot({
  path: resolve(here, "csd-frame-before.png"),
});
await page.locator('.yore-window[data-probe="csd"]').screenshot({
  path: resolve(here, "csd-frame-after.png"),
});
await page.screenshot({ path: resolve(here, "csd-frame.png") });
console.log(
  "[csd] RESULT: " +
    (csdOk && ctrlHasFrame
      ? "WHITE-BOX FIX VERIFIED — CSD window contributes no host frame"
      : "PARTIAL — see above"),
);
await browser.close();
process.exit(0);
