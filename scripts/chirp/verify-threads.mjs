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

// Post a parent chirp
await win.locator(".chirp-compose-text").fill("parent post for thread test");
await win.locator(".chirp-post-btn").click();

// Wait for the post to appear in the firehose
const firstPost = win.locator('.chirp-feed[data-feed="firehose"] .chirp-post').first();
await firstPost.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Verify initial reply count is "0"
const replyCount = firstPost.locator(".chirp-action-reply .chirp-action-count");
const initialReplyText = await replyCount.textContent({ timeout: 3000 });
if (initialReplyText !== "0") {
  console.error("FAIL — initial reply count not '0', got: " + String(initialReplyText));
  await browser.close();
  process.exit(1);
}
console.log("initial reply count: " + initialReplyText + " ✓");

// Click Reply button to open thread view
await firstPost.locator(".chirp-action-reply").click();

// Thread view should now be visible
const threadView = win.locator('.chirp-view[data-view="thread"]');
await threadView.waitFor({ state: "visible", timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Confirm the parent post is shown in the thread parent area
const parentEl = threadView.locator(".chirp-thread-parent .chirp-post");
await parentEl.waitFor({ timeout: 3000 });
const parentText = await parentEl.locator(".chirp-post-text").textContent();
if (parentText === null || !parentText.includes("parent post for thread test")) {
  console.error("FAIL — parent post text not shown in thread, got: " + String(parentText));
  await browser.close();
  process.exit(1);
}
console.log("parent post shown in thread ✓");

// Type and submit a reply
await threadView.locator(".chirp-reply-text").fill("this is a reply");
const replyBtn = threadView.locator(".chirp-reply-btn");

// Verify the reply button is now enabled
const isDisabled = await replyBtn.evaluate((el) => {
  if (!(el instanceof HTMLButtonElement)) throw new TypeError("Reply control is not a button");
  return el.disabled;
});
if (isDisabled) {
  console.error("FAIL — reply button still disabled after typing");
  await browser.close();
  process.exit(1);
}

await replyBtn.click();

// Wait for the reply to appear in the thread feed
const threadFeed = threadView.locator('.chirp-feed[data-feed="thread"] .chirp-post').first();
await threadFeed.waitFor({ timeout: 5000 });

const replyText = await threadFeed.locator(".chirp-post-text").textContent();
if (replyText === null || !replyText.includes("this is a reply")) {
  console.error("FAIL — reply text not in thread feed, got: " + String(replyText));
  await browser.close();
  process.exit(1);
}
console.log("reply appears in thread feed ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Wait for the parent's reply count to update to "1" (in the firehose)
await page.waitForFunction(
  () => {
    const w = document.querySelector('.yore-window[app="chirp"]');
    if (!w) return false;
    /** @type {unknown} */
    const legacyRoot_root = Reflect.get(w, "$root");
    if (
      legacyRoot_root &&
      !(legacyRoot_root instanceof Element) &&
      !(legacyRoot_root instanceof DocumentFragment)
    )
      throw new TypeError("Diagnostic requires a DOM window root");
    const root =
      legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
        ? legacyRoot_root
        : w instanceof Element
          ? w.shadowRoot
          : null;
    if (!root) return false;
    const post = root.querySelector('.chirp-feed[data-feed="firehose"] .chirp-post');
    if (!post) return false;
    const ct = post.querySelector(".chirp-action-reply .chirp-action-count");
    return ct && ct.textContent === "1";
  },
  { timeout: 5000 },
);

// Read count from firehose post (it's hidden but still in DOM)
const firehosePost = page
  .locator('.yore-window[app="chirp"] .chirp-feed[data-feed="firehose"] .chirp-post')
  .first();
const firehoseReplyCount = await firehosePost
  .locator(".chirp-action-reply .chirp-action-count")
  .textContent({ timeout: 3000 });
if (firehoseReplyCount !== "1") {
  console.error("FAIL — firehose reply count not '1', got: " + String(firehoseReplyCount));
  await browser.close();
  process.exit(1);
}
console.log("parent reply count updated to 1 ✓");

// Take a screenshot of the thread view
await win.evaluate((w) => {
  w.style.transform = "none";
  w.style.opacity = "1";
  w.style.transition = "none";
  w.classList.remove("fade-in");
});
await page.waitForTimeout(100);
await win.screenshot({ path: "/tmp/chirp-thread-view.png" });
console.log("screenshot saved to /tmp/chirp-thread-view.png");

// Click Back button — should return to Firehose tab
await threadView.locator(".chirp-thread-back").click();

// Firehose view should now be visible
const firehoseView = win.locator('.chirp-view[data-view="firehose"]');
await firehoseView.waitFor({ state: "visible", timeout: 5000 });

// Thread view should be hidden
const threadHidden = await threadView.isHidden();
if (!threadHidden) {
  console.error("FAIL — thread view still visible after Back");
  await browser.close();
  process.exit(1);
}
console.log("Back button returns to Firehose ✓");

// Confirm the active tab has reverted to firehose. Toolkit tabs are
// role="tab" divs; the active one carries aria-selected="true" + data-value.
const tabValue = await win.evaluate((w) => {
  /** @type {unknown} */
  const legacyRoot_root = Reflect.get(w, "$root");
  if (
    legacyRoot_root &&
    !(legacyRoot_root instanceof Element) &&
    !(legacyRoot_root instanceof DocumentFragment)
  )
    throw new TypeError("Diagnostic requires a DOM window root");
  const root =
    legacyRoot_root instanceof Element || legacyRoot_root instanceof DocumentFragment
      ? legacyRoot_root
      : w instanceof Element
        ? w.shadowRoot
        : null;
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

console.log("threads verify: PASS");
await browser.close();
