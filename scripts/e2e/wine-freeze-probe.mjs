// wine-freeze-probe.mjs — measure desktop freezes under BoxedWine objectively,
// and say WHICH SIDE caused each one (#859).
//
// This replaces "run the nag repro and eyeball the emulator's own log lines".
// It boots mIRC, drives it through the REAL host->guest input path (Playwright
// mouse/keyboard on the guest window — never PostMessage, so the input pipeline
// stays under test), and cross-references two independent liveness signals:
//
//   HOST  js/apps/wine/freeze-watch.ts — a 100ms main-thread heartbeat. Its
//         lateness IS the user-visible freeze, on any GPU, with no
//         interpretation. It also samples the /dev/yorewm turn word, so it knows
//         whether the guest was parked waiting on us across each stall.
//   GUEST scripts/e2e/guest-probe/wineprobe.exe — runs INSIDE the VM and
//         reports SendMessageTimeout(WM_NULL) latency against mIRC's window,
//         which is literally how Windows defines "Not Responding", stamped
//         with the GUEST's own clock.
//
// The guest clock is what makes the correlation honest: console output crosses
// through the page's main thread, so during a host stall every guest line
// queues and lands in one burst afterwards. Host-side arrival times therefore
// CANNOT distinguish "the guest kept running" from "the guest froze too" —
// evenly spaced guest ticks across the stall can.
//
// CONTROL RUN (--control) does the same probing with NO guest at all, which is
// how we tell "pc has a bug" from "this sandbox's software rasterizer is slow".
// A conclusion drawn without a control is exactly how #859 shipped a wrong fix:
// residual stalls were waved off as the environment's floor with nothing
// measuring that floor. Run both.
//
// Usage:
//   node scripts/e2e/wine-freeze-probe.mjs [baseUrl] [--control] [--seconds=N]
//   BOXEDWINE_FS_ISO=/tmp/boxedwine-cache/boxedwine-fs.iso
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { extractProbeLines } from "./lib/deansi.mjs";

const args = process.argv.slice(2);
const BASE = args.find((a) => a.startsWith("http")) || "http://127.0.0.1:8000";
const CONTROL = args.includes("--control");
// --no-probe launches mIRC through the SAME vendored-zip path the app itself
// uses (demoId "mirc"), giving up guest-side telemetry in exchange for a
// known-good boot. Use it when the in-guest probe can't start the target —
// the host heartbeat alone still answers "is the desktop freezing".
const NO_PROBE = args.includes("--no-probe");
// --skip-upload: the A/B twin. Everything runs identically except the
// GPU-touching putImageData, so a stall that survives it is NOT the upload.
const SKIP_UPLOAD = args.includes("--skip-upload");
const SECONDS = Number((args.find((a) => a.startsWith("--seconds=")) || "").split("=")[1] || 180);
const TAG = (CONTROL ? "control" : NO_PROBE ? "mirc" : "run") + (SKIP_UPLOAD ? "-noupload" : "");
const OUT = "/tmp/wine-freeze-probe";
const REPO = new URL("../..", import.meta.url).pathname;
await mkdir(OUT, { recursive: true });

// ── guest payload: mIRC's files + the in-guest probe, side by side ─────────
// openExe on wineprobe.exe takes the generic path (gatherSiblings +
// buildAppZipFromSiblings), so both land in C:\files and the probe
// CreateProcess()es mirc.exe from there. Nothing in shipped code knows.
let payload = [];
if (!CONTROL && !NO_PROBE) {
  const stage = join(OUT, "stage");
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  execFileSync("unzip", ["-q", join(REPO, "vendor/boxedwine/mirc.zip"), "-d", stage]);
  execFileSync("cp", [join(REPO, "scripts/e2e/guest-probe/dist/wineprobe.exe"), stage]);
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
    );
  payload = walk(stage).map((p) => ({
    rel: relative(stage, p).split("\\").join("/"),
    b64: readFileSync(p).toString("base64"),
    size: statSync(p).size,
  }));
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(120000);

const logs = [];
/** Guest pump samples: { guestMs, pumpMs, ok, atHost } */
const pump = [];
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  for (const line of extractProbeLines([t])) {
    const mm = /^PUMP t=(\d+) hwnd=\S+ wm_null_ok=(\d) ms=(\d+)/.exec(line);
    if (mm) {
      pump.push({
        guestMs: Number(mm[1]),
        ok: mm[2] === "1",
        pumpMs: Number(mm[3]),
        atHost: Date.now(),
      });
    } else if (/^(START|LAUNCH|MAINWIN|FATAL|DONE)/.test(line)) {
      console.log("  guest: " + line);
    }
  }
  if (/\[bw-freeze\]|\[bw-yorewm\] SLOW|round PENDING/.test(t)) console.log("  " + t.slice(0, 200));
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

await page.goto(`${BASE}/?user=freeze-probe&mocknet=1&saver=0`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
// Every number below is relative to this environment — record it, don't assume.
const env = await page.evaluate(() => {
  const c = document.createElement("canvas");
  const gl = c.getContext("webgl");
  const dbg = gl && gl.getExtension("WEBGL_debug_renderer_info");
  return {
    renderer: dbg && gl ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "unknown",
    cores: navigator.hardwareConcurrency,
    dpr: devicePixelRatio,
  };
});
console.log("ENV", JSON.stringify(env));

await page.evaluate(async (skipUpload) => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.wine.bwBootTimeoutMs", "480000");
  localStorage.setItem("yore.wine.freezeWatch", "1");
  if (skipUpload) localStorage.setItem("yore.wine.skipBlitUpload", "1");
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
}, SKIP_UPLOAD);
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 60000,
});
await page.waitForSelector("#yore-taskbar", { timeout: 60000 });

if (CONTROL) {
  // No guest to watch — install the same heartbeat standalone so the metric is
  // identical and the two runs are directly comparable.
  await page.evaluate(() => {
    const recs = [];
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      if (now - last > 500) {
        recs.push({
          at: Date.now(),
          stallMs: Math.round(now - last - 100),
          verdict: "control",
          delta: { writes: 0, reads: 0, polls: 0 },
          turnHeldBefore: false,
        });
      }
      last = now;
    }, 100);
    globalThis.yoreFreezeWatch = { records: () => recs.slice() };
  });
} else {
  const ISO_PATH = process.env.BOXEDWINE_FS_ISO || "/tmp/boxedwine-cache/boxedwine-fs.iso";
  const isoStat = await stat(ISO_PATH);
  const h = createHash("sha256");
  await new Promise((res, rej) => {
    createReadStream(ISO_PATH)
      .on("data", (c) => h.update(c))
      .on("error", rej)
      .on("end", res);
  });
  const isoMeta = { bytes: isoStat.size, sha256: h.digest("hex") };
  const SERVED_REL = "vendor/boxedwine/Wine-11.0-wineyore.zip";
  const servedPath = join(REPO, SERVED_REL);
  let ok = false;
  try {
    const s = await stat(servedPath);
    ok = s.size === isoMeta.bytes && realpathSync(servedPath) === realpathSync(ISO_PATH);
  } catch {
    ok = false;
  }
  if (!ok) {
    await rm(servedPath, { force: true });
    await symlink(resolve(ISO_PATH), servedPath);
  }
  await page.route(
    "https://pc-previews.eric-c6b.workers.dev/packages/boxedwine-fs/latest.json",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: {
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
        },
        body: JSON.stringify({
          version: 1,
          image: {
            url: `${BASE.replace(/\/$/, "")}/${SERVED_REL}`,
            bytes: isoMeta.bytes,
            sha256: isoMeta.sha256,
          },
        }),
      }),
  );

  const openPromise = page.evaluate(
    async ({ files, noProbe }) => {
      for (const w of document.querySelectorAll(".yore-window")) {
        const app = w.getAttribute("app") || "";
        if (app === "stickies" || app === "tips")
          w.querySelector(".yore-close,.yore-close")?.click();
      }
      const vfs = await import("/sdk/system/files.ts");
      const dir = noProbe
        ? "/Home/Library/Wine/Programs/mirc"
        : "/Home/Library/Wine/Programs/freezeprobe";
      for (const d of ["/Home/Library", "/Home/Library/Wine", "/Home/Library/Wine/Programs", dir]) {
        try {
          await vfs.mkdir(d);
        } catch {
          /* exists */
        }
      }
      const subdirs = new Set();
      for (const f of files) {
        const cut = f.rel.lastIndexOf("/");
        if (cut > 0) subdirs.add(f.rel.slice(0, cut));
      }
      for (const s of [...subdirs].sort()) {
        try {
          await vfs.mkdir(`${dir}/${s}`);
        } catch {
          /* exists */
        }
      }
      const wine = await (await import("/sdk/system/apps.ts")).loadAppModule("wine");
      if (noProbe) {
        // The vendored-zip fast path: appZip mirc.zip + program mirc.exe, exactly
        // what a user double-clicking mIRC gets.
        await vfs.write(`${dir}/.boxed`, {
          type: "file",
          blob: new Blob([new Uint8Array([0])]),
          mime: "application/octet-stream",
          size: 1,
          origName: ".boxed",
        });
        await wine.openExe(`${dir}/.boxed`, { demoId: "mirc" });
        return;
      }
      for (const f of files) {
        const bin = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
        await vfs.write(`${dir}/${f.rel}`, {
          type: "file",
          blob: new Blob([bin]),
          mime: "application/octet-stream",
          size: bin.length,
          origName: f.rel.slice(f.rel.lastIndexOf("/") + 1),
        });
      }
      await wine.openExe(`${dir}/wineprobe.exe`, { args: "--settle=300000" });
    },
    { files: payload, noProbe: NO_PROBE },
  );

  const clickNext = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const clicked = await page.evaluate(() => {
        const win = document.querySelector('.yore-window[app="installer"]');
        if (!win || win.classList.contains("minimized")) return false;
        const btn =
          win.querySelector('button[aria-label="Installer next"]') ||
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
  };
  console.log("Waiting for Wine FS Setup…");
  await clickNext(180000);
  await clickNext(600000);
  await openPromise.catch((e) => console.log("openExe error:", e.message));

  console.log("Waiting for guest windows…");
  const deadline = Date.now() + 480000;
  let count = 0;
  let firstWindowAt = 0;
  while (Date.now() < deadline) {
    count = await page.evaluate(() => document.querySelectorAll('.yore-window[app="wine"]').length);
    if (count >= 1 && !firstWindowAt) firstWindowAt = Date.now();
    // Guest telemetry is a bonus, not a gate: if the in-guest probe died the
    // host-side heartbeat still measures the freezes, and blocking on pump
    // samples that will never arrive just burns the whole run's budget.
    if (
      count >= (NO_PROBE ? 2 : 1) &&
      (NO_PROBE || pump.length > 0 || Date.now() - firstWindowAt > 60000)
    )
      break;
    await page.waitForTimeout(2000);
  }
  console.log(`wine windows: ${count}, guest pump samples so far: ${pump.length}`);
}

// ── scenarios, driven through the REAL input path ─────────────────────────
// Coordinates come from the live guest window rect, never constants, so a
// different size or placement can't silently turn every click into a miss.
async function guestRects() {
  return page.evaluate(() =>
    [...document.querySelectorAll('.yore-window[app="wine"]')]
      .filter((w) => !w.classList.contains("minimized"))
      .map((w) => {
        const r = w.getBoundingClientRect();
        return {
          name: w.getAttribute("name"),
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
        };
      }),
  );
}
const biggest = (rs) => rs.slice().sort((a, b) => b.w * b.h - a.w * a.h)[0] || null;

const steps = [];
const readRecords = () => page.evaluate(() => globalThis.yoreFreezeWatch?.records?.() ?? []);

async function step(label, fn) {
  const t0 = Date.now();
  const before = (await readRecords()).length;
  try {
    await fn();
  } catch (e) {
    console.log(`  step ${label} error: ${e.message}`);
  }
  await page.waitForTimeout(2500);
  const all = await readRecords();
  const fresh = all.slice(before);
  const worst = fresh.reduce((m, r) => Math.max(m, r.stallMs), 0);
  steps.push({ label, ms: Date.now() - t0, freezes: fresh });
  console.log(
    `STEP ${label.padEnd(16)} ${String(Date.now() - t0).padStart(6)}ms  ` +
      `freezes=${fresh.length} worst=${worst}ms` +
      (fresh.length ? `  [${[...new Set(fresh.map((f) => f.verdict))].join(",")}]` : ""),
  );
}

if (!CONTROL) {
  const rects = await guestRects();
  console.log("guest windows:", JSON.stringify(rects));
  const main = biggest(rects);
  if (main) {
    await step("nag-close", async () => {
      const rs = await guestRects();
      const nag = rs.filter((r) => r !== biggest(rs)).sort((a, b) => a.w * a.h - b.w * b.h)[0];
      if (nag) await page.mouse.click(nag.x + nag.w * 0.78, nag.y + nag.h * 0.93);
    });
    await step("menu-open", async () => {
      const r = biggest(await guestRects());
      if (r) await page.mouse.click(r.x + 24, r.y + 40);
    });
    await step("menu-dismiss", () => page.keyboard.press("Escape"));
    await step("type-input", async () => {
      const r = biggest(await guestRects());
      if (r) {
        await page.mouse.click(r.x + r.w / 2, r.y + r.h - 24);
        await page.keyboard.type("hello freeze probe", { delay: 40 });
      }
    });
    await step("window-drag", async () => {
      const r = biggest(await guestRects());
      if (r) {
        await page.mouse.move(r.x + r.w / 2, r.y + 8);
        await page.mouse.down();
        for (let i = 0; i < 10; i++) await page.mouse.move(r.x + r.w / 2 + i * 6, r.y + 8 + i * 3);
        await page.mouse.up();
      }
    });
  }
}
await step("idle-soak", () => page.waitForTimeout(SECONDS * 1000));

// ── correlate host stalls with guest liveness ─────────────────────────────
// A guest tick INSIDE the stall window (by the guest's own clock) proves the
// VM kept running while the desktop was dead — i.e. the host is at fault, and
// no amount of emulator-side theorising can survive that.
const records = await readRecords();
function guestDuring(rec) {
  // Map the stall onto the guest clock via the nearest sample either side.
  const endHost = rec.at;
  const startHost = rec.at - rec.stallMs;
  const before = pump.filter((p) => p.atHost <= startHost).pop();
  const after = pump.find((p) => p.atHost >= endHost);
  if (!before || !after) return null;
  const guestElapsed = after.guestMs - before.guestMs;
  const ticks = pump.filter((p) => p.guestMs > before.guestMs && p.guestMs < after.guestMs).length;
  return { guestElapsed, ticks, hostStall: rec.stallMs };
}

await page.screenshot({ path: `${OUT}/${TAG}.png` }).catch(() => {});
await writeFile(
  `${OUT}/${TAG}.json`,
  JSON.stringify({ env, control: CONTROL, steps, records, pump }, null, 2),
  "utf8",
);
await writeFile(`${OUT}/${TAG}-console.txt`, logs.join("\n"), "utf8");

const byVerdict = new Map();
let worst = 0;
let total = 0;
for (const r of records) {
  byVerdict.set(r.verdict, (byVerdict.get(r.verdict) || 0) + 1);
  worst = Math.max(worst, r.stallMs);
  total += r.stallMs;
}
console.log(`\n=============== ${CONTROL ? "CONTROL" : "BOXEDWINE"} ===============`);
console.log(`renderer   : ${env.renderer}`);
console.log(`freezes    : ${records.length}   worst=${worst}ms   total=${Math.round(total)}ms`);
for (const [v, n] of [...byVerdict].sort((a, b) => b[1] - a[1])) {
  console.log(`   ${String(n).padStart(4)}  ${v}`);
}
console.log(`>=1s       : ${records.filter((r) => r.stallMs >= 1000).length}`);
if (pump.length) {
  const pm = pump.map((p) => p.pumpMs).sort((a, b) => a - b);
  console.log(
    `guest pump : ${pump.length} samples, median=${pm[pm.length >> 1]}ms max=${pm[pm.length - 1]}ms` +
      ` (SendMessageTimeout WM_NULL — Windows' own "Not Responding" test)`,
  );
  const big = records.filter((r) => r.stallMs >= 1000).slice(0, 10);
  for (const r of big) {
    const g = guestDuring(r);
    console.log(
      `  stall ${String(r.stallMs).padStart(6)}ms ${r.verdict.padEnd(20)}` +
        (g
          ? ` guest advanced ${g.guestElapsed}ms across it (${g.ticks} ticks) → ` +
            (g.guestElapsed > r.stallMs * 0.5
              ? "GUEST WAS ALIVE, host stalled"
              : "guest stalled too")
          : " (no guest samples bracketing it)"),
    );
  }
}
console.log(`artifacts  : ${OUT}/${TAG}.json`);

await browser.close();
