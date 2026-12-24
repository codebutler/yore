// verify-scheme.mjs
// Verifies that `chirp:user?pk=<hex>` dispatched via url-schemes routes to the
// Chirp app and opens the Profile tab without a BSOD or page error.

import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({
  args: ["--no-sandbox"],
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const page = await browser.newPage();

/** @type {Error[]} */
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e));
page.on("console", (m) => {
  console.log("[page]", m.text());
});

function checkErrors() {
  if (pageErrors.length) {
    console.error("FAIL — page errors:");
    for (const e of pageErrors) console.error(`  ${e.message}`);
    return true;
  }
  return false;
}

async function checkBsod() {
  const bsodCount = await page.locator("#bsod").count();
  if (bsodCount !== 0) {
    console.error("FAIL — BSOD present");
    return true;
  }
  return false;
}

await page.goto(`http://localhost:${PORT}/?user=Me&mocknet=1&mocknostr=1`);

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Dispatch the chirp: URL scheme — this calls dispatchUrl which loads the app
// module and calls mod.openUrl(url, parsed) on the returned instance.
const FAKE_PK = "a".repeat(64);
await page.evaluate(async (pk) => {
  const { dispatchUrl } = await import("/sdk/system/urls.ts");
  await dispatchUrl(`chirp:user?pk=${pk}`);
}, FAKE_PK);

const win = page.locator('.yore-window[app="chirp"]');
await win.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Verify the Profile tab is active
const activeTab = await win
  .locator('[role="tab"][data-value="profile"][aria-selected="true"]')
  .count();
if (activeTab === 0) {
  console.error("FAIL — Profile tab is not active after chirp:user?pk= dispatch");
  await win.evaluate((w) => {
    w.style.transform = "none";
    w.style.opacity = "1";
    w.style.transition = "none";
    w.classList.remove("fade-in");
  });
  await win.screenshot({ path: "/tmp/chirp-scheme.png" });
  await browser.close();
  process.exit(1);
}

// Verify profile view is visible (not hidden)
const profileViewVisible = await win
  .locator('.chirp-view[data-view="profile"]:not([hidden])')
  .count();
if (profileViewVisible === 0) {
  console.error("FAIL — Profile view is hidden after scheme dispatch");
  await win.evaluate((w) => {
    w.style.transform = "none";
    w.style.opacity = "1";
    w.style.transition = "none";
    w.classList.remove("fade-in");
  });
  await win.screenshot({ path: "/tmp/chirp-scheme.png" });
  await browser.close();
  process.exit(1);
}

if (checkErrors() || (await checkBsod())) {
  await win.evaluate((w) => {
    w.style.transform = "none";
    w.style.opacity = "1";
    w.style.transition = "none";
    w.classList.remove("fade-in");
  });
  await win.screenshot({ path: "/tmp/chirp-scheme.png" });
  await browser.close();
  process.exit(1);
}

await win.evaluate((w) => {
  w.style.transform = "none";
  w.style.opacity = "1";
  w.style.transition = "none";
  w.classList.remove("fade-in");
});
await page.waitForTimeout(100);
await win.screenshot({ path: "/tmp/chirp-scheme.png" });
console.log("scheme verify: PASS");
await browser.close();
