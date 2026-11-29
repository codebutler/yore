/** @import {InstallerUI} from "../../sdk/system/packages/internal/install.ts" */
// scripts/e2e/atlas-vintage-shot.mjs — render a vintage TIGER edition disc
// through the real Layers-panel flow (the street-format CT fixture).
// node scripts/e2e/atlas-vintage-shot.mjs http://localhost:8127 <iso-fixture> <out.png> <edition-id>
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://localhost:8127";
const FIX = process.argv[3] || "/test-fixtures/atlas-1992-ct-street.iso";
const OUT = process.argv[4] || "/tmp/atlas-shots/atlas-1992.png";
const EDITION = process.argv[5] || "atlas-1992";
// Mirrors the disc ROAD_SOURCES in apps/atlas/data-source.ts + registry isoName/volumeName.
/** @type {Partial<Record<string,string>>} */
const LABELS = {
  "atlas-1992": "1992 Edition",
  "atlas-2000": "2000 Edition",
  "atlas-2006": "2006 Edition",
};
const LABEL = LABELS[EDITION];
if (!LABEL) throw new Error(`unknown edition id: ${EDITION}`);

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
/** @type {string[]} */
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${BASE}/?user=Tester&saver=0&welcome=0`, { waitUntil: "networkidle" });
// Network idle is not boot: under load the page can go quiet before the
// shell has registered the app table (boot's first step, before the taskbar
// mounts), and openApp then throws "Unknown app". The taskbar is the signal.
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
const canvas = win.getByLabel("Map", { exact: true });
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(900);

// Pre-install the fixture under the edition's real package identity so the
// Layers timeline mounts it offline (the channel fetch fails fast via the shim).
const info = await page.evaluate(
  async ({ base, fix, edition, label }) => {
    const { installCore } = await import("/sdk/system/packages/internal/install.ts");
    const { verifyBytes, sha256Hex } = await import("/sdk/system/packages/internal/verify.ts");
    const vfs = await import("/sdk/system/files.ts");
    const { mountIso, ejectIso } = await import("/sdk/system/files/internal/iso-mount.ts");
    const buf = new Uint8Array(await (await fetch(base + fix)).arrayBuffer());
    const entry = {
      pkgId: edition,
      title: `Atlas USA ${label.split(" ")[0] ?? ""}`,
      isoName: `${edition}.iso`,
      url: base + fix,
      bytes: buf.length,
      sha256: await sha256Hex(buf),
      version: 1,
      volumeName: `Atlas Data ${label.split(" ")[0] ?? ""}`,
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
      // The wizard always shows Choose Components now, even for one disc.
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
    return { mp };
  },
  { base: BASE, fix: FIX, edition: EDITION, label: LABEL },
);

// Layers reads the package catalog when it opens, so relaunch Atlas: the
// fixture installed behind its back then shows as installed (a solid tick).
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.quitApp("atlas");
  await reg.openApp("atlas");
});
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(900);

// Pick the edition's year on the Layers timeline — By year, Home (1790),
// then PageUp from edition to edition (editions are the page stops, the
// unpublished ones included) until the cursor is on its year; showChoice
// emits "<label> loaded." when the cursor settles there.
await win.getByRole("button", { name: "By year", exact: true }).click({ timeout: 10000 });
const year = win.getByRole("slider", { name: "Year", exact: true });
const want = EDITION.slice("atlas-".length);
/** The slider's year (the native range's value, or its ARIA value). */
const cursor = () =>
  year.evaluate(
    (el) => el.getAttribute("aria-valuenow") ?? /** @type {HTMLInputElement} */ (el).value,
  );
await year.press("Home");
for (let i = 0; i < 40 && (await cursor()) !== want; i++) await year.press("PageUp");
if ((await cursor()) !== want) throw new Error(`the Year slider never reached ${want}`);
// The status message is a plain toolkit Span now; match its text in the window.
await win.getByText(`${LABEL} loaded`).waitFor({ timeout: 20000 });
await page.waitForTimeout(500);
await win.screenshot({ path: OUT });
console.log("mounted:", info.mp, "| out:", OUT, "| errors:", errors.length, errors.slice(0, 2));
await browser.close();
