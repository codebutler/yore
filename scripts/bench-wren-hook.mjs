// What the W2 line hook and the W3 watchdog cost a Wren program, measured in
// wasm (the engine pc actually ships). Compares, in one process:
//
//   baseline  — a build of the VM from before the change (pass its glue path)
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
// Run: bun scripts/bench-wren-hook.mjs /tmp/old/wren.mjs   (or node)
// Interleaves variants, reports each one's fastest of N runs.
import { nativeObject, callNativeMethod } from "./native/native-addon-call.mjs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const baselinePath = process.argv[2];
if (!baselinePath) throw new Error("usage: bench-wren-hook.mjs <baseline wren.mjs> [runs]");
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

globalThis.__wrenHosts = {
  write() {},
  /** @param {number} _id @param {number} _type @param {string} _module @param {number} _line @param {string} message */
  error(_id, _type, _module, _line, message) {
    throw new Error(message);
  },
  call: () => Promise.resolve(""),
  callBin: () => Promise.resolve(new Uint8Array(0)),
  debugPoll: () => 0,
  watchdogPoll: () => 0,
  debugPause: () => 1,
};

/** @param {unknown} value */
function admitBenchmarkModule(value) {
  const owner = nativeObject(value, "Wren benchmark module");
  /** @param {string} method @param {unknown[]} args */
  function numeric(method, args) {
    const result = callNativeMethod(owner, method, args);
    if (typeof result !== "number") throw new TypeError(`Wren ${method} returned no number`);
    return result;
  }
  return {
    /** @param {string} name @param {string[]} types @param {unknown[]} args */
    callNumber(name, types, args) {
      return numeric("ccall", [name, "number", types, args]);
    },
    /** @param {number} id */
    freeVm(id) {
      callNativeMethod(owner, "ccall", ["wren_vm_free", null, ["number"], [id]]);
    },
    /** @param {string} source */
    lengthBytesUTF8(source) {
      return numeric("lengthBytesUTF8", [source]);
    },
    /** @param {number} bytes */
    _malloc(bytes) {
      return numeric("_malloc", [bytes]);
    },
    /** @param {string} source @param {number} pointer @param {number} bytes */
    stringToUTF8(source, pointer, bytes) {
      callNativeMethod(owner, "stringToUTF8", [source, pointer, bytes]);
    },
    /** @param {number} pointer */
    _free(pointer) {
      callNativeMethod(owner, "_free", [pointer]);
    },
    /** @param {number} id */
    _wren_watchdog_enable(id) {
      callNativeMethod(owner, "_wren_watchdog_enable", [id]);
    },
    /** @param {number} id @param {number} offset */
    _wren_debug_enable(id, offset) {
      callNativeMethod(owner, "_wren_debug_enable", [id, offset]);
    },
    /** @param {number} id @param {number} line */
    _wren_debug_add_breakpoint(id, line) {
      callNativeMethod(owner, "_wren_debug_add_breakpoint", [id, line]);
    },
    /** @param {number} id @param {number} armed */
    _wren_debug_arm(id, armed) {
      callNativeMethod(owner, "_wren_debug_arm", [id, armed]);
    },
  };
}
/** @param {string} path */
async function load(path) {
  /** @type {unknown} */
  const namespace = await import(pathToFileURL(resolve(path)).href);
  const module = nativeObject(namespace, "Wren benchmark factory module");
  /** @type {unknown} */
  const factory = Reflect.get(module, "default");
  if (typeof factory !== "function") throw new TypeError("Wren benchmark module has no factory");
  /** @type {unknown} */
  const result = await Reflect.apply(factory, undefined, []);
  return admitBenchmarkModule(result);
}

/** @param {ReturnType<typeof admitBenchmarkModule>} module @param {string} source @param {boolean} arm @param {boolean} [watchdog] @param {boolean} [breakpoint] */
function time(module, source, arm, watchdog = false, breakpoint = false) {
  const id = module.callNumber("wren_vm_new", [], []);
  const bytes = module.lengthBytesUTF8(source) + 1;
  const ptr = module._malloc(bytes);
  module.stringToUTF8(source, ptr, bytes);
  try {
    if (watchdog) module._wren_watchdog_enable(id);
    if (arm) {
      module._wren_debug_enable(id, 0);
      if (breakpoint) module._wren_debug_add_breakpoint(id, 100000);
      module._wren_debug_arm(id, 1);
    }
    const started = performance.now();
    const rc = module.callNumber("wren_vm_interpret", ["number", "number"], [id, ptr]);
    const elapsed = performance.now() - started;
    if (rc !== 0) throw new Error(`interpret failed: ${String(rc)}`);
    return elapsed;
  } finally {
    module._free(ptr);
    module.freeVm(id);
  }
}

const baseline = await load(baselinePath);
const vendored = await load(new URL("../vendor/wren/wren.mjs", import.meta.url).pathname);
/** @type {Record<string,(source:string)=>number>} */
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
  const best = Object.fromEntries(
    Object.keys(variants).map(/** @returns {[string,number]} */ (v) => [v, Infinity]),
  );
  for (let run = 0; run < RUNS; run++) {
    for (const [variant, fn] of Object.entries(variants)) {
      best[variant] = Math.min(best[variant], fn(source));
    }
  }
  /** @param {string} v */
  const pct = (v) => `${((best[v] / best.baseline - 1) * 100).toFixed(1).padStart(6)}%`;
  console.log(
    `${name.padEnd(8)} baseline ${best.baseline.toFixed(1).padStart(7)} ms` +
      ["hook off", "watchdog", "armed", "hook on"]
        .map((v) => `  ${v} ${best[v].toFixed(1).padStart(7)} ms ${pct(v)}`)
        .join(""),
  );
}
