/** @import { WrenCallbacks, WrenWasm } from "../sdk/wren/wasm.ts" */
// What the W2 line hook and the W3 watchdog cost a Wren program, measured in
// wasm (the engine pc actually ships). Compares, in one process:
//
//   baseline  — a build of the VM from before the change (pass its wren.wasm)
//   hook off  — the vendored VM, no hook installed (every normal interpret)
//   watchdog  — the vendored VM with the watchdog's interrupt hook installed
//   armed     — the vendored VM armed for debugging with no breakpoints: an
//               IDE run with nothing to stop for (the line hook stays off)
//   hook on   — armed with a breakpoint on a line that never runs: the line
//               hook's full cost
//
// Build the baseline with the SAME emcc as the vendored VM, or the numbers
// compare compilers rather than the hook:
//
//   git show <old-rev>:vendor/wren/build.sh    > /tmp/old/build.sh
//   git show <old-rev>:vendor/wren/wren_host.c > /tmp/old/wren_host.c
//   WREN_SRC=<checkout of the old VM> bash /tmp/old/build.sh
//
// The baseline must be a glue-free build (build.sh from the typed loader on):
// sdk/wren/wasm.ts loads both.
//
// Run: bun scripts/bench-wren-hook.mjs /tmp/old/wren.wasm
// Interleaves variants, reports each one's fastest of N runs.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { engineWasmHost } from "../sdk/platform/engine-wasm.ts";
import { loadWren, WREN_WASM_URL } from "../sdk/wren/wasm.ts";

const baselinePath = process.argv[2];
if (!baselinePath) throw new Error("usage: bench-wren-hook.mjs <baseline wren.wasm> [runs]");
const RUNS = Number(process.argv[3] ?? 7);

const PROGRAMS = {
  fib: `
class Fib {
  static get(n) {
    if (n < 2) return n
    return get(n - 1) + get(n - 2)
  }
}
Fib.get(25)`,
  loop: `
var sum = 0
for (i in 0...2000000) sum = sum + i`,
  // The safepoint's worst case: a back-jump every four instructions.
  tight: `
var n = 0
while (n < 3000000) n = n + 1`,
  methods: `
class Toggle {
  construct new(v) { _v = v }
  value { _v }
  flip() {
    _v = !_v
    return this
  }
}
var t = Toggle.new(true)
for (i in 0...300000) t = t.flip().flip()`,
  strings: `
var parts = []
for (i in 0...3000) parts.add(i.toString)
var joined = parts.join(",")
var count = 0
for (s in joined.split(",")) if (s == "99") count = count + 1`,
};

const unused = () => {
  throw new Error("not used by the benchmark");
};
/** @type {WrenCallbacks} */
const callbacks = {
  write() {},
  error(_id, _type, _module, _line, message) {
    throw new Error(message);
  },
  call: () => Promise.resolve(""),
  callBin: () => Promise.resolve(new Uint8Array(0)),
  callSync: unused,
  callBinSync: unused,
  loadModule: () => null,
  resolveModule: () => null,
  callLocal: unused,
  localBinary: () => null,
  releaseLocal() {},
  debugPoll: () => 0,
  watchdogPoll: () => 0,
  debugPause: () => 1,
};

/** @param {URL} url */
function load(url) {
  return loadWren(engineWasmHost, callbacks, url);
}

/** @param {WrenWasm} module @param {string} source @param {boolean} arm @param {boolean} [watchdog] @param {boolean} [breakpoint] */
async function time(module, source, arm, watchdog = false, breakpoint = false) {
  const id = module.wren_vm_new(0);
  const bytes = module.utf8Length(source) + 1;
  const ptr = module.malloc(bytes);
  module.writeUtf8(source, ptr, bytes);
  try {
    if (watchdog) module.wren_watchdog_enable(id);
    if (arm) {
      module.wren_debug_enable(id, 0);
      if (breakpoint) module.wren_debug_add_breakpoint(id, 100000);
      module.wren_debug_arm(id, 1, 0);
    }
    const started = performance.now();
    const rc = await module.interpret(id, ptr);
    const elapsed = performance.now() - started;
    if (rc !== 0) throw new Error(`interpret failed: ${String(rc)}`);
    return elapsed;
  } finally {
    module.free(ptr);
    module.wren_vm_free(id);
  }
}

const baseline = await load(pathToFileURL(resolve(baselinePath)));
const vendored = await load(WREN_WASM_URL);
/** @type {Record<string, (src: string) => Promise<number>>} */
const variants = {
  baseline: (src) => time(baseline, src, false),
  "hook off": (src) => time(vendored, src, false),
  watchdog: (src) => time(vendored, src, false, true),
  armed: (src) => time(vendored, src, true, true),
  "hook on": (src) => time(vendored, src, true, true, true),
};

console.log(
  `runtime: ${typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`}, fastest of ${String(RUNS)}`,
);
for (const [name, source] of Object.entries(PROGRAMS)) {
  const best = Object.fromEntries(Object.keys(variants).map((v) => [v, Infinity]));
  for (let run = 0; run < RUNS; run++) {
    for (const [variant, fn] of Object.entries(variants)) {
      best[variant] = Math.min(best[variant] ?? Infinity, await fn(source));
    }
  }
  /** @param {string} v */
  const pct = (v) =>
    `${(((best[v] ?? Infinity) / (best.baseline ?? Infinity) - 1) * 100).toFixed(1).padStart(6)}%`;
  console.log(
    `${name.padEnd(8)} baseline ${(best.baseline ?? Infinity).toFixed(1).padStart(7)} ms` +
      ["hook off", "watchdog", "armed", "hook on"]
        .map((v) => `  ${v} ${(best[v] ?? Infinity).toFixed(1).padStart(7)} ms ${pct(v)}`)
        .join(""),
  );
}
