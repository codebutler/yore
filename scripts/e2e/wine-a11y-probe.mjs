// wine-a11y-probe.mjs — settle ONE question empirically: under BoxedWine's
// Wine 11.0, does MSAA give a harness item-level access to a real Win32 app's
// UI (menu entries, list/tree items — none of which are HWNDs), or does it
// degrade to window-level nodes?
//
// The answer decides how the #859 freeze harness targets things: MSAA names +
// accLocation rects, or guessed pixel offsets. Wine implements most of oleacc
// but CreateStdAccessibleProxy is documented as a stub, so the standard-control
// proxies — exactly the part that turns a LISTBOX into enumerable items — are
// the open question. Assumption is not evidence; this runs it.
//
// The probe itself is scripts/e2e/guest-probe/wineprobe.c (build.sh). It ships
// into the guest as ordinary app-zip siblings via the GENERIC openExe path — no
// registry entry, no emulator change, nothing in shipped code knows it exists.
// It only OBSERVES; the harness actuates through the real host->guest input
// path so that path stays under test (.claude/rules/wine.md).
//
// Usage: node scripts/e2e/wine-a11y-probe.mjs [baseUrl]
//   BOXEDWINE_FS_ISO=/tmp/boxedwine-cache/boxedwine-fs.iso  (local FS disc)
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { extractProbeLines } from "./lib/deansi.mjs";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/wine-a11y-probe";
await mkdir(OUT, { recursive: true });

const REPO = new URL("../..", import.meta.url).pathname;
const PROBE_EXE = join(REPO, "scripts/e2e/guest-probe/dist/wineprobe.exe");
const MIRC_ZIP = join(REPO, "vendor/boxedwine/mirc.zip");

// ── assemble the guest payload: mIRC's files + the probe, side by side ──────
const stage = join(OUT, "stage");
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
execFileSync("unzip", ["-q", MIRC_ZIP, "-d", stage]);
execFileSync("cp", [PROBE_EXE, join(stage, "wineprobe.exe")]);

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const payload = walk(stage).map((p) => ({
  rel: relative(stage, p).split("\\").join("/"),
  b64: readFileSync(p).toString("base64"),
  size: statSync(p).size,
}));
console.log("Guest payload:", payload.map((f) => `${f.rel}(${f.size})`).join(" "));

// ── serve the Wine FS disc from the local cache (same trick as mirc-nag) ────
const ISO_PATH = process.env.BOXEDWINE_FS_ISO || "/tmp/boxedwine-cache/boxedwine-fs.iso";
const isoStat = await stat(ISO_PATH);
const isoHash = createHash("sha256");
await new Promise((res, rej) => {
  createReadStream(ISO_PATH)
    .on("data", (c) => isoHash.update(c))
    .on("error", rej)
    .on("end", res);
});
const isoMeta = { bytes: isoStat.size, sha256: isoHash.digest("hex") };
console.log("Local boxedwine-fs ISO:", ISO_PATH, isoMeta.bytes);

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(120000);

const SERVED_REL = "vendor/boxedwine/Wine-11.0-wineyore.zip";
const servedPath = join(REPO, SERVED_REL);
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
  console.log(`Linked ${SERVED_REL} → ${resolve(ISO_PATH)}`);
}
const localUrl = `${BASE.replace(/\/$/, "")}/${SERVED_REL}`;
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
        image: { url: localUrl, bytes: isoMeta.bytes, sha256: isoMeta.sha256 },
      }),
    }),
);

// ── console capture ────────────────────────────────────────────────────────
const allLogs = [];
const probeLines = [];
let sawDone = false;
page.on("console", (m) => {
  const t = m.text();
  allLogs.push(t);
  // The guest's stdout arrives through emscripten Module.print → worker log,
  // ONE CHARACTER PER ESCAPE PAIR — a plain indexOf("PROBE|") matches nothing.
  // See lib/deansi.mjs; this exact blindness reported "0 probe lines" for a
  // full run while the probe was working fine.
  for (const line of extractProbeLines([t])) {
    probeLines.push(line);
    if (probeLines.length <= 400) console.log("  " + line);
    if (line.startsWith("DONE ")) sawDone = true;
  }
});
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));

async function clickSetupNext(timeoutMs) {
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
}

await page.goto(`${BASE}/?user=a11y-probe&mocknet=1&saver=0`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.evaluate(async () => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.wine.bwBootTimeoutMs", "480000");
  await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 });
await page.waitForSelector("#yore-taskbar", { timeout: 60000 });

// ── stage the payload into the VFS, then launch the PROBE (not mIRC) ───────
// openExe on wineprobe.exe takes the generic path: gatherSiblings picks up
// every file in the folder (mIRC included) and buildAppZipFromSiblings mounts
// them together as C:\files, with program=wineprobe.exe. The probe then
// CreateProcess()es mirc.exe from that same directory.
const openPromise = page.evaluate(async (files) => {
  for (const w of document.querySelectorAll(".yore-window")) {
    const app = w.getAttribute("app") || "";
    if (app === "stickies" || app === "tips") w.querySelector(".yore-close,.yore-close")?.click();
  }
  const vfs = await import("/sdk/system/files.ts");
  const dir = "/Home/Library/Wine/Programs/a11yprobe";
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
  const wine = await (await import("/sdk/system/apps.ts")).loadAppModule("wine");
  await wine.openExe(`${dir}/wineprobe.exe`, {});
}, payload);

console.log("Waiting for BoxedWine Wine FS Setup…");
if (!(await clickSetupNext(180000))) console.log("WARN: no Components Next (already installed?)");
if (!(await clickSetupNext(600000))) console.log("WARN: no Finish click");
await openPromise.catch((e) => console.log("openExe error:", e.message));

// ── wait for the probe to finish its dump ──────────────────────────────────
console.log("Waiting for probe output…");
const deadline = Date.now() + 15 * 60 * 1000;
while (Date.now() < deadline && !sawDone) {
  await page.waitForTimeout(2000);
}

await page.screenshot({ path: `${OUT}/screen.png` }).catch(() => {});
await writeFile(`${OUT}/probe.txt`, probeLines.join("\n"), "utf8");
await writeFile(`${OUT}/console.txt`, allLogs.join("\n"), "utf8");

// ── verdict ────────────────────────────────────────────────────────────────
const acc = probeLines.filter((l) => l.startsWith("ACC "));
const roots = probeLines.filter((l) => l.startsWith("ACCROOT "));
const failures = probeLines.filter((l) => l.includes("FAILED"));
const menus = probeLines.filter((l) => l.startsWith("MENU "));
const hwnds = probeLines.filter((l) => l.startsWith("HWND "));
const roleCounts = new Map();
for (const l of acc) {
  const m = /role="([^"]*)"/.exec(l);
  if (m) roleCounts.set(m[1], (roleCounts.get(m[1]) || 0) + 1);
}
const named = acc.filter((l) => {
  const m = /name="([^"]*)"/.exec(l);
  return m && m[1].length > 0;
});

console.log("\n================ VERDICT ================");
console.log(
  `probe lines : ${probeLines.length}${sawDone ? "" : "  (NO 'DONE' — probe incomplete)"}`,
);
console.log(`HWND nodes  : ${hwnds.length}`);
console.log(`menu items  : ${menus.length}`);
console.log(
  `MSAA roots  : ${roots.length}  (${roots.filter((l) => /hr=0x0\b/.test(l)).length} ok)`,
);
console.log(`MSAA nodes  : ${acc.length}  (${named.length} with a name)`);
console.log(`failures    : ${failures.length}`);
if (roleCounts.size) {
  console.log("roles       :");
  for (const [r, n] of [...roleCounts].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
    console.log(`   ${String(n).padStart(4)}  ${r}`);
  }
}
const itemish = [...roleCounts].filter(([r]) =>
  /menu item|list item|outline item|page tab|push button|check box|radio/i.test(r),
);
// A verdict from an empty run is the vacuous-truth trap: "no item-level roles
// found" reads identically whether Wine lacks them or the harness never saw a
// single line. Say WHICH.
if (!probeLines.length) {
  console.log("\nNO DATA — the probe produced no output; verdict withheld.");
} else if (itemish.length) {
  console.log(
    `\nMSAA gives ITEM-LEVEL access (${itemish.map(([r, n]) => `${r}×${n}`).join(", ")}) → target by name.`,
  );
} else {
  console.log(
    "\nNo item-level MSAA roles found → Wine's oleacc std proxies don't cover this;\n" +
      "target via the HWND tree instead (which this run DID enumerate).",
  );
}
console.log(`\nArtifacts: ${OUT}/probe.txt  ${OUT}/console.txt  ${OUT}/screen.png`);

await browser.close();
process.exit(sawDone ? 0 : 1);
