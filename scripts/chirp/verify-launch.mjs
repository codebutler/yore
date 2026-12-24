import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();

/** @type {Error[]} */
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e));

await page.goto(`http://localhost:${PORT}/?user=Tester&mocknet=1&mocknostr=1`);
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
});
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 5000 });
// Wait for the show animation to settle (.visible added, fade-in done).
await page.waitForSelector('.yore-window[app="chirp"].visible', { timeout: 5000 });
await page.waitForTimeout(600);

const win = page.locator('.yore-window[app="chirp"]');

// The headless-shell build does not composite the window's residual
// .fade-in transform layer, so a host screenshot taken mid/post-fade comes
// out blank even though the content is laid out correctly. Clear the
// transform/opacity so the saved screenshot shows the real window.
await win.evaluate((w) => {
  w.style.transform = "none";
  w.style.opacity = "1";
  w.style.transition = "none";
  w.classList.remove("fade-in");
});
await page.waitForTimeout(100);
await win.screenshot({ path: "/tmp/chirp-scaffold.png" });

// Fail on any uncaught page error (e.g. a thrown setup()).
if (pageErrors.length) {
  console.error("launch verify: FAIL — page errors:");
  for (const e of pageErrors) console.error(`  ${e.message}`);
  await browser.close();
  process.exit(1);
}

// Fail if the desktop BSOD (#bsod, see shell/bsod.js) is present.
const bsodCount = await page.locator("#bsod").count();
if (bsodCount !== 0) {
  console.error("launch verify: FAIL — BSOD present");
  await browser.close();
  process.exit(1);
}

// Assert the core tabs actually rendered inside the window's shadow root.
// (Toolkit tabs are role="tab" divs carrying data-value; the strip has grown
// past the original three, so check presence of the core set, not an exact
// count/order.)
const tabValues = await win
  .locator('[role="tab"]')
  .evaluateAll((els) => els.map((el) => el.getAttribute("data-value")));
const expected = ["firehose", "following", "profile"];
const ok = expected.every((v) => tabValues.includes(v));
if (!ok) {
  console.error(`launch verify: FAIL — tabs=${JSON.stringify(tabValues)}`);
  await browser.close();
  process.exit(1);
}

console.log("launch verify: PASS");
await browser.close();
