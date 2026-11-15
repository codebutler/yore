// resize-primitives.mjs — verify the DOM side of guest-initiated (CSD) resize WITHOUT
// a guest. The pure geometry is bun-tested in the Linux resize test against
// that applying computeResizeGeometry's output to a real .wl-csd yore-window (the exact
// style writes surfaceResizeRequested's pointermove does) resizes/repositions it as
// computed — in particular that left/top-edge drags keep the FAR edge anchored.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8293);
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
console.log("[resize] desktop up");

const r = await page.evaluate(async () => {
  const { mountWindow } = await import("/sdk/system/windows/mount.ts");
  const { computeResizeGeometry, RESIZE_RIGHT, RESIZE_BOTTOM, RESIZE_LEFT, RESIZE_TOP } =
    await import("/sdk/platform/vendors/wayland/resize.ts");
  const win = await mountWindow({
    app: "linux",
    title: "csd-resize",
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
  win.style.left = "300px";
  win.style.top = "240px";
  win.style.width = "320px";
  win.style.height = "220px";
  win.classList.add("fade-in", "visible");
  win.style.opacity = "1";

  // Apply a computed geometry the way surfaceResizeRequested's pointermove does.
  /** @param {ReturnType<typeof computeResizeGeometry>} g */
  const apply = (g) => {
    win.style.left = String(g.left) + "px";
    win.style.top = String(g.top) + "px";
    win.style.width = String(g.w) + "px";
    win.style.height = String(g.h) + "px";
  };
  const rect = () => ({
    left: win.offsetLeft,
    top: win.offsetTop,
    w: win.offsetWidth,
    h: win.offsetHeight,
  });

  const start = rect();
  // Right edge +60: width grows, left fixed.
  apply(computeResizeGeometry(start, RESIZE_RIGHT, 60, 0));
  const right = rect();
  // Bottom edge +40 from the new state.
  apply(computeResizeGeometry(right, RESIZE_BOTTOM, 0, 40));
  const bottom = rect();
  // Top-left corner from start coords (drag toward center): far (bottom-right) corner anchored.
  apply(computeResizeGeometry(start, RESIZE_TOP | RESIZE_LEFT, 30, 20));
  const topleft = rect();
  return { start, right, bottom, topleft };
});

/** @param {number} a @param {number} b */
const near = (a, b) => Math.abs(a - b) <= 1;
const rightOk = near(r.right.w, r.start.w + 60) && near(r.right.left, r.start.left);
const bottomOk = near(r.bottom.h, r.right.h + 40) && near(r.bottom.top, r.right.top);
// top-left drag: far edges (right = left+w, bottom = top+h) must stay where they were.
const farRight0 = r.start.left + r.start.w;
const farBottom0 = r.start.top + r.start.h;
const topleftOk =
  near(r.topleft.left + r.topleft.w, farRight0) &&
  near(r.topleft.top + r.topleft.h, farBottom0) &&
  r.topleft.w < r.start.w &&
  r.topleft.h < r.start.h;

console.log("[resize] start   :", JSON.stringify(r.start));
console.log(
  "[resize] right+60:",
  JSON.stringify(r.right),
  "=> width grows, left fixed:",
  rightOk ? "✓" : "✗",
);
console.log(
  "[resize] bottom+40:",
  JSON.stringify(r.bottom),
  "=> height grows, top fixed:",
  bottomOk ? "✓" : "✗",
);
console.log(
  "[resize] top-left:",
  JSON.stringify(r.topleft),
  "=> shrinks with bottom-right corner anchored:",
  topleftOk ? "✓" : "✗",
);
const pass = rightOk && bottomOk && topleftOk;
console.log(
  "[resize] RESULT: " +
    (pass
      ? "ALL PASS — yore-window honors computeResizeGeometry (incl. left/top-edge anchoring)"
      : "PARTIAL — see above"),
);
await browser.close();
process.exit(0);
