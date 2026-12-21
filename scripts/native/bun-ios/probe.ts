// Phase 1 probe: console output, bun:ffi against a statically linked C function, and wasm.
import { CString, dlopen, FFIType } from "bun:ffi";
// The same module as `wasmBytes` below, as a file with a constant path: an --aot build compiles it ahead of time.
import addWasmPath from "./add.wasm" with { type: "file" };

const lines: string[] = [];
const say = (s: string) => {
  lines.push(s);
  console.log(s);
};

say(
  `bun ${Bun.version} (${Bun.revision.slice(0, 9)}) on ${process.platform}/${process.arch}, pid ${String(process.pid)}`,
);
say(`compute: 6 * 7 = ${String(6 * 7)}; fib(25) = ${String(fib(25))}`);

function fib(n: number): number {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

try {
  const lib = dlopen(process.execPath, {
    bi_probe_add: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    bi_probe_hello: { args: [], returns: FFIType.ptr },
  });
  say(`ffi: bi_probe_add(40, 2) = ${String(lib.symbols.bi_probe_add(40, 2))}`);
  const hello = lib.symbols.bi_probe_hello();
  say(`ffi: bi_probe_hello() = "${hello === null ? "(null)" : new CString(hello)}"`);
} catch (e) {
  say(`ffi: FAILED ${String(e)}`);
}

// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const wasmBytes = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01,
  0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x09,
  0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
]);
// BI_PROBE_WASM=bytes|file runs one leg only.
const wasmLeg = process.env.BI_PROBE_WASM;
for (const [label, bytes] of [
  ["wasm (runtime bytes)", wasmLeg === "file" ? undefined : wasmBytes],
  [
    "wasm (imported file)",
    wasmLeg === "bytes" ? undefined : new Uint8Array(await Bun.file(addWasmPath).arrayBuffer()),
  ],
] as const) {
  if (!bytes) continue;
  try {
    const { instance } = await WebAssembly.instantiate(bytes);
    const add = instance.exports.add as (a: number, b: number) => number;
    say(`${label}: add(40, 2) = ${String(add(40, 2))}`);
  } catch (e) {
    say(`${label}: FAILED ${String(e)}`);
  }
}

const mem = process.memoryUsage();
say(
  `memory: rss ${(mem.rss / 1048576).toFixed(1)} MB, heapUsed ${(mem.heapUsed / 1048576).toFixed(1)} MB`,
);
await Bun.sleep(Number(process.env.BI_PROBE_LINGER_MS ?? 0));
say("probe done");
