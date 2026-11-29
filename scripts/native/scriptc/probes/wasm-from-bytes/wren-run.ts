// Runs one Wren program through sdk/wren/wasm.ts, the typed loader, given a
// wasm host. Under Bun the host is the engine's own WebAssembly (bun.ts);
// natively it is wasm-api.ts over Wasmtime (main.ts), per the plan's D5.
import type { WasmHost } from "../../../../../sdk/platform/wasm.ts";
import { loadWren, type WrenCallbacks } from "../../../../../sdk/wren/wasm.ts";

export async function runWren(host: WasmHost, source: string) {
  let output = "";
  const errors: string[] = [];
  let calls = 0;
  const refuse = (what: string) => (): never => {
    throw new Error(`the probe makes no ${what}`);
  };
  const callbacks: WrenCallbacks = {
    write(_id: number, text: string) {
      output += text;
    },
    error(_id: number, type: number, module: string, line: number, message: string) {
      errors.push(`error ${String(type)} ${module}:${String(line)} ${message}`);
    },
    call(_id: number, name: string, arg: string) {
      calls++;
      const answer = `${name}(${arg})`;
      return calls % 2
        ? new Promise<string>((resolve) => {
            queueMicrotask(() => {
              resolve(answer);
            });
          })
        : answer;
    },
    callBin(_id: number, _name: string, bytes: Uint8Array) {
      calls++;
      return bytes.toReversed();
    },
    callSync: refuse("debugger call"),
    callBinSync: refuse("debugger call"),
    loadModule: () => null,
    resolveModule: () => null,
    callLocal: refuse("local call"),
    localBinary: () => null,
    releaseLocal: () => {},
    debugPoll: () => 0,
    debugPause: () => 1,
    watchdogPoll: () => 0,
  };
  const started = performance.now();
  const wren = await loadWren(host, callbacks);
  const loadMs = performance.now() - started;
  const id = wren.wren_vm_new(0);
  const run = async (text: string) => {
    const size = wren.utf8Length(text) + 1;
    const ptr = wren.malloc(size);
    wren.writeUtf8(text, ptr, size);
    try {
      return await wren.interpret(id, ptr);
    } finally {
      wren.free(ptr);
    }
  };
  const ran = performance.now();
  const result = await run(source);
  const runMs = performance.now() - ran;
  // Alternating synchronous/pending replies, then synchronous binary bytes.
  const rounds = 2000;
  const callsStarted = performance.now();
  const callResult = await run(
    `for (i in 0...${String(rounds)}) H.call("echo", "x")\nSystem.print(H.callBin("rev", "abc"))`,
  );
  const callsMs = performance.now() - callsStarted;
  wren.wren_vm_free(id);
  return {
    output,
    errors,
    result,
    callResult,
    calls,
    loadMs,
    runMs,
    callRate: rounds / (callsMs / 1000),
  };
}

/** The program, and the lines either run must print. */
export const SOURCE = [
  "class H {",
  "  foreign static call(name, arg)",
  "  foreign static callBin(name, bytes)",
  "}",
  'System.print("hello from wren")',
  "var sum = 0",
  "for (i in 1..100000) sum = sum + i % 7",
  'System.print("sum %(sum)")',
  "System.print([3, 1, 2].sort().toString)",
  'System.print(H.call("echo", "ü"))',
].join("\n");

export function report(run: Awaited<ReturnType<typeof runWren>>) {
  for (const line of run.output.trimEnd().split("\n")) console.log(`wren: ${line}`);
  for (const line of run.errors) console.log(line);
  console.log(`result: ${String(run.result)}`);
  console.log(`calls: ${String(run.callResult)} ${String(run.calls)}`);
  console.log(`time load-ms ${run.loadMs.toFixed(1)}`);
  console.log(`time run-ms ${run.runMs.toFixed(1)}`);
  console.log(`time host-calls-per-s ${String(Math.round(run.callRate))}`);
}
