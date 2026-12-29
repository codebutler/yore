// What the kernel does with open files that the runtime has no call for: a pair
// of sockets that open files can be sent through, and memory another process
// shares.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";

interface LibC {
  socketpair(domain: number, type: number, protocol: number, out: Uint8Array): number;
  sendmsg(socket: number, message: Uint8Array, flags: number): number | bigint;
  recvmsg(socket: number, message: Uint8Array, flags: number): number | bigint;
  shutdown(socket: number, how: number): number;
  poll(files: Uint8Array, count: number, timeout: number): number;
  mmap(
    at: null,
    length: number,
    protection: number,
    flags: number,
    file: number,
    offset: number,
  ): number;
  munmap(at: number, length: number): number;
  ioctl(file: number, request: number, argument: Uint8Array): number;
}

const symbols = {
  socketpair: { args: ["i32", "i32", "i32", "ptr"], returns: "i32" },
  sendmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
  recvmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
  shutdown: { args: ["i32", "i32"], returns: "i32" },
  poll: { args: ["ptr", "u64", "i32"], returns: "i32" },
  mmap: { args: ["ptr", "u64", "i32", "i32", "i32", "i64"], returns: "ptr" },
  munmap: { args: ["ptr", "u64"], returns: "i32" },
  ioctl: { args: ["i32", "u64", "ptr"], returns: "i32" },
} as const;

const ffi = runtimeFFI as {
  dlopen(path: string, wanted: typeof symbols): { symbols: LibC };
  ptr(bytes: Uint8Array): number;
  toArrayBuffer(at: number, offset: number, length: number): ArrayBuffer;
};
let loaded: LibC | null = null;
const c = (): LibC => (loaded ??= ffi.dlopen("libc.so.6", symbols).symbols);

const [AF_UNIX, SOCK_STREAM, SOCK_CLOEXEC] = [1, 1, 0o2000000];
const [MSG_DONTWAIT, MSG_NOSIGNAL, MSG_CMSG_CLOEXEC] = [0x40, 0x4000, 0x40000000];
const [SOL_SOCKET, SCM_RIGHTS] = [1, 1];
const [POLLIN, POLLERR, POLLHUP, POLLNVAL] = [1, 8, 16, 32];
const [PROT_READ, MAP_SHARED, SHUT_RDWR] = [1, 1, 2];
/** `struct cmsghdr` on 64-bit Linux, and the room for a message's files. */
const HEADER = 16;
const MOST_FILES = 8;

/** Two ends of a stream that no other process can find. */
export function socketPair(): [number, number] {
  const pair = new Int32Array(2);
  if (c().socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, new Uint8Array(pair.buffer)) !== 0)
    throw new Error("The system gives no more sockets");
  return [pair[0] ?? -1, pair[1] ?? -1];
}

// What a call points at, kept here: the kernel is given only its address.
const vector = new Uint8Array(16);
const message = new Uint8Array(56);
const beside = new Uint8Array(HEADER + MOST_FILES * 4);
const head = new DataView(message.buffer);
const besideHead = new DataView(beside.buffer);

/** Makes `message` a `struct msghdr` over `bytes`, with `room` bytes beside. */
function point(bytes: Uint8Array, room: number): void {
  const part = new DataView(vector.buffer);
  part.setBigUint64(0, BigInt(ffi.ptr(bytes)), true);
  part.setBigUint64(8, BigInt(bytes.length), true);
  message.fill(0);
  head.setBigUint64(16, BigInt(ffi.ptr(vector)), true);
  head.setBigUint64(24, 1n, true);
  if (!room) return;
  head.setBigUint64(32, BigInt(ffi.ptr(beside)), true);
  head.setBigUint64(40, BigInt(room), true);
}

/** Sends what the socket takes of `bytes` without waiting, `files` with the
 *  first of them. The number of bytes it took: 0 when it is full or closed. */
export function send(socket: number, bytes: Uint8Array, files: readonly number[] = []): number {
  if (!bytes.length) return 0;
  const size = HEADER + files.length * 4;
  if (files.length) {
    beside.fill(0);
    besideHead.setBigUint64(0, BigInt(size), true);
    besideHead.setInt32(8, SOL_SOCKET, true);
    besideHead.setInt32(12, SCM_RIGHTS, true);
    files.forEach((file, i) => {
      besideHead.setInt32(HEADER + i * 4, file, true);
    });
  }
  point(bytes, files.length ? Math.ceil(size / 8) * 8 : 0);
  return Math.max(0, Number(c().sendmsg(socket, message, MSG_DONTWAIT | MSG_NOSIGNAL)));
}

export interface Received {
  /** How many bytes came into the buffer; 0 when the other end is closed. */
  readonly size: number;
  readonly files: readonly number[];
}

/** Reads what waits on `socket` into `into`; null when nothing does. */
export function receive(socket: number, into: Uint8Array): Received | null {
  beside.fill(0);
  point(into, beside.length);
  const size = Number(c().recvmsg(socket, message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC));
  if (size < 0) return null;
  const files: number[] = [];
  if (
    head.getBigUint64(40, true) > BigInt(HEADER) &&
    besideHead.getInt32(8, true) === SOL_SOCKET &&
    besideHead.getInt32(12, true) === SCM_RIGHTS
  )
    for (let at = HEADER; at < Number(besideHead.getBigUint64(0, true)); at += 4)
      files.push(besideHead.getInt32(at, true));
  return { size, files };
}

/** Closes both directions, also for one who waits for it in another thread. */
export function hangUp(socket: number): void {
  c().shutdown(socket, SHUT_RDWR);
}

/** Waits until something is to be read of `sockets`, or one is closed: those. */
export function waitFor(sockets: readonly number[]): number[] {
  const asked = new Uint8Array(sockets.length * 8);
  const view = new DataView(asked.buffer);
  sockets.forEach((socket, i) => {
    view.setInt32(i * 8, socket, true);
    view.setInt16(i * 8 + 4, POLLIN, true);
  });
  c().poll(asked, sockets.length, -1);
  return sockets.filter(
    (_, i) => view.getInt16(i * 8 + 6, true) & (POLLIN | POLLERR | POLLHUP | POLLNVAL),
  );
}

export interface SharedMemory {
  readonly address: number;
  readonly length: number;
}

/** The first `length` bytes of a file that is memory, to be read as they are
 *  written. They stay when the file is closed. */
export function shareMemory(file: number, length: number): SharedMemory {
  const address = c().mmap(null, length, PROT_READ, MAP_SHARED, file, 0);
  // MAP_FAILED is the last address there is.
  if (!address || address < 0 || address > Number.MAX_SAFE_INTEGER)
    throw new Error("The shared memory cannot be read");
  return { address, length };
}
/** The bytes of shared memory: not to be touched after `unshareMemory`. */
export const memoryBytes = ({ address, length }: SharedMemory): Uint8Array =>
  new Uint8Array(ffi.toArrayBuffer(address, 0, length));
export function unshareMemory({ address, length }: SharedMemory): void {
  c().munmap(address, length);
}

/** `ioctl(file, request, argument)`; false when the kernel refuses. */
export const control = (file: number, request: number, argument: Uint8Array): boolean =>
  c().ioctl(file, request, argument) >= 0;
