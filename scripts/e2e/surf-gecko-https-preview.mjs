// Exercise real http(s) through Surf+Gecko on the PR preview deploy (#875).
// Sandbox localhost can't reach WISP relays; the preview host can.
//
//   PREVIEW=https://pc-previews.eric-c6b.workers.dev/pr-860/ \
//     node scripts/e2e/surf-gecko-https-preview.mjs

import { chromium } from "playwright";

const PREVIEW = process.env.PREVIEW || "https://pc-previews.eric-c6b.workers.dev/pr-860/";
const OUT = process.env.OUT || "/opt/cursor/artifacts";
const TARGET = process.env.HTTPS_TARGET || "https://example.com/";

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => {
  const t = m.text();
  if (t.includes("[gecko]") || /xul_load|load FAILED|load stop/.test(t)) {
    console.log("console:", t.slice(0, 200));
  }
});

const url = PREVIEW.replace(/\/?$/, "/") + "?user=Eric&saver=0&mocknet=1";
console.log("opening", url);
await page.goto(url, { waitUntil: "networkidle", timeout: 180_000 });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {
  timeout: 90_000,
});
await page.waitForTimeout(2000);

await page.evaluate(async () => {
  const registry = /** @type {unknown} */ (
    await import(new URL("sdk/system/apps.ts", location.href).href)
  );
  if (
    !registry ||
    typeof registry !== "object" ||
    !("loadAppModule" in registry) ||
    typeof registry.loadAppModule !== "function"
  )
    throw new Error("Preview app registry is unavailable");
  const surf = /** @type {unknown} */ (
    await Reflect.apply(registry.loadAppModule, registry, ["surf"])
  );
  if (
    !surf ||
    typeof surf !== "object" ||
    !("show" in surf) ||
    typeof surf.show !== "function" ||
    !("open" in surf) ||
    typeof surf.open !== "function"
  )
    throw new Error("Preview Surf capabilities are unavailable");
  await Reflect.apply(surf.show, surf, []);
});
await page.waitForSelector('.yore-window[app="surf"]', { timeout: 60_000 });

// Disc install may appear — click through.
async function clickInstallerNext() {
  const next = page.locator('.yore-window[app="installer"] [aria-label="Installer next"]');
  try {
    if (!(await next.count())) return false;
    const btn = next.first();
    if (!(await btn.isVisible()) || (await btn.isDisabled())) return false;
    console.log("Setup:", (await btn.textContent())?.trim());
    await btn.click({ force: true, timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

console.log("navigating", TARGET);
await page.evaluate(async (target) => {
  const registry = /** @type {unknown} */ (
    await import(new URL("sdk/system/apps.ts", location.href).href)
  );
  if (
    !registry ||
    typeof registry !== "object" ||
    !("loadAppModule" in registry) ||
    typeof registry.loadAppModule !== "function"
  )
    throw new Error("Preview app registry is unavailable");
  const surf = /** @type {unknown} */ (
    await Reflect.apply(registry.loadAppModule, registry, ["surf"])
  );
  if (
    !surf ||
    typeof surf !== "object" ||
    !("show" in surf) ||
    typeof surf.show !== "function" ||
    !("open" in surf) ||
    typeof surf.open !== "function"
  )
    throw new Error("Preview Surf capabilities are unavailable");
  void Reflect.apply(surf.open, surf, [{ url: target }]);
}, TARGET);

const deadline = Date.now() + 12 * 60_000;
let title = "";
let sawExample = false;
page.on("console", (m) => {
  if (/example\.com/i.test(m.text())) sawExample = true;
});

while (Date.now() < deadline) {
  await clickInstallerNext();
  title = await page.evaluate(() => {
    const win = document.querySelector('.yore-window[app="surf"]');
    return win?.querySelector(".yore-title-label")?.textContent.trim() || "";
  });
  console.log("title:", title, "sawExample=", sawExample);
  if (/Example Domain/i.test(title)) break;
  if (/Error:/i.test(title) && !/Installing|Loading|Starting/.test(title)) {
    // Keep waiting through install; only fail on sticky Error after boot.
    if (Date.now() > deadline - 60_000) throw new Error("sticky error: " + title);
  }
  await page.waitForTimeout(4000);
}

await page.locator('.yore-window[app="surf"]').screenshot({
  path: `${OUT}/surf-gecko-https.png`,
});
console.log("screenshot:", `${OUT}/surf-gecko-https.png`);

// Require the document title — a mere xul_load log line is not success (Necko
// often logs the URL then fails 0x804b000e when WISP/relays are unreachable).
if (!/Example Domain/i.test(title)) {
  console.error(
    "https://example.com did not finish loading in Gecko.\n" +
      "  title=" +
      title +
      " sawExampleLog=" +
      String(sawExample) +
      "\n" +
      "  If this agent sandbox cannot reach WISP relays, verify manually on the\n" +
      "  PR preview with a real browser: open Surf → https://example.com",
  );
  process.exit(2);
}
console.log("OK https");
await browser.close();
