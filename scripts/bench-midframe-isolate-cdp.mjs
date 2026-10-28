#!/usr/bin/env bun
// Alternating same-window comparison of mid-frame drain on/off. Use only
// after installing bench-glyphs-real-paired-setup.js and its prepare override.
import { spawnSync } from "node:child_process";

const [session, output] = process.argv.slice(2);
if (!session || !output) throw new Error("Usage: bun <script> <agent-browser session> <output>");
const run = spawnSync("bunx", ["agent-browser", "--session", session, "get", "cdp-url"], {
  encoding: "utf8",
});
if (run.status !== 0) throw new Error(run.stderr || run.stdout);
const base = run.stdout
  .trim()
  .replace(/^ws/, "http")
  .replace(/\/devtools\/.*$/, "");
const pages = await (await fetch(`${base}/json`)).json();
const page = pages.find((item) => item.type === "page" && /\?user=/.test(item.url));
if (!page) throw new Error("Agent-browser page missing");
const ws = new WebSocket(page.webSocketDebuggerUrl);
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
for (let pair = 0; pair < 150; pair++) {
  const triplet = {};
  for (const variant of pair % 2 ? ["off", "on"] : ["on", "off"]) {
    await evaluate(`globalThis.__forceMidFrame=${variant === "on"}`);
    const { x, y } = await evaluate(`globalThis.__glyphsRealPaired.prepare("candidate",${pair})`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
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
    triplet[variant] = await evaluate("globalThis.__glyphsRealPaired.finish()");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Reactivate another window between candidate clicks. The observed
    // mailbox race happens when a real user switches active windows.
    const main = await evaluate(`globalThis.__glyphsRealPaired.prepare("main",${pair})`);
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: main.x,
      y: main.y,
      button: "none",
    });
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: main.x,
      y: main.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: main.x,
      y: main.y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await evaluate("globalThis.__glyphsRealPaired.finish()");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (pair >= 50) samples.push(triplet);
  if ((pair + 1) % 25 === 0) console.error(`Completed ${pair + 1} pairs`);
}
const metric = (values) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    p50: +sorted[49].toFixed(2),
    p95: +sorted[94].toFixed(2),
  };
};
const fields = ["clickToPresent", "frameTotalMs", "frameWindowMs", "otherWindowMs"];
const summary = Object.fromEntries(
  ["on", "off"].map((variant) => [
    variant,
    {
      ...Object.fromEntries(
        fields.map((field) => [field, metric(samples.map((row) => row[variant][field]))]),
      ),
      midFrameWins: samples.reduce((sum, row) => sum + row[variant].midFrameWins, 0),
      ringWins: samples.reduce((sum, row) => sum + row[variant].ringWins, 0),
    },
  ]),
);
summary.onMinusOff = Object.fromEntries(
  fields.map((field) => [field, metric(samples.map((row) => row.on[field] - row.off[field]))]),
);
await Bun.write(output, JSON.stringify({ summary, samples }, null, 1));
console.log(JSON.stringify(summary, null, 2));
ws.close();
