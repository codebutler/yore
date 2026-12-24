// Two things about files that Node has no call for: a time to the nanosecond
// (its own takes seconds as a fraction, which has no room for all of them), and
// two files that change places in one step.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";

const isMac = process.platform === "darwin";
const PATH = ["i32", "buffer"] as const;
const symbols = {
  utimensat: { args: [...PATH, "buffer", "i32"], returns: "i32" },
  // The tests run on a Mac too.
  [isMac ? "renameatx_np" : "renameat2"]: { args: [...PATH, ...PATH, "u32"], returns: "i32" },
};
type Rename = (
  from: number,
  path: Uint8Array,
  to: number,
  other: Uint8Array,
  flags: number,
) => number;
interface Calls {
  utimensat(folder: number, path: Uint8Array, times: Uint8Array, flags: number): number;
  readonly renameatx_np?: Rename;
  readonly renameat2?: Rename;
}
/** AT_FDCWD: the path is a whole one. */
const HERE = isMac ? -2 : -100;
/** RENAME_EXCHANGE, or a Mac's RENAME_SWAP. */
const EXCHANGE = 2;
const SECOND = 1_000_000_000n;

let calls: Calls | null = null;
const library = (): Calls =>
  (calls ??= (
    runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: Calls } }
  ).dlopen(isMac ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", symbols).symbols);
const cString = (text: string) => new TextEncoder().encode(`${text}\0`);

/** Says that the file at `path` was read and written at `time`, in nanoseconds
 *  since 1970. */
export function setFileTime(path: string, time: bigint): void {
  // Two `struct timespec`: read, and written.
  const times = new BigInt64Array([time / SECOND, time % SECOND, time / SECOND, time % SECOND]);
  if (library().utimensat(HERE, cString(path), new Uint8Array(times.buffer), 0))
    throw new Error(`The time of ${path} was not set`);
}

/** Has two files change places, which nobody sees half done. False where the
 *  disk cannot do that. */
export function exchangeFiles(one: string, other: string): boolean {
  const { renameat2, renameatx_np } = library();
  const rename = renameat2 ?? renameatx_np;
  return rename?.(HERE, cString(one), HERE, cString(other), EXCHANGE) === 0;
}
