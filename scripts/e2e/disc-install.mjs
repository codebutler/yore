// scripts/e2e/disc-install.mjs
// Usage: node scripts/e2e/disc-install.mjs http://localhost:8099
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://localhost:8099";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${BASE}/?user=Tester&saver=0&welcome=0`, { waitUntil: "networkidle" });
// Network idle is not boot: under load the page can go quiet before the
// shell has registered the app table (boot's first step, before the taskbar
// mounts), and openApp then throws "Unknown app". The taskbar is the signal.
await page.locator("#yore-taskbar").waitFor({ state: "attached", timeout: 60000 });
await page.evaluate(() => localStorage.setItem("yore.boot.mobileWarningDismissed", "1"));

// 1. Install via installCore against the same-origin fixture, with a fake UI
//    (the wizard window is screenshotted separately in step 3).
const result = await page.evaluate(async (base) => {
  const { installCore } = await import("/sdk/system/packages/internal/install.ts");
  const { verifyBytes, sha256Hex } = await import("/sdk/system/packages/internal/verify.ts");
  const vfs = await import("/sdk/system/files.ts");
  const { mountIso, ejectIso } = await import("/sdk/system/files/internal/iso-mount.ts");

  // Compute the fixture's real hash so the entry matches what we serve.
  const buf = new Uint8Array(
    await (await fetch(base + "/test-fixtures/sample-disc.iso")).arrayBuffer(),
  );
  const sha = await sha256Hex(buf);
  const entry = {
    pkgId: "sample",
    title: "Sample Disc",
    isoName: "sample.iso",
    url: base + "/test-fixtures/sample-disc.iso",
    bytes: buf.length,
    sha256: sha,
    version: 1,
    volumeName: "Sample Disc",
  };

  let fetches = 0;
  const countingFetch = (...a) => {
    fetches++;
    return fetch(...a);
  };
  const recordingUi = {
    // installCore now always shows a single-row Choose Components page; the lone
    // component is required, so simulate Next with it checked.
    async chooseComponents(o) {
      return o.components.map((c) => c.pkgId);
    },
    begin: () => ({ signal: new AbortController().signal }),
    progress: () => {},
    async fail() {
      return "cancel";
    },
    async confirmUpdate() {
      return "update";
    },
    async finish() {},
  };
  const mkdirp = async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
    }
  };
  const deps = {
    stat: vfs.stat,
    mkdirp,
    write: vfs.write,
    mountIso,
    verify: verifyBytes,
    ui: recordingUi,
    fetchImpl: countingFetch,
  };

  const mountPath = await installCore(entry, deps);
  const readme = await (await vfs.readBlob(mountPath + "/README.txt")).text();
  const isoStat = await vfs.stat("/Home/Library/Discs/sample.iso");
  const firstFetches = fetches;

  // 2. Re-insert: second call must not fetch (file present, version matches).
  await installCore(entry, deps);
  const secondFetches = fetches;

  // 3. Eject: disc leaves /Discs, .iso persists.
  ejectIso(mountPath);
  const afterEjectMount = await vfs.stat(mountPath);
  const afterEjectFile = await vfs.stat("/Home/Library/Discs/sample.iso");

  // 4. Uninstall must be permitted through the shell (carve-out).
  const deletable = vfs.isUserReadOnly("/Home/Library/Discs/sample.iso") === false;

  return {
    mountPath,
    readmeHead: readme.slice(0, 11),
    hasIso: !!isoStat,
    firstFetches,
    secondFetches,
    ejectedMount: !afterEjectMount,
    isoStillThere: !!afterEjectFile,
    deletable,
  };
}, BASE);

console.log(JSON.stringify(result, null, 2));

const checks = [
  ["mounted at /Discs", result.mountPath === "/Discs/Sample Disc"],
  ["README readable", result.readmeHead === "SAMPLE DISC"],
  ["iso persisted", result.hasIso === true],
  ["install fetched once", result.firstFetches === 1],
  ["re-insert did not fetch", result.secondFetches === result.firstFetches],
  ["eject removed mount", result.ejectedMount === true],
  ["iso survives eject", result.isoStillThere === true],
  ["uninstall permitted", result.deletable === true],
  ["no page errors", errors.length === 0],
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log(ok ? "PASS" : "FAIL", name);
  if (!ok) failed++;
}
if (errors.length) console.log("page errors:", errors);

await browser.close();
process.exit(failed ? 1 : 0);
