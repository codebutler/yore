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
async function probe(name) {
  return evaluate(`import('/scripts/e2e/wrench-runtime-probes.ts').then(m => m.${name}())`);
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
await cdpClick(455, 165);
await delay(400);
const idleAfter = evaluate(`({settled: window.__step56.settled(), log: window.__step56.log})`);
assert.equal(idleAfter.settled, idleBefore + 1, JSON.stringify(idleAfter));
assert.ok(idleAfter.log.includes("clicked"), JSON.stringify(idleAfter));
console.log("pass an idle click settles once");

await reset();
await probe("closingSleepSetup");
const beforeClick = evaluate(`window.__step56.settled()`);
await cdpClick(455, 165);
await delay(60);
evaluate(`window.__step56.closeFirst(); true`);
await delay(120);
assert.equal(evaluate(`window.__step56.run.state()`), "running");
await delay(800);
const resumed = evaluate(
  `({state: window.__step56.run.state(), windows: window.__step56.run.windows().map(w => w.getTitle()), log: window.__step56.log, settled: window.__step56.settled()})`,
);
assert.equal(resumed.state, "running");
assert.ok(resumed.windows.includes("Form2"), JSON.stringify(resumed));
assert.ok(resumed.log.includes("opened two"), JSON.stringify(resumed));
assert.ok(resumed.settled >= beforeClick + 1, JSON.stringify(resumed));
console.log("pass the run stays alive until a closed form's sleeping handler opens Form2");

await reset();
await probe("runawayCloseSetup");
await cdpClick(455, 165);
await delay(70);
evaluate(`window.__step56.closeFirst(); true`);
for (let n = 0; n < 20 && evaluate(`window.__step56.run.state()`) !== "ended"; n++)
  await delay(200);
assert.equal(evaluate(`window.__step56.run.state()`), "ended");
console.log("pass a runaway handler's close request ends at its bound");

await reset();
const error = await probe("closeErrorProbe");
assert.ok(error.log.some((line) => line.includes("Runtime error in Form1's close box")));
console.log("pass close action error has its action label");

await reset();
const storm = await probe("oneErrorSheetProbe");
assert.ok(storm.errors.length >= 2, JSON.stringify(storm));
if (!ab("get", "url").url.includes("renderer=skia")) assert.equal(storm.sheets, 1);
console.log("pass timer errors keep one error sheet open and report every error");

await reset();
await probe("computingApplySetup");
await cdpClick(455, 165);
await delay(75);
evaluate(
  `window.__step56.edit("first"); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
evaluate(`window.__step56.edit("latest"); true`);
await delay(1450);
const applied = evaluate(`({applied: window.__step56.applied(), log: window.__step56.log})`);
assert.match(applied.applied, /System\.print\("latest"\)/);
assert.ok(applied.log.includes("old"));
console.log("pass computing apply reads the editor at the idle point");

await reset();
await probe("computingApplySetup");
evaluate(`window.__step56.edit("latest"); true`);
const idle = evaluate(`window.__step56.run.applyCode()`);
assert.equal(idle.status, "applied");
assert.match(evaluate(`window.__step56.applied()`), /System\.print\("latest"\)/);
console.log("pass idle apply swaps immediately");

await reset();
await probe("parkedApplySetup");
await cdpClick(455, 165);
await delay(300);
evaluate(
  `window.__step56.edit("latest"); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
await cdpClick(455, 165);
await delay(650);
const parked = evaluate(`({applied: window.__step56.applied(), log: window.__step56.log})`);
assert.match(parked.applied, /System\.print\("latest"\)/);
assert.ok(parked.log.includes("old"), JSON.stringify(parked));
console.log("pass parked apply waits for idle after the dialog event");

await reset();
evaluate(`import('/scripts/e2e/wrench-runtime-probes.ts').then(m => m.parkedApplySetup(true))`);
await cdpClick(455, 165);
await delay(300);
evaluate(
  `window.__step56.edit("first"); window.__step56.pending = window.__step56.run.applyCode(); true`,
);
await cdpClick(455, 165);
await delay(350);
assert.ok(evaluate(`window.__step56.log.some(x => x.startsWith('paused: f_2'))`));
evaluate(
  `window.__step56.edit("latest"); window.__step56.next = window.__step56.run.applyCode(); true`,
);
await delay(450);
const stopped = evaluate(`({applied: window.__step56.applied(), log: window.__step56.log})`);
assert.match(stopped.applied, /System\.print\("latest"\)/);
assert.ok(stopped.log.some((line) => line.startsWith("paused: f_2")));
evaluate(`window.__step56.run.debug.resume('continue'); true`);
console.log("pass breakpoint stop takes precedence over an armed idle apply");
