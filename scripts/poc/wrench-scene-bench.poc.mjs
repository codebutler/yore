// Proof of concept for the Coverage track's drawing v2 (C3): what does one
// scene-per-frame host call cost, per encoding, from a worker VM?
//
// Outside every tsconfig and the `bun test` glob. Run: bun scripts/poc/wrench-scene-bench.poc.mjs
//
// Three encodings of the same N primitives, one host call per "frame":
//   maps   — a List of Maps (what `t.list(t.value(...))` emits today) through
//            Host.callJSON: pure-Wren JSON.stringify on the VM side.
//   flat   — a flat List of numbers and short strings through Host.callJSON
//            (still Wren-side JSON.stringify, but no per-primitive Map).
//   text   — a Wren string builder ("L 1 2 3 4 #fff 1\n…") through Host.call:
//            no JSON on either side; the host splits and parses numbers.
// The host side does what runtime.ts would: parse into primitive objects,
// nothing else. Times are per frame, median of the frame loop.

import { createVM } from "../../sdk/wren/index.ts";
import { bindWasmHost } from "../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../sdk/platform/engine-wasm.ts";
import { registerSurface } from "../../sdk/platform/drawing/surfaces.ts";

// A CLI realm is a Bun host: compile wasm with Bun's own WebAssembly.
bindWasmHost(engineWasmHost);
import { bindGeneratedBindingsSource } from "../../sdk/wren/generated-bindings-source.ts";
import { fullGeneratedBindings } from "../../sdk/wren/full-generated-bindings.ts";
bindGeneratedBindingsSource(fullGeneratedBindings);

const N = Number(process.argv[2] ?? 2000);
const FRAMES = 30;

/** @param {readonly number[]} xs */
const med = (xs) => {
  const value = xs.toSorted((a, b) => a - b).at(Math.floor(xs.length / 2));
  if (value === undefined) throw new Error("No benchmark frames");
  return value;
};

/** @param {string} s */
function parseText(s) {
  const out = [];
  for (const line of s.split("\n")) {
    if (!line) continue;
    const p = line.split(" ");
    out.push({
      type: "line",
      from: [+p[1], +p[2]],
      to: [+p[3], +p[4]],
      color: p[5],
      width: +p[6],
    });
  }
  return out;
}

/** @param {unknown} input */
function parseFlat(input) {
  if (!Array.isArray(input)) throw new TypeError("Flat scene must be an array");
  /** @type {readonly unknown[]} */
  const list = input;
  const out = [];
  for (let i = 0; i < list.length; i += 7) {
    out.push({
      type: list[i],
      from: [list[i + 1], list[i + 2]],
      to: [list[i + 3], list[i + 4]],
      color: list[i + 5],
      width: list[i + 6],
    });
  }
  return out;
}

const scripts = {
  maps: `
    var scene = []
    for (i in 0...${String(N)}) {
      scene.add({"type": "line", "from": [i, i], "to": [i + 10, i + 5], "color": "#ffffff", "width": 1})
    }
    Host.callJSON("scene", scene)`,
  flat: `
    var scene = []
    for (i in 0...${String(N)}) {
      scene.add("line")
      scene.add(i)
      scene.add(i)
      scene.add(i + 10)
      scene.add(i + 5)
      scene.add("#ffffff")
      scene.add(1)
    }
    Host.callJSON("scene", scene)`,
  text: `
    var scene = ""
    for (i in 0...${String(N)}) {
      scene = scene + "L %(i) %(i) %(i + 10) %(i + 5) #ffffff 1\\n"
    }
    Host.call("scene", scene)`,
  textList: `
    var parts = []
    for (i in 0...${String(N)}) {
      parts.add("L %(i) %(i) %(i + 10) %(i + 5) #ffffff 1")
    }
    Host.call("scene", parts.join("\\n"))`,
};

// The route G4 took (2026-09-26): no scene at all. The program draws each
// primitive through its Painter, answered in the VM's own thread by a
// synchronous LocalHost_.local call (wren_host.c's fn_local). Here the
// surface is a no-op backend in this thread, so the number is the binding's
// own cost per call (the Wren call, Ensure, the slot marshal, the adapter);
// CanvasKit's draw is on top of it (measured in the browser: ~3 µs a call
// all told with a reused Paint).
{
  const noop = () => {};
  const unsupportedMetrics = () => {
    throw new Error("Scene benchmark sink provides no font metrics");
  };
  const backend = {
    clear: noop,
    drawPaint: noop,
    drawRRect: noop,
    drawOval: noop,
    drawArc: noop,
    drawPoints: noop,
    drawPath: noop,
    drawQuad: noop,
    drawImage: noop,
    drawPixels: noop,
    measureText: unsupportedMetrics,
    textAscent: unsupportedMetrics,
    saveLayer: noop,
    skew: noop,
    concat: noop,
    clipRect: noop,
    clipRRect: noop,
    clipPath: noop,
    drawRect: noop,
    drawCircle: noop,
    drawLine: noop,
    drawText: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
  };
  registerSurface(1, { begin: () => backend });
  const vm = await createVM({
    stdlib: true,
    write: (s) => process.stdout.write(s),
    onError: (...e) => {
      console.error(...e);
    },
  });
  const frames = [];
  const fresh = [];
  for (let f = 0; f < FRAMES; f++) {
    const painter = `Painter.fromMap_({"width": 400, "height": 300, "density": 1, "surface": 1, "frame": ${String(f + 1)}})`;
    let t = performance.now();
    await vm.interpret(`import "gui/drawing" for Painter, Paint
import "std/color" for Color
Fn.new {
  var p = ${painter}
  var paint = Paint.new().color(Color.accent)
  for (i in 0...${String(N)}) p.drawCircle(i, i, 3, paint)
}.call()`);
    frames.push(performance.now() - t);
    t = performance.now();
    await vm.interpret(`Fn.new {
  var p = ${painter}
  for (i in 0...${String(N)}) p.drawCircle(i, i, 3, Paint.new().color(Color.accent))
}.call()`);
    fresh.push(performance.now() - t);
  }
  await vm.dispose();
  console.log(
    `main  painter  N=${String(N)} frame(median)=${med(frames).toFixed(2)}ms (${((med(frames) / N) * 1000).toFixed(2)} µs a call; a fresh Paint each call: ${((med(fresh) / N) * 1000).toFixed(2)} µs)`,
  );
}

/** @type {Array<"worker">} */
const threads = ["worker"];
for (const thread of threads) {
  for (const [name, body] of Object.entries(scripts)) {
    let hostMs = 0;
    let count = 0;
    const vm = await createVM({
      thread,
      stdlib: true,
      write: (s) => process.stdout.write(s),
      onError: (e) => {
        console.error(e);
      },
      methods: {
        scene: /** @param {unknown} payload */ (payload) => {
          const t = performance.now();
          const prims =
            typeof payload === "string"
              ? payload.startsWith("[")
                ? parseFlat(JSON.parse(payload))
                : parseText(payload)
              : Array.isArray(payload) && typeof payload[0] === "object"
                ? payload
                : parseFlat(payload);
          count = prims.length;
          hostMs += performance.now() - t;
          return "null";
        },
      },
    });
    try {
      const frames = [];
      for (let f = 0; f < FRAMES; f++) {
        const t = performance.now();
        const rc = await vm.interpret(`Fn.new {${body}\n}.call()`);
        if (rc) throw new Error(`${name}: interpret failed (${String(rc)})`);
        frames.push(performance.now() - t);
      }
      console.log(
        `${thread} ${name.padEnd(8)} N=${String(N)} count=${String(count)} frame(median)=${med(frames).toFixed(2)}ms host-parse(avg)=${(hostMs / FRAMES).toFixed(2)}ms`,
      );
    } finally {
      await vm.dispose();
    }
  }
}
