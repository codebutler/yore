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

// Post one chirp
await win.locator(".chirp-compose-text").fill("test post for like");
await win.locator(".chirp-post-btn").click();

// Wait for the post to appear in the firehose
const firstPost = win.locator('.chirp-feed[data-feed="firehose"] .chirp-post').first();
await firstPost.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Assert reply count is "0"
const replyCount = firstPost.locator(".chirp-action-reply .chirp-action-count");
const replyText = await replyCount.textContent({ timeout: 3000 });
if (replyText !== "0") {
  console.error("FAIL — reply count not '0', got: " + String(replyText));
  await browser.close();
  process.exit(1);
}
console.log("reply count: " + replyText + " ✓");

// Assert repost count is "0"
const repostCount = firstPost.locator(".chirp-action-repost .chirp-action-count");
const repostText = await repostCount.textContent({ timeout: 3000 });
if (repostText !== "0") {
  console.error("FAIL — repost count not '0', got: " + String(repostText));
  await browser.close();
  process.exit(1);
}
console.log("repost count: " + repostText + " ✓");

// Assert like count is "0" initially
const likeBtn = firstPost.locator(".chirp-action-like");
const likeBtnCount = firstPost.locator(".chirp-action-like .chirp-action-count");
const initialLikeText = await likeBtnCount.textContent({ timeout: 3000 });
if (initialLikeText !== "0") {
  console.error("FAIL — initial like count not '0', got: " + String(initialLikeText));
  await browser.close();
  process.exit(1);
}
console.log("initial like count: " + initialLikeText + " ✓");

// Click the Like button
await likeBtn.click();

// Wait for count to update to "1"
await page.waitForFunction(
  () => {
    const win = document.querySelector('.yore-window[app="chirp"]');
    if (!win) return false;
    /** @type {unknown} */ const legacyRoot = Reflect.get(win, "$root");
    if (legacyRoot && !(legacyRoot instanceof Element) && !(legacyRoot instanceof DocumentFragment))
      throw new TypeError("Chirp probe requires a DOM window root");
    const root =
      legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
        ? legacyRoot
        : win.shadowRoot;
    if (!root) return false;
    const post = root.querySelector('.chirp-feed[data-feed="firehose"] .chirp-post');
    if (!post) return false;
    const ct = post.querySelector(".chirp-action-like .chirp-action-count");
    return ct && ct.textContent === "1";
  },
  { timeout: 5000 },
);

const likeTextAfter = await likeBtnCount.textContent({ timeout: 3000 });
if (likeTextAfter !== "1") {
  console.error("FAIL — like count after click not '1', got: " + String(likeTextAfter));
  await browser.close();
  process.exit(1);
}
console.log("like count after click: " + likeTextAfter + " ✓");

// Assert like button has .is-active class
const hasActive = await likeBtn.evaluate((el) => el.classList.contains("is-active"));
if (!hasActive) {
  console.error("FAIL — like button does not have .is-active class");
  await browser.close();
  process.exit(1);
}
console.log(".is-active on like button ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Take screenshot — look at the 3 glyphs (speech bubble, repeat, heart) and like count = 1
await win.evaluate((w) => {
  w.style.transform = "none";
  w.style.opacity = "1";
  w.style.transition = "none";
  w.classList.remove("fade-in");
});
await page.waitForTimeout(100);
await win.screenshot({ path: "/tmp/chirp-interactions-ui.png" });
console.log("screenshot saved to /tmp/chirp-interactions-ui.png");

console.log("interactions-ui verify: PASS");
await browser.close();
