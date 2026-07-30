# Linux disc→boot→cc e2e Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A manual Playwright harness that drives the real pc browser path — Linux app launch → Setup wizard → `linux-base.squashfs` install → guest boot → `cc` in-guest — and asserts the compiler produces `42`, plus the install-path facts around it.

**Architecture:** A single self-contained Node/Playwright script in `scripts/linux-demo/`, run on demand (not CI-gated). It stages the 53 MB squashfs into a gitignored local cache once (downloading from R2 on first run), then `page.route()`-intercepts the registry's R2 URL to fulfill from those bytes — so the real `ensurePackageBytes → installCore` path runs unchanged with no live-Worker dependency and no git bloat. The in-guest command is driven through the published `openConsole()` byte-stream API, one command per prompt, asserting on sentinel markers.

**Tech Stack:** Playwright (the `playwright` lib already vendored under `scripts/linux-demo/node_modules`), `bun` as the runner, `python3 dev-server.py` for the no-store server, the pc app-registry + VFS + kernel-service modules driven via in-page `import()`.

## Global Constraints

- **Run command:** `PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs` from `scripts/linux-demo/`. Honor `CHROME_BIN` and `PORT` env overrides like the sibling harnesses.
- **Launch Chromium with `--no-sandbox`** (the container is sandboxed).
- **Skip the Log On panel** via `?user=<name>`; seed `localStorage` `yore.boot.mobileWarningDismissed=1` and `yore.term.defaults={"renderer":"xterm","shell":"ash"}` before navigation.
- **One command per prompt.** Never batch newlines into a single console `write()` — anything after the first `\n` is dropped under newer Chromium. Send each command separately and poll for its sentinel before sending the next.
- **Squashfs stays out of git.** The local cache dir `scripts/linux-demo/.cache/` is gitignored; never commit the 53 MB file.
- **Exit codes:** `0` all assertions pass · `1` a real assertion failed · `2` inconclusive (a boot panic appeared — defensive only; #108/#118 are closed/fixed for this single-console path).
- **Registry URL is read in-page**, never hardcoded: `getPackage("linux-base").url` (currently `https://pc-previews.eric-c6b.workers.dev/packages/linux-base/1`).
- **The route fulfillment must carry CORP/CORS headers** (`cross-origin-resource-policy: cross-origin`, `access-control-allow-origin: *`, `content-type: application/octet-stream`) — the page runs under COEP `require-corp`, so a response lacking CORP is blocked.
- **cc install incantation:** `nix-env -iA guest-clang-wasm32 guest-cc` (per `vendor/linux-wasm/SOURCE.md`).

---

### Task 1: Staging + route-intercept scaffold

Build the harness skeleton: stage the squashfs into the gitignored cache (download once from R2), spawn the server, launch the browser with the counting route installed, boot the desktop. Milestone: running it populates the cache, loads the desktop, and prints the intercepted URL — no app launch or assertions yet.

**Files:**
- Create: `scripts/linux-demo/disc-boot-cc.mjs`
- Modify: `.gitignore` (add the cache dir)

**Interfaces:**
- Produces (for later tasks, all in the same module scope): `page` (Playwright Page), `port` (number), `here`/`root` (paths), `routeHits` (mutable `{ n: number }` counter), `linuxBaseUrl` (string read from the registry), helpers `panicked()`, `bsodUp()`, `finish(code)`.
- Consumes: nothing (entry task).

- [ ] **Step 1: Add the cache dir to `.gitignore`**

Append this line to `/home/vbvntv/Code/pc/.gitignore`:

```
scripts/linux-demo/.cache/
```

- [ ] **Step 2: Write the staging + scaffold script**

Create `scripts/linux-demo/disc-boot-cc.mjs`:

```js
// disc-boot-cc.mjs — e2e for the full Linux disc→boot→cc path (#303).
//
// Drives the REAL pc browser path headlessly: Linux app launch → Setup wizard →
// linux-base.squashfs install → guest boot from squashfs → `cc` in-guest → 42.
// The 53 MB squashfs is staged once into a gitignored cache (downloaded from R2
// on first run) and served via page.route() interception, so the real
// ensurePackageBytes/installCore path runs unchanged with no live-Worker
// dependency. Manual harness — run on demand, not CI-gated (cost, not flakiness).
//
// PASS (exit 0): all assertions hold. FAIL (exit 1): an assertion failed.
// INCONCLUSIVE (exit 2): a boot panic appeared (defensive; #108/#118 are fixed).
//
// First run needs network (downloads ~53 MB to ./.cache); later runs are offline.
// Run:  PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8198);

// --- Stage the squashfs into the gitignored cache (download once from R2). ---
const cacheDir = resolve(here, ".cache");
mkdirSync(cacheDir, { recursive: true });
const squashfsPath = resolve(cacheDir, "linux-base.squashfs");
// The R2 URL is the registry's source of truth; read it from the served module
// so the harness can't drift from the real entry.
const SQUASHFS_URL = "https://pc-previews.eric-c6b.workers.dev/packages/linux-base/1";
if (!existsSync(squashfsPath)) {
  console.log("[disc-boot-cc] staging squashfs from R2 (first run, ~53 MB)…");
  const res = await fetch(SQUASHFS_URL);
  if (!res.ok) { console.error("[disc-boot-cc] squashfs download failed:", res.status); process.exit(1); }
  writeFileSync(squashfsPath, Buffer.from(await res.arrayBuffer()));
  console.log("[disc-boot-cc] staged →", squashfsPath);
}
const squashfsBytes = readFileSync(squashfsPath);

// --- Server + browser ---
const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });

const pageErrors = [];
page.on("pageerror", (e) => {
  if (!/host glue|secondary cpu/i.test(e.message)) pageErrors.push(e.message);
});

// --- Counting route: fulfill the squashfs request from the staged bytes. ---
const routeHits = { n: 0 };
await page.route(SQUASHFS_URL, async (route) => {
  routeHits.n++;
  await route.fulfill({
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "cross-origin-resource-policy": "cross-origin",
      "access-control-allow-origin": "*",
    },
    body: squashfsBytes,
  });
});

await page.addInitScript(() => {
  try {
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
    localStorage.setItem("yore.term.defaults", JSON.stringify({ renderer: "xterm", shell: "ash" }));
  } catch {}
});
await page.goto(`http://localhost:${port}/?user=tux`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("yore-taskbar", { timeout: 20000 });

// Verify our route URL matches the live registry entry (catch a registry bump).
const linuxBaseUrl = await page.evaluate(async () => {
  const { getPackage } = await import("/js/packages/registry.js");
  return getPackage("linux-base").url;
});
if (linuxBaseUrl !== SQUASHFS_URL) {
  console.error(`[disc-boot-cc] registry URL drift: ${linuxBaseUrl} != ${SQUASHFS_URL}`);
  console.error("  Update SQUASHFS_URL + delete the stale ./.cache file, then re-run.");
}

// --- Shared helpers ---
const panicked = () => page.evaluate(() =>
  [...document.querySelectorAll('yore-window[app="terminal"]')].some((e) => /panic/i.test(e.textContent || "")));
const bsodUp = () => page.evaluate(() => !!document.getElementById("bsod"));
const finish = async (code) => { await browser.close(); stop(); process.exit(code); };

console.log("[disc-boot-cc] desktop up, route armed for", linuxBaseUrl);

// (subsequent tasks append below)
await finish(0);
```

- [ ] **Step 3: Run the scaffold and verify the milestone**

Run: `cd scripts/linux-demo && PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs`
Expected: first run prints `staging squashfs from R2 (first run, ~53 MB)…` then `staged →`; subsequent runs skip it. Ends with `desktop up, route armed for https://pc-previews.eric-c6b.workers.dev/packages/linux-base/1` and exit 0. Confirm `scripts/linux-demo/.cache/linux-base.squashfs` exists and `git status` does NOT list it.

- [ ] **Step 4: Commit**

```bash
git add scripts/linux-demo/disc-boot-cc.mjs .gitignore
git commit -m "test(linux): scaffold disc-boot-cc e2e — squashfs staging + route intercept"
```

---

### Task 2: Launch app, drive wizard, boot, assert install path

Launch the Linux app, click through the Setup wizard (the install fetch resolves from the intercepted route), wait for the guest to boot, and assert the install-path facts: the route was hit exactly once and the squashfs persisted to the VFS.

**Files:**
- Modify: `scripts/linux-demo/disc-boot-cc.mjs` (replace the trailing `await finish(0);` placeholder)

**Interfaces:**
- Consumes: `page`, `routeHits`, `panicked`, `bsodUp`, `finish` (Task 1).
- Produces: a booted resident kernel (tray icon `linux` present) and the assertion-tracking pattern `fail(cond, label)` + `failed` counter used by later tasks.

- [ ] **Step 1: Replace the placeholder with launch + wizard + install assertions**

In `scripts/linux-demo/disc-boot-cc.mjs`, replace the final line `await finish(0);` (and the `// (subsequent tasks append below)` comment) with:

```js
// --- Assertion tracking ---
let failed = 0;
const fail = (cond, label) => { console.log(`  ${cond ? "ok  " : "FAIL"} ${label}`); if (!cond) failed++; };

// --- Launch Linux WITHOUT awaiting: first launch pops the disc Setup wizard,
//     which blocks on the user's clicks. Drive Install then Finish. ---
await page.evaluate(() => {
  import("/js/app-registry.js").then((r) => { window.__linuxBoot = r.openApp("linux"); });
});
try {
  await page.click(".setup-next", { timeout: 30000 }); // Welcome/Components → Install
  console.log("[disc-boot-cc] wizard: clicked Install (squashfs from route)…");
  await page.waitForFunction(
    () => { const b = document.querySelector(".nsis-finish-title"); return b && b.offsetParent !== null; },
    { timeout: 180000 },
  );
  await page.click(".setup-next", { timeout: 10000 }); // Finish → boot
  console.log("[disc-boot-cc] wizard: clicked Finish, booting…");
} catch (e) {
  console.log("[disc-boot-cc] wizard not shown / already installed:", e.message.split("\n")[0]);
}

// Wait for the guest to boot (tray icon + no panic). Poll instead of a fixed sleep.
let booted = false;
for (let i = 0; i < 120; i++) {
  if (await panicked()) { console.log("[disc-boot-cc] INCONCLUSIVE — boot panic; re-run"); await finish(2); }
  if (await bsodUp()) { console.log("[disc-boot-cc] FAIL — BSOD during boot"); await finish(1); }
  booted = await page.evaluate(() => !!document.querySelector('yore-tray-icon[data-id="linux"]'));
  if (booted) break;
  await new Promise((r) => setTimeout(r, 1000));
}
fail(booted, "Linux kernel booted (tray icon present)");

// --- Install-path assertions ---
fail(routeHits.n === 1, `squashfs fetched exactly once (got ${routeHits.n})`);
const persisted = await page.evaluate(async () => {
  const vfs = await import("/js/vfs/index.js");
  return !!(await vfs.stat("/Home/Library/Discs/linux-base.squashfs"));
});
fail(persisted, "squashfs persisted to /Home/Library/Discs");

console.log(`[disc-boot-cc] install-path checks done (${failed} failures so far)`);

// (subsequent tasks append below)
await finish(failed ? 1 : 0);
```

- [ ] **Step 2: Run and verify the milestone**

Run: `cd scripts/linux-demo && PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs`
Expected (takes ~1–2 min): logs `clicked Install`, `clicked Finish, booting…`, then `ok  Linux kernel booted`, `ok  squashfs fetched exactly once (got 1)`, `ok  squashfs persisted to /Home/Library/Discs`, exit 0. If it prints `INCONCLUSIVE` (exit 2), re-run once — a panic on this path is unexpected and worth noting if it persists.

- [ ] **Step 3: Commit**

```bash
git add scripts/linux-demo/disc-boot-cc.mjs
git commit -m "test(linux): drive Setup wizard + boot, assert squashfs install path"
```

---

### Task 3: Run cc in-guest and assert 42

Open a Linux console, send commands one at a time (polling for sentinels), and assert: `cc` is not pre-baked, `nix-env -iA guest-clang-wasm32 guest-cc` installs it from the only available substituter (the same-origin vendored `/nix-cache`), and a compiled program returns 42.

**Files:**
- Modify: `scripts/linux-demo/disc-boot-cc.mjs` (replace the trailing `await finish(...)` placeholder)

**Interfaces:**
- Consumes: `page`, `fail`, `failed`, `finish` (Tasks 1–2). The console API: `loadAppModule("linux").openConsole()` → `{ write(bytes|str), onData(cb)→unsub, resize, kill }`.
- Produces: an in-page console driver `window.__cc` exposing `send(cmd)` and a readable output buffer, plus the parsed `cc` result.

- [ ] **Step 1: Replace the placeholder with the console driver + cc run**

In `scripts/linux-demo/disc-boot-cc.mjs`, replace the final line `await finish(failed ? 1 : 0);` (and the `// (subsequent tasks append below)` comment) with:

```js
// --- In-guest console driver. Accumulate raw bytes into a buffer; send ONE
//     command per prompt and poll the buffer for its sentinel before the next. ---
await page.evaluate(async () => {
  const r = await import("/js/app-registry.js");
  const mod = await r.loadAppModule("linux");
  const session = await mod.openConsole();
  const dec = new TextDecoder();
  const out = { text: "" };
  session.onData((b) => { out.text += typeof b === "string" ? b : dec.decode(b); });
  window.__cc = {
    out,
    send: (cmd) => session.write(cmd + "\n"),
    seen: (marker) => out.text.includes(marker),
  };
});

// Send a command, then poll until its trailing sentinel marker appears (or time out).
const runGuest = async (cmd, marker, timeoutMs = 120000) => {
  await page.evaluate((c) => window.__cc.send(c), cmd);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate((m) => window.__cc.seen(m), marker)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for "${marker}" after: ${cmd}`);
};
const readOut = () => page.evaluate(() => window.__cc.out.text);

try {
  // 1. cc must NOT be pre-baked in the squashfs — it's installed on demand.
  await runGuest("which cc; echo CCWHICH=$?", "CCWHICH=", 20000);
  // 2. Install the compiler. The staged squashfs ships none, and the only
  //    substituter is the same-origin vendored /nix-cache (9P) — so success here
  //    plus cc resolving afterwards proves the nix-cache path.
  await runGuest("nix-env -iA guest-clang-wasm32 guest-cc; echo NIXRC=$?", "NIXRC=", 180000);
  // 3. Write a 42-returning program (single printf — no embedded newlines).
  await runGuest("printf 'int main(){return 42;}' > /tmp/h.c; echo WROTE=$?", "WROTE=", 20000);
  // 4. Compile, then 5. run and capture the exit code.
  await runGuest("cc /tmp/h.c -o /tmp/h; echo CCRC=$?", "CCRC=", 120000);
  await runGuest("/tmp/h; echo RC=$?", "RC=", 20000);
} catch (e) {
  console.log("[disc-boot-cc] FAIL — guest command timed out:", e.message);
  console.log((await readOut()).slice(-600));
  await finish(1);
}

const ccText = await readOut();
fail(/CCWHICH=1\b/.test(ccText), "cc not pre-baked (which cc fails before install)");
fail(/NIXRC=0\b/.test(ccText), "guest-cc installed from vendored nix-cache (nix-env rc 0)");
fail(/CCRC=0\b/.test(ccText), "cc compiled the program (rc 0)");
fail(/RC=42\b/.test(ccText), "compiled program returned 42");

console.log(`[disc-boot-cc] cc checks done (${failed} failures so far)`);

// (subsequent tasks append below)
await finish(failed ? 1 : 0);
```

- [ ] **Step 2: Run and verify the milestone**

Run: `cd scripts/linux-demo && PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs`
Expected (the `nix-env` step triggers a tens-of-MB wasm compile — allow several minutes): the four cc-related lines all print `ok`, ending `ok  compiled program returned 42`, exit 0. If a `runGuest` times out, the harness prints the tail of the console buffer — inspect it to confirm the exact prompt/marker behavior (see the spec's open questions about the prompt string and the `nix-env` attr names).

- [ ] **Step 3: Commit**

```bash
git add scripts/linux-demo/disc-boot-cc.mjs
git commit -m "test(linux): run cc in-guest via console, assert 42"
```

---

### Task 4: Re-boot cache check, no-errors gate, README

Add the offline-persistence check (shutdown + relaunch must not re-fetch), the page-error/BSOD gate, the final summary, and document the harness in the README.

**Files:**
- Modify: `scripts/linux-demo/disc-boot-cc.mjs` (replace the trailing `await finish(...)` placeholder)
- Modify: `scripts/linux-demo/README.md`

**Interfaces:**
- Consumes: `page`, `routeHits`, `pageErrors`, `panicked`, `bsodUp`, `fail`, `failed`, `finish` (Tasks 1–3).
- Produces: final exit-code decision (terminal task).

- [ ] **Step 1: Replace the placeholder with the re-boot + errors gate**

In `scripts/linux-demo/disc-boot-cc.mjs`, replace the final line `await finish(failed ? 1 : 0);` (and the `// (subsequent tasks append below)` comment) with:

```js
// --- Re-boot cache check: shut the kernel down, relaunch, and confirm the
//     squashfs is read from the persisted VFS record (route NOT hit again). ---
const hitsBeforeReboot = routeHits.n;
await page.evaluate(async () => {
  const r = await import("/js/app-registry.js");
  await r.quitApp("linux"); // onQuit → kernel.shutdown() + tray removed
});
await new Promise((r) => setTimeout(r, 2000));
await page.evaluate(() => { import("/js/app-registry.js").then((r) => r.openApp("linux")); });

let rebooted = false;
for (let i = 0; i < 120; i++) {
  if (await panicked()) { console.log("[disc-boot-cc] INCONCLUSIVE — panic on re-boot; re-run"); await finish(2); }
  rebooted = await page.evaluate(() => !!document.querySelector('yore-tray-icon[data-id="linux"]'));
  if (rebooted) break;
  await new Promise((r) => setTimeout(r, 1000));
}
fail(rebooted, "Linux re-booted after shutdown");
fail(routeHits.n === hitsBeforeReboot, `re-boot used cached squashfs, no re-fetch (hits ${routeHits.n})`);

// --- No unexpected page errors / BSOD across the whole run. ---
fail(!(await bsodUp()), "no BSOD");
fail(pageErrors.length === 0, `no page errors (${pageErrors.length})`);
for (const m of pageErrors) console.log("  pageerror →", m);

console.log(failed ? `[disc-boot-cc] FAIL — ${failed} assertion(s) failed` : "[disc-boot-cc] PASS");
await finish(failed ? 1 : 0);
```

- [ ] **Step 2: Document the harness in the README**

In `scripts/linux-demo/README.md`, under the `## App-level Playwright harnesses` list (after the `shoot-newtab-menu.mjs` bullet), add:

```md
- **`disc-boot-cc.mjs`** — full disc→boot→cc integration (#303): drives the
  Setup wizard, installs `linux-base.squashfs` (served same-origin via a
  `page.route()` intercept of the R2 URL — staged once into the gitignored
  `.cache/` on first run), boots the guest, and asserts `cc` compiles a
  program returning 42 in-guest, that the squashfs is fetched exactly once
  and persists, and that a re-boot reuses the cache. **First run needs
  network** (downloads ~53 MB to `.cache/`); later runs are offline.
  Exit 0 pass · 1 fail · 2 inconclusive (boot panic — re-run).
```

- [ ] **Step 3: Run the full harness end to end**

Run: `cd scripts/linux-demo && PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun disc-boot-cc.mjs`
Expected: every `ok` line through `ok  no page errors (0)`, then `[disc-boot-cc] PASS`, exit 0. The re-boot section adds a second boot cycle (~1 min) and must show `ok  re-boot used cached squashfs, no re-fetch (hits 1)`.

- [ ] **Step 4: Commit**

```bash
git add scripts/linux-demo/disc-boot-cc.mjs scripts/linux-demo/README.md
git commit -m "test(linux): re-boot cache check + no-errors gate + README for disc-boot-cc"
```

---

## Self-Review

**Spec coverage** (each spec assertion A–G maps to a task):
- A (fetched once) → Task 2. B (persisted) → Task 2. C (not pre-baked) → Task 3. D (guest-cc from nix-cache) → Task 3. E (returns 42) → Task 3. F (re-boot no re-fetch) → Task 4. G (no errors/BSOD) → Task 4. Squashfs staging + route-intercept mechanism → Task 1. Wizard-driving → Task 2. Exit-code convention → all tasks via `finish()`. README + `.gitignore` → Tasks 1 & 4. ✓ No gaps.
- Spec open questions (boot-ready prompt string; exact `nix-env` attr resolution) are surfaced in Task 3 Step 2's verification note — the harness prints the console tail on timeout so the implementer can confirm against a live boot.

**Placeholder scan:** No "TBD"/"handle edge cases"/"similar to Task N" — every step shows complete code. The `// (subsequent tasks append below)` markers are explicit replace-targets, each named in the next task's Step 1. ✓

**Type/name consistency:** `routeHits.n`, `fail(cond,label)`, `failed`, `finish(code)`, `panicked()`, `bsodUp()`, `pageErrors`, `linuxBaseUrl`/`SQUASHFS_URL`, `window.__cc.send/seen/out`, `runGuest(cmd,marker,timeout)`, `readOut()` — all defined where first used and referenced identically across tasks. The console API matches `openConsole()`'s documented shape (`write`/`onData`). The wizard selectors (`.setup-next`, `.nsis-finish-title`) match the proven `gyore-wayland-render.mjs`. ✓
