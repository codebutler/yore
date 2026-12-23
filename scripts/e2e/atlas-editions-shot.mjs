/** @import {InstallerUI} from "../../sdk/system/packages/internal/install.ts" */
// scripts/e2e/atlas-editions-shot.mjs — capture the Layers panel's Map picker
// and a vintage edition rendered through that picker.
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
const canvas = win.locator('canvas[aria-label="Map"]');
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(900);

// Pre-install the CT 1992 sample as the atlas-1992 edition so the menu's
// "1992 Edition" entry mounts it offline (channel fetch fails fast via shim).
await page.evaluate(async (base) => {
  const { installCore } = await import("/sdk/system/packages/internal/install.ts");
  const { verifyBytes, sha256Hex } = await import("/sdk/system/packages/internal/verify.ts");
  const vfs = await import("/sdk/system/files.ts");
  const { mountIso, ejectIso } = await import("/sdk/system/files/internal/iso-mount.ts");
  const buf = new Uint8Array(
    await (await fetch(base + "/test-fixtures/atlas-1992-ct-street.iso")).arrayBuffer(),
  );
  const entry = {
    pkgId: "atlas-1992",
    title: "Atlas USA 1992",
    isoName: "atlas-1992.iso",
    url: base + "/test-fixtures/atlas-1992-ct-street.iso",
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

// Layers reads the package catalog when it opens, so relaunch Atlas: the
// fixture installed behind its back then shows as installed (a solid tick).
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.quitApp("atlas");
  await reg.openApp("atlas");
});
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(900);

// 1. Capture the Layers panel's Map dropdown, including its road editions.
const map = win.getByRole("button", { name: "Map", exact: true });
const menu = page.getByRole("menu");
await map.click({ timeout: 10000 });
await menu.getByText("1992 TIGER/Line", { exact: true }).waitFor({ timeout: 10000 });
// The menu fades in and the map draws after its window: let both show.
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/atlas-layers-editions.png` });

// 2. Pick a history year without roads, then mount and render the 1992 edition.
await menu.getByText("1790", { exact: true }).click({ timeout: 10000 });
await menu.waitFor({ state: "hidden", timeout: 10000 });
await map.getByText("1790", { exact: true }).waitFor({ timeout: 20000 });
await map.and(win.locator('[aria-description^="No road map"]')).waitFor({ timeout: 20000 });
await map.click({ timeout: 10000 });
await menu.getByText("1992 TIGER/Line", { exact: true }).click({ timeout: 10000 });
await win.getByText("1992 Edition loaded").waitFor({ timeout: 20000 });
await page.waitForTimeout(500);
await win.screenshot({ path: `${OUT}/atlas-1992-edition.png` });

console.log("done | errors:", errors.length, errors.slice(0, 3));
await browser.close();
// CI gate: any uncaught page error fails the run (the waitFor asserts above
// already throw on a render/menu regression).
process.exit(errors.length ? 1 : 0);
