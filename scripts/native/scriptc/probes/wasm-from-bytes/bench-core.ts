// Wren on three hosts, one loader: VM start, a loop-heavy program, and the
// host-call round-trip rates: direct replies, resolved and pending promises.
// Medians of ROUNDS runs after one warm-up run.
import type { WasmHost } from "../../../../../sdk/platform/wasm.ts";
import { loadWren, type WrenCallbacks } from "../../../../../sdk/wren/wasm.ts";

const ROUNDS = 5;
const LOOP = [
  "var s = 0",
  "for (i in 1..3000000) s = s + i % 7",
  "var l = []",
  "for (i in 0...200000) l.add(i * 2)",
  "System.print(s + l.count)",
].join("\n");
function callLoop(calls: number, name: string): string {
  return [
    `class ${name} {`,
    "  foreign static call(name, arg)",
    "}",
    `for (i in 0...${String(calls)}) ${name}.call("echo", "x")`,
  ].join("\n");
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

export async function bench(host: WasmHost, only?: "calls", count = 20000) {
  let output = "";
  const refuse = (): never => {
    throw new Error("not used by the bench");
  };
  let mode = "sync";
  const callbacks: WrenCallbacks = {
    write(_id: number, text: string) {
      output += text;
    },
    error(_id: number, _type: number, _module: string, _line: number, message: string) {
      throw new Error(message);
    },
    call(_id: number, _name: string, arg: string) {
      if (mode === "resolved") return Promise.resolve(arg);
      if (mode === "pending")
        return new Promise<string>((resolve) => {
          queueMicrotask(() => {
            resolve(arg);
          });
        });
      return arg;
    },
    callBin(_id: number, _name: string, bytes: Uint8Array) {
      return bytes;
    },
    callSync: refuse,
    callBinSync: refuse,
    loadModule: () => null,
    resolveModule: () => null,
    callLocal: refuse,
    localBinary: () => null,
    releaseLocal: () => {},
    debugPoll: () => 0,
    debugPause: () => 1,
    watchdogPoll: () => 0,
  };
  const t0 = performance.now();
  const wren = await loadWren(host, callbacks);
  const loadMs = performance.now() - t0;
  const run = async (id: number, text: string) => {
    const size = wren.utf8Length(text) + 1;
    const ptr = wren.malloc(size);
    wren.writeUtf8(text, ptr, size);
    try {
      const code = await wren.interpret(id, ptr);
      if (code !== 0) throw new Error(`interpret returned ${String(code)}`);
    } finally {
      wren.free(ptr);
    }
  };
  const vmNew: number[] = [];
  const loop: number[] = [];
  const calls: number[] = [];
  const resolvedCalls: number[] = [];
  const asyncCalls: number[] = [];
  for (let round = 0; round <= ROUNDS; round++) {
    const a = performance.now();
    const id = wren.wren_vm_new(0);
    const b = performance.now();
    if (only !== "calls") await run(id, LOOP);
    const c = performance.now();
    mode = "sync";
    await run(id, callLoop(count, "H"));
    const d = performance.now();
    mode = "resolved";
    await run(id, callLoop(count, "A"));
    const e = performance.now();
    mode = "pending";
    await run(id, callLoop(count, "P"));
    const f = performance.now();
    wren.wren_vm_free(id);
    if (round === 0) continue;
    vmNew.push(b - a);
    loop.push(c - b);
    calls.push(count / ((d - c) / 1000));
    resolvedCalls.push(count / ((e - d) / 1000));
    asyncCalls.push(count / ((f - e) / 1000));
  }
  if (only !== "calls" && !output.includes("9199997"))
    throw new Error(`unexpected output ${output.slice(0, 80)}`);
  return {
    loadMs: Math.round(loadMs * 10) / 10,
    vmNewMs: Math.round(median(vmNew) * 100) / 100,
    loopMs: Math.round(median(loop)),
    syncHostCallsPerS: Math.round(median(calls)),
    resolvedHostCallsPerS: Math.round(median(resolvedCalls)),
    asyncHostCallsPerS: Math.round(median(asyncCalls)),
  };
}
