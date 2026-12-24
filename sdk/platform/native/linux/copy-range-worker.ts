// Copies pieces of files as the system does it, one after another
// (copy-range.ts). An open file is the whole process's, this thread's too.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { errnoName } from "../real-file-attributes-core.ts";
import type { CopyRangeReply, CopyRangeRequest } from "./copy-range.ts";

const symbols = {
  copy_file_range: { args: ["i32", "ptr", "i32", "ptr", "u64", "u32"], returns: "i64" },
  __errno_location: { args: [], returns: "ptr" },
} as const;

interface LibC {
  copy_file_range(
    from: number,
    fromAt: BigInt64Array,
    to: number,
    toAt: BigInt64Array,
    length: number,
    flags: number,
  ): number | bigint;
  __errno_location(): unknown;
}

const ffi = runtimeFFI as {
  dlopen(path: string, wanted: typeof symbols): { symbols: LibC };
  read: { i32(pointer: unknown, offset: number): number };
};
const c = ffi.dlopen("libc.so.6", symbols).symbols;

const scope = globalThis as unknown as {
  onmessage: ((event: { data: CopyRangeRequest }) => void) | null;
  postMessage(reply: CopyRangeReply): void;
};

function copyRange({ from, to, at, length }: CopyRangeRequest): number | string {
  for (;;) {
    // (It moves them on by what it copied.)
    const [fromAt, toAt] = [BigInt64Array.of(BigInt(at)), BigInt64Array.of(BigInt(at))];
    const copied = Number(c.copy_file_range(from, fromAt, to, toAt, length, 0));
    if (copied >= 0) return copied;
    const error = errnoName("linux", ffi.read.i32(c.__errno_location(), 0));
    if (error !== "EINTR") return error;
  }
}

scope.onmessage = ({ data }) => {
  scope.postMessage({ id: data.id, result: copyRange(data) });
};
