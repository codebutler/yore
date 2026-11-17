/** @import {InstallerUI} from "../../sdk/system/packages/internal/install.ts" */
// scripts/e2e/atlas-editions-shot.mjs — capture the edition menu + a vintage
// edition rendering through the real menu flow.
// node scripts/e2e/atlas-editions-shot.mjs http://localhost:8127 <outdir>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://localhost:8127";
const OUT = process.argv[3] || "/tmp/atlas-shots";
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
/** @type {string[]} */
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${BASE}/?user=Tester&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
// Background requests can keep networkidle pending after the shell is ready.
// Wait for the taskbar instead: it mounts after the app table is registered.
await page.locator("#yore-taskbar").waitFor({ state: "attached", timeout: 60000 });
await page.evaluate(() => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  const o = window.fetch.bind(window);
  window.fetch = (u, x) =>
    String(u instanceof Request ? u.url : u).includes("pc-previews.eric-c6b.workers.dev")
      ? Promise.reject(new Error("offline"))
      : o(u, x);
});
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("atlas");
});
const win = page.locator('.yore-window[app="atlas"]');
await page.locator('.yore-window[app="atlas"] canvas').waitFor({ state: "visible" });
await page.waitForTimeout(900);

// Pre-install the CT 1992 sample as the atlas-1992 edition so the menu's
// "1992 Edition" entry mounts it offline (channel fetch fails fast via shim).
await page.evaluate(async (base) => {
  const { installCore } = await import("/sdk/system/packages/internal/install.ts");
  const { verifyBytes, sha256Hex } = await import("/sdk/system/packages/internal/verify.ts");
  const vfs = await import("/sdk/system/files.ts");
  const { mountIso, ejectIso } = await import("/sdk/system/files/internal/iso-mount.ts");
  const buf = new Uint8Array(
    await (await fetch(base + "/test-fixtures/atlas-1992-ct.iso")).arrayBuffer(),
  );
  const entry = {
    pkgId: "atlas-1992",
    title: "Atlas USA 1992",
    isoName: "atlas-1992.iso",
    url: base + "/test-fixtures/atlas-1992-ct.iso",
    bytes: buf.length,
    sha256: await sha256Hex(buf),
    version: 1,
    volumeName: "Atlas Data 1992",
  };
  /** @param {string} d */
  const mkdirp = async (d) => {
    const ps = d.split("/").filter(Boolean);
    let c = "";
    for (const x of ps) {
      c += "/" + x;
      if (!(await vfs.stat(c))) await vfs.mkdir(c);
    }
  };
  /** @type {InstallerUI & {confirmUpdate:()=>Promise<string>}} */
  const ui = {
    chooseComponents(o) {
      return Promise.resolve(o.components.map((c) => c.pkgId));
    },
    begin: () => Promise.resolve({ signal: new AbortController().signal }),
    progress() {},
    fail() {
      return Promise.resolve("cancel");
    },
    confirmUpdate() {
      return Promise.resolve("update");
    },
    finish() {
      return Promise.resolve();
    },
  };
  const mp = await installCore(entry, {
    stat: vfs.stat,
    mkdirp,
    write: vfs.write,
    mountIso,
    verify: verifyBytes,
    ui,
  });
  ejectIso(mp);
}, BASE);

// 1. Open the edition menu and screenshot it (body-mounted .yore-context-menu).
// Atlas is a toolkit app now: the menu hangs off the "Map layers" ToolButton
// (the px-database icon), and the status message is a Span in the yore-statusbar.
await win.locator("button:has(.px-database)").click();
await page.locator(".yore-context-menu").waitFor({ state: "visible", timeout: 5000 });
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}/atlas-editions-menu.png` });

// 2. Pick "1992 Edition" → it mounts + renders.
await page.locator(".yore-context-menu").getByText("1992 Edition").click();
// (Toolkit StatusBar renders a plain div — match the message text anywhere in
// the window; Playwright locators pierce the shadow root.)
await win.getByText("1992 Edition loaded").waitFor({ timeout: 20000 });
await page.waitForTimeout(500);
await win.screenshot({ path: `${OUT}/atlas-1992-edition.png` });

console.log("done | errors:", errors.length, errors.slice(0, 3));
await browser.close();
// CI gate: any uncaught page error fails the run (the waitFor asserts above
// already throw on a render/menu regression).
process.exit(errors.length ? 1 : 0);
