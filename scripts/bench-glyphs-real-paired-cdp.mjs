#!/usr/bin/env bun
// Raw CDP click driver for bench-glyphs-real-paired-setup.js in an
// agent-browser session. All page input is trusted Chrome input.
import { spawnSync } from "node:child_process";

const [session, output, countText] = process.argv.slice(2);
if (!session || !output)
  throw new Error(
    "Usage: bun scripts/bench-glyphs-real-paired-cdp.mjs <session> <output.json> [pairs]",
  );
const pairs = Number(countText ?? "100");
const hostLoad = () => {
  const report = spawnSync("uptime", { encoding: "utf8" });
  if (report.status !== 0) throw new Error(report.stderr || report.stdout);
  const value = report.stdout.match(/load averages?:\s*([\d.]+)/)?.[1];
  if (!value) throw new Error(`Could not read one-minute host load: ${report.stdout}`);
  return Number(value);
};
const loadBefore = hostLoad();
if (loadBefore >= 10 && process.env.ALLOW_BUSY !== "1")
  throw new Error(`Host load ${loadBefore} is not quiet enough to measure`);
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
const order = [
  ["control", "candidate", "main"],
  ["main", "candidate", "control"],
  ["candidate", "main", "control"],
  ["control", "main", "candidate"],
  ["main", "control", "candidate"],
  ["candidate", "control", "main"],
];
const samples = [];
const warmupPairs = 50;
for (let pair = 0; pair < warmupPairs + pairs; pair++) {
  const triplet = {};
  for (const mode of order[pair % order.length]) {
    const { x, y } = await evaluate(
      `globalThis.__glyphsRealPaired.prepare(${JSON.stringify(mode)},${pair})`,
    );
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
    triplet[mode] = await evaluate("globalThis.__glyphsRealPaired.finish()");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (pair >= warmupPairs) samples.push(triplet);
  if ((pair + 1) % 25 === 0) console.error(`Completed ${pair + 1} triplets`);
  if ((pair + 1) % 10 === 0 && hostLoad() > 12) {
    const loadAbort = hostLoad();
    await Bun.write(
      output,
      JSON.stringify({ session, pairs, loadBefore, loadAbort, samples }, null, 1),
    );
    throw new Error(`Host load rose to ${loadAbort}; discarded this batch`);
  }
}
const loadAfter = hostLoad();
await Bun.write(
  output,
  JSON.stringify({ session, pairs, loadBefore, loadAfter, samples }, null, 1),
);
const percentile = (values, fraction) => {
  if (values.some((value) => typeof value !== "number" || !Number.isFinite(value)))
    throw new Error("A measured click missed its semantic update or presented frame");
  const sorted = values.slice().sort((a, b) => a - b);
  return +sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2);
};
const metrics = (values) => ({ p50: percentile(values, 0.5), p95: percentile(values, 0.95) });
const byMode = Object.fromEntries(
  ["control", "candidate", "main"].map((mode) => [
    mode,
    {
      clickToPresent: metrics(samples.map((triplet) => triplet[mode].clickToPresent)),
      frameTotalMs: metrics(samples.map((triplet) => triplet[mode].frameTotalMs)),
      frameWindowMs: metrics(samples.map((triplet) => triplet[mode].frameWindowMs)),
      otherWindowMs: metrics(samples.map((triplet) => triplet[mode].otherWindowMs)),
      firstEligibleFrame: samples.filter((triplet) => triplet[mode].firstEligibleFrame === true)
        .length,
      ringWins: samples.reduce((sum, triplet) => sum + triplet[mode].ringWins, 0),
      midFrameWins: samples.reduce((sum, triplet) => sum + triplet[mode].midFrameWins, 0),
      longTasks: samples.reduce((sum, triplet) => sum + triplet[mode].longTasks, 0),
      trusted: samples.every((triplet) => triplet[mode].trusted),
    },
  ]),
);
const paired = {
  candidateVsMain: metrics(samples.map((x) => x.candidate.clickToPresent - x.main.clickToPresent)),
  controlVsMain: metrics(samples.map((x) => x.control.clickToPresent - x.main.clickToPresent)),
  candidateVsControl: metrics(
    samples.map((x) => x.candidate.clickToPresent - x.control.clickToPresent),
  ),
};
await Bun.write(
  output,
  JSON.stringify({ session, pairs, loadBefore, loadAfter, byMode, paired, samples }, null, 1),
);
console.log(JSON.stringify({ pairs, loadBefore, loadAfter, byMode, paired }, null, 2));
ws.close();
