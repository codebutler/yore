// Run with `bun scripts/bench-wren.mjs`, or import this module from a
// service-worker-controlled browser page and await benchmarkWren().
import { createVM } from "../sdk/wren/index.ts";

export async function benchmarkWren() {
  /** @typedef {{bootMs:number[],bootMedianMs:number|undefined,callMs:number[],callMedianMs:number|undefined,binary64KiBMs:number[],binaryMedianMs:number|undefined}} BenchmarkResult */
  /** @type {Record<string,Record<string,BenchmarkResult>>} */
  const results = {};
  /** @param {number[]} xs */
  const median = (xs) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
  for (const thread of /** @type {const} */ (["main", "worker"])) {
    results[thread] = {};
    for (const stdlib of [false, true]) {
      /** @type {number[]} */
      const bootMs = [],
        callMs = /** @type {number[]} */ ([]),
        binary64KiBMs = /** @type {number[]} */ ([]);
      for (let sample = 0; sample < 5; sample++) {
        const started = performance.now();
        const vm = await createVM({
          thread,
          stdlib,
          methods: { echo: (s) => s },
          binMethods: { echo: (b) => b, make: () => new Uint8Array(65536) },
        });
        bootMs.push(performance.now() - started);
        try {
          if (sample < 3) {
            const strings = performance.now();
            if (await vm.interpret('for (i in 0...500) { Host.call("echo", "payload") }')) {
              throw new Error("string benchmark failed");
            }
            callMs.push((performance.now() - strings) / 500);
            if (await vm.interpret('var data = Host.callBin("make", "")')) {
              throw new Error("binary setup failed");
            }
            const binary = performance.now();
            if (await vm.interpret('for (i in 0...100) { Host.callBin("echo", data) }')) {
              throw new Error("binary benchmark failed");
            }
            binary64KiBMs.push((performance.now() - binary) / 100);
          }
        } finally {
          await vm.dispose();
        }
      }
      results[thread][stdlib ? "stdlib" : "bare"] = {
        bootMs,
        bootMedianMs: median(bootMs),
        callMs,
        callMedianMs: median(callMs),
        binary64KiBMs,
        binaryMedianMs: median(binary64KiBMs),
      };
    }
  }
  return results;
}

if (import.meta.main) {
  // A CLI realm is a Bun host (a page has bound its own).
  const { bindWasmHost } = await import("../sdk/platform/wasm.ts");
  const { engineWasmHost } = await import("../sdk/platform/engine-wasm.ts");
  bindWasmHost(engineWasmHost);
  const { bindGeneratedBindingsSource } = await import("../sdk/wren/generated-bindings-source.ts");
  const { fullGeneratedBindings } = await import("../sdk/wren/full-generated-bindings.ts");
  bindGeneratedBindingsSource(fullGeneratedBindings);
  console.log(JSON.stringify(await benchmarkWren(), null, 2));
  // The optional stdlib imports long-lived desktop services. The standalone
  // CLI has finished its work; those service timers must not keep it alive.
  process.exit(0);
}
