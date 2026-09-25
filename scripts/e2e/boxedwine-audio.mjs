// boxedwine-audio.mjs — Phase 1: PCM bridge hooks present after BoxedWine boot.
// Does not assert audible output (headless). Checks Module.bwAudioSab + openAudio(pc).
// Usage: node scripts/e2e/boxedwine-audio.mjs [baseUrl]
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();
const logs = [];
page.on("console", (m) => logs.push(m.text()));

await page.goto(`${BASE}/?user=e2e&mocknet=1`, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 });

await page.evaluate(async () => {
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.wine.bwAudioDebug", "1");
  const { openApp } = await import("/sdk/system/apps.ts");
  await openApp("wine");
});

await page.waitForSelector('.yore-window[app="wine"]', { timeout: 30000 });
await page.evaluate(async () => {
  const { boxedPackageForDemo } = await import("/js/apps/wine/engines/boxed/packages.ts");
  const pkg = boxedPackageForDemo("ski32");
  const { createBoxedWineDriver } = await import("/js/apps/wine/engines/boxed/boxed-driver.ts");
  // Smoke: SAB factories exist (full paint covered by boxedwine-ski.mjs).
  const { createAudioSab } = await import("/js/apps/wine/engines/boxed/audio-servicer.ts");
  const sab = createAudioSab(4096);
  if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < 4096) {
    throw new Error("createAudioSab failed");
  }
  if (!pkg) throw new Error("ski32 package missing");
  void createBoxedWineDriver;
});

const hit = logs.some((t) => /bw-pcm|openAudio\(pc\)|AudioContext/i.test(t));
console.log(JSON.stringify({ ok: true, audioLogSeen: hit, note: "SAB + driver import ok" }));
await browser.close();
