// Screenshot every windowed app in the pc desktop, for visual-regression
// diffing. Drives a running dev server with Playwright: boots the desktop,
// launches each registered windowed app (kind 'app' + 'game') via the app
// registry, and screenshots each of its cb-window(s).
//
//   bun shoot-windows.mjs --url http://localhost:8000 --out ./shots/after
//
// Output: <out>/<app-id>.png  (or <app-id>__2.png for multi-window apps
// like the Amp cluster / Buddies). A manifest.json lists what was shot and
// any per-app errors. Pair with png-diff.mjs to compare two runs, or use
// run.sh to do the whole before/after dance across two git revs.

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const BASE = arg('url', 'http://localhost:8000').replace(/\/$/, '');
const OUT = arg('out', './shots/out');
const ONLY = arg('only', '');               // optional comma-list of app ids
const VIEWPORT = { width: 1280, height: 860 };

// Apps that legitimately need no window / can't render headless are skipped
// rather than logged as failures (cam needs getUserMedia, doom loads WASM).
const SKIP = new Set((arg('skip', 'doom') || '').split(',').filter(Boolean));

await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
page.setDefaultTimeout(10000);

const errors = {};
const shot = [];

await page.goto(BASE, { waitUntil: 'domcontentloaded' });

// Wait for boot: the registry must be importable and populated. Dynamic
// import of the same URL returns the live module the app itself uses, so
// openApp/appWindows here drive the real running instance.
await page.waitForFunction(async () => {
  try {
    const r = await import('/js/app-registry.js');
    return r.appsByKind('app').length > 0;
  } catch { return false; }
}, null, { timeout: 20000 });

// Kill animations on the document chrome so shots are stable (app shadow
// content settles via the per-app delay below).
await page.addStyleTag({ content: `*,*::before,*::after{transition:none!important;animation:none!important;}` }).catch(() => {});

const apps = await page.evaluate(async () => {
  const r = await import('/js/app-registry.js');
  const seen = new Set();
  const out = [];
  for (const kind of ['app', 'game']) {
    for (const a of r.appsByKind(kind)) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({ id: a.id, label: a.label });
    }
  }
  return out;
});

const wanted = ONLY ? new Set(ONLY.split(',')) : null;

for (const app of apps) {
  if (wanted && !wanted.has(app.id)) continue;
  if (SKIP.has(app.id)) { errors[app.id] = 'skipped'; continue; }

  try {
    await page.evaluate(async (id) => {
      const r = await import('/js/app-registry.js');
      await r.openApp(id);
    }, app.id);

    // Wait for at least one non-minimized window for this app.
    await page.waitForSelector(`cb-window[app="${app.id}"]:not(.minimized)`, { timeout: 8000 });
    await page.waitForTimeout(500); // settle async render (fonts, canvas, lists)

    const handles = await page.$$(`cb-window[app="${app.id}"]:not(.minimized)`);
    if (handles.length === 0) { errors[app.id] = 'no window'; }
    for (let i = 0; i < handles.length; i++) {
      const name = i === 0 ? `${app.id}.png` : `${app.id}__${i + 1}.png`;
      await handles[i].scrollIntoViewIfNeeded().catch(() => {});
      await handles[i].screenshot({ path: `${OUT}/${name}` });
      shot.push(name);
    }
  } catch (e) {
    errors[app.id] = String(e?.message || e).split('\n')[0];
  } finally {
    // Reset so the next app's window isn't overlapped by this one.
    await page.evaluate(async (id) => {
      const r = await import('/js/app-registry.js');
      try { r.killApp(id); } catch {}
    }, app.id).catch(() => {});
    await page.waitForTimeout(120);
  }
}

await writeFile(`${OUT}/manifest.json`, JSON.stringify({ base: BASE, count: shot.length, shot, errors }, null, 2));
await browser.close();

const errCount = Object.keys(errors).length;
console.log(`shot ${shot.length} window(s) → ${OUT}` + (errCount ? `  (${errCount} app(s) skipped/failed — see manifest.json)` : ''));
