// A listening socket that somebody else opened, as systemd gives one: for the
// tests of what listens (listening.test.ts, the file server's daemon.test.ts).
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { ownPlace } from "./listening.ts";

interface LibC {
  socket(family: number, type: number, protocol: number): number;
  bind(socket: number, address: Uint8Array, size: number): number;
  listen(socket: number, most: number): number;
  shutdown(socket: number, how: number): number;
  close(socket: number): number;
}
const symbols = {
  socket: { args: ["i32", "i32", "i32"], returns: "i32" },
  bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
  listen: { args: ["i32", "i32"], returns: "i32" },
  shutdown: { args: ["i32", "i32"], returns: "i32" },
  close: { args: ["i32"], returns: "i32" },
} as const;
const ffi = runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: LibC } };

const LOOPBACK = [127, 0, 0, 1];
const [AF_INET, SOCK_STREAM, SHUT_RDWR] = [2, 1, 2];

/** Listens at a free port of 127.0.0.1. */
export function openedElsewhere(): { socket: number; port: number; close(): void } {
  const c = ffi.dlopen("libc.so.6", symbols).symbols;
  const socket = c.socket(AF_INET, SOCK_STREAM, 0);
  const address = new Uint8Array(16);
  address[0] = AF_INET;
  address.set(LOOPBACK, 4);
  if (c.bind(socket, address, address.length) !== 0 || c.listen(socket, 8) !== 0)
    throw new Error("Can't listen at 127.0.0.1");
  return {
    socket,
    port: ownPlace(socket)?.port ?? 0,
    close() {
      // The thread that waits at it is told: a wait has no end of its own.
      c.shutdown(socket, SHUT_RDWR);
      c.close(socket);
    },
  };
}
