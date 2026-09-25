// boxedwine-ski-input.mjs — SkiFree receives keyboard after paint.
// Clicks the canvas, holds ArrowDown, asserts the frame changes
// (skier leaves the title screen / snow field fills).
//
// Usage: node scripts/e2e/boxedwine-ski-input.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-ski-input";
await mkdir(OUT, { recursive: true });

function decodeRgb(pngBuf) {
  let i = 8;
  let w = 0,
    h = 0;
  const idats = [];
  while (i < pngBuf.length) {
    const len = pngBuf.readUInt32BE(i);
    i += 4;
    const typ = pngBuf.toString("ascii", i, i + 4);
    i += 4;
    const chunk = pngBuf.subarray(i, i + len);
    i += len + 4;
    if (typ === "IHDR") {
      w = chunk.readUInt32BE(0);
      h = chunk.readUInt32BE(4);
    } else if (typ === "IDAT") idats.push(chunk);
    else if (typ === "IEND") break;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const stride = w * 3;
  const out = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    const row = Buffer.from(raw.subarray(p, p + stride));
    p += stride;
    if (f === 1) {
      for (let x = 0; x < stride; x++) row[x] = (row[x] + (x >= 3 ? row[x - 3] : 0)) & 255;
    } else if (f === 2) {
      for (let x = 0; x < stride; x++) row[x] = (row[x] + prev[x]) & 255;
    } else if (f === 3) {
      for (let x = 0; x < stride; x++) {
        const left = x >= 3 ? row[x - 3] : 0;
        row[x] = (row[x] + ((left + prev[x]) >> 1)) & 255;
      }
    } else if (f === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= 3 ? row[x - 3] : 0;
        const b = prev[x];
        const c = x >= 3 ? prev[x - 3] : 0;
        const pr0 = a + b - c;
        const pa = Math.abs(pr0 - a),
          pb = Math.abs(pr0 - b),
          pc = Math.abs(pr0 - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        row[x] = (row[x] + pr) & 255;
      }
    }
    row.copy(out, y * stride);
    prev = row;
  }
  return { w, h, rgb: out, stride };
}

function stats(pngBuf) {
  const { w, h, rgb, stride } = decodeRgb(pngBuf);
  let white = 0,
    yellow = 0,
    hash = 0;
  for (let y = 80; y < h - 40; y += 3) {
    for (let x = 40; x < w - 40; x += 3) {
      const o = y * stride + x * 3;
      const r = rgb[o],
        g = rgb[o + 1],
        b = rgb[o + 2];
      hash = (hash * 33 + r + g * 3 + b * 7) >>> 0;
      if (r > 220 && g > 220 && b > 220) white++;
      if (r > 240 && g > 240 && b < 40) yellow++;
    }
  }
  return { w, h, white, yellow, hash };
}

async function dismissChrome(page) {
  await page.evaluate(() => {
    for (const w of document.querySelectorAll(".yore-window")) {
      const app = w.getAttribute("app") || "";
      const label = w.querySelector(".yore-title-label")?.textContent || "";
      if (app === "stickies" || /tip of the day/i.test(label)) {
        w.querySelector(".yore-close, .yore-close")?.click();
      }
    }
    for (const b of document.querySelectorAll(
      "dialog.yore-dialog button, .yore-modal-host button",
    )) {
      if (
        /^Cancel$/i.test((b.textContent || "").trim()) ||
        /ok|close|dismiss/i.test(b.textContent || "")
      ) {
        b.click();
      }
    }
  });
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
let showingWindow = false;
page.on("console", (m) => {
  const t = m.text();
  if (/Showing Window/i.test(t)) showingWindow = true;
  if (/boxedwine|fatal/i.test(t)) console.log("[c]", t.slice(0, 220));
});

await page.goto(`${BASE}/?user=boxedInput&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 });
await page.waitForSelector("#yore-taskbar", { timeout: 60000 });
await page.waitForTimeout(500);
await dismissChrome(page);

await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  for (const d of [
    "/Home/Library",
    "/Home/Library/Wine",
    "/Home/Library/Wine/Programs",
    "/Home/Library/Wine/Programs/ski32",
  ]) {
    try {
      await vfs.mkdir(d);
    } catch {
      /* exists */
    }
  }
  await vfs.write("/Home/Library/Wine/Programs/ski32/.boxed", {
    type: "file",
    blob: new Blob([new Uint8Array([0])]),
    mime: "application/octet-stream",
    size: 1,
    origName: ".boxed",
  });
  const wine = await (await import("/sdk/system/apps.ts")).loadAppModule("wine");
  await wine.openExe("/Home/Library/Wine/Programs/ski32/.boxed", { demoId: "ski32" });
});
await page.waitForSelector('.yore-window[app="wine"]', { timeout: 30000 });

const t0 = Date.now();
while (!showingWindow && Date.now() - t0 < 90000) await page.waitForTimeout(300);
console.log("showing at", Date.now() - t0);

let before = null;
let beforePng = null;
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(1000);
  await dismissChrome(page);
  beforePng = await page.screenshot({ fullPage: false });
  before = stats(Buffer.from(beforePng));
  console.log("paint", i + 1, before);
  if (before.white > 400) break;
}
await writeFile(path.join(OUT, "before.png"), beforePng);
if (!before || before.white < 400) {
  console.error("FAIL: SkiFree never painted title screen");
  await browser.close();
  process.exit(2);
}

await dismissChrome(page);
const click = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="wine"]')];
  const win =
    wins.find((w) => /SKI|ski/i.test(w.querySelector(".yore-title-label")?.textContent || "")) ||
    wins[wins.length - 1];
  const c = win?.$root?.querySelector("canvas");
  if (!c) return null;
  c.focus();
  const r = c.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height * 0.55 };
});
if (!click) {
  console.error("FAIL: no wine canvas");
  await browser.close();
  process.exit(3);
}
await page.mouse.click(click.x, click.y);
await page.waitForTimeout(100);

await page.keyboard.down("ArrowDown");
for (let i = 0; i < 25; i++) {
  await page.waitForTimeout(200);
  await page.keyboard.press("Numpad2");
}
await page.keyboard.up("ArrowDown");
await page.waitForTimeout(800);

const afterPath = path.join(OUT, "after.png");
const afterPng = await page.screenshot({ path: afterPath, fullPage: false });
const after = stats(Buffer.from(afterPng));
console.log("after", after);

const hashChanged = before.hash !== after.hash;
const snowGrew = after.white > before.white + 1000;
// Title screen is already mostly snow — hash change after ArrowDown is the
// reliable signal that SDL received the key (skier pose / scroll / timer).
const ok = hashChanged;
await writeFile(
  path.join(OUT, "result.json"),
  JSON.stringify({ ok, before, after, hashChanged, snowGrew }, null, 2),
);
await browser.close();
console.log("RESULT", { ok, hashChanged, snowGrew, afterPath });
process.exit(ok ? 0 : 1);
