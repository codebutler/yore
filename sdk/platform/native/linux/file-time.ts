// When a file was written, to the nanosecond. Node's calls take seconds as a
// fraction, which has no room for all of them.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";

const symbols = {
  utimensat: { args: ["i32", "buffer", "buffer", "i32"], returns: "i32" },
} as const;
interface Calls {
  utimensat(folder: number, path: Uint8Array, times: Uint8Array, flags: number): number;
}
/** AT_FDCWD: the path is a whole one. The tests run on a Mac too. */
const [LIBRARY, HERE] =
  process.platform === "darwin"
    ? (["/usr/lib/libSystem.B.dylib", -2] as const)
    : (["libc.so.6", -100] as const);
const SECOND = 1_000_000_000n;

let calls: Calls | null = null;

/** Says that the file at `path` was read and written at `time`, in nanoseconds
 *  since 1970. */
export function setFileTime(path: string, time: bigint): void {
  calls ??= (
    runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: Calls } }
  ).dlopen(LIBRARY, symbols).symbols;
  // Two `struct timespec`: read, and written.
  const times = new BigInt64Array([time / SECOND, time % SECOND, time / SECOND, time % SECOND]);
  const failed = calls.utimensat(
    HERE,
    new TextEncoder().encode(`${path}\0`),
    new Uint8Array(times.buffer),
    0,
  );
  if (failed) throw new Error(`The time of ${path} was not set`);
}
