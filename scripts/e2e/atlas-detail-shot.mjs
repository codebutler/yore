/** @import {InstallerUI} from "../../sdk/system/packages/internal/install.ts" */
// scripts/e2e/atlas-detail-shot.mjs
// Drives Atlas base → install the Atlas Data fixture → relaunch detailed, and
// screenshots before/after to prove the disc render path. Same-origin fixture
// (test-fixtures/atlas-data.iso), no R2 needed.
//   node scripts/e2e/atlas-detail-shot.mjs http://localhost:8126 <outdir>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://localhost:8126";
const OUT = process.argv[3] || "/tmp/atlas-shots";
mkdirSync(OUT, { recursive: true });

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
});
// The R2 channel pointer (latest.json) HANGS through the sandbox proxy rather
// than failing fast; a real offline browser rejects it immediately, so the
// channel resolver falls back to the installed disc. Emulate that fast failure.
await page.evaluate(() => {
  const orig = window.fetch.bind(window);
  window.fetch = (u, o) =>
    String(u instanceof Request ? u.url : u).includes("pc-previews.eric-c6b.workers.dev")
      ? Promise.reject(new Error("offline (sandbox)"))
      : orig(u, o);
});

// 1. Base map.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("atlas");
});
const win = page.locator('.yore-window[app="atlas"]');
const canvas = win.locator('canvas[aria-label="Map"]');
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(1200);
await win.screenshot({ path: `${OUT}/atlas-base.png` });

// 2. Pre-install the fixture so ensureDisc mounts it OFFLINE (no R2): the
//    channel resolver falls back to the installed disc when latest.json is
//    unreachable, which is exactly the sandbox case.
const installed = await page.evaluate(async (base) => {
  const { installCore } = await import("/sdk/system/packages/internal/install.ts");
  const { verifyBytes, sha256Hex } = await import("/sdk/system/packages/internal/verify.ts");
  const vfs = await import("/sdk/system/files.ts");
  const { mountIso } = await import("/sdk/system/files/internal/iso-mount.ts");
  const buf = new Uint8Array(
    await (await fetch(base + "/test-fixtures/atlas-data.iso")).arrayBuffer(),
  );
  const entry = {
    pkgId: "atlas-data",
    title: "Atlas Data",
    isoName: "atlas-data.iso",
    url: base + "/test-fixtures/atlas-data.iso",
    bytes: buf.length,
    sha256: await sha256Hex(buf),
    version: 1,
    volumeName: "Atlas Data",
  };
  /** @param {string} dir */
  const mkdirp = async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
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
  const deps = { stat: vfs.stat, mkdirp, write: vfs.write, mountIso, verify: verifyBytes, ui };
  const mountPath = await installCore(entry, deps);
  // Eject the session mount so the app's own ensureDisc re-mounts it (the real path).
  const { ejectIso } = await import("/sdk/system/files/internal/iso-mount.ts");
  ejectIso(mountPath);
  return { mountPath };
}, BASE);

// Layers reads the package catalog when it opens, so relaunch Atlas: the
// fixture installed behind its back then shows as installed.
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.quitApp("atlas");
  await reg.openApp("atlas");
});
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(900);

// 3. Pick "Detailed" in the Layers panel — the genuine user flow: the map
//    kind mounts the installed disc and reloads the dataset
//    (apps/atlas/map-canvas.ts showChoice → "<label> loaded.").
await win.getByRole("button", { name: "Map", exact: true }).click({ timeout: 10000 });
await page.getByRole("menu").getByText("Detailed", { exact: true }).click({ timeout: 10000 });
await win.getByText("Detailed loaded").waitFor({ timeout: 20000 });
await page.waitForTimeout(400);
const isDetailed = await page.evaluate(() =>
  import("/apps/atlas/data-source.ts").then((m) => m.editionInstalled("atlas-data")),
);
await win.screenshot({ path: `${OUT}/atlas-detailed.png` });

// 4. Zoomed-in detail (Northeast corridor) to show the denser road network.
//    Real mouse wheel over the canvas (synthetic WheelEvents carry no offsetX).
const box = await canvas.boundingBox();
if (!box) throw new Error("Atlas canvas has no bounding box");
await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3);
for (let i = 0; i < 8; i++) {
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(60);
}
await page.waitForTimeout(400);
await win.screenshot({ path: `${OUT}/atlas-detailed-zoom.png` });

console.log("installed mountPath:", installed.mountPath, "| detailInstalled:", isDetailed);
console.log("page errors:", errors.length, errors.slice(0, 3));
await browser.close();
