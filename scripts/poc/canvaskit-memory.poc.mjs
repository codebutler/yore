#!/usr/bin/env bun
// What drawing costs a Wren program's worker (G4 follow-up): memory with 1, 4
// and 8 programs holding a painting Canvas (and the same programs without
// one), and how long each worker takes to get CanvasKit ready. Drives the real
// desktop through agent-browser, a fresh page per configuration.
//
//   python3 dev-server.py 8744 &
//   bun scripts/poc/canvaskit-memory.poc.mjs [session] [url]
//
// Memory is `performance.measureUserAgentSpecificMemory()` (the page is
// cross-origin isolated): the total, and the dedicated workers' share. It does
// not count compiled wasm code; the renderer process's RSS, which would, was
// too noisy to read (its no-canvas baseline alone ranged 590–1270 MB between
// runs). Load times come from the worker's own trace
// (`yore.wrench.frameDebug`, "CanvasKit ready in N ms"), in the order the
// workers got there; `--no-share` makes every worker compile CanvasKit itself
// (kit-module.ts), and `--only=8` runs just the 8-program pair.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const args = process.argv.slice(2);
// --no-share: every worker compiles CanvasKit itself (yore.canvas.kitShare=0).
const share = !args.includes("--no-share");
const [session = "ckmem", url = "http://127.0.0.1:8744/?user=Eric&saver=0&welcome=0"] = args.filter(
  (a) => !a.startsWith("--"),
);

function ab(...args) {
  const run = spawnSync("bunx", ["agent-browser", "--session", session, "--json", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  const envelope = JSON.parse(run.stdout || "{}");
  assert.equal(envelope.success, true, envelope.error ?? run.stderr);
  return envelope.data;
}
const evaluate = (fn, ...args) =>
  ab("eval", `(${fn.toString()})(...${JSON.stringify(args)})`).result;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, fn, ms = 120_000) {
  for (let i = 0; i < ms / 500; i++) {
    const value = evaluate(fn);
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// One program: a window with a Canvas whose Paint draws every frame.
const PROGRAM = (i, draw) =>
  draw
    ? `
import "gui/toolkit" for Window
import "gui/pictures" for Canvas
import "gui/drawing" for Paint
import "std/color" for Color
var ink = Paint.new().stroke(3).color(Color.accent)
var canvas = Canvas.new()
var t = 0
canvas.onUpdate {|e| t = t + e.elapsed }
canvas.onPaint {|e|
  var p = e.painter
  p.clear(Color.window)
  p.drawCircle(p.width / 2 + (t * 40 % 60), p.height / 2, 30, ink)
}
canvas.animate = true
Window.new().title("m${i}").setBodySize(200, 150).children([canvas]).show()
`
    : `
import "gui/toolkit" for Window, Label
Window.new().title("m${i}").setBodySize(200, 150).children([Label.new("no canvas")]).show()
`;

async function measure(n, draw) {
  ab("open", url);
  await until("the desktop", () => !!document.querySelector("#yore-taskbar"));
  evaluate((share) => {
    localStorage.setItem("yore.wrench.frameDebug", "1");
    if (share) localStorage.removeItem("yore.canvas.kitShare");
    else localStorage.setItem("yore.canvas.kitShare", "0");
    return true;
  }, share);
  ab("reload");
  await until("the desktop", () => !!document.querySelector("#yore-taskbar"));
  await sleep(2000);
  evaluate(
    (n, sources) => {
      window.__ckmem = { done: false };
      // The per-frame trace floods the console buffer: keep the load lines here.
      const loads = [];
      const log = console.log.bind(console);
      console.log = (...a) => {
        const m = a
          .join(" ")
          .match(/CanvasKit ready in ([\d.]+) ms(?: \((shared module|compiled here)\))?/);
        if (m) loads.push(`${Number(m[1]).toFixed(0)}${m[2] === "shared module" ? "s" : ""}`);
        log(...a);
      };
      (async () => {
        const { createVM } = await import("/sdk/wren/index.ts");
        const vms = [];
        const started = performance.now();
        for (let i = 0; i < n; i++) {
          const vm = await createVM({
            stdlib: true,
            thread: "worker",
            write: () => {},
            onError: (...e) => console.warn("[ckmem]", ...e),
          });
          vms.push(vm);
          await vm.interpret(sources[i]);
        }
        const running = performance.now() - started;
        await new Promise((r) => setTimeout(r, 4000));
        const m = await performance.measureUserAgentSpecificMemory();
        let workers = 0;
        let count = 0;
        for (const b of m.breakdown)
          if (b.attribution.some((a) => a.scope === "DedicatedWorkerGlobalScope")) {
            workers += b.bytes;
            count++;
          }
        window.__ckmem = { done: true, total: m.bytes, workers, count, running, loads, vms };
      })().catch((e) => (window.__ckmem = { done: true, error: String(e) }));
      return true;
    },
    n,
    Array.from({ length: n }, (_, i) => PROGRAM(i, draw)),
  );
  const result = await until(
    "the measurement",
    () => window.__ckmem?.done && JSON.stringify({ ...window.__ckmem, vms: undefined }),
    240_000,
  );
  const r = JSON.parse(result);
  if (r.error) throw new Error(r.error);
  const loads = r.loads;
  evaluate(() => {
    for (const vm of window.__ckmem.vms ?? []) vm.dispose();
    return true;
  });
  const mb = (b) => (b / 1024 / 1024).toFixed(1);
  console.log(
    `N=${n} ${draw ? "canvas   " : "no canvas"} total ${mb(r.total)} MB, workers ${mb(r.workers)} MB in ${r.count} (${mb(r.workers / Math.max(1, r.count))} MB each)` +
      (loads.length
        ? `; CanvasKit ready: ${loads.join(", ")} ms${share ? " (s: from the shared module)" : ""}`
        : ""),
  );
  return { n, draw, ...r };
}

ab("--args", "--no-sandbox", "open", url);
await until("the desktop", () => !!document.querySelector("#yore-taskbar"));
const env = evaluate(() =>
  JSON.stringify({
    ua: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0],
    cores: navigator.hardwareConcurrency,
    dpr: devicePixelRatio,
    isolated: crossOriginIsolated,
  }),
);
console.log("env", env, share ? "(shared CanvasKit module)" : "(each worker compiles its own)");
// --only=8: just the 8-program configurations (repeat runs for the A/B).
const only = Number(args.find((a) => a.startsWith("--only="))?.slice(7) ?? 0);
for (const [n, draw] of [
  [1, false],
  [1, true],
  [4, false],
  [4, true],
  [8, false],
  [8, true],
].filter(([n]) => !only || n === only))
  await measure(n, draw);
