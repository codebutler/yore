#!/usr/bin/env node
/** @import * as PlaywrightTypes from "playwright" */
// cut1-driver-smoke.mjs — runtime smoke test for the driver-to-Widget stage
// migration. `bun run typecheck` proves a driver's call sites still RESOLVE;
// only a real boot proves its retained Widget still drives the DOM. Earlier
// untyped handoffs silently accepted the wrong object at call sites, so drivers
// compiled clean and then threw at runtime the first time they touched the
// handle (`body.getRootNode is not a function`, `.addEventListener is not a
// function`, `appendChild`'s argument "is not of type 'Node'"). Four green CI
// gates proved NOTHING here — this script is the actual acceptance test, and
// it must be run for real (not just committed) before trusting this class of
// change again.
//
// Opens the complete driver-app inventory established when this harness was
// added (now 35 apps) and asserts its window paints with ZERO `pageerror`s
// (an uncaught exception/rejection — the real crash signal). Console.error
// noise (a sandboxed test box has no real YoreNet relays, no reachable disc-
// package host, iframe-sandbox warnings on an about:blank preview before its
// first srcdoc write, …) is collected and printed for context but does NOT
// fail an app on its own — conflating the two was this script's first draft
// bug, and it manufactured a dozen false failures out of ordinary offline-
// sandbox noise. Every app gets an explicit disposition in the printed
// table: PASS, FAIL, or EXCLUDED (with a reason). Never silently drop one.
//
// Run: node scripts/e2e/cut1-driver-smoke.mjs [baseUrl]
// (baseUrl defaults to http://127.0.0.1:8199/ — point it at any dev-server.py
// instance, or a PR preview URL.)
//
// ── TRAPS — read before "fixing" a red row here ─────────────────────────────
//
// 1. classicube / doom / machines / scummvm / tic80 share ONE emscripten
//    "slot" (sdk/platform/emscripten-slot.ts's acquireSlot — see
//    .claude/rules/sdl-emscripten.md). They are mutually exclusive BY DESIGN:
//    opening a second one while the first still holds the slot throws
//    EngineBusyError and shows a "quit X first" dialog. That is CORRECT
//    behavior, not a regression — a shared page would report bogus failures
//    for every one after the first. Give each its own fresh page (this
//    script does — SOLO group).
//
// 2. atlas / butler / omnia pull disc/model packages on open (`ensureDisc` /
//    `ensurePackage`, .claude/rules/disc-packages.md). In a sandbox with no
//    reachable CORP host, those fetches fail — normally as a caught rejection
//    (console noise / a wizard error state), not a `pageerror`. They still
//    get a real disposition, never silently dropped: PASS if the window
//    painted with zero `pageerror`s; EXCLUDED **only** if it didn't paint AND
//    the console/open error carries a network signal; FAIL otherwise. That
//    last clause is load-bearing — EXCLUDED does not affect the exit code, so
//    excluding a non-network failure would exit 0 on a real regression, the
//    same "green while broken" outcome Cut 1 shipped. Do not soften it back to
//    EXCLUDED to quiet a red run.
//
// 3. wine / executor are heavy emulators. Their DEFAULT `show()` opens a hub/
//    catalog window (a toolkit picker, not a guest boot — see wine/index.ts's
//    `showCatalog` and executor/index.ts's `openHub`), so the base open+paint
//    check is fast, safe, and already real signal (the app's own toolkit
//    chrome + registry wiring, zero pageerrors). The actual guest-driver code
//    this cut touches (wine-worker-shell.ts) only runs once a GUEST
//    boots, so give them a long timeout or drive one light guest directly
//    rather than trusting the hub alone — this script's HEAVY group states
//    plainly which of the two it actually verified.
//
// 4. Opacity settle: a yore-window fades in (`.fade-in.visible`), and a
//    just-mounted window can read back a transitional (non-"1") opacity if
//    checked too early. `settleMs` below is tuned per group; a false "did
//    not paint" here is a race, not a bug — bump settleMs before assuming
//    a real regression when EVERYTHING else about the read-back looks fine
//    (nonzero kids, a sane w/h, zero pageerrors).
//
// 5. opacity 0.92 is a REAL, STABLE, correct value — not a stuck fade-in.
//    `sdk/gui/window-surface.ts`'s `.fade-in.visible:not(.active)` rule
//    deliberately dims an open-but-not-frontmost window to 0.92 (waiting
//    longer never moves it to 1). A freshly `openApp()`-ed window is not
//    always the focus target — `killApp` on the PRIOR app in a shared-page
//    sequence can leave focus elsewhere. Treat opacity ∈ [0.9, 1] as
//    painted; don't chase "why is it 0.92" as a Host bug (cost real time
//    once already — it was executor's and butler's own hub windows opening
//    un-focused, not a mount failure: both had thousands/dozens of real
//    child nodes at the time).
//
// 6. A pageerror that traces to a MODULE-LEVEL null-guard race in an
//    unrelated app (e.g. chirp/net.ts nulling its `hooks` on teardown while
//    an in-flight async `netStart()` is still resolving) can surface
//    attributed to whatever OTHER app's window happens to be open at that
//    moment in a shared-page sequential run — it is a real, pre-existing,
//    unrelated bug the rapid open/close cycling exposes, not a Cut 1
//    regression. Confirm by opening the FLAGGED app in total isolation
//    (its own fresh page, nothing else touched) before concluding its own
//    driver is at fault.
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const BASE = (process.argv[2] || "http://127.0.0.1:8199/").replace(/\/?$/, "/");
const URL_PARAMS = "?user=CutOne&saver=0&welcome=0&mocknet=1";

// ── App groups ───────────────────────────────────────────────────────────
// The full 35-app driver set captured by this regression harness.
const SOLO = ["classicube", "doom", "machines", "scummvm", "tic80"]; // exclusive emscripten slot
const PACKAGE = ["atlas", "butler", "omnia"]; // pull discs/models on open
const HEAVY = ["berrrywine", "executor"]; // hub-first; guest boot is a bonus check
const MAIN = [
  "amp",
  "brush",
  "burst",
  "buzz",
  "calendar",
  "cam",
  "chirp",
  "dosbox",
  "filer",
  "flash",
  "mail",
  "page",
  "pinball",
  "retro",
  "reversi",
  "sheet",
  "slide",
  "surf",
  "terminal",
  "tuxracer",
  "viewer",
  "wasm4",
  "spin",
];
const ALL = [...MAIN, ...SOLO, ...PACKAGE, ...HEAVY];

/** @typedef {{ok:false,why:string}|{ok:true,windowCount:number,kids:number,w:number,h:number,opacity:string}} PaintSignature */
/** @type {WeakMap<PlaywrightTypes.Page,{pageErrors:string[],consoleErrors:string[]}>} */
const observations = new WeakMap();
/** @param {PlaywrightTypes.Page} page */
function observationsFor(page) {
  const value = observations.get(page);
  if (!value) throw new Error("Page error observation was not wired");
  return value;
}

// ── Helpers ──────────────────────────────────────────────────────────────

/** @param {PlaywrightTypes.Page} page */
function wireErrors(page) {
  observations.set(page, { pageErrors: [], consoleErrors: [] }); // Real crashes stay distinct from console context.
  page.on("pageerror", (e) =>
    observationsFor(page).pageErrors.push(
      (e.stack || e.message).split("\n").slice(0, 8).join(" | ").slice(0, 900),
    ),
  );
  page.on("console", (m) => {
    if (m.type() === "error") observationsFor(page).consoleErrors.push(m.text().slice(0, 300));
  });
}

/** Open `id`, wait for its window(s), and read back a paint signature.
 *  Multi-window cluster apps (Amp's lead + sequencer + …) match more than
 *  one `.yore-window[app="id"]` — `.first()` is the Playwright-locator form
 *  the coordinator's note calls for. Two multi-window traps this cost real
 *  time to find, both specific to Amp's 4-window cluster:
 *   (a) the legacy `page.waitForSelector(selector, {timeout})` flaked
 *       intermittently (2 of 3 runs) against the 4-element match even
 *       though the DOM itself was correct and settled within ~1s every
 *       time under isolated measurement — a `waitForSelector` quirk with
 *       multi-element matches, not a paint bug. `locator(...).first()
 *       .waitFor()` is the modern, single-target form.
 *   (b) DOM order is not "the lead window first" — Amp's Sequencer panel
 *       is a real cluster member that is DELIBERATELY minimized
 *       (display:none) until the user opens it, and when it happens to be
 *       first in DOM order, a bare `.first()` locks onto it and waits
 *       forever for a "visible" state it will never reach BY DESIGN. Scope
 *       the locator to `:not(.minimized)` so "first" means "first window
 *       actually meant to be shown", the same thing a human looks at. */
/** @param {PlaywrightTypes.Page} page @param {string} id @param {{timeout?:number,settleMs?:number}} [options] */
async function openAndCheck(page, id, { timeout = 20000, settleMs = 1200 } = {}) {
  const pageErrBefore = observationsFor(page).pageErrors.length;
  const consoleErrBefore = observationsFor(page).consoleErrors.length;
  let openErr = null;
  try {
    await page.evaluate(async (appId) => {
      const reg = await import("/sdk/system/apps.ts");
      // Viewer has no empty window: opening it without a path awaits a file
      // picker. Open the seeded document so this smoke checks its real window.
      await reg.openApp(
        appId,
        ...(appId === "viewer" ? ["/Home/Documents/Welcome to Viewer.pdf"] : []),
      );
    }, id);
  } catch (e) {
    openErr = String(e).slice(0, 300);
  }
  /** @type {PaintSignature} */
  let info = { ok: false, why: "no window" };
  try {
    await page.locator(`.yore-window[app="${id}"]:not(.minimized)`).first().waitFor({ timeout });
    // POLL for a resting opacity rather than sampling once after a fixed wait.
    // `freezeTransitions` removes the ~200ms fade for windows that exist when
    // it runs, but a fixed settle still races anything that re-triggers the
    // transition or mounts late, and the margin shrinks on a slow/GPU-less
    // box. A single sample gave 15 false "did not paint" failures under
    // SwiftShader, and still flaked 1-of-37 intermittently after freezing —
    // an intermittently-red CI job is worse than none, so wait for the value
    // to actually settle. Resting states are 1 (focused) and 0.92 (the
    // deliberate inactive dim); anything below means still in flight.
    await page
      .waitForFunction(
        (appId) => {
          const wins = document.querySelectorAll(`.yore-window[app="${appId}"]`);
          const win = [...wins].find((w) => !w.classList.contains("minimized")) ?? [...wins].at(0);
          if (!win) return false;
          return parseFloat(getComputedStyle(win).opacity) >= 0.9;
        },
        id,
        { timeout: 10000 },
      )
      // Don't throw on timeout — fall through and let the real check below
      // report the actual opacity, so a genuinely-unpainted window is
      // diagnosed with its measurements rather than a bare Playwright error.
      .catch(() => {});
    await page.waitForTimeout(settleMs);
    info = await page.evaluate(
      /** @returns {PaintSignature} */ (appId) => {
        const wins = document.querySelectorAll(`.yore-window[app="${appId}"]`);
        const win = [...wins].find((w) => !w.classList.contains("minimized")) ?? [...wins].at(0);
        if (!win) return { ok: false, why: "no window" };
        const root = window.__pcE2E?.root(win) ?? win;
        const kids = root.querySelectorAll("*").length;
        const r = win.getBoundingClientRect();
        const opacity = getComputedStyle(win).opacity;
        return {
          ok: true,
          windowCount: wins.length,
          kids,
          w: Math.round(r.width),
          h: Math.round(r.height),
          opacity,
        };
      },
      id,
    );
  } catch (e) {
    info = { ok: false, why: String(e).slice(0, 200) };
  }
  // sdk/gui/window-surface.ts's `.fade-in.visible:not(.active)` rule dims an
  // OPEN-BUT-NOT-FOCUSED window to opacity 0.92 (documented, deliberate —
  // not a fade-in-progress artifact: it's stable, not settling further no
  // matter how long you wait). A freshly `openApp()`-ed window is sometimes
  // not the focus target (killApp on the PRIOR app can leave focus
  // elsewhere), so both 1 and 0.92 are legitimate "fully painted" states;
  // only something short of that (still literally fading in, or hidden)
  // means it didn't paint.
  const opacityNum = info.ok ? Number(info.opacity) : Number.NaN;
  const painted = info.ok && info.kids > 3 && info.w > 20 && info.h > 20 && opacityNum >= 0.9;
  return {
    id,
    painted,
    openErr,
    info,
    newPageErrors: observationsFor(page).pageErrors.slice(pageErrBefore),
    newConsoleErrors: observationsFor(page).consoleErrors.slice(consoleErrBefore),
  };
}

/** Close every window of `id` so the shared MAIN page starts clean for the
 *  next app (killApp tears down services/tray too, not just windows). */
/** @param {PlaywrightTypes.Page} page @param {string} id */
async function closeApp(page, id) {
  await page.evaluate(async (appId) => {
    const reg = await import("/sdk/system/apps.ts");
    try {
      reg.killApp(appId);
    } catch {
      /* best-effort cleanup between smoke checks */
    }
  }, id);
}

/** @param {PlaywrightTypes.Page} page */
async function bootDesktop(page) {
  await page.addInitScript(installBrowserInspection);
  await suppressBootWindows(page);
  await page.goto(BASE + URL_PARAMS, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#yore-taskbar", { timeout: 60000 });
  await page.waitForTimeout(2000);
  await freezeTransitions(page);
}

/** Collapse every transition/animation to zero duration.
 *
 *  A `.yore-window` rests at `opacity: 0` and is painted by the `.fade-in` +
 *  `.visible` class PAIR, animating up over ~200ms with a `scale(0.98)`
 *  transform. Sampling opacity mid-flight reads 0 (or 0.68 / 0.77) on a window
 *  that is perfectly healthy, and the transform also reports a slightly
 *  undersized rect (627 vs 640). That is pure timing, and it gets much worse
 *  under software GL: with `--use-angle=swiftshader` on this box, 15 of 37 apps
 *  reported "did not paint" with ZERO pageerrors and full node counts — every
 *  one a false failure. Since CI is GPU-less, that flake would have been the
 *  normal state there.
 *
 *  Freezing durations makes a window jump straight to its resting state, so the
 *  opacity read is deterministic on any hardware. NOTE: this must not touch the
 *  `.fade-in`/`.visible` CLASSES themselves — stripping `.fade-in` leaves the
 *  window at `opacity: 0` forever, which is a documented way to make an entire
 *  screenshot harness silently compare two blank frames (see CLAUDE.md). Only
 *  the durations change. */
/** @param {PlaywrightTypes.Page} page */
async function freezeTransitions(page) {
  await page.addStyleTag({
    content: `*, *::before, *::after {
      transition-duration: 0s !important;
      animation-duration: 0s !important;
      animation-delay: 0s !important;
      transition-delay: 0s !important;
    }`,
  });
}

const NETWORK_NOISE = /fetch|network|NetworkError|ERR_|CORS|Failed to load|WebSocket|relay/i;

// Trap #6, named precisely: chirp/net.ts's module-level `hooks` is nulled by
// `stop()` on teardown while `start()`'s own in-flight `await ensureNostr()`
// (a real WebSocket connect attempt with no bounded timeout in a sandbox
// with no reachable relay) can still be pending — when it resolves, `start()`
// resumes and touches `hooks.onRoster` with no null-guard, throwing on
// WHATEVER window this shared-page script happens to have open at that
// moment. Confirmed pre-existing and unrelated to Cut 1 by opening the
// flagged app in total isolation (a fresh page, chirp never touched) and
// seeing zero pageerrors — do that FIRST before trusting a new match here,
// don't just extend the regex. Not something this script's own timing can
// reliably dodge (the delay is an uncontrolled network timeout, not a fixed
// settle), so it's named and excluded from the app's verdict instead.
const CHIRP_HOOKS_RACE = /Cannot read properties of null \(reading 'onRoster'\)/;

// ── Run ──────────────────────────────────────────────────────────────────

// SwiftShader flags are REQUIRED, not optional: this now runs on a GPU-less CI
// runner, and the suite includes WebGL-backed apps (classicube, tuxracer,
// machines, doom). Without a software-GL fallback their canvases stay blank or
// their contexts fail to create, so a run there measures the absence of a GPU
// rather than the state of the code. Prescribed by CLAUDE.md's Playwright
// notes; the exact flags drift by Chromium rev (recent builds gate SwiftShader
// behind --enable-unsafe-swiftshader).
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  headless: true,
});
/** @type {{id:string, status:"PASS"|"FAIL"|"EXCLUDED", detail:string}[]} */
const results = [];
/** Pre-existing-race pageerrors seen, misattributed to whatever app was open
 *  at the time — reported separately, never silently dropped. */
/** @type {{landedOn:string,message:string}[]} */
const knownRaceHits = [];

/** @param {string} id @param {"PASS"|"FAIL"|"EXCLUDED"} status @param {string} detail */
function record(id, status, detail) {
  results.push({ id, status, detail });
  console.log(`${status.padEnd(8)} ${id.padEnd(12)} ${detail}`);
}

/** Standard verdict: FAIL only on a real pageerror or an openApp throw; PASS
 *  when it painted clean. Console noise is appended to the PASS detail for
 *  visibility but never flips the verdict. The one named exception is
 *  CHIRP_HOOKS_RACE (see above) — set aside into knownRaceHits instead of
 *  failing whatever app it landed on. */
/** @param {string} id @param {Awaited<ReturnType<typeof openAndCheck>>} r */
function standardVerdict(id, r) {
  const raceHit = r.newPageErrors.find((e) => CHIRP_HOOKS_RACE.test(e));
  const otherPageErrors = r.newPageErrors.filter((e) => e !== raceHit);
  if (raceHit) knownRaceHits.push({ landedOn: id, message: raceHit });

  if (r.openErr) {
    record(id, "FAIL", `openApp threw: ${r.openErr}`);
  } else if (otherPageErrors.length) {
    record(
      id,
      "FAIL",
      `${String(otherPageErrors.length)} pageerror(s): ${String(otherPageErrors[0])}`,
    );
  } else if (!r.painted) {
    record(id, "FAIL", `did not paint (0 pageerrors): ${JSON.stringify(r.info)}`);
  } else {
    if (!r.info.ok) throw new Error("Painted app has no paint signature");
    const noise = r.newConsoleErrors.length
      ? `, ${String(r.newConsoleErrors.length)} console.error (noise)`
      : "";
    const raceNote = raceHit
      ? " [chirp/net.ts hooks race landed here, see below — not this app's fault]"
      : "";
    record(
      id,
      "PASS",
      `painted ${String(r.info.w)}x${String(r.info.h)}, ${String(r.info.kids)} nodes, ${String(r.info.windowCount)} window(s), 0 pageerrors${noise}${raceNote}`,
    );
  }
}

// ---- MAIN group: one shared page, opened/checked/closed sequentially ----
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  wireErrors(page);
  await bootDesktop(page);
  console.log(`\n=== MAIN group (${String(MAIN.length)} apps, shared page) ===`);
  for (const id of MAIN) {
    const r = await openAndCheck(page, id);
    standardVerdict(id, r);
    await closeApp(page, id);
  }
  await page.close();
}

// ---- SOLO group: exclusive emscripten slot — own fresh page each ----
console.log(
  `\n=== SOLO group (${String(SOLO.length)} apps, own page each — exclusive emscripten slot) ===`,
);
for (const id of SOLO) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  wireErrors(page);
  await bootDesktop(page);
  const r = await openAndCheck(page, id, { timeout: 45000, settleMs: 3000 });
  standardVerdict(id, r);
  await page.close();
}

// ---- PACKAGE group: pulls a disc/model on open — no CORP host reachable
// in this sandbox. Still report a real disposition, never silently drop. ----
console.log(
  `\n=== PACKAGE group (${String(PACKAGE.length)} apps, disc/model host likely unreachable) ===`,
);
for (const id of PACKAGE) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  wireErrors(page);
  await bootDesktop(page);
  const r = await openAndCheck(page, id, { timeout: 20000, settleMs: 2000 });
  if (r.newPageErrors.length) {
    record(
      id,
      "FAIL",
      `${String(r.newPageErrors.length)} pageerror(s): ${String(r.newPageErrors[0])}`,
    );
  } else if (r.painted) {
    if (!r.info.ok) throw new Error("Painted package app has no paint signature");
    record(
      id,
      "PASS",
      `painted ${String(r.info.w)}x${String(r.info.h)}, ${String(r.info.kids)} nodes, 0 pageerrors`,
    );
  } else {
    const networkish =
      r.newConsoleErrors.some((e) => NETWORK_NOISE.test(e)) ||
      (r.openErr && NETWORK_NOISE.test(r.openErr));
    if (networkish) {
      record(
        id,
        "EXCLUDED",
        `package host unreachable in this sandbox (0 pageerrors): ${String(r.newConsoleErrors.find((e) => NETWORK_NOISE.test(e)) || r.openErr)}`,
      );
    } else {
      // FAIL, not EXCLUDED. EXCLUDED is reserved for a failure positively
      // attributable to an unreachable package host, because only exit code
      // 0/1 is read by CI and exclusions do NOT affect it. A package app that
      // dies for any OTHER reason — a module init/syntax error or a broken
      // Widget/native-driver handoff — is exactly the
      // regression this script exists to catch, and excluding it would exit 0
      // on a real break. That is the same "green while broken" failure Cut 1
      // shipped; do not soften this back to EXCLUDED to quiet a red run.
      record(
        id,
        "FAIL",
        `did not paint and no network signal — treated as a real failure: ${JSON.stringify(r.info)}`,
      );
    }
  }
  await page.close();
}

// ---- HEAVY group: wine/executor open a hub/catalog by default (fast,
// real signal); the hub check is the baseline this script verifies. ----
console.log(
  `\n=== HEAVY group (${String(HEAVY.length)} apps — hub check is the baseline signal) ===`,
);
for (const id of HEAVY) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  wireErrors(page);
  await bootDesktop(page);
  const r = await openAndCheck(page, id, { timeout: 30000, settleMs: 2500 });
  if (r.openErr) {
    record(id, "FAIL", `hub openApp threw: ${r.openErr}`);
  } else if (r.newPageErrors.length) {
    record(
      id,
      "FAIL",
      `${String(r.newPageErrors.length)} pageerror(s) opening hub: ${String(r.newPageErrors[0])}`,
    );
  } else if (!r.painted) {
    record(id, "FAIL", `hub did not paint (0 pageerrors): ${JSON.stringify(r.info)}`);
  } else {
    record(
      id,
      "PASS",
      `hub/catalog painted ${String(r.info.w)}x${String(r.info.h)}, ${String(r.info.kids)} nodes, 0 pageerrors (hub only — see report for guest-boot coverage)`,
    );
  }
  await page.close();
}

console.log(`\n=== ${String(results.length)}/${String(ALL.length)} apps accounted for ===`);
const missing = ALL.filter((id) => !results.some((r) => r.id === id));
if (missing.length) {
  console.log(`MISSING (no disposition recorded!): ${missing.join(", ")}`);
}

if (knownRaceHits.length) {
  console.log(
    `\n${String(knownRaceHits.length)} known-unrelated chirp/net.ts hooks-race pageerror(s) observed ` +
      "(pre-existing, confirmed by opening the landed-on app in isolation with zero pageerrors — " +
      "see the script header's trap #6). Excluded from the landed-on app's verdict, not swept under the rug:",
  );
  for (const h of knownRaceHits) console.log(`  landed on ${h.landedOn}: ${h.message}`);
}

const pass = results.filter((r) => r.status === "PASS").length;
const fail = results.filter((r) => r.status === "FAIL").length;
const excluded = results.filter((r) => r.status === "EXCLUDED").length;
console.log(
  `\nPASS=${String(pass)}  FAIL=${String(fail)}  EXCLUDED=${String(excluded)}  (of ${String(results.length)})`,
);

await browser.close();
process.exit(fail > 0 || missing.length > 0 ? 1 : 0);
