#!/usr/bin/env bun
// Real desktop/runtime regression probes for #1977 R.6–R.8, R.10 and #2180.
// Run after opening a fresh agent-browser session on a dev-server.py page.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const session = process.argv[2];
assert.ok(session, "Usage: wrench-runtime-review.mjs <agent-browser session>");
function ab(...args) {
  const run = spawnSync("bunx", ["agent-browser", "--session", session, "--json", ...args], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  const response = JSON.parse(run.stdout || "{}");
  assert.equal(response.success, true, response.error ?? run.stderr);
  return response.data;
}
const evaluate = (body) => ab("eval", body).result;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function reset() {
  ab("reload");
  for (let n = 0; n < 40; n++) {
    await delay(250);
    try {
      if (evaluate(`import('/sdk/system/apps.ts').then(m => Object.keys(m.APPS).length > 0)`))
        return;
    } catch {
      // The new page has not finished loading.
    }
  }
  throw new Error("Desktop did not compose after reload");
}
async function probe(name, ...args) {
  return evaluate(
    `import('/scripts/e2e/wrench-runtime-probes.ts').then(m => m.${name}(...${JSON.stringify(args)}))`,
  );
}
async function cdpClick(x, y) {
  const cdp = ab("get", "cdp-url").cdpUrl;
  const base = cdp.replace(/^ws/, "http").replace(/\/devtools\/.*$/, "");
  const pages = await (await fetch(`${base}/json`)).json();
  const url = ab("get", "url").url;
  const page = pages.find((p) => p.type === "page" && p.url === url);
  assert.ok(page, `No CDP page for ${url}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const next = ++id;
      const onMessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id !== next) return;
        ws.removeEventListener("message", onMessage);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      };
      ws.addEventListener("message", onMessage);
      ws.send(JSON.stringify({ id: next, method, params }));
    });
  await send("Page.bringToFront");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  ws.close();
}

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
async function waitForSnapshot(label, pattern, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const snapshot = ab("snapshot");
    if (pattern.test(snapshot.snapshot)) return snapshot;
    await delay(30);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function clickButton(formName) {
  const point = await waitFor(
    `${formName} button`,
    `(() => {
      const probe = window.__step56;
      const form = probe?.project?.forms.find(f => f.doc.form.name === ${JSON.stringify(formName)});
      const win = probe?.run?.windows().find(w => w.getTitle() === ${JSON.stringify(formName)});
      const control = form?.doc.controls.find(c => c.name === 'button1');
      if (!win || !control) return null;
      const rect = win.rect(), frame = form.doc.form;
      return {x: rect.left + (rect.width - frame.width) / 2 + control.x + control.width / 2,
              y: rect.top + rect.height - frame.height + control.y + control.height / 2};
    })()`,
  );
  await cdpClick(point.x, point.y);
}
const state = () => evaluate(`window.__step56.run.state()`);
const log = () => evaluate(`window.__step56.log`);

await reset();
const cold = await probe("coldVerbProbe");
assert.equal(cold.atAnswer.answer, "pong");
assert.equal(cold.after.state, "running");
assert.ok(cold.after.windows >= 1);
console.log("pass cold document verb waits for startup and keeps draft open");

await reset();
const closed = await probe("doubleCloseProbe");
assert.equal(closed.log.filter((line) => line === "unload entered").length, 1);
assert.equal(closed.log.filter((line) => line === "unload left").length, 1);
assert.equal(closed.state, "ended");
console.log("pass close action is single flight and ends after Unload");

await reset();
const slow = await probe("slowUnloadProbe");
assert.equal(slow.during, "running");
assert.equal(slow.after, "ended");
console.log("pass an entered Unload may wait beyond the close request limit");

await reset();
await probe("idleClickSetup");
const idleBefore = evaluate(`window.__step56.settled()`);
await clickButton("Form1");
await waitFor(
  "idle click settled",
  `window.__step56.log.includes('clicked') && window.__step56.settled() > ${idleBefore}`,
);
assert.equal(evaluate(`window.__step56.settled()`), idleBefore + 1);
console.log("pass an idle click settles once");

await reset();
await probe("closingSleepSetup");
await clickButton("Form1");
await waitFor("sleeping handler entered", `window.__step56.log.includes('sleep started')`);
assert.equal(evaluate(`window.__step56.log.includes('opened two')`), false);
evaluate(`window.__step56.closeFirst(); true`);
await waitFor(
  "first form closed during sleep",
  `window.__step56.run.windows().every(w => w.getTitle() !== 'Form1')`,
);
assert.equal(state(), "running");
await waitFor(
  "sleeping handler resumed and opened Form2",
  `window.__step56.log.includes('opened two') && window.__step56.run.windows().some(w => w.getTitle() === 'Form2')`,
  5000,
);
evaluate(
  `import('/sdk/system/windows.ts').then(m => m.closeWindow(window.__step56.run.windows().find(w => w.getTitle() === 'Form2')))`,
);
await waitFor("run ends after Form2 closes", `window.__step56.run.state() === 'ended'`);
console.log("pass the windowless run waits for its sleeping handler, then ends");

await reset();
await probe("runawayCloseSetup");
await clickButton("Form1");
await waitFor("runaway handler entered", `window.__step56.log.includes('runaway started')`);
evaluate(`window.__step56.closeFirst(); true`);
await waitFor("runaway close request ends", `window.__step56.run.state() === 'ended'`, 5000);
console.log("pass a runaway handler close request ends at its bound");

await reset();
const error = await probe("closeErrorProbe");
assert.ok(
  error.log.some((line) => line.includes("Runtime error in Form1's close box")),
  JSON.stringify(error),
);
console.log("pass close action error has its action label");

await reset();
await probe("closeErrorProbe", "ide");
const dialog = ab("snapshot");
assert.match(dialog.snapshot, /In Form1\.formUnload at line 3 of Form1/);
const debugRef = Object.entries(dialog.refs).find(([, item]) => item.name === "Debug")?.[0];
assert.ok(debugRef, "Unload error sheet has Debug");
ab("click", `@${debugRef}`);
await waitFor("debugger stopped on Unload", `window.__step56.log.includes('paused: f_1:3')`);
console.log("pass Unload error retains its line and Debug stops on it");

await reset();
await probe("closeErrorProbe", "ide");
const firstError = ab("snapshot");
const continueRef = Object.entries(firstError.refs).find(
  ([, item]) => item.name === "Continue",
)?.[0];
assert.ok(continueRef, "Unload error sheet has Continue");
ab("click", `@${continueRef}`);
await waitFor(
  "first Unload error unwound",
  `window.__step56.log.some(x => x.includes('Runtime error in Form1'))`,
);
await waitForSnapshot("first error sheet closed", /^(?![\s\S]*button "Continue")[\s\S]*$/);
assert.equal(evaluate(`window.__step56.run.windows().length`), 1);
evaluate(`window.__step56.requestClose(); true`);
const secondError = await waitForSnapshot(
  "second close reaches the Unload error",
  /In Form1\.formUnload at line 3 of Form1/,
);
const secondContinueRef = Object.entries(secondError.refs).find(
  ([, item]) => item.name === "Continue",
)?.[0];
assert.ok(secondContinueRef, "second Unload error sheet has Continue");
ab("click", `@${secondContinueRef}`);
await waitFor(
  "second Unload error unwound",
  `window.__step56.log.filter(x => x.includes('Runtime error in Form1')).length === 2`,
);
console.log("pass close box can retry after an Unload error and Continue");

await reset();
const storm = await probe("oneErrorSheetProbe");
assert.ok(storm.errors.length >= 2, JSON.stringify(storm));
assert.equal(storm.sheets, 1);
console.log("pass timer errors keep one error sheet open and report every error");

await reset();
await probe("failingDialogSetup");
await clickButton("Form1");
await waitFor("dialog opened", `window.__step56.run.windows().some(w => w.getTitle() === 'Form2')`);
await clickButton("Form2");
await waitFor(
  "dialog click error",
  `window.__step56.log.some(x => x.includes('Runtime error in'))`,
);
assert.ok(
  log().some((line) => line.includes("Runtime error in Form2.button1_Click")),
  JSON.stringify(log()),
);
assert.equal(log().includes("caller returned"), false);
console.log("pass a failing dialog Click is attributed to its event");

await reset();
const codeWindow = await probe("codeWindowProbe");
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
await clickButton("Form1");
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
const idle = evaluate(`window.__step56.run.applyCode()`);
assert.equal(idle.status, "applied");
assert.match(evaluate(`window.__step56.applied()`), /System\.print\("latest"\)/);
console.log("pass idle apply swaps immediately");

await reset();
await probe("parkedApplySetup");
await clickButton("Form1");
await waitFor(
  "parked dialog opened",
  `window.__step56.run.windows().some(w => w.getTitle() === 'Form2')`,
);
evaluate(
  `window.__step56.edit('latest'); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
await clickButton("Form2");
await waitFor(
  "parked apply complete",
  `window.__step56.applied()?.includes('System.print("latest")')`,
);
assert.ok(log().includes("old"), JSON.stringify(log()));
console.log("pass parked apply waits for idle after the dialog event");

await reset();
await probe("parkedApplySetup", true);
await clickButton("Form1");
await waitFor(
  "breakpoint dialog opened",
  `window.__step56.run.windows().some(w => w.getTitle() === 'Form2')`,
);
evaluate(
  `window.__step56.edit('first'); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
await clickButton("Form2");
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
