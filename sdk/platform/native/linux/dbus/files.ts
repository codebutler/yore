// The socket of a D-Bus connection over which open files come and go: Bun's own
// sockets drop them, so the native library keeps them (yore-native's
// src/linux/bus.rs).
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import { connect, type NetConnectOpts } from "node:net";
import type { FileSocket } from "./connection.ts";

const symbols = {
  ys_bus_open: { args: ["buffer", "buffer_length", "buffer"], returns: "i32" },
  ys_bus_take: { args: ["i32"], returns: "i32" },
  ys_bus_give: { args: ["i32", "i32", "u64"], returns: "i32" },
  ys_error: { args: [], returns: "cstring" },
} as const;

interface Calls {
  ys_bus_open(path: Uint8Array, bytes: Uint8Array, socket: Int32Array): number;
  ys_bus_take(bus: number): number;
  ys_bus_give(bus: number, file: number, at: number): number;
  ys_error(): unknown;
}

/** Opens such sockets with the native library at `library`. */
export function fileSockets(library: string): (path: string) => FileSocket {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  let calls: Calls | null = null;
  return (path) => {
    calls ??= ffi.dlopen(library, symbols).symbols;
    const native = calls;
    const name = new TextEncoder().encode(path);
    const socket = new Int32Array(1);
    const bus = native.ys_bus_open(name, name, socket);
    if (!bus) throw new Error(`The D-Bus cannot be reached: ${String(native.ys_error())}`);
    return {
      // (Node's own types leave out that `connect` takes an open one.)
      socket: connect({ fd: socket[0] } as unknown as NetConnectOpts),
      take() {
        const file = native.ys_bus_take(bus);
        return file < 0 ? null : file;
      },
      give(file, at) {
        if (!native.ys_bus_give(bus, file, at))
          throw new Error(`No open file can be sent: ${String(native.ys_error())}`);
      },
    };
  };
}
