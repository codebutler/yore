// The few calls of the C library that starting a sandbox needs and the runtime
// has no other way to.
import { closeSync } from "node:fs";
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";

const symbols = {
  pipe2: { args: ["ptr", "i32"], returns: "i32" },
  socket: { args: ["i32", "i32", "i32"], returns: "i32" },
  connect: { args: ["i32", "ptr", "u32"], returns: "i32" },
  bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
  listen: { args: ["i32", "i32"], returns: "i32" },
  sendmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
  poll: { args: ["ptr", "u64", "i32"], returns: "i32" },
  mkfifo: { args: ["ptr", "u32"], returns: "i32" },
} as const;

interface LibC {
  pipe2(ends: Uint8Array, flags: number): number;
  socket(family: number, type: number, protocol: number): number;
  connect(socket: number, address: Uint8Array, bytes: number): number;
  bind(socket: number, address: Uint8Array, bytes: number): number;
  listen(socket: number, waiting: number): number;
  sendmsg(socket: number, message: Uint8Array, flags: number): number | bigint;
  poll(waited: Uint8Array, count: number, milliseconds: number): number;
  mkfifo(path: Uint8Array, mode: number): number;
}

let opened: LibC | null = null;
const c = (): LibC =>
  (opened ??= (
    runtimeFFI.dlopen as unknown as (path: string, wanted: typeof symbols) => { symbols: LibC }
  )("libc.so.6", symbols).symbols);
const address = (bytes: Uint8Array): bigint =>
  BigInt((runtimeFFI.ptr as unknown as (bytes: Uint8Array) => number)(bytes));

const CLOEXEC = 0o2000000;
const [AF_UNIX, SOCK_STREAM] = [1, 1];

/** A pipe of which a program started later inherits only what it is given. */
export function openPipe(): { read: number; write: number } {
  const ends = new Uint8Array(8);
  if (c().pipe2(ends, CLOEXEC) !== 0) throw new Error("no pipe could be opened");
  const view = new DataView(ends.buffer);
  return { read: view.getInt32(0, true), write: view.getInt32(4, true) };
}

/** Makes a pipe with a name: who opens it to write reaches who reads it. */
export function makeNamedPipe(path: string): void {
  const FOR_THE_USER = 0o600;
  if (c().mkfifo(new TextEncoder().encode(`${path}\0`), FOR_THE_USER) !== 0)
    throw new Error(`not made: ${path}`);
}

function openSocket(path: string, use: "connect" | "bind"): number {
  const name = new TextEncoder().encode(path);
  const [FAMILY, LONGEST] = [2, 108];
  if (name.length >= LONGEST) throw new Error(`too long for a socket: ${path}`);
  const at = new Uint8Array(FAMILY + LONGEST);
  new DataView(at.buffer).setUint16(0, AF_UNIX, true);
  at.set(name, FAMILY);
  const socket = c().socket(AF_UNIX, SOCK_STREAM | CLOEXEC, 0);
  if (socket < 0) throw new Error("no socket could be opened");
  if (c()[use](socket, at, at.length) !== 0) {
    closeSync(socket);
    throw new Error(use === "bind" ? `not made: ${path}` : `nothing answers: ${path}`);
  }
  return socket;
}

export const connectSocket = (path: string) => openSocket(path, "connect");

export function listenSocket(path: string): number {
  const socket = openSocket(path, "bind");
  c().listen(socket, 16);
  return socket;
}

/** Sends `bytes`, and with the first of them the open files `files`. */
export function sendFiles(socket: number, bytes: Uint8Array, files: readonly number[]): void {
  // struct msghdr, iovec and cmsghdr of a 64-bit kernel.
  const [HEADER, SOL_SOCKET, SCM_RIGHTS] = [16, 1, 1];
  const vector = new Uint8Array(16);
  const control = new Uint8Array(HEADER + Math.ceil((files.length * 4) / 8) * 8);
  const message = new Uint8Array(56);
  const part = new DataView(vector.buffer);
  part.setBigUint64(0, address(bytes), true);
  part.setBigUint64(8, BigInt(bytes.length), true);
  const rights = new DataView(control.buffer);
  rights.setBigUint64(0, BigInt(HEADER + files.length * 4), true);
  rights.setInt32(8, SOL_SOCKET, true);
  rights.setInt32(12, SCM_RIGHTS, true);
  for (const [index, file] of files.entries()) rights.setInt32(HEADER + index * 4, file, true);
  const head = new DataView(message.buffer);
  head.setBigUint64(16, address(vector), true);
  head.setBigUint64(24, 1n, true);
  head.setBigUint64(32, address(control), true);
  head.setBigUint64(40, BigInt(control.length), true);
  if (Number(c().sendmsg(socket, message, 0)) !== bytes.length)
    throw new Error("the files could not be handed over");
}

/** Waits until there is something to read, for so long at most. */
export function awaitReadable(file: number, milliseconds: number): boolean {
  const POLLIN = 1;
  const waited = new Uint8Array(8);
  const view = new DataView(waited.buffer);
  view.setInt32(0, file, true);
  view.setInt16(4, POLLIN, true);
  return c().poll(waited, 1, milliseconds) > 0;
}
