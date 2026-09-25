// boxedwine-ski.mjs — Phase 0 smoke: BoxedWine engine paints SkiFree.
// Usage: node scripts/e2e/boxedwine-ski.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/boxedwine-ski";
await mkdir(OUT, { recursive: true });

function countColors(pngBuf, sample) {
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
  let white = 0,
    sky = 0,
    yellow = 0;
  for (let y = sample.y0; y < sample.y1; y += 2) {
    for (let x = sample.x0; x < sample.x1; x += 2) {
      const o = (y * w + x) * 3;
      const r = out[o],
        g = out[o + 1],
        b = out[o + 2];
      if (r > 250 && g > 250 && b > 250) white++;
      if (r > 40 && r < 80 && g > 90 && g < 130 && b > 140 && b < 190) sky++;
      if (r > 240 && g > 240 && b < 40) yellow++;
    }
  }
  return { w, h, white, sky, yellow };
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
let showingWindow = false;
page.on("console", (m) => {
  const t = m.text();
  if (/Showing Window/i.test(t)) showingWindow = true;
  if (/boxedwine|BoxedWine|fatal|Failed/i.test(t)) console.log("CONSOLE", t.slice(0, 220));
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

await page.goto(`${BASE}/?user=boxedwine-e2e&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("#yore-taskbar", { timeout: 60000 });

await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("wine");
});
const wineWin = page.locator('.yore-window[app="wine"]').first();
await wineWin.waitFor({ timeout: 30000 });
await page.waitForTimeout(1000);

// Filter the catalog so SkiFree is the visible row (synthetic dblclick on a
// buried leaf is flaky when the table is scrolled).
const search = wineWin.locator('input[placeholder="Search programs"]');
await search.waitFor({ timeout: 10000 });
await search.fill("SkiFree");
await page.waitForTimeout(400);

const ski = wineWin.getByText("SkiFree", { exact: true }).first();
await ski.scrollIntoViewIfNeeded();
await ski.dblclick();

// Worker defers host reveal until Showing Window + 3s settle; wait for that
// then one more beat for SkiFree's first frames (WINEDEBUG=-all so ole/fixme
// markers are gone).
const deadline = Date.now() + 120000;
while (Date.now() < deadline && !showingWindow) {
  await page.waitForTimeout(500);
}
await page.waitForTimeout(4500);

const shotPath = `${OUT}/after.png`;
await page.screenshot({ path: shotPath, fullPage: false });
const png = await page.screenshot({ fullPage: false });
const colors = countColors(Buffer.from(png), { x0: 280, y0: 160, x1: 920, y1: 640 });
console.log("status", { showingWindow, colors });

const ok = showingWindow && colors.white > 500 && (colors.sky > 50 || colors.yellow > 20);
await writeFile(`${OUT}/result.json`, JSON.stringify({ ok, showingWindow, colors }, null, 2));
await browser.close();
if (!ok) {
  console.error("FAIL: SkiFree did not paint (need snow + sky/yellow after Showing Window)");
  process.exit(1);
}
console.log("OK", shotPath);
process.exit(0);
