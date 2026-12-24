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

await page.goto(`http://localhost:${PORT}/?user=Poster&mocknet=1&mocknostr=1`);
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
});

const win = page.locator('.yore-window[app="chirp"]');
await win.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

await win.locator(".chirp-compose-text").fill("first chirp!");
await win.locator(".chirp-post-btn").click();
await win
  .locator('.chirp-feed[data-feed="firehose"] .chirp-post')
  .first()
  .waitFor({ timeout: 5000 });
const text = await win
  .locator('.chirp-feed[data-feed="firehose"] .chirp-post-text')
  .first()
  .textContent();
if (text.trim() !== "first chirp!") {
  console.error("FAIL — post not rendered: " + String(text));
  await browser.close();
  process.exit(1);
}

// Regression guard: the author must be a real signingPubkey prefix, not the
// "????????" empty fallback (Task 4 bug: events posted with author=undefined).
const handle = await win.locator(".chirp-post-handle").first().textContent();
if (handle.includes("?")) {
  console.error("FAIL — author empty (handle has '?'): " + String(handle));
  await browser.close();
  process.exit(1);
}
if (!/^@[0-9a-f]{8}$/.test(handle.trim())) {
  console.error("FAIL — handle not @<8 hex chars>: " + String(handle));
  await browser.close();
  process.exit(1);
}
console.log("author handle: " + handle.trim());

// Regression guard: relTime must produce a valid duration string, not "NaN".
const timeText = await win.locator(".chirp-post-time").first().textContent();
if (!timeText || timeText.includes("NaN") || !/^\d+[smhd]$/.test(timeText.trim())) {
  console.error(
    "FAIL — post time is invalid (NaN or unexpected format): " + JSON.stringify(timeText),
  );
  await browser.close();
  process.exit(1);
}
console.log("post time: " + timeText.trim());

if (checkErrors() || (await checkBsod())) {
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
await win.screenshot({ path: "/tmp/chirp-firehose.png" });
console.log("firehose verify: PASS");

// Reload + re-open and assert the post is still there (hydrated from getSeen)
await page.reload();
pageErrors.length = 0; // pre-reload errors must not fail the post-reload checks
await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("chirp"));
const win2 = page.locator('.yore-window[app="chirp"]');
await win2.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

await win2
  .locator('.chirp-feed[data-feed="firehose"] .chirp-post')
  .first()
  .waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

console.log("persistence verify: PASS");
await browser.close();
