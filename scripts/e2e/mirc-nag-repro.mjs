// mirc-nag-repro.mjs — reproduce "main window unresponsive after closing the
// mIRC 'please register' nag" under BoxedWine. Ad-hoc investigation script
// (not part of CI), modeled on scripts/e2e/boxedwine-rootless.mjs. Serves the
// boxedwine-fs root disc from a local cached copy (BOXEDWINE_FS_ISO) to avoid
// flaky large in-browser fetches through a proxy.
// Usage: node scripts/e2e/mirc-nag-repro.mjs [baseUrl]
//
// ── ROOT CAUSE (confirmed 2026-08, this repro) ─────────────────────────────
// The "unresponsive" window is NOT a pc window-manager, network, or F_NOTIFY
// bug (all three were reproduced-away / refuted). It is a BoxedWine SCHEDULER
// long-slice: BoxedWine's single-threaded emscripten main loop prints
// `ran main loop in <N>ms` and the log shows it running the guest for one
// UNINTERRUPTED slice per heavy mIRC operation — ~37s booting the UI, ~41s
// building the Options dialog after the nag closes (matches the 39.6s page
// stall this script measures via isAlive()), ~55s under follow-up pokes.
// While BoxedWine is inside that wasm callback the Worker can't service the
// winepc.drv host->guest input drain or SURFACE_FLUSH blits, so the guest is
// deaf + unpainted for the whole slice, then catches up all at once.
//
// ATTRIBUTED (three theories tested and killed by measurement — don't redo):
//   * NOT the window manager / z-order (PR #838's fixes all behave).
//   * NOT the network: go[net] does not move ONCE across the stall.
//   * NOT host round-trip blocking through /dev/pcwm. This one looked
//     compelling off the CUMULATIVE counters; the DELTAS across the stall
//     window refute it. Always diff the counters across the window.
//
// The measurement, from a run with `yore.wine.bwInputDebug = "1"`:
//   Δ across a 23.2s stall: go[wm]=116 net=0 audio=0 z=0 overlay=0
//                           dispatch=6ms  gap=26959ms
//   BoxedWine's own log:    "ran main loop in 24983ms"   ← ONE slice
// The guest sits in a SINGLE BoxedWine main-loop pass for ~25s making almost
// no host calls, pegging the worker; the browser main thread is starved, which
// is what makes the page (and so the guest's window) look frozen.
//
// The lever is upstream in BoxedWine's scheduler (danoon2/Boxedwine,
// source/kernel/kscheduler.cpp). It ALREADY has wall-clock caps that should
// bound a pass to ~10ms — runSlice's `while (… && elapsedTime<9000)` and
// emscripten mainloop's `if (diff>10000 …) break` — and they are plainly not
// bounding this build.
//
// TWO STATIC HYPOTHESES WERE CHECKED AGAINST THE SOURCE AND BOTH ARE WRONG —
// don't redo them:
//   * "blockInstructionCount never increments in the non-JIT build, so
//     runThreadSlice's `do { cpu->run(); } while (blockInstructionCount <
//     contextTimeRemaining && !cpu->yield)` only exits on a voluntary yield."
//     FALSE. normalCPU.cpp defines `START_OP(cpu, op)` as
//     `cpu->blockInstructionCount++` for every non-BOXEDWINE_MULTI_THREADED
//     build (745 START_OP sites across the op bodies); the empty form is
//     #ifdef BOXEDWINE_MULTI_THREADED, and this build is SingleThreaded. The
//     `+= nextOp->blockOpCount` line in NormalCPU::run() is the JIT's separate
//     accounting, not the only one.
//   * "Platform::getMicroCounter() returns emscripten_get_now()*1000000.0, so
//     the wall clock reads 1000x high and every cap trips instantly." FALSE,
//     and it's not even in the scheduler: that line is in
//     platform/linux/platform.cpp behind `#ifdef __THIS_HANGS__`, which is
//     never defined. The live path is getSystemTimeAsMicroSeconds(), correct.
//
// REMAINING SUSPECT (source-supported, UNVERIFIED — do not repeat the mistake
// of reporting it as the cause): `contextTime` is ADAPTIVE and grows without
// an upper bound. At the end of runSlice,
//   if (elapsedTime < 9500) contextTime += 20000;   // no ceiling
//   else if (elapsedTime > 11000 && contextTime > 100000) contextTime -= 20000;
// so a guest that stays scheduled while doing cheap work ratchets contextTime
// up 20k instructions per pass indefinitely. runThreadSlice then runs up to
// that many instructions in ONE do/while with NO wall-clock check inside it —
// runSlice's `elapsedTime<9000` is only evaluated BETWEEN thread slices, so it
// cannot interrupt a single long one. That shape matches the measurement
// (one pass, host idle) but the ratchet has not been observed: confirming it
// needs contextTime logged from a rebuilt boxedwine.wasm, and the emsdk build
// is blocked here (the emscripten zlib port fetch is denied by this sandbox's
// egress policy).
// Verify any fix by re-running THIS script: the `ran main loop in …` slice
// after the Continue click must drop from tens-of-seconds to <~50ms.
// NOTE: this sandbox is CPU-starved (software GL, contended cores) — routine
// slices already log 1-8s here, so absolute durations are inflated vs. real
// hardware; confirm the real-world magnitude before sizing the fix.
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/mirc-nag-repro";
await mkdir(OUT, { recursive: true });

const ISO_PATH = process.env.BOXEDWINE_FS_ISO || "/tmp/boxedwine-cache/boxedwine-fs.iso";
const isoStat = await stat(ISO_PATH);
const isoHash = createHash("sha256");
await new Promise((resolveP, reject) => {
  createReadStream(ISO_PATH)
    .on("data", (c) => isoHash.update(c))
    .on("error", reject)
    .on("end", resolveP);
});
const isoMeta = { bytes: isoStat.size, sha256: isoHash.digest("hex") };
console.log("Local boxedwine-fs ISO:", ISO_PATH, isoMeta.bytes, isoMeta.sha256);

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(120000);

// Main-thread jam detector (#859): name any long task on the page's main
// thread. A guest SAB round can only stall while the main thread fails to
// service it — longtask entries say who held it. Attribution is coarse
// (script URL at best) but distinguishes "main thread jammed" from "go lost".
// Chromium timeline trace (#859): the residual ~25s stalls are single
// main-thread longtasks with NO JS dispatch running — the trace names them
// (RasterTask / Paint / MajorGC / …). Coarse categories keep the file sane.
if (process.env.MIRC_NO_TRACE !== "1") {
  await browser.startTracing(page, {
    path: `${OUT}/trace.json`,
    categories: ["devtools.timeline", "v8.gc", "toplevel", "scheduler", "base"],
  });
}

if (process.env.MIRC_DETACHED_CANVAS === "1") {
  // #859 experiment: decouple the worker from the DOM canvas's compositor
  // placeholder (see boxed-driver.ts yore.wine.boxedDetachedCanvas).
  await page.addInitScript(() => localStorage.setItem("yore.wine.boxedDetachedCanvas", "1"));
}

await page.addInitScript(() => {
  try {
    const po = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration > 500) {
          const attr = (e.attribution || [])
            .map((a) => `${a.name || ""}:${a.containerSrc || a.containerName || ""}`)
            .join(",");
          console.warn(`[longtask] ${Math.round(e.duration)}ms start=${Math.round(e.startTime)} ${attr}`);
        }
      }
    });
    po.observe({ entryTypes: ["longtask"] });
  } catch {
    /* longtask unsupported — fine, the LATE-go log still fires */
  }
});

// Point the channel at a same-origin copy served BY THE DEV SERVER, not a
// Playwright route.fulfill body — fulfill() (even path-based) base64-encodes
// through the CDP protocol and hits ERR_STRING_TOO_LONG past ~512MB (see
// boxedwine-rootless.mjs's comment). So the bytes must be reachable under the
// served tree at vendor/boxedwine/Wine-11.0-winepc.zip (gitignored).
//
// The installer verifies the DOWNLOADED url against the bytes/sha256 we
// advertise below, and those are computed from ISO_PATH — so the served file
// and the hashed file MUST be the same bytes. They happen to be identical on a
// checkout that produced the cache from the vendored zip, which silently hides
// a mismatch when BOXEDWINE_FS_ISO points somewhere else: setup then dies with
// a 404 or a digest error long before mIRC boots. Link the served path at
// ISO_PATH so "serve what we hashed" is true by construction.
const pkgBase = "https://pc-previews.eric-c6b.workers.dev/packages/boxedwine-fs";
const SERVED_REL = "vendor/boxedwine/Wine-11.0-winepc.zip";
const servedPath = new URL(`../../${SERVED_REL}`, import.meta.url).pathname;
if (resolve(servedPath) !== resolve(ISO_PATH)) {
  let servedOk = false;
  try {
    const s = await stat(servedPath);
    servedOk = s.size === isoMeta.bytes && realpathSync(servedPath) === realpathSync(ISO_PATH);
  } catch {
    servedOk = false;
  }
  if (!servedOk) {
    await rm(servedPath, { force: true });
    await symlink(resolve(ISO_PATH), servedPath);
    console.log(`Linked ${SERVED_REL} → ${resolve(ISO_PATH)} (serving the hashed bytes)`);
  }
}
const localUrl = `${BASE.replace(/\/$/, "")}/${SERVED_REL}`;
await page.route(`${pkgBase}/latest.json`, async (route) => {
  const body = JSON.stringify({
    version: 1,
    image: { url: localUrl, bytes: isoMeta.bytes, sha256: isoMeta.sha256 },
  });
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: {
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
    },
    body,
  });
});
console.log("Channel image URL →", localUrl);

let statusPollTimer = setInterval(() => {
  page
    .evaluate(() => {
      const installer = document.querySelector('.yore-window[app="installer"]');
      const wineWins = [...document.querySelectorAll('.yore-window[app="wine"]')];
      const alertDialog = document.querySelector("dialog.yore-dialog, .yore-dialog");
      return {
        installerText: installer?.$root?.textContent?.trim().slice(0, 300) || null,
        wineWindowCount: wineWins.length,
        wineTexts: wineWins.map((w) => ({
          name: w.getAttribute("name"),
          minimized: w.classList.contains("minimized"),
        })),
        alertText: alertDialog?.textContent?.trim().slice(0, 300) || null,
      };
    })
    .then((s) => console.log("STATUS", JSON.stringify(s)))
    .catch((e) => console.log("STATUS-ERR", e.message));
}, 8000);

const logs = [];
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (
    // "ran main loop in Nms" is BoxedWine's OWN scheduler reporting how long it
    // ran the guest before returning to the browser — the single most important
    // line for this bug, and it was being filtered out.
    /ran main loop|pcwm:|bw-pcwm|winepc|wine-input|Loaded boxedwine|Launching|working directory|fatal|Failed|BoxedWine Wine FS|Installing|\[sched\]|\[longtask\]|\[bw-go\]|\[sab-pump\]/i.test(
      t,
    )
  ) {
    console.log("CONSOLE", t.slice(0, 300));
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

async function clickSetupNext(timeoutMs = 600000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const clicked = await page.evaluate(() => {
      const win = document.querySelector('.yore-window[app="installer"]');
      if (!win || win.classList.contains("minimized")) return false;
      const btn =
        win.querySelector("button.setup-next") ||
        [...(win.$root?.querySelectorAll("button") || [])].find((b) =>
          /^(Next|Finish)/i.test((b.textContent || "").trim()),
        );
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    });
    if (clicked) return true;
    await page.waitForTimeout(400);
  }
  return false;
}

await page.goto(`${BASE}/?user=mirc-repro&mocknet=1&saver=0`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(async () => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
  // Both bwWmDebug (every /dev/pcwm read, every 4-20ms) AND bwInputDebug
  // (every POS message, and the Options dialog alone fires ~50 of them on
  // open) turned out to flood the renderer with console-message IPC and
  // made page.screenshot()/evaluate() start timing out mid-test — a
  // confound that looks exactly like the bug under investigation but is
  // actually the test harness's own instrumentation overhead. Leave both
  // OFF for this run so the timing measured is the real, unaided app.
  //
  // EXCEPTION: bwInputDebug is a 2s *summary* (one deduped line per interval),
  // not a per-op flood like bwWmDebug — it is the only way to read the pcwm
  // round counters (writes / dispatchMs / gapMs) that attribute a long
  // BoxedWine slice to host round-trips vs guest compute. Its volume is ~1
  // line/2s, far below the IPC level that confounded the earlier runs.
  localStorage.setItem("yore.wine.bwInputDebug", "1");
  localStorage.removeItem("yore.wine.bwWmDebug");
  // This sandbox's software rasterizer + emulator throughput is much slower
  // than a normal dev box — the 45s default boot watchdog trips before the
  // guest ever paints. Give it generous headroom for investigation only.
  localStorage.setItem("yore.wine.bwBootTimeoutMs", "480000");
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("yore-taskbar", { timeout: 60000 });

const openPromise = page.evaluate(async () => {
  for (const w of [...document.querySelectorAll(".yore-window")]) {
    const app = w.getAttribute("app") || "";
    if (app === "stickies" || app === "tips") w.querySelector("yore-close,.yore-close")?.click();
  }
  const vfs = await import("/js/vfs/index.ts");
  for (const d of [
    "/Home/Library",
    "/Home/Library/Wine",
    "/Home/Library/Wine/Programs",
    "/Home/Library/Wine/Programs/mirc",
  ]) {
    try {
      await vfs.mkdir(d);
    } catch {
      /* exists */
    }
  }
  await vfs.write("/Home/Library/Wine/Programs/mirc/.boxed", {
    type: "file",
    blob: new Blob([new Uint8Array([0])]),
    mime: "application/octet-stream",
    size: 1,
    origName: ".boxed",
  });
  const wine = await (await import("/js/app-registry.ts")).loadAppModule("wine");
  await wine.openExe("/Home/Library/Wine/Programs/mirc/.boxed", { demoId: "mirc" });
});

console.log("Waiting for BoxedWine Wine FS Setup…");
if (!(await clickSetupNext(120000))) {
  console.log("WARN: no Choose Components Next (already installed?)");
}
const finishOk = await clickSetupNext(300000);
console.log(finishOk ? "Clicked Setup Finish" : "WARN: no Finish click");

await openPromise.catch((e) => console.log("openExe error:", e.message));

// Wait for at least 2 wine windows (main + nag) to show up.
let deadline = Date.now() + 300000;
let windowCount = 0;
while (Date.now() < deadline) {
  windowCount = await page.evaluate(
    () => document.querySelectorAll('.yore-window[app="wine"]').length,
  );
  if (windowCount >= 2) break;
  await page.waitForTimeout(1000);
}
console.log("wine window count:", windowCount);
// Stop the boot-progress poller — it's done its job, and every extra
// page.evaluate() is CDP contention this already-slow sandbox can't spare
// during the actual interaction test below.
clearInterval(statusPollTimer);
await page.waitForTimeout(4000);

await page.screenshot({ path: `${OUT}/1-before-close-nag.png`, fullPage: false, timeout: 60000 });
console.log("Screenshot 1: before closing nag");

const winInfoBefore = await page.evaluate(() =>
  [...document.querySelectorAll('.yore-window[app="wine"]')].map((w) => ({
    name: w.getAttribute("name"),
    label: w.getAttribute("label"),
    minimized: w.classList.contains("minimized"),
    active: w.classList.contains("active"),
    rect: w.getBoundingClientRect(),
    zIndex: getComputedStyle(w).zIndex,
  })),
);
console.log("windows before:", JSON.stringify(winInfoBefore, null, 2));
await writeFile(`${OUT}/windows-before.json`, JSON.stringify(winInfoBefore, null, 2));

// Find the smallest visible wine window (heuristic: the nag) and click its
// most button-like spot near the bottom (Continue/OK typically sits there).
// Prefer an exact text match first via a DOM/canvas OCR-free heuristic isn't
// possible (guest paints to canvas) — so click a few candidate offsets.
const nagInfo = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="wine"]')].filter(
    (w) => !w.classList.contains("minimized"),
  );
  wins.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return ra.width * ra.height - rb.width * rb.height;
  });
  const nag = wins[0];
  const main = wins[wins.length - 1];
  if (!nag) return { ok: false };
  const c = nag.$root?.querySelector("canvas");
  const mc = main?.$root?.querySelector("canvas");
  return {
    ok: !!c,
    nagName: nag.getAttribute("name"),
    nagRect: c ? c.getBoundingClientRect() : null,
    mainName: main?.getAttribute("name"),
    mainRect: mc ? mc.getBoundingClientRect() : null,
  };
});
console.log("nag/main candidates:", JSON.stringify(nagInfo));
await writeFile(`${OUT}/nag-candidate.json`, JSON.stringify(nagInfo, null, 2));

// NOTE: `page.evaluate(fn, arg)`'s second parameter is the ARGUMENT passed into
// the page, NOT an options bag — passing `{ timeout }` there silently sends an
// object into the page function and leaves the call on page.setDefaultTimeout
// (120s here). That made the DEAD branch unreachable at the intended threshold,
// which is exactly backwards for a repro whose subject is a main-thread freeze.
// Race a real timer instead; elapsed is still measured around the await.
// Default is deliberately well ABOVE the stall this repro measures (~21-25s in
// a CPU-starved sandbox): the point is to record how long the main thread was
// blocked, so tripping mid-stall would throw away the measurement. It's a
// backstop for a PERMANENT freeze, not an assertion about the stall length.
async function isAlive(label, timeoutMs = 60000) {
  const t0 = Date.now();
  let timer;
  const probe = page.evaluate(() => 1);
  // The losing evaluate can settle later; swallow it so a rejection after the
  // race can't surface as an unhandled rejection and kill the run.
  probe.catch(() => {});
  try {
    await Promise.race([
      probe,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`main thread blocked >${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
    console.log(`ALIVE ${label} (${Date.now() - t0}ms)`);
    return true;
  } catch (e) {
    console.log(`DEAD ${label} (${Date.now() - t0}ms): ${e.message}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
async function safeShot(name) {
  // MIRC_NO_SHOTS=1 skips screenshots: headless captureScreenshot is itself a
  // renderer-freezing operation (#859 — stall windows tracked shot moments),
  // so a timing run must be able to exclude it.
  if (process.env.MIRC_NO_SHOTS === "1") return;
  try {
    await page.screenshot({ path: `${OUT}/${name}`, timeout: 90000 });
    console.log(`Screenshot ${name} OK`);
  } catch (e) {
    console.log(`Screenshot ${name} FAILED: ${e.message}`);
  }
}

await isAlive("before nag click");

if (nagInfo.ok && nagInfo.nagRect) {
  const r = nagInfo.nagRect;
  // "About mIRC" nag layout, measured off screenshot 1: Continue's center
  // sits at ~78% across / ~93% down the nag's canvas rect.
  const c = { x: r.x + r.width * 0.78, y: r.y + r.height * 0.93 };
  console.log("Clicking Continue at", JSON.stringify(c));
  await page.mouse.click(c.x, c.y);
  await page.waitForTimeout(2000);
  await isAlive("right after nag click");
  await safeShot("2-click-attempt-0.png");
}

await page.waitForTimeout(3000);
await isAlive("before after-attempts screenshot");
await safeShot("3-after-close-attempts.png");

const winInfoAfter = await page.evaluate(() =>
  [...document.querySelectorAll('.yore-window[app="wine"]')].map((w) => ({
    name: w.getAttribute("name"),
    label: w.getAttribute("label"),
    minimized: w.classList.contains("minimized"),
    active: w.classList.contains("active"),
    rect: w.getBoundingClientRect(),
  })),
);
console.log("windows after:", JSON.stringify(winInfoAfter, null, 2));
await writeFile(`${OUT}/windows-after.json`, JSON.stringify(winInfoAfter, null, 2));

// Now poke the main window: click into it, type, and screenshot — this is
// the actual "unresponsive" test.
const mainRect = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="wine"]')].filter(
    (w) => !w.classList.contains("minimized"),
  );
  wins.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return rb.width * rb.height - ra.width * ra.height;
  });
  const main = wins[0];
  const c = main?.$root?.querySelector("canvas");
  return c ? c.getBoundingClientRect() : null;
});
console.log("main window rect for interaction test:", JSON.stringify(mainRect));

// ── MIRC_CONNECT=1: drive a REAL connect to the Buzz IRC proxy ────────────
// The plumbing exists (buzz manifest listens :6667/irc, vnet DNS answers the
// buzz.internal zone with the gateway, mIRC is seeded at irc.buzz.internal),
// but nothing exercised it end to end — mIRC 6.35 does not auto-connect, so
// every prior run sat at "Status: not connected" having never tried.
//
// The load-bearing assertion is the NET BRIDGE ROUND COUNT, not pixels: the
// guest repaints on the order of seconds here, so a screenshot right after the
// command proves nothing, while `go[net]` climbing means the guest really
// pushed a socket call through to the host.
function lastNetRounds() {
  for (let i = logs.length - 1; i >= 0; i--) {
    const m = /go\[wm=\d+ net=(\d+)/.exec(logs[i]);
    if (m) return Number(m[1]);
  }
  return -1;
}

// Dismiss pc's "route off-LAN traffic through a relay?" prompt if it's up.
// mIRC checks www.mirc.com at startup, so this fires on its own and is modal
// enough to swallow the toolbar click below. Returns the destination it named,
// which is the interesting part: a prompt naming irc.buzz.internal would mean
// the guest STILL isn't resolving the internal zone.
async function dismissRelayPrompt(tag) {
  return await page.evaluate((t) => {
    const dlgs = [...document.querySelectorAll("dialog.yore-dialog, .yore-dialog")];
    for (const d of dlgs) {
      const text = d.textContent || "";
      if (!/reach the internet|off-LAN/i.test(text)) continue;
      const dest = /internet \(([^)]+)\)/.exec(text)?.[1] ?? "?";
      const btn = [...d.querySelectorAll("button")].find((b) =>
        /not now/i.test(b.textContent || ""),
      );
      btn?.click();
      return `${t}: dismissed relay prompt for ${dest}`;
    }
    return null;
  }, tag);
}

if (process.env.MIRC_CONNECT === "1" && mainRect) {
  const netBefore = lastNetRounds();
  console.log(`CONNECT: net rounds before = ${netBefore}`);
  await isAlive("before connect");

  const pre = await dismissRelayPrompt("CONNECT/pre");
  if (pre) console.log(pre);
  await page.waitForTimeout(1000);

  // Click mIRC's "Connect to server" toolbar button (the lightning bolt, first
  // icon) rather than typing `/server`: it connects to the ALREADY-CONFIGURED
  // server, which the switchbar + Status title both show as irc.buzz.internal.
  //
  // STATUS: NEITHER INPUT ROUTE ACTUATES mIRC YET — this phase does not prove
  // anything about the Buzz proxy, and a passing "net climbed" line here must
  // NOT be read as a connection (mIRC's own www.mirc.com startup check moves
  // that counter; it fooled me once). Measured, so don't re-derive it:
  //   * Typing: the host delivers the keystrokes (93 events incl. Enter, to the
  //     mIRC FRAME hwnd) but they never land in the MDI child's command line —
  //     the line stays empty and no `* Connecting to…` is ever printed.
  //   * This click: delivered at the verified-correct pixel (the first toolbar
  //     icon really is the lightning bolt, checked at 3x zoom) — the bridge logs
  //     `send down/up hwnd=<frame> x=188 y=119 abs=1 btn=0` — and mIRC ignores
  //     it. Untested hunch: the frame may need an activating click first (the
  //     nag's Continue worked, but that window already had focus).
  // The robust fix is probably to stop puppeteering the UI and seed mIRC's
  // config to auto-connect, which is deterministic and focus-independent.
  // Offsets are measured from the mIRC frame origin off the boot screenshot.
  const btn = { x: mainRect.x + 28, y: mainRect.y + 62 };
  console.log(`CONNECT: clicking the Connect toolbar button at ${JSON.stringify(btn)}`);
  await page.mouse.click(btn.x, btn.y);
  await page.waitForTimeout(2000);
  await safeShot("6-connect-clicked.png");

  // Poll for the full window rather than breaking on the first round: a TCP
  // connect plus the IRC handshake is many rounds, and the guest is slow here.
  // A relay prompt naming irc.buzz.internal during this window is the smoking
  // gun that the guest still isn't resolving the internal zone.
  let netAfter = netBefore;
  let firstClimbAt = -1;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(3000);
    const seen = await dismissRelayPrompt("CONNECT/poll");
    if (seen) console.log(seen);
    netAfter = lastNetRounds();
    if (firstClimbAt < 0 && netAfter > netBefore) {
      firstClimbAt = (i + 1) * 3;
      console.log(`CONNECT: net rounds first climbed ${netBefore} → ${netAfter} at ~${firstClimbAt}s`);
    }
  }
  console.log(
    netAfter > netBefore
      ? `CONNECT RESULT: net ${netBefore} → ${netAfter} (first climb ~${firstClimbAt}s) — READ THE SCREENSHOT for whether a session actually established`
      : `CONNECT RESULT: NO net activity (still ${netAfter}) — the guest never issued a socket call`,
  );
  await isAlive("after connect");
  await safeShot("7-after-connect.png");
}

if (mainRect) {
  // Click the mIRC status window's command-line edit — measured off
  // screenshot 3, the caret sits at ~76% down the main canvas, left-aligned.
  await isAlive("before main-window click");
  await page.mouse.click(mainRect.x + mainRect.width * 0.2, mainRect.y + mainRect.height * 0.76);
  await page.waitForTimeout(500);
  await page.keyboard.type("hello");
  await page.waitForTimeout(1000);
  await isAlive("after main-window click+type");
  await safeShot("4-main-window-click-type.png");

  // Also try clicking the File menu area (top-left, below the pc titlebar).
  await page.mouse.click(mainRect.x + 10, mainRect.y + 8);
  await page.waitForTimeout(1000);
  await isAlive("after menu click");
  await safeShot("5-main-window-menu-click.png");
}

await writeFile(`${OUT}/logs-final.txt`, logs.join("\n"));

try {
  if (process.env.MIRC_NO_TRACE !== "1") await browser.stopTracing();
} catch {
  /* tracing may have died with the page — the log is still the primary output */
}
console.log("DONE.");
clearInterval(statusPollTimer);
await browser.close();
