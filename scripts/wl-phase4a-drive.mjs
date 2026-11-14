// scripts/wl-phase4a-drive.mjs — Phase 4a validation: launch wl-eyes from the
// pc UI, with NO manual guest-shell typing.
//
// From a fresh pc load:
//   1. Launch the Linux app via the registry (= a Start-menu launch). This boots
//      the kernel and adds the "Linux" tray icon.
//   2. Open the Linux tray menu and CLICK its "Wayland Eyes" item — the real
//      user-facing action. That routes to launchGuestApp("wl-eyes"), which
//      auto-starts waylandproxyd (M1) + the client (M2).
//   3. Wait for the wl-eyes toplevel to render as a yore-window (canvas > 1px,
//      non-zero pixels), then screenshot.
//
// Usage: node scripts/wl-phase4a-drive.mjs [port] [outPath]
//
// HAZARD: grabs ~1GB WebAssembly.Memory. Run ONCE, then pkill -9 the
// playwright/dev-server/this process and check `free -m` recovered.
import { chromium } from "playwright";

const PORT = process.argv[2] || "8241";
const OUT = process.argv[3] || "/tmp/wl-phase4a-launch.png";
const URL = `http://localhost:${PORT}/index.html?user=eyes&mocknet=1`;

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => {
  const t = m.text();
  if (/virtio-wl|wayland|greenfield|wl-eyes|SHM|shm|EYES|proxy|linux/i.test(t)) {
    console.log("PAGE>", t);
  }
});
page.on("pageerror", (e) => {
  console.log("PAGEERR>", e.message);
});

await page.addInitScript(() => {
  window.__linuxWlDebug = true;
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);

// 1. Launch the Linux app (= Start-menu launch). openApp runs the app's create()
//    + show(); the app adds its tray icon. We then trigger the tray menu and
//    click "Wayland Eyes" — the genuine UI path.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  reg.openApp("linux").catch((/** @type {unknown} */ error) => {
    console.error("Linux launch failed", error);
  });
});
await page.waitForTimeout(1500);

// 2. Open the Linux tray menu by clicking its tray icon, then click the
//    "Wayland Eyes" menu item (the real user action — not a direct intent call).
let clicked = await page.evaluate(() => {
  const icon = document.querySelector("#yore-tray > #linux, #yore-tray > [id]");
  if (!icon) return "no-tray-icon";
  if (!(icon instanceof HTMLElement)) throw new TypeError("Linux tray icon is not an HTMLElement");
  icon.click();
  return "clicked-tray";
});
console.log("TRAY>", clicked);
await page.waitForTimeout(600);

// The menu is a body-mounted floater of .yore-context-menu-item rows (js/menu.js).
// Click the "Wayland Eyes" row — the genuine user action.
const menuClicked = await page.evaluate(() => {
  const items = [...document.querySelectorAll(".yore-context-menu-item, [role='menuitem']")];
  const row = items.find((el) => /wayland eyes/i.test(el.textContent || ""));
  if (row) {
    if (!(row instanceof HTMLElement)) throw new TypeError("Linux menu row is not an HTMLElement");
    row.click();
    return "clicked-menu-item";
  }
  return "no-menu-item";
});
console.log("MENU>", menuClicked);

// Fallback: if the menu DOM wasn't reachable, invoke the published intent
// directly (still the real seam the menu item calls). Logged so the screenshot's
// provenance is honest about which path fired.
if (menuClicked !== "clicked-menu-item") {
  console.log("MENU> falling back to published launchGuestApp intent");
  await page.evaluate(async () => {
    const reg = await import("/sdk/system/apps.ts");
    const linux = await reg.loadAppModule("linux");
    /** @type {unknown} */ const launch = Reflect.get(linux, "launchGuestApp");
    if (typeof launch !== "function") throw new Error("Linux has no launchGuestApp intent");
    await Reflect.apply(launch, linux, ["wl-eyes"]);
  });
}

// 3. Wait for the wl-eyes yore-window to paint real pixels.
let info;
for (let i = 0; i < 40; i++) {
  info = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="linux"]')];
    return wins.map((w) => {
      /** @type {unknown} */
      const legacyRoot_root = Reflect.get(w, "$root");
      if (
        legacyRoot_root &&
        !(legacyRoot_root instanceof Element) &&
        !(legacyRoot_root instanceof DocumentFragment)
      )
        throw new TypeError("Diagnostic requires a DOM window root");
      const root =
        legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
          ? legacyRoot_root
          : w instanceof Element
            ? w.shadowRoot
            : null;
      const c = root && root.querySelector("canvas");
      if (!c || c.width <= 1) return null;
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("Wayland probe has no 2D canvas readback context");
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let nz = 0;
      for (let k = 0; k < d.length; k += 4) if (d[k] || d[k + 1] || d[k + 2]) nz++;
      return { w: c.width, h: c.height, nonzero: nz };
    });
  });
  const ready = info.filter((x) => x && x.w > 1 && x.nonzero > 0);
  if (ready.length >= 1) break;
  await page.waitForTimeout(1500);
}
console.log("WINDOWS>", JSON.stringify(info));

await page.screenshot({ path: OUT });
console.log("screenshot:", OUT);

const ok = (info || []).some((x) => x && x.w > 1 && x.nonzero > 0);
console.log("RESULT>", JSON.stringify({ rendered: ok, windows: info }));

await browser.close();
