import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// scripts/e2e/butler-model-install.mjs — run after the dev server is up:
//   node scripts/e2e/butler-model-install.mjs [http://localhost:PORT]
//
// Drives the Butler model "files" package end-to-end in a real browser:
// install the smallest model (Qwen 3 0.6B, ~357 MB, REAL upstream download)
// through the Setup wizard, assert every manifest key landed in WebLLM's
// Cache API scopes at the right size, prove the re-ensure path is offline
// (upstream fetch blocked), check Butler's launch triggers the wizard for
// its default model + surfaces a cancel, then Remove and assert the caches
// are empty. ~1 minute on a fast link.
//
// Sandboxed/CI environments where Chromium's egress is blocked (the cloud
// dev container): pass --bridge to serve the upstream URLs through Node's
// fetch via route interception — the in-browser flow (streaming download,
// progress, sha256 verify, cache.put) stays real; only the socket moves.
import { chromium } from "playwright";

const BASE = process.argv.find((a) => a.startsWith("http")) || "http://localhost:8099";
const BRIDGE = process.argv.includes("--bridge");
const PKG = "butler-qwen3-0.6b";
const WIN = '.yore-window[app="installer"]';

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

await page.addInitScript(installBrowserInspection);
if (BRIDGE) {
  await page.route(/huggingface\.co|githubusercontent\.com/, async (route) => {
    try {
      const resp = await fetch(route.request().url());
      const buf = Buffer.from(await resp.arrayBuffer());
      await route.fulfill({
        status: 200,
        headers: {
          "content-type": resp.headers.get("content-type") || "application/octet-stream",
          "content-length": String(buf.length),
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
        },
        body: buf,
      });
    } catch {
      await route.abort();
    }
  });
}

await page.goto(`${BASE}/?user=Tester`, { waitUntil: "networkidle" });

// ---- install through the real wizard ----
await page.evaluate((pkgId) => {
  window.__install = import("/sdk/system/packages.ts").then((m) => m.ensurePackage(pkgId));
}, PKG);
await page.waitForSelector(`${WIN} [aria-label="Installer welcome"]:not([hidden])`, {
  timeout: 15000,
});
await page.locator(`${WIN} [aria-label="Installer next"]`).click();
await page.waitForSelector(`${WIN} [aria-label="Installer finish"]:not([hidden])`, {
  timeout: 600000,
});
await page.locator(`${WIN} [aria-label="Installer next"]`).click();
await page.evaluate(() => window.__install);
console.log("install: OK");

// ---- every manifest key present in the Cache API, sizes spot-checked ----
const report = await page.evaluate(async (pkgId) => {
  const manifest = (await import("/sdk/system/packages/internal/manifests/butler-qwen3-0.6b.ts"))
    .default;
  /** @type {string[]} */
  const missing = [];
  let sized = 0;
  for (const f of manifest.files) {
    const c = await caches.open(f.scope);
    const r = await c.match(f.key);
    if (!r) missing.push(f.key);
    else if ((await r.blob()).size === f.bytes) sized++;
  }
  const { filesStatus } = await import("/sdk/system/packages/internal/files-install.ts");
  const { cacheFileStore } = await import("/sdk/system/packages/internal/file-store.ts");
  const { getPackage } = await import("/sdk/system/packages/internal/registry.ts");
  const entry = getPackage(pkgId);
  const st = await filesStatus(entry, manifest, cacheFileStore());
  return { total: manifest.files.length, missing, sized, state: st.state };
}, PKG);
console.log("cache:", JSON.stringify(report));
if (report.missing.length || report.sized !== report.total || report.state !== "current") {
  throw new Error("cache not fully populated");
}

// ---- re-ensure is offline: block upstream, must still resolve ----
const ms = await page.evaluate(async (pkgId) => {
  const realFetch = window.fetch.bind(window);
  window.fetch = (u, ...a) => {
    const url = String(u instanceof Request ? u.url : u);
    if (/huggingface|githubusercontent/.test(url)) {
      return Promise.reject(new Error("network blocked: " + url));
    }
    return realFetch(u, ...a);
  };
  const t0 = performance.now();
  await (await import("/sdk/system/packages.ts")).ensurePackage(pkgId);
  window.fetch = realFetch;
  return Math.round(performance.now() - t0);
}, PKG);
console.log(`offline re-ensure: OK (${String(ms)}ms)`);

// ---- Butler launch → wizard for its (uninstalled) default model; cancel ----
await page.evaluate(async () => {
  const { openApp } = await import("/sdk/system/apps.ts");
  await openApp("butler");
});
await page.waitForSelector(`${WIN} [aria-label="Installer welcome"]:not([hidden])`, {
  timeout: 30000,
});
await page.locator(`${WIN} [aria-label="Installer cancel"]`).click();
await page.waitForFunction(
  () =>
    window.__pcE2E
      ?.root(document.querySelector('.yore-window[app="butler"]'))
      ?.textContent.includes("cancelled"),
  null,
  { timeout: 20000 },
);
console.log("butler wizard + cancel status: OK");

// ---- remove drops every key ----
const left = await page.evaluate(async (pkgId) => {
  const manifest = (await import("/sdk/system/packages/internal/manifests/butler-qwen3-0.6b.ts"))
    .default;
  const { removeFiles } = await import("/sdk/system/packages/internal/files-install.ts");
  const { cacheFileStore } = await import("/sdk/system/packages/internal/file-store.ts");
  const { getPackage } = await import("/sdk/system/packages/internal/registry.ts");
  const entry = getPackage(pkgId);
  await removeFiles(entry, manifest, cacheFileStore());
  let present = 0;
  for (const f of manifest.files) {
    const c = await caches.open(f.scope);
    if (await c.match(f.key)) present++;
  }
  return present;
}, PKG);
if (left !== 0) throw new Error("remove left keys behind");
console.log("remove: OK");

console.log("ALL CHECKS PASSED");
await browser.close();
