// scripts/chirp/verify-media.mjs — run with:
//   CHROMIUM_PATH=/home/vbvntv/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell \
//   node scripts/chirp/verify-media.mjs <port>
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
await page.goto(`http://localhost:${port}/?user=Mediatest&mocknet=1&mocknostr=1`, {
  waitUntil: "load",
});
await page.waitForTimeout(800);
if (await page.$("#bsod")) throw new Error("BSOD on boot");

const result = await page.evaluate(async () => {
  const media = await import("/apps/chirp/service/media.ts");
  const store = await import("/apps/chirp/service/store.ts");
  const cnv = document.createElement("canvas");
  cnv.width = 200;
  cnv.height = 120;
  const ctx = cnv.getContext("2d");
  if (!ctx) throw new Error("Chirp media fixture has no 2D canvas context");
  ctx.fillStyle = "#3a7";
  ctx.fillRect(0, 0, 200, 120);
  /** @type {Promise<Blob|null>} */
  const blobPromise = new Promise((r) => {
    cnv.toBlob(r, "image/png");
  });
  const src = await blobPromise;
  if (!src) throw new Error("Chirp media fixture PNG encoding failed");
  const prepared = await media.prepareImage(src, 64);
  await store.putMedia(prepared.hash, {
    blob: prepared.blob,
    mime: prepared.mime,
    w: prepared.w,
    h: prepared.h,
  });
  const got = await store.getMedia(prepared.hash);
  return {
    hash: prepared.hash,
    w: prepared.w,
    h: prepared.h,
    mime: prepared.mime,
    has: await store.hasMedia(prepared.hash),
    isBlob: got && got.blob instanceof Blob,
  };
});

if (!/^[0-9a-f]{64}$/.test(result.hash)) throw new Error("bad hash: " + result.hash);
if (result.w > 64 || result.h > 64) throw new Error("not downscaled: " + JSON.stringify(result));
if (result.mime !== "image/jpeg") throw new Error("bad mime: " + result.mime);
if (!result.has || !result.isBlob) throw new Error("store round-trip failed");
console.log("MEDIA OK", JSON.stringify(result));
if (errors.length) throw new Error("pageerrors: " + errors.join("; "));
await browser.close();
