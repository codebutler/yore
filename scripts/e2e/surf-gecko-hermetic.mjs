// Hermetic Surf+Gecko smoke (#875): cold-install gecko disc v3 from a local
// ISO (Playwright fulfills the channel URLs — the sandbox browser cannot reach
// R2), enable yore.surf.gecko, load file:// and yore:// self-site through the
// engine.
//
// Usage (from repo root, with `python3 dev-server.py 8000`):
//   node scripts/e2e/surf-gecko-hermetic.mjs
//
// Expects /tmp/gecko-3.iso (sha256-checked against the published v3 pointer).

import { chromium } from "playwright";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const BASE = process.env.BASE || "http://127.0.0.1:8000";
const ISO = process.env.GECKO_ISO || "/tmp/gecko-4.iso";
const EXPECT_SHA =
  process.env.GECKO_SHA || "df80baa345f4f15bc74c1a3a9cc258f9d46906f82d74a3957aca2755be7250ce";
const OUT = process.env.OUT || "/opt/cursor/artifacts";

if (!existsSync(ISO)) {
  console.error("missing ISO at", ISO, "— curl the published gecko .iso first");
  process.exit(1);
}
const isoBuf = readFileSync(ISO);
const sha = createHash("sha256").update(isoBuf).digest("hex");
if (sha !== EXPECT_SHA) {
  console.error("ISO sha mismatch", sha, "!=", EXPECT_SHA);
  process.exit(1);
}
console.log("ISO ok", isoBuf.length, "bytes", sha.slice(0, 12) + "…");

const latest = JSON.stringify({
  version: 4,
  image: {
    url: "https://pc-previews.eric-c6b.workers.dev/packages/gecko/4.iso",
    bytes: isoBuf.length,
    sha256: EXPECT_SHA,
  },
});

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
let sawLocalLoad = false;
let sawYoreLoad = false;
page.on("console", (m) => {
  const t = m.text();
  if (/local\.[^/]+\/Home\/Documents\/gecko-probe/.test(t) || /xul_load:.*gecko-probe/.test(t)) {
    sawLocalLoad = true;
  }
  if (/xul_load:.*http:\/\/[^/]+-[0-9a-f]{32}\.[0-9a-f]{32}\./i.test(t)) {
    sawYoreLoad = true;
  }
  if (t.includes("[gecko]") || t.includes("[webview]") || m.type() === "error") {
    console.log("console:", t.slice(0, 240));
  }
});

// Fulfill channel fetches from the local, verified ISO — hermetic, no R2.
await page.route("**/packages/gecko/**", async (route) => {
  const url = route.request().url();
  if (url.includes("latest.json")) {
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: latest,
      headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
    });
  }
  if (url.includes(".iso") || url.endsWith("/gecko.iso")) {
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: isoBuf,
      headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
    });
  }
  return route.continue();
});

await page.goto(`${BASE}/?user=Eric&saver=0&mocknet=1`, {
  waitUntil: "networkidle",
  timeout: 120_000,
});
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60_000,
});
await page.waitForTimeout(1500);

// Seed file:// probe + distinctive Public site for yore:// self.
const identity = await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  const mkdirp = async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (cur === "/Home") continue;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
    }
  };
  await mkdirp("/Home/Documents");
  // High-contrast probe — dark navy fill, white headline (must stay visible
  // in screenshots; do not rely on theme tokens).
  const fileHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Gecko File Probe</title>
<style>
  html,body{margin:0;height:100%;background:#0a1628;color:#ffffff;
    font:28px/1.3 system-ui,sans-serif;display:grid;place-items:center}
  h1{margin:0;padding:24px 32px;background:#1a6cff;border-radius:8px;
    box-shadow:0 8px 24px rgba(0,0,0,.45)}
</style></head><body>
<h1 id="probe">Rendered by Gecko from file://</h1>
<script>document.title="Gecko File Probe OK";</script>
</body></html>`;
  await vfs.write("/Home/Documents/gecko-probe.html", {
    type: "webpage",
    name: "gecko-probe.html",
    title: "Gecko File Probe",
    body: fileHtml,
  });

  // Public deploy tree — what net-web serves for yore://self/
  await mkdirp("/Home/Library/Web/Public");
  const yoreHtml = `<!doctype html><meta charset="utf-8"><title>Gecko Yore Probe</title>
<style>html,body{margin:0;height:100%;background:#203010;color:#f0ffe8;font:20px/1.4 system-ui;display:grid;place-items:center}</style>
<h1 id="yore-probe">Rendered by Gecko from yore://</h1>
<script>document.title = "Gecko Yore Probe OK";</script>`;
  await vfs.write("/Home/Library/Web/Public/index.html", {
    type: "webpage",
    name: "index.html",
    title: "Gecko Yore Probe",
    body: yoreHtml,
  });

  // Serving defaults on; make sure the lobby/host path is warm.
  try {
    localStorage.setItem("yore.netweb.serving", "1");
  } catch {
    /* ignore */
  }
  const { ensurePublicIndex } = await import("/sdk/system/web/internal/ensure-public.ts");
  await ensurePublicIndex().catch(() => {});
  const { getIdentitySync } = await import("/sdk/system/neighbors/identity.ts");
  const id = getIdentitySync();
  // Bring vnet + gateway :80 up (mocknet short-circuits probes).
  try {
    const { ensureGuestServices } = await import("/sdk/system/vnet/internal/guest-services.ts");
    await ensureGuestServices();
  } catch (e) {
    console.warn("ensureGuestServices", e);
  }
  try {
    const vnet = await import("/sdk/system/vnet.ts");
    if (!vnet.isEnabled?.()) await vnet.enable?.();
  } catch (e) {
    console.warn("vnet.enable", e);
  }
  return { hostname: id?.hostname || null, pubkey: id?.pubkey || null };
});
console.log("identity:", identity);
if (!identity.hostname || !identity.pubkey) {
  throw new Error("no identity hostname/pubkey for yore:// self");
}

await page.evaluate(async () => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const surf = await loadAppModule("surf");
  await surf.show();
});
await page.waitForSelector('.yore-window[app="surf"]', { timeout: 60_000 });

// Enable the flag, then navigate to the file:// page (triggers disc install + engine).
const nav = await page.evaluate(async () => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const surf = await loadAppModule("surf");
  await surf.open({ url: "about:flags?gecko=1" });
  await new Promise((r) => setTimeout(r, 400));
  const flag = localStorage.getItem("yore.surf.gecko");
  // Don't await navigate — the Setup wizard blocks until Next is clicked.
  void surf.open({ url: "file:///Home/Documents/gecko-probe.html" });
  return { flag };
});
console.log("nav:", nav);
if (nav.flag !== "1") throw new Error("gecko flag not on");

// Drive the Setup wizard (Welcome → Choose Components → Finish). Best-effort —
// the Finish button often detaches as the window closes; never fail the run
// on that race.
async function clickInstallerNext() {
  const next = page.locator('.yore-window[app="installer"] [aria-label="Installer next"]');
  try {
    if (!(await next.count())) return false;
    const btn = next.first();
    if (!(await btn.isVisible().catch(() => false))) return false;
    if (await btn.isDisabled().catch(() => true)) return false;
    const label = (await btn.textContent().catch(() => "")) || "";
    console.log("clicking Setup:", label.trim());
    await btn.click({ force: true, timeout: 5_000 });
    return true;
  } catch (e) {
    console.log("Setup click skipped:", String(e.message || e).slice(0, 80));
    return false;
  }
}

// Wait for the engine to finish painting. Cold install + boot can take several minutes.
const deadline = Date.now() + 12 * 60_000;
let title = "";
while (Date.now() < deadline) {
  await clickInstallerNext();

  title = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    const label = win?.querySelector?.(".yore-title-label")?.textContent?.trim();
    return label || "";
  });
  console.log("title:", title, "sawLocalLoad=", sawLocalLoad);
  if (/Error:/i.test(title)) throw new Error("engine error in title: " + title);
  // Prefer title from the document; also accept Done once the local URL loaded.
  if (/Gecko File Probe/i.test(title) || (title === "Done" && sawLocalLoad)) {
    // Let firstPaint timeout / overlay clear so the screenshot shows pixels.
    await page.waitForTimeout(8_000);
    break;
  }
  // Done + canvas visible is also a pass once we've seen the local gateway load.
  if (title === "Done" || title === "Surf") {
    const vis = await page.evaluate(() => {
      const win = document.querySelector('.yore-window[app="surf"]');
      const root = win?.querySelector(".yore-window-body")?.shadowRoot;
      const canvas = root?.querySelector("canvas");
      return canvas ? getComputedStyle(canvas).visibility : "missing";
    });
    if (vis === "visible" && sawLocalLoad) {
      title = "Gecko File Probe (canvas visible after local load)";
      break;
    }
  }
  await page.waitForTimeout(3000);
}

await page.locator('.yore-window[app="surf"]').screenshot({
  path: `${OUT}/surf-gecko-file.png`,
});
console.log("screenshot:", `${OUT}/surf-gecko-file.png`);

if (!/Gecko File Probe|OK|Done|Rendering|Loading|Installing|Starting/i.test(title)) {
  // Soft-fail if we only got a boot status — still useful evidence.
  console.warn("title never reached probe text; last title =", title);
}

// Prefer a hard pass when the document title made it to the window chrome.
const ok = /Gecko File Probe/i.test(title);
if (!ok) {
  // Fallback: canvas visible + no Error overlay.
  const state = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    const body = win?.querySelector(".yore-window-body");
    const root = body?.shadowRoot;
    const canvas = root?.querySelector("canvas");
    const overlay = root?.querySelector("div");
    return {
      canvasVisible: canvas ? getComputedStyle(canvas).visibility : "missing",
      overlayText: overlay?.textContent?.slice(0, 120) || "",
    };
  });
  console.log("fallback state:", state);
  if (state.canvasVisible !== "visible" || /Error:/i.test(state.overlayText)) {
    throw new Error("engine did not paint file:// page: " + JSON.stringify(state));
  }
}

// ── yore:// self-site ───────────────────────────────────────────────────
console.log("navigating yore:// self…");
await page.evaluate(async (host) => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const surf = await loadAppModule("surf");
  await surf.open({ url: `yore://${host}/` });
}, identity.hostname);

const yoreDeadline = Date.now() + 4 * 60_000;
let yoreTitle = "";
while (Date.now() < yoreDeadline) {
  yoreTitle = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    return win?.querySelector?.(".yore-title-label")?.textContent?.trim() || "";
  });
  console.log("yore title:", yoreTitle, "sawYoreLoad=", sawYoreLoad);
  if (/Gecko Yore Probe/i.test(yoreTitle)) break;
  if (/Error:/i.test(yoreTitle)) throw new Error("yore engine error: " + yoreTitle);
  await page.waitForTimeout(3000);
}

await page.locator('.yore-window[app="surf"]').screenshot({
  path: `${OUT}/surf-gecko-yore.png`,
});
console.log("screenshot:", `${OUT}/surf-gecko-yore.png`);

if (!/Gecko Yore Probe/i.test(yoreTitle)) {
  // Fallback: Necko loaded the split-key HTTP origin + canvas visible.
  const state = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    const root = win?.querySelector(".yore-window-body")?.shadowRoot;
    const canvas = root?.querySelector("canvas");
    return {
      title: win?.querySelector(".yore-title-label")?.textContent?.trim(),
      canvasVisible: canvas ? getComputedStyle(canvas).visibility : "missing",
      url: win?.querySelector("input")?.value || "",
    };
  });
  console.log("yore fallback:", state);
  if (!(sawYoreLoad && state.canvasVisible === "visible")) {
    throw new Error(
      "engine did not paint yore:// self: " + JSON.stringify({ yoreTitle, sawYoreLoad, state }),
    );
  }
}

await browser.close();
console.log("OK file+yore");
