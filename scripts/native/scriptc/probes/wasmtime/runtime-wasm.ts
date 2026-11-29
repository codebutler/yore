import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

declare function wtLoadWat(wat: Uint8Array): number;
declare function wtCall(
  handle: number,
  name: Uint8Array,
  arg: number,
  onImport: (index: number, arg: number) => number,
): number;
declare function wtMemoryData(handle: number): bigint;
declare function wtMemorySize(handle: number): bigint;
declare function wtErrorLen(): number;
declare function wtErrorCopy(out: Uint8Array): void;

const ffi = createRequire(import.meta.url)("node:ffi") as {
  toArrayBuffer(pointer: bigint, length: number, copy: boolean): ArrayBuffer;
};
const encoder = new TextEncoder();
const name = (text: string): Uint8Array => encoder.encode(text);
function lastError(): string {
  const out = new Uint8Array(wtErrorLen());
  wtErrorCopy(out);
  return new TextDecoder().decode(out);
}
function check(label: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${detail}`);
}

// The module's text is read when the program runs: the build never saw it.
const watPath = process.argv[2] ?? "module.wat";
const handle = wtLoadWat(new Uint8Array(readFileSync(watPath)));
if (handle < 0) throw new Error(lastError());

// 1. An export calls an import; the import (TypeScript) re-enters another export.
let imports = 0;
const onImport = (index: number, arg: number): number => {
  imports++;
  if (index === 0) return wtCall(handle, name("inc"), arg, onImport); // re-entrant
  return -1;
};
check(
  "export -> import -> re-entrant export",
  wtCall(handle, name("run"), 5, onImport) === 106,
  `run(5) = ${String(wtCall(handle, name("run"), 5, onImport))}`,
);

// 2. A borrowed view over the instance's memory: TypeScript writes, wasm reads, and back.
const view = (): Uint8Array =>
  new Uint8Array(ffi.toArrayBuffer(wtMemoryData(handle), Number(wtMemorySize(handle)), false));
view()[8] = 77;
const loaded = wtCall(handle, name("load8"), 8, onImport);
wtCall(handle, name("store8"), 12, onImport);
check(
  "memory aliasing",
  loaded === 77 && view()[12] === 42,
  `wasm read ${String(loaded)}, TS read ${String(view()[12])}`,
);

// 3. Grow, then a fresh view reaches the new page.
const before = Number(wtMemorySize(handle));
wtCall(handle, name("grow"), 1, onImport);
const after = Number(wtMemorySize(handle));
view()[after - 1] = 9;
check(
  "memory.grow + re-view",
  after === before + 65536 && wtCall(handle, name("load8"), after - 1, onImport) === 9,
  `${String(before)} -> ${String(after)} bytes`,
);

// 4. SIMD runs (bytes supplied at runtime, so scriptc never translated them).
check(
  "simd",
  wtCall(handle, name("simd"), 3, onImport) === 12,
  `simd(3) = ${String(wtCall(handle, name("simd"), 3, onImport))}`,
);

// 5. Throughput of wasm -> TypeScript -> wasm round trips.
const N = 1_000_000;
imports = 0;
let t = performance.now();
let acc = 0;
for (let i = 0; i < N; i++) acc += wtCall(handle, name("run"), i, onImport);
let ms = performance.now() - t;
console.log(
  `RATE export->import->export: ${String(Math.round(N / (ms / 1000)))} round trips/s (${String(imports)} imports, acc ${String(acc)})`,
);
// Many imports inside one export call: the cost a syscall-heavy guest pays.
t = performance.now();
const inner = wtCall(handle, name("loop_import"), N, (_i, a) => a + 1);
ms = performance.now() - t;
console.log(
  `RATE wasm->TS import calls: ${String(Math.round(N / (ms / 1000)))} calls/s (result ${String(inner)})`,
);
