// scripts/e2e/atlas-vintage-shot.mjs — render a vintage TIGER edition disc.
// node scripts/e2e/atlas-vintage-shot.mjs http://localhost:8127 <iso-fixture> <out.png>
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://localhost:8127";
const FIX = process.argv[3] || "/test-fixtures/atlas-1992-ct.iso";
const OUT = process.argv[4] || "/tmp/atlas-shots/atlas-1992.png";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });
await page.evaluate(() => {
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  const o = window.fetch.bind(window);
  window.fetch = (u, x) =>
    String(u).includes("pc-previews.eric-c6b.workers.dev") ? Promise.reject(new Error("offline")) : o(u, x);
});
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("atlas");
});
const win = page.locator('cb-window[app="atlas"]');
const canvas = page.locator('cb-window[app="atlas"] .atlas-canvas');
await canvas.waitFor({ state: "visible" });
await page.waitForTimeout(900);

const info = await page.evaluate(async ({ base, fix }) => {
  const { installCore } = await import("/js/packages/install.js");
  const { verifyBytes, sha256Hex } = await import("/js/packages/verify.js");
  const vfs = await import("/js/vfs/index.js");
  const { mountIso, ejectIso } = await import("/js/vfs/iso-mount.js");
  const buf = new Uint8Array(await (await fetch(base + fix)).arrayBuffer());
  const entry = {
    pkgId: "atlas-data", title: "Atlas Data", isoName: "atlas-data.iso",
    url: base + fix, bytes: buf.length, sha256: await sha256Hex(buf), version: 1, volumeName: "Atlas Data",
  };
  const mkdirp = async (d) => { const ps = d.split("/").filter(Boolean); let c = ""; for (const x of ps) { c += "/" + x; if (!(await vfs.stat(c))) await vfs.mkdir(c); } };
  const ui = { begin: () => ({ signal: new AbortController().signal }), progress() {}, async fail() { return "cancel"; }, async confirmUpdate() { return "update"; }, async finish() {} };
  const mp = await installCore(entry, { stat: vfs.stat, mkdirp, write: vfs.write, mountIso, verify: verifyBytes, ui });
  ejectIso(mp);
  return { mp };
}, { base: BASE, fix: FIX });

await win.locator(".atlas-detail").click();
await page.locator('cb-window[app="atlas"] .atlas-msg').filter({ hasText: "Detailed map installed" }).waitFor({ timeout: 20000 });
await page.waitForTimeout(500);
await win.screenshot({ path: OUT });
console.log("mounted:", info.mp, "| out:", OUT, "| errors:", errors.length, errors.slice(0, 2));
await browser.close();
