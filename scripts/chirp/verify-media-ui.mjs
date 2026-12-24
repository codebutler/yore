// scripts/chirp/verify-media-ui.mjs
import { chromium } from "playwright";
const port = process.argv[2] || "8099";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
/** @type {string[]} */
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`http://localhost:${port}/?user=Picposter&mocknet=1&mocknostr=1`, {
  waitUntil: "load",
});
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("chirp");
});
await page.waitForSelector('.yore-window[app="chirp"]', { timeout: 5000 });
await page.waitForTimeout(500);

const ok = await page.evaluate(async () => {
  const media = await import("/apps/chirp/service/media.ts");
  const store = await import("/apps/chirp/service/store.ts");
  const net = await import("/apps/chirp/service/net.ts");
  const cnv = document.createElement("canvas");
  cnv.width = 240;
  cnv.height = 160;
  const ctx = cnv.getContext("2d");
  if (!ctx) throw new Error("Chirp media fixture has no 2D canvas context");
  ctx.fillStyle = "#c47";
  ctx.fillRect(0, 0, 240, 160);
  /** @type {Promise<Blob|null>} */
  const blobPromise = new Promise((r) => {
    cnv.toBlob(r, "image/png");
  });
  const src = await blobPromise;
  if (!src) throw new Error("Chirp media fixture PNG encoding failed");
  const prepared = await media.prepareImage(src, 320);
  await store.putMedia(prepared.hash, {
    blob: prepared.blob,
    mime: prepared.mime,
    w: prepared.w,
    h: prepared.h,
  });
  await net.post("look at this #art", {
    hash: prepared.hash,
    mime: prepared.mime,
    w: prepared.w,
    h: prepared.h,
  });
  return true;
});
if (!ok) throw new Error("post-with-media failed");

await page.waitForSelector('.yore-window[app="chirp"] .chirp-post-media', { timeout: 5000 });
await page.waitForFunction(
  () => {
    const w = document.querySelector('.yore-window[app="chirp"]');
    /** @type {unknown} */ const root = w ? Reflect.get(w, "$root") : undefined;
    if (root != null && !(root instanceof Element) && !(root instanceof DocumentFragment))
      throw new TypeError("Chirp probe requires a DOM window root");
    const img =
      root?.querySelector(".chirp-post-media") ||
      document.querySelector('.yore-window[app="chirp"] .chirp-post-media');
    if (img && !(img instanceof HTMLImageElement))
      throw new TypeError("Chirp media element is not an image");
    return img && img.complete && img.naturalWidth > 0;
  },
  { timeout: 5000 },
);

await page
  .locator('.yore-window[app="chirp"]')
  .screenshot({ path: ".screenshots/worktree-chirp-phase1/chirp-media.png" });
console.log("MEDIA UI OK");
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
