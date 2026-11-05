import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
declare function wtLoadWat(wat: Uint8Array): number;
declare function wtCall(
  handle: number,
  name: Uint8Array,
  arg: number,
  onImport: (index: number, arg: number) => number,
): number;
declare function wtErrorLen(): number;
declare function wtErrorCopy(out: Uint8Array): void;
declare function wtSharedData(): bigint;
const ffi = createRequire(import.meta.url)("node:ffi") as {
  toArrayBuffer(p: bigint, n: number, copy: boolean): ArrayBuffer;
};
const handle = wtLoadWat(new Uint8Array(readFileSync(process.argv[2]!)));
if (handle < 0) {
  const o = new Uint8Array(wtErrorLen());
  wtErrorCopy(o);
  throw new Error(new TextDecoder().decode(o));
}
const heap = new Int32Array(ffi.toArrayBuffer(wtSharedData(), 65536, false));
console.log("buffer is SharedArrayBuffer:", heap.buffer instanceof SharedArrayBuffer);
try {
  console.log("Atomics.load on borrowed view:", Atomics.load(heap, 1));
} catch (e) {
  console.log("Atomics.load threw:", (e as Error).message);
}
try {
  console.log("Atomics.notify on borrowed view:", Atomics.notify(heap, 0, 1));
} catch (e) {
  console.log("Atomics.notify threw:", (e as Error).message);
}
try {
  console.log("Atomics.wait on borrowed view:", Atomics.wait(heap, 0, 5, 10));
} catch (e) {
  console.log("Atomics.wait threw:", (e as Error).message);
}
