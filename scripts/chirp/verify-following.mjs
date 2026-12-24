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
await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("chirp"));

const win = page.locator('.yore-window[app="chirp"]');
await win.waitFor({ timeout: 5000 });

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

// Inject a foreign post directly via the store + follow that author
await page.evaluate(async () => {
  const store = await import("/apps/chirp/service/store.ts");
  const lists = await import("/apps/chirp/service/lists.ts");
  await store.putSeen({
    id: "ext1",
    v: 1,
    kind: "post",
    author: "f".repeat(64),
    ts: 1,
    text: "from followed",
  });
  await lists.follow("f".repeat(64), "Followed");
});

// reopen to hydrate + apply follows
await page.evaluate(async () => (await import("/sdk/system/apps.ts")).openApp("chirp"));

if (checkErrors() || (await checkBsod())) {
  await browser.close();
  process.exit(1);
}

await win.locator('[role="tab"][data-value="following"]').click();
await win
  .locator('.chirp-feed[data-feed="following"] .chirp-post-text')
  .first()
  .waitFor({ timeout: 5000 });
const t = await win
  .locator('.chirp-feed[data-feed="following"] .chirp-post-text')
  .first()
  .textContent();
if (t.trim() !== "from followed") {
  console.error("FAIL — following filter wrong: " + String(t));
  await win.evaluate((w) => {
    w.style.transform = "none";
    w.style.opacity = "1";
    w.style.transition = "none";
    w.classList.remove("fade-in");
  });
  await win.screenshot({ path: "/tmp/chirp-following.png" });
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
  await win.screenshot({ path: "/tmp/chirp-following.png" });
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
await win.screenshot({ path: "/tmp/chirp-following.png" });
console.log("following verify: PASS");
await browser.close();
