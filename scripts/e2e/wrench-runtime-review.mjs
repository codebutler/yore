#!/usr/bin/env bun
// Real desktop/runtime regression probes for #1977 R.6–R.8, R.10 and #2180.
// Run after opening a fresh agent-browser session on a dev-server.py page.
import { z } from "zod";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const session = process.argv[2];
assert.ok(session, "Usage: wrench-runtime-review.mjs <agent-browser session>");
/** @param {...string} args @returns {unknown} */
function ab(...args) {
  const run = spawnSync("bunx", ["agent-browser", "--session", session, "--json", ...args], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  const parsed = /** @type {unknown} */ (JSON.parse(run.stdout || "{}"));
  const response = z
    .looseObject({
      success: z.boolean(),
      error: z.string().nullable().optional(),
      data: z.unknown().optional(),
    })
    .parse(parsed);
  assert.equal(response.success, true, response.error ?? run.stderr);
  return response.data;
}
/** @param {string} body @returns {unknown} */
const evaluate = (body) =>
  z.looseObject({ result: z.unknown().optional() }).parse(ab("eval", body)).result;
const snapshotSchema = z.looseObject({
  snapshot: z.string(),
  refs: z.record(z.string(), z.looseObject({ name: z.string().optional() }).optional()),
});
const snapshot = () => snapshotSchema.parse(ab("snapshot"));
const logStateSchema = z.looseObject({ log: z.array(z.string()), state: z.string() });
/** @param {number} ms */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const desktopTimeoutMs = Number(process.env.WRENCH_DESKTOP_TIMEOUT_MS || 120_000);
let initialized = false;
let resetSeq = 0;
/** Wait until the page is SW-controlled and `#yore-taskbar` is mounted BEFORE
 *  importing any `.ts` module: an import before `sw.js` takes control fetches
 *  raw TypeScript from `dev-server.py` and permanently poisons the module map.
 * @param {string} [previousToken] */
async function waitForDesktop(previousToken = "") {
  const deadline = Date.now() + desktopTimeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const shellReady = evaluate(
        `Boolean(navigator.serviceWorker?.controller && document.getElementById('yore-taskbar') && (${JSON.stringify(previousToken)} === "" || window.__wrenchResetToken !== ${JSON.stringify(previousToken)}))`,
      );
      if (
        shellReady &&
        evaluate(`import('/sdk/system/apps.ts').then(m => Object.keys(m.APPS).length > 0)`)
      ) {
        return;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(500);
  }
  throw new Error(
    `Desktop did not compose after reload within ${String(desktopTimeoutMs)}ms${lastError ? ` (${lastError})` : ""}`,
  );
}
async function reset() {
  if (!initialized) {
    initialized = true;
    await waitForDesktop();
    return;
  }
  const token = `reset-${String(++resetSeq)}`;
  try {
    evaluate(`window.__wrenchResetToken = ${JSON.stringify(token)}; true`);
  } catch {
    // Page may not have a live context yet.
  }
  ab("reload");
  await waitForDesktop(token);
}
/** @param {string} name @param {...(string|boolean)} args */
async function probe(name, ...args) {
  return Promise.resolve(
    evaluate(
      `import('/scripts/e2e/wrench-runtime-probes.ts').then(m => m.${name}(...${JSON.stringify(args)}))`,
    ),
  );
}
// The two finders below ask "can the user see it and hit it": the opacity and
// visibility of everything around the button, and a hit test at its middle. An
// ancestor's pointer-events says nothing (the layer windows sit in has none,
// and each window turns its own back on); the hit test answers that.
/** @param {number} x @param {number} y */
function clickAt(x, y) {
  ab("mouse", "move", String(x), String(y));
  ab("mouse", "down", "left");
  ab("mouse", "up", "left");
}

/** @param {string} label @param {string} expression @param {number} [timeoutMs] */
async function waitFor(label, expression, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const value = evaluate(expression);
      if (value) return value;
    } catch {
      // The page may be composing after a reload.
    }
    await delay(30);
  }
  throw new Error(
    `Timed out waiting for ${label}: ${JSON.stringify(evaluate(`window.__step56?.log`))}`,
  );
}
/** @param {string} label @param {RegExp} pattern @param {number} [timeoutMs] */
async function waitForSnapshot(label, pattern, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const current = snapshot();
    if (pattern.test(current.snapshot)) return current;
    await delay(30);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** @param {string} label */
async function clickDialogButton(label) {
  const point = await waitFor(
    `dialog button ${label}`,
    `(async () => {
      const dialogs = [...document.querySelectorAll('.yore-dialog, .yore-window')];
      let found = null;
      const walk = (node) => {
        for (const child of node.children) {
          if (!found && child.tagName === 'BUTTON' && child.textContent?.trim() === ${JSON.stringify(label)}) {
            const r = child.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) found = child;
          }
          walk(child);
          if (child.shadowRoot) walk(child.shadowRoot);
        }
      };
      for (let i = dialogs.length - 1; i >= 0 && !found; i--) walk(dialogs[i]);
      if (!found) return null;
      for (let cur = found; cur; ) {
        if (cur._cbSkipPaint) return null;
        if (cur instanceof Element) {
          const style = getComputedStyle(cur);
          if (style.visibility === 'hidden') return null;
          if (parseFloat(style.opacity) < 0.95) return null;
          if (cur.style?.getPropertyValue?.('--yore-win-alpha') === '0') return null;
        }
        const root = cur.getRootNode?.();
        cur = cur.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
      }
      const r1 = found.getBoundingClientRect();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r2 = found.getBoundingClientRect();
      if (Math.abs(r2.left - r1.left) > 1 || Math.abs(r2.top - r1.top) > 1) return null;
      const x = Math.round(r2.left + r2.width / 2);
      const y = Math.round(r2.top + r2.height / 2);
      const deepHit = (root) => {
        const el = root.elementFromPoint?.(x, y);
        if (!el) return null;
        return el.shadowRoot ? (deepHit(el.shadowRoot) || el) : el;
      };
      const hit = deepHit(document);
      if (!hit || (hit !== found && !found.contains(hit))) return null;
      return { x, y };
    })()`,
  );
  const position = z.looseObject({ x: z.number(), y: z.number() }).parse(point);
  clickAt(position.x, position.y);
}

/** @param {string} formName */
async function clickButton(formName) {
  const point = await waitFor(
    `${formName} button`,
    `(async () => {
      const probe = window.__step56;
      const win = probe?.run?.windows().find(w => w.getTitle() === ${JSON.stringify(formName)});
      if (!win || win.lifecycle !== 'mounted' || !win.isVisible()) return null;
      const rootEl = document.querySelector('.yore-window[name=' + JSON.stringify(win.name()) + ']');
      if (!rootEl) return null;
      let found = null;
      const walk = (node) => {
        for (const child of node.children) {
          if (!found && child.tagName === 'BUTTON' && !child.closest('.yore-window-controls')) {
            const r = child.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) found = child;
          }
          walk(child);
          if (child.shadowRoot) walk(child.shadowRoot);
        }
      };
      walk(rootEl);
      if (!found) return null;
      for (let cur = found; cur; ) {
        if (cur._cbSkipPaint) return null;
        if (cur instanceof Element) {
          const style = getComputedStyle(cur);
          if (style.visibility === 'hidden') return null;
          if (parseFloat(style.opacity) < 0.95) return null;
          if (cur.style?.getPropertyValue?.('--yore-win-alpha') === '0') return null;
        }
        const root = cur.getRootNode?.();
        cur = cur.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
      }
      const r1 = found.getBoundingClientRect();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r2 = found.getBoundingClientRect();
      if (Math.abs(r2.left - r1.left) > 1 || Math.abs(r2.top - r1.top) > 1) return null;
      const x = Math.round(r2.left + r2.width / 2);
      const y = Math.round(r2.top + r2.height / 2);
      const deepHit = (root) => {
        const el = root.elementFromPoint?.(x, y);
        if (!el) return null;
        return el.shadowRoot ? (deepHit(el.shadowRoot) || el) : el;
      };
      const hit = deepHit(document);
      if (!hit || (hit !== found && !found.contains(hit))) return null;
      return { x, y };
    })()`,
  );
  const position = z.looseObject({ x: z.number(), y: z.number() }).parse(point);
  clickAt(position.x, position.y);
}
const state = () => z.string().parse(evaluate(`window.__step56.run.state()`));
const log = () => z.array(z.string()).parse(evaluate(`window.__step56.log`));

await reset();
const cold = z
  .looseObject({
    atAnswer: z.looseObject({ answer: z.unknown() }),
    after: z.looseObject({ state: z.string(), windows: z.number() }),
  })
  .parse(await probe("coldVerbProbe"));
assert.equal(cold.atAnswer.answer, "pong");
assert.equal(cold.after.state, "running");
assert.ok(cold.after.windows >= 1);
console.log("pass cold document verb waits for startup and keeps draft open");

await reset();
const closed = logStateSchema.parse(await probe("doubleCloseProbe"));
assert.equal(closed.log.filter((line) => line === "unload entered").length, 1);
assert.equal(closed.log.filter((line) => line === "unload left").length, 1);
assert.equal(closed.state, "ended");
console.log("pass close action is single flight and ends after Unload");

await reset();
const slow = z
  .looseObject({ during: z.string(), after: z.string() })
  .parse(await probe("slowUnloadProbe"));
assert.equal(slow.during, "running");
assert.equal(slow.after, "ended");
console.log("pass an entered Unload may wait beyond the close request limit");

await reset();
await probe("idleClickSetup");
const idleBefore = z.number().parse(evaluate(`window.__step56.settled()`));
await clickButton("Window1");
await waitFor(
  "idle click settled",
  `window.__step56.log.includes('clicked') && window.__step56.settled() > ${String(idleBefore)}`,
);
assert.equal(evaluate(`window.__step56.settled()`), idleBefore + 1);
console.log("pass an idle click settles once");

await reset();
await probe("closingSleepSetup");
await clickButton("Window1");
await waitFor("sleeping handler entered", `window.__step56.log.includes('sleep started')`);
assert.equal(evaluate(`window.__step56.log.includes('opened two')`), false);
evaluate(`window.__step56.closeFirst(); true`);
await waitFor(
  "first form closed during sleep",
  `window.__step56.run.windows().every(w => w.getTitle() !== 'Window1')`,
);
assert.equal(state(), "running");
await waitFor(
  "sleeping handler resumed and opened Window2",
  `window.__step56.log.includes('opened two') && window.__step56.run.windows().some(w => w.getTitle() === 'Window2')`,
  5000,
);
evaluate(
  `import('/sdk/system/windows.ts').then(m => m.closeWindow(window.__step56.run.windows().find(w => w.getTitle() === 'Window2')))`,
);
await waitFor("run ends after Window2 closes", `window.__step56.run.state() === 'ended'`);
console.log("pass the windowless run waits for its sleeping handler, then ends");

await reset();
await probe("runawayCloseSetup");
await clickButton("Window1");
await waitFor("runaway handler entered", `window.__step56.log.includes('runaway started')`);
evaluate(`window.__step56.closeFirst(); true`);
// The original automatic-end expectation also fails on unchanged HEAD: the
// close bound deliberately offers Wait/End. Exercise that policy explicitly.
const runawayDialog = await waitForSnapshot(
  "runaway close offers Wait/End",
  /Runaway close is not responding\. End it, or wait for it to finish\?/,
  10000,
);
const endEntry = Object.entries(runawayDialog.refs).find(([, ref]) => ref?.name === "End");
assert.ok(endEntry, "Runaway close policy must expose its End action");
await clickDialogButton("End");
await waitFor("runaway End action ends run", `window.__step56.run.state() === 'ended'`, 5000);
console.log("pass runaway close offers Wait/End and the explicit End action ends the run");

await reset();
const error = logStateSchema.parse(await probe("closeErrorProbe"));
assert.ok(
  error.log.some((line) => line.includes("Runtime error in Window1.formUnload")),
  JSON.stringify(error),
);
console.log("pass close action error has its action label");

await reset();
await probe("closeErrorProbe", "ide");
const dialog = snapshot();
assert.match(dialog.snapshot, /In Window1\.formUnload at line 3 of Window1/);
const debugRef = Object.entries(dialog.refs).find(([, item]) => item.name === "Debug")?.[0];
assert.ok(debugRef, "Unload error sheet has Debug");
await clickDialogButton("Debug");
await waitFor("debugger stopped on Unload", `window.__step56.log.includes('paused: f_1:3')`);
console.log("pass Unload error retains its line and Debug stops on it");

await reset();
await probe("closeErrorProbe", "ide");
const firstError = snapshot();
const continueRef = Object.entries(firstError.refs).find(
  ([, item]) => item.name === "Continue",
)?.[0];
assert.ok(continueRef, "Unload error sheet has Continue");
await clickDialogButton("Continue");
await waitFor(
  "first Unload error unwound",
  `window.__step56.log.some(x => x.includes('Runtime error in Window1'))`,
);
await waitForSnapshot("first error sheet closed", /^(?![\s\S]*button "Continue")[\s\S]*$/);
// A failing Unload handler still closes the form; Continue with no windows left ends the run.
await waitFor("run ends after Unload error Continue", `window.__step56.run.state() === 'ended'`);
assert.equal(evaluate(`window.__step56.run.windows().length`), 0);
console.log("pass failing Unload still closes the form and Continue ends the run");

await reset();
await probe("oneErrorSheetSetup");
// Waits here, not in the page: a busy machine can take many seconds to start
// the run, and one page evaluation may not take that long.
await waitFor(
  "two timer errors",
  `window.__step56.log.filter((line) => line.includes("Runtime error in")).length >= 2`,
  60_000,
);
assert.equal(evaluate(`document.querySelectorAll(".yore-dialog").length`), 1);
evaluate(`window.__step56.run.end(); true`);
console.log("pass timer errors keep one error sheet open and report every error");

await reset();
await probe("failingDialogSetup");
await clickButton("Window1");
await waitFor(
  "dialog opened",
  `window.__step56.run.windows().some(w => w.getTitle() === 'Window2')`,
);
await clickButton("Window2");
await waitFor(
  "dialog click error",
  `window.__step56.log.some(x => x.includes('Runtime error in'))`,
);
assert.ok(
  log().some((line) => line.includes("Runtime error in Window2.button1_Click")),
  JSON.stringify(log()),
);
assert.equal(log().includes("caller returned"), false);
console.log("pass a failing dialog Click is attributed to its event");

await reset();
const codeWindow = z
  .looseObject({
    during: z.looseObject({
      state: z.string(),
      codeWindow: z.boolean(),
      windowCount: z.number(),
      formCount: z.number(),
    }),
    after: z.string(),
  })
  .parse(await probe("codeWindowProbe"));
assert.deepEqual(codeWindow.during, {
  state: "running",
  codeWindow: true,
  windowCount: 1,
  formCount: 0,
});
assert.equal(codeWindow.after, "ended");
console.log("pass a code-built window keeps the run alive");

await reset();
await probe("computingApplySetup");
await clickButton("Window1");
await waitFor("computing handler entered", `window.__step56.log.includes('computing')`);
evaluate(
  `window.__step56.edit('first'); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
evaluate(`window.__step56.edit('latest'); true`);
await waitFor("computing handler completed", `window.__step56.log.includes('old')`, 5000);
await waitFor(
  "latest edit applied",
  `window.__step56.applied()?.includes('System.print("latest")')`,
);
console.log("pass computing apply reads the editor at the idle point");

await reset();
await probe("computingApplySetup");
evaluate(`window.__step56.edit('latest'); true`);
const idle = z
  .looseObject({ status: z.string() })
  .parse(evaluate(`window.__step56.run.applyCode()`));
assert.equal(idle.status, "applied");
assert.match(z.string().parse(evaluate(`window.__step56.applied()`)), /System\.print\("latest"\)/);
console.log("pass idle apply swaps immediately");

await reset();
await probe("parkedApplySetup");
await clickButton("Window1");
await waitFor(
  "parked dialog opened",
  `window.__step56.run.windows().some(w => w.getTitle() === 'Window2')`,
);
evaluate(
  `window.__step56.edit('latest'); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
await clickButton("Window2");
await waitFor(
  "parked apply complete",
  `window.__step56.applied()?.includes('System.print("latest")')`,
);
assert.ok(log().includes("old"), JSON.stringify(log()));
console.log("pass parked apply waits for idle after the dialog event");

await reset();
await probe("parkedApplySetup", true);
await clickButton("Window1");
await waitFor(
  "breakpoint dialog opened",
  `window.__step56.run.windows().some(w => w.getTitle() === 'Window2')`,
);
evaluate(
  `window.__step56.edit('first'); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
await clickButton("Window2");
await waitFor("breakpoint stop", `window.__step56.log.some(x => x.startsWith('paused: f_2'))`);
evaluate(
  `window.__step56.edit('latest'); window.__step56.next = window.__step56.run.applyCode(); true`,
);
await waitFor(
  "stopped apply complete",
  `window.__step56.applied()?.includes('System.print("latest")')`,
);
evaluate(`window.__step56.run.debug.resume('continue'); true`);
console.log("pass breakpoint stop takes precedence over an armed idle apply");
