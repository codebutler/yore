// cbwin-primitives.mjs — verify the yore-window behaviors pc's #105 port relies on,
// WITHOUT booting a guest: (1) mountWindow({noTitlebar}) → no pc titlebar (single
// decoration); (2) setting win.style.left/top repositions the yore-window (what
// surfaceMoveRequested does); (3) [data-no-drag] on the body canvas stops pc's
// auto noTitlebar-drag from hijacking guest clicks; (4) WITHOUT data-no-drag a
// noTitlebar window DOES drag (proving the attribute is doing real work).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8290);
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => {
  try {
    server.kill();
  } catch {}
};
process.on("exit", stop);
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
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
console.log("[cbwin] desktop up");

// Mount a CSD-style window (noTitlebar + canvas[data-no-drag]) and a control
// (noTitlebar, canvas WITHOUT data-no-drag).
const setup = await page.evaluate(async () => {
  const { mountWindow } = await import("/sdk/system/windows/mount.ts");
  /** @param {string} title @param {number} left @param {number} top @param {boolean} noDrag */
  async function mk(title, left, top, noDrag) {
    const win = await mountWindow({
      app: "linux",
      title,
      width: 320,
      height: 220,
      noTitlebar: true,
      /** @param {unknown} win @param {unknown} [root] */
      setup(win, root) {
        if (!(root instanceof Element) && !(root instanceof DocumentFragment))
          throw new Error(
            "Historical cbwin probe requires a DOM setup root; mountWindow now supplies renderer-backed widgets",
          );
        const c = document.createElement("canvas");
        c.width = 320;
        c.height = 220;
        c.style.width = "100%";
        c.style.height = "100%";
        c.className = "probe-canvas";
        if (noDrag) c.setAttribute("data-no-drag", "");
        root.appendChild(c);
      },
    });
    if (!(win instanceof HTMLElement))
      throw new Error(
        "Historical cbwin probe requires a DOM window; mountWindow now returns a semantic Window",
      );
    win.style.left = String(left) + "px";
    win.style.top = String(top) + "px";
    win.dataset.probe = title;
    return win;
  }
  const csd = await mk("csd", 120, 120, true);
  const ctrl = await mk("ctrl", 600, 120, false);
  const titleEl = csd.querySelector(".yore-titlebar, .yore-titlebar");
  /** @type {unknown} */
  const legacyRoot = Reflect.get(csd, "$root");
  if (
    legacyRoot != null &&
    !(legacyRoot instanceof Element) &&
    !(legacyRoot instanceof DocumentFragment)
  )
    throw new TypeError("Historical cbwin probe requires a DOM window root");
  const cRect = legacyRoot?.querySelector(".probe-canvas")?.getBoundingClientRect();
  return {
    noTitlebarAttr: csd.hasAttribute("no-titlebar"),
    hasTitlebarEl: !!titleEl,
    titlebarVisible: titleEl ? getComputedStyle(titleEl).display !== "none" : false,
    csdLeft: csd.offsetLeft,
    csdTop: csd.offsetTop,
    canvasRect: cRect ? { x: cRect.x, y: cRect.y, w: cRect.width, h: cRect.height } : null,
    ctrlLeft: ctrl.offsetLeft,
    ctrlTop: ctrl.offsetTop,
  };
});
console.log("[cbwin] mounted: " + JSON.stringify(setup));

// (1) decoration
console.log(
  "[cbwin] (1) no-titlebar=" +
    String(setup.noTitlebarAttr) +
    " titlebarVisible=" +
    String(setup.titlebarVisible) +
    " => " +
    (setup.noTitlebarAttr && !setup.titlebarVisible ? "single decoration ✓" : "✗"),
);

// (2) style.left/top reposition (what surfaceMoveRequested does)
const repositioned = await page.evaluate(() => {
  const w = document.querySelector('.yore-window[data-probe="csd"]');
  if (!(w instanceof HTMLElement)) throw new Error("Probe DOM window is absent");
  const b = w.offsetLeft;
  w.style.left = String(b + 170) + "px";
  return { before: b, after: w.offsetLeft };
});
console.log(
  "[cbwin] (2) style.left " +
    String(repositioned.before) +
    "→" +
    String(repositioned.after) +
    " => " +
    (repositioned.after - repositioned.before > 150 ? "repositions ✓" : "✗"),
);

// (3) drag the CSD canvas (data-no-drag) — window must NOT move (clicks go to guest)
/** @param {string} probe */
async function dragCanvas(probe) {
  const r = await page.evaluate((p) => {
    const w = document.querySelector(`.yore-window[data-probe="${p}"]`);
    if (!(w instanceof HTMLElement)) throw new Error("Probe DOM window is absent");
    /** @type {unknown} */
    const root = Reflect.get(w, "$root");
    if (!(root instanceof Element) && !(root instanceof DocumentFragment))
      throw new TypeError("Historical cbwin probe requires a DOM window root");
    const c = root.querySelector(".probe-canvas");
    if (!c) throw new Error("Probe canvas is absent");
    const b = c.getBoundingClientRect();
    return { left: w.offsetLeft, top: w.offsetTop, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
  }, probe);
  await page.mouse.move(r.cx, r.cy);
  await sleep(60);
  await page.mouse.down();
  await sleep(80);
  for (let dx = 12; dx <= 120; dx += 12) {
    await page.mouse.move(r.cx + dx, r.cy + dx);
    await sleep(25);
  }
  await sleep(80);
  await page.mouse.up();
  await sleep(200);
  const after = await page.evaluate((p) => {
    const w = document.querySelector(`.yore-window[data-probe="${p}"]`);
    if (!(w instanceof HTMLElement)) throw new Error("Probe DOM window is absent");
    return { left: w.offsetLeft, top: w.offsetTop };
  }, probe);
  return {
    before: { left: r.left, top: r.top },
    after,
    moved: Math.abs(after.left - r.left) > 25 || Math.abs(after.top - r.top) > 25,
  };
}
const csdDrag = await dragCanvas("csd");
console.log(
  "[cbwin] (3) data-no-drag canvas drag: " +
    JSON.stringify(csdDrag.before) +
    "→" +
    JSON.stringify(csdDrag.after) +
    " => " +
    (!csdDrag.moved ? "guest clicks NOT hijacked ✓" : "✗ window moved (hijack)"),
);
const ctrlDrag = await dragCanvas("ctrl");
console.log(
  "[cbwin] (4) control (no data-no-drag) canvas drag: " +
    JSON.stringify(ctrlDrag.before) +
    "→" +
    JSON.stringify(ctrlDrag.after) +
    " => " +
    (ctrlDrag.moved ? "auto-drag active ✓ (so data-no-drag is doing real work)" : "✗ didn't move"),
);

await page.screenshot({ path: resolve(here, "cbwin-primitives.png") });
const pass =
  setup.noTitlebarAttr &&
  !setup.titlebarVisible &&
  repositioned.after - repositioned.before > 150 &&
  !csdDrag.moved &&
  ctrlDrag.moved;
console.log(
  "[cbwin] RESULT: " +
    (pass ? "ALL PASS — pc #105 yore-window seam verified" : "PARTIAL — see above"),
);
await browser.close();
process.exit(0);
