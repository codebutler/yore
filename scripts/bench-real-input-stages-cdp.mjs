#!/usr/bin/env bun
// Drive an agent-browser session through its own CDP endpoint. Real trusted
// Input.dispatchMouseEvent events, never page-created synthetic events.
import { spawnSync } from "node:child_process";

const [session, output] = process.argv.slice(2);
if (!session || !output)
  throw new Error("Usage: bun scripts/bench-real-input-stages-cdp.mjs <session> <output.json>");
const run = spawnSync("bunx", ["agent-browser", "--session", session, "get", "cdp-url"], {
  encoding: "utf8",
});
if (run.status !== 0) throw new Error(run.stderr || run.stdout);
const base = run.stdout
  .trim()
  .replace(/^ws/, "http")
  .replace(/\/devtools\/.*$/, "");
const targets = await (await fetch(`${base}/json`)).json();
const target = targets.find((item) => item.type === "page" && /\?user=/.test(item.url));
if (!target) throw new Error("Agent-browser page target missing");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let id = 0;
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const key = ++id;
    const onMessage = (event) => {
      const reply = JSON.parse(String(event.data));
      if (reply.id !== key) return;
      ws.removeEventListener("message", onMessage);
      if (reply.error || reply.exceptionDetails) reject(new Error(JSON.stringify(reply)));
      else resolve(reply.result);
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id: key, method, params }));
  });
const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result
    .value;
const samples = [];
for (let index = 0; index < 60; index++) {
  const { x, y } = await evaluate(`globalThis.__realInputProbe.prepare(${index})`);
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
  samples.push(await evaluate("globalThis.__realInputProbe.finish()"));
  await new Promise((resolve) => setTimeout(resolve, 45));
}
await evaluate("globalThis.__realInputProbe.restore()");
ws.close();
await Bun.write(output, JSON.stringify({ session, samples: samples.slice(10) }, null, 1));
const missing = samples
  .slice(10)
  .filter((sample) => !sample.marks.some((mark) => mark.name === "app.handler.start"));
console.log(JSON.stringify({ output, measured: 50, missingHandlers: missing.length }));
