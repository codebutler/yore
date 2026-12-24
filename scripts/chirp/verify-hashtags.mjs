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

await page.goto(`http://localhost:${PORT}/?user=HashPoster&mocknet=1&mocknostr=1`);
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

// Post a chirp with a hashtag
await win.locator(".chirp-compose-text").fill("hello #p2p");
await win.locator(".chirp-post-btn").click();

// Wait for the post to appear in the firehose feed
const firstPost = win.locator('.chirp-feed[data-feed="firehose"] .chirp-post').first();
await firstPost.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Verify the #p2p span is rendered as a chirp-hashtag
const hashtagSpan = firstPost.locator(".chirp-hashtag");
await hashtagSpan.waitFor({ timeout: 3000 });
const spanText = await hashtagSpan.textContent();
if (spanText !== "#p2p") {
  console.error("FAIL — hashtag span text wrong, got: " + String(spanText));
  await browser.close();
  process.exit(1);
}
console.log("hashtag span rendered correctly: " + spanText + " ✓");

// Click the #p2p span
await hashtagSpan.click();

// Hashtag view should become visible
const hashtagView = win.locator('.chirp-view[data-view="hashtag"]');
await hashtagView.waitFor({ state: "visible", timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}
console.log("hashtag view opened ✓");

// Verify the title shows #p2p
const titleEl = hashtagView.locator(".chirp-hashtag-title");
const titleText = await titleEl.textContent({ timeout: 3000 });
if (titleText !== "#p2p") {
  console.error("FAIL — hashtag title wrong, got: " + String(titleText));
  await browser.close();
  process.exit(1);
}
console.log("hashtag title: " + titleText + " ✓");

// Verify the post appears in the hashtag feed
const hashtagFeedPost = hashtagView.locator('.chirp-feed[data-feed="hashtag"] .chirp-post').first();
await hashtagFeedPost.waitFor({ timeout: 3000 });
const postText = await hashtagFeedPost.locator(".chirp-post-text").textContent();
if (postText === null || !postText.includes("hello") || !postText.includes("p2p")) {
  console.error("FAIL — hashtag feed post text wrong, got: " + String(postText));
  await browser.close();
  process.exit(1);
}
console.log("post appears in hashtag feed: ✓");

// The empty-state placeholder should be hidden (there is at least one post).
// The toolkit EmptyState is a plain div toggled via display:none, so locate
// it by its text and use Playwright's visibility check.
const emptyEl = hashtagView.getByText("No cached posts with that tag yet.");
if (!(await emptyEl.isHidden())) {
  console.error("FAIL — empty state not hidden when posts exist");
  await browser.close();
  process.exit(1);
}
console.log("empty state correctly hidden ✓");

// Take a screenshot of the hashtag view
await win.evaluate((w) => {
  w.style.transform = "none";
  w.style.opacity = "1";
  w.style.transition = "none";
  w.classList.remove("fade-in");
});
await page.waitForTimeout(100);
await win.screenshot({ path: "/tmp/chirp-hashtag-view.png" });
console.log("screenshot saved to /tmp/chirp-hashtag-view.png");

// Click Back button — should return to Firehose
await hashtagView.locator(".chirp-hashtag-back").click();

// Firehose view should now be visible
const firehoseView = win.locator('.chirp-view[data-view="firehose"]');
await firehoseView.waitFor({ state: "visible", timeout: 5000 });

// Hashtag view should be hidden
const hashtagHidden = await hashtagView.isHidden();
if (!hashtagHidden) {
  console.error("FAIL — hashtag view still visible after Back");
  await browser.close();
  process.exit(1);
}
console.log("Back button returns to Firehose ✓");

// Confirm the active tab reverted to Firehose. Toolkit tabs are role="tab"
// divs; the active one carries aria-selected="true" + data-value.
const tabValue = await win.evaluate((w) => {
  /** @type {unknown} */ const legacyRoot = Reflect.get(w, "$root");
  if (legacyRoot && !(legacyRoot instanceof Element) && !(legacyRoot instanceof DocumentFragment))
    throw new TypeError("Chirp probe requires a DOM window root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : w.shadowRoot;
  if (!root) return null;
  const active = root.querySelector('[role="tab"][aria-selected="true"]');
  return active ? active.getAttribute("data-value") : null;
});
if (tabValue !== "firehose") {
  console.error("FAIL — active tab not 'firehose' after Back, got: " + String(tabValue));
  await browser.close();
  process.exit(1);
}
console.log("active tab restored to firehose ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

console.log("hashtags verify: PASS");
await browser.close();
