import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({
  args: ["--no-sandbox"],
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const page = await browser.newPage();

/** @type {Error[]} */
/** @type {Error[]} */
const pageErrors = [];
page.on("pageerror", (e) => {
  pageErrors.push(e);
});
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

// Post a base chirp
await win.locator(".chirp-compose-text").fill("base post for repost test");
await win.locator(".chirp-post-btn").click();

// Wait for the post to appear in the firehose
const firstPost = win.locator('.chirp-feed[data-feed="firehose"] .chirp-post').first();
await firstPost.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Verify initial repost count is "0"
const repostCount = firstPost.locator(".chirp-action-repost .chirp-action-count");
const initialRepostText = await repostCount.textContent({ timeout: 3000 });
if (initialRepostText !== "0") {
  console.error("FAIL — initial repost count not '0', got: " + String(initialRepostText));
  await browser.close();
  process.exit(1);
}
console.log("initial repost count: " + initialRepostText + " ✓");

// Click the Repost button — should open the OS prompt dialog
await firstPost.locator(".chirp-action-repost").click();

// Wait for the yore-dialog (prompt dialog) to appear — it's a yore-window with class "yore-dialog"
const dialog = page.locator(".yore-window.yore-dialog");
await dialog.waitFor({ timeout: 5000 });
console.log("prompt dialog appeared ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Fill the comment input in the dialog's shadow root
await page.waitForFunction(
  () => {
    const d = document.querySelector(".yore-window.yore-dialog");
    if (!d) return false;
    /** @type {unknown} */
    const legacyRoot = Reflect.get(d, "$root");
    const root =
      legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
        ? legacyRoot
        : d.shadowRoot;
    if (!root) return false;
    return !!root.querySelector("input");
  },
  { timeout: 5000 },
);
await page.evaluate(() => {
  const d = document.querySelector(".yore-window.yore-dialog");
  if (!d) throw new Error("Prompt dialog is absent");
  /** @type {unknown} */
  const legacyRoot = Reflect.get(d, "$root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : d.shadowRoot;
  if (!root) throw new Error("Prompt root is absent");
  const input = root.querySelector("input");
  if (!input) throw new Error("Prompt input is absent");
  // Simulate user input
  input.focus();
  input.value = "my quote comment";
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

// Click OK (the Repost button in the dialog) via evaluate since it's in shadow DOM
await page.evaluate(() => {
  const d = document.querySelector(".yore-window.yore-dialog");
  if (!d) throw new Error("Prompt dialog is absent");
  /** @type {unknown} */
  const legacyRoot = Reflect.get(d, "$root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : d.shadowRoot;
  if (!root) throw new Error("Prompt root is absent");
  const btns = root.querySelectorAll("button");
  for (const b of btns) {
    if (b.textContent.trim() === "Repost") {
      b.click();
      return;
    }
  }
});

// Wait for the dialog to close
await dialog.waitFor({ state: "hidden", timeout: 5000 });
console.log("dialog closed ✓");

// Wait for a repost card to appear in the firehose (it should be prepended as first item)
await page.waitForFunction(
  () => {
    const win = document.querySelector('.yore-window[app="chirp"]');
    if (!win) return false;
    /** @type {unknown} */
    const legacyRoot = Reflect.get(win, "$root");
    const root =
      legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
        ? legacyRoot
        : win.shadowRoot;
    if (!root) return false;
    const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
    // Look for a post that has a .chirp-repost-head (repost card)
    for (const p of posts) {
      if (p.querySelector(".chirp-repost-head")) return true;
    }
    return false;
  },
  { timeout: 5000 },
);
console.log("repost card appeared in firehose ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Find the repost card
const repostCard = win
  .locator('.chirp-feed[data-feed="firehose"] .chirp-post')
  .filter({ has: page.locator(".chirp-repost-head") })
  .first();

// Assert it has a quote card
const quoteCard = repostCard.locator(".chirp-quote");
const quoteCount = await quoteCard.count();
if (quoteCount === 0) {
  console.error("FAIL — no .chirp-quote card found in repost");
  await browser.close();
  process.exit(1);
}
console.log("quote card present in repost card ✓");

// Assert the comment appears
const commentText = await repostCard.locator(".chirp-post-text").first().textContent();
if (!commentText?.includes("my quote comment")) {
  console.error("FAIL — comment not found in repost card, got: " + String(commentText));
  await browser.close();
  process.exit(1);
}
console.log("comment text in repost card: " + commentText + " ✓");

// Assert the base post's text appears in the quote card
const quoteText = await quoteCard.locator(".chirp-post-text").textContent();
if (!quoteText?.includes("base post for repost test")) {
  console.error("FAIL — base post text not found in quote card, got: " + String(quoteText));
  await browser.close();
  process.exit(1);
}
console.log("base post text in quote card: " + quoteText + " ✓");

// Assert the base post's repost count is now "1"
// The base post is the original post in the firehose (below the repost card)
await page.waitForFunction(
  () => {
    const win = document.querySelector('.yore-window[app="chirp"]');
    if (!win) return false;
    /** @type {unknown} */
    const legacyRoot = Reflect.get(win, "$root");
    const root =
      legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
        ? legacyRoot
        : win.shadowRoot;
    if (!root) return false;
    const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
    for (const p of posts) {
      if (!p.querySelector(".chirp-repost-head")) {
        // This is the original post
        const ct = p.querySelector(".chirp-action-repost .chirp-action-count");
        return ct && ct.textContent === "1";
      }
    }
    return false;
  },
  { timeout: 5000 },
);
console.log("base post repost count → '1' ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// --- FIX 1 verification: repost card's action row engages the ORIGINAL post ---
// The repost card should have an action row with data-count-for = original post's id.
// Its repost count should be "1" (the repost we just did), not "0".
const repostCardActionsCountFor = await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="chirp"]');
  if (!win) return null;
  /** @type {unknown} */
  const legacyRoot = Reflect.get(win, "$root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : win.shadowRoot;
  if (!root) return null;
  const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
  for (const p of posts) {
    if (p.querySelector(".chirp-repost-head")) {
      const actions = p.querySelector(".chirp-actions");
      return actions instanceof HTMLElement ? actions.dataset.countFor : null;
    }
  }
  return null;
});
if (!repostCardActionsCountFor) {
  console.error("FAIL — repost card has no action row or missing data-count-for");
  await browser.close();
  process.exit(1);
}
// The data-count-for on the repost card's action row must NOT be the repost event's id.
// We verify by checking that the count shows the original post's engagement, not zero.
const repostCardRepostCount = await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="chirp"]');
  if (!win) return null;
  /** @type {unknown} */
  const legacyRoot = Reflect.get(win, "$root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : win.shadowRoot;
  if (!root) return null;
  const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
  for (const p of posts) {
    if (p.querySelector(".chirp-repost-head")) {
      const ct = p.querySelector(".chirp-action-repost .chirp-action-count");
      return ct ? ct.textContent : null;
    }
  }
  return null;
});
if (repostCardRepostCount !== "1") {
  console.error(
    "FAIL — repost card's action row repost count should be '1' (original's count), got: " +
      String(repostCardRepostCount),
  );
  await browser.close();
  process.exit(1);
}
console.log("repost card action row shows original post's repost count ('1') ✓");

// Verify the repost card's action row data-count-for matches the original post's data-id
const [repostCardCountFor, originalPostId] = await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="chirp"]');
  if (!win) return [null, null];
  /** @type {unknown} */
  const legacyRoot = Reflect.get(win, "$root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : win.shadowRoot;
  if (!root) return [null, null];
  const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
  let countFor = null;
  let origId = null;
  for (const p of posts) {
    if (p.querySelector(".chirp-repost-head")) {
      const actions = p.querySelector(".chirp-actions");
      countFor = actions instanceof HTMLElement ? actions.dataset.countFor : null;
    } else {
      if (!(p instanceof HTMLElement)) throw new Error("Post is not an HTML element");
      origId = p.dataset.id;
    }
  }
  return [countFor, origId];
});
if (!repostCardCountFor || repostCardCountFor !== originalPostId) {
  console.error(
    `FAIL — repost card data-count-for (${String(repostCardCountFor)}) != original post id (${String(originalPostId)})`,
  );
  await browser.close();
  process.exit(1);
}
console.log("repost card data-count-for matches original post id ✓");

// --- FIX 1 verification: clicking Like on repost card increments ORIGINAL post's like count ---
// Click the like button on the repost card
await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="chirp"]');
  if (!win) return;
  /** @type {unknown} */
  const legacyRoot = Reflect.get(win, "$root");
  const root =
    legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
      ? legacyRoot
      : win.shadowRoot;
  if (!root) return;
  const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
  for (const p of posts) {
    if (p.querySelector(".chirp-repost-head")) {
      const likeBtn = p.querySelector(".chirp-action-like");
      if (likeBtn instanceof HTMLElement) likeBtn.click();
      return;
    }
  }
});
// Wait for both the repost card and original post to show like count "1"
await page.waitForFunction(
  () => {
    const win = document.querySelector('.yore-window[app="chirp"]');
    if (!win) return false;
    /** @type {unknown} */
    const legacyRoot = Reflect.get(win, "$root");
    const root =
      legacyRoot instanceof Element || legacyRoot instanceof DocumentFragment
        ? legacyRoot
        : win.shadowRoot;
    if (!root) return false;
    const posts = root.querySelectorAll('.chirp-feed[data-feed="firehose"] .chirp-post');
    let origLikeCount = null;
    for (const p of posts) {
      if (!p.querySelector(".chirp-repost-head")) {
        const ct = p.querySelector(".chirp-action-like .chirp-action-count");
        origLikeCount = ct ? ct.textContent : null;
      }
    }
    return origLikeCount === "1";
  },
  { timeout: 5000 },
);
console.log("like on repost card → original post like count became '1' ✓");

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Take screenshot
await win.evaluate((w) => {
  w.style.transform = "none";
  w.style.opacity = "1";
  w.style.transition = "none";
  w.classList.remove("fade-in");
});
await page.waitForTimeout(100);
await win.screenshot({ path: "/tmp/chirp-repost.png" });
console.log("screenshot saved to /tmp/chirp-repost.png");

console.log("repost verify: PASS");
await browser.close();
