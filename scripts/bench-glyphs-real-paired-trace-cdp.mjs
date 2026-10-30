import { spawnSync } from "node:child_process";
const [session, output] = process.argv.slice(2);
const run = spawnSync("bunx", ["agent-browser", "--session", session, "get", "cdp-url"], {
  encoding: "utf8",
});
if (run.status !== 0) throw new Error(run.stderr || run.stdout);
const base = run.stdout
  .trim()
  .replace(/^ws/, "http")
  .replace(/\/devtools\/.*$/, "");
const target = (await (await fetch(`${base}/json`)).json()).find(
  (x) => x.type === "page" && /\?user=/.test(x.url),
);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let id = 0;
const pending = new Map();
let traceComplete;
const complete = new Promise((resolve) => {
  traceComplete = resolve;
});
const events = [];
ws.onmessage = (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.method === "Tracing.dataCollected") events.push(...msg.params.value);
  if (msg.method === "Tracing.tracingComplete") traceComplete();
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(msg.error);
    else resolve(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const key = ++id;
    pending.set(key, { resolve, reject });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
const evaluate = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result
    .value;
const samples = [];
await send("Tracing.start", {
  categories: "devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing,toplevel",
  transferMode: "ReportEvents",
});
for (let pair = 0; pair < 30; pair++) {
  for (const mode of ["control", "main", "candidate"]) {
    const { x, y } = await evaluate(
      `globalThis.__glyphsRealPaired.prepare(${JSON.stringify(mode)},${pair + 200})`,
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
    samples.push(await evaluate("globalThis.__glyphsRealPaired.finish()"));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if ((pair + 1) % 10 === 0) console.error(`Traced ${pair + 1} triplets`);
}
await send("Tracing.end");
await complete;
await Bun.write(output, JSON.stringify({ samples, events }));
console.log(JSON.stringify({ samples: samples.length, events: events.length, output }));
ws.close();
