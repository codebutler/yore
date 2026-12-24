// The listening sockets systemd hands a service (socket activation). The runtime
// cannot listen on a socket that is open already, so a thread waits for what
// comes and takes it; what it took goes on in this one.
import { fstatSync } from "node:fs";
import { Socket, type TcpSocketConnectOpts } from "node:net";
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";

interface LibC {
  accept4(socket: number, address: Uint8Array, size: Uint8Array, flags: number): number;
  getsockname(socket: number, address: Uint8Array, size: Uint8Array): number;
  getsockopt(
    socket: number,
    level: number,
    option: number,
    value: Uint8Array,
    size: Uint8Array,
  ): number;
  recvfrom(
    socket: number,
    into: Uint8Array,
    length: number,
    flags: number,
    address: Uint8Array,
    size: Uint8Array,
  ): number | bigint;
  sendto(
    socket: number,
    bytes: Uint8Array,
    length: number,
    flags: number,
    address: Uint8Array,
    size: number,
  ): number | bigint;
  close(socket: number): number;
}

const symbols = {
  accept4: { args: ["i32", "ptr", "ptr", "i32"], returns: "i32" },
  getsockname: { args: ["i32", "ptr", "ptr"], returns: "i32" },
  getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" },
  recvfrom: { args: ["i32", "ptr", "u64", "i32", "ptr", "ptr"], returns: "i64" },
  sendto: { args: ["i32", "ptr", "u64", "i32", "ptr", "u32"], returns: "i64" },
  close: { args: ["i32"], returns: "i32" },
} as const;

const ffi = runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: LibC } };
let loaded: LibC | null = null;
const c = (): LibC => (loaded ??= ffi.dlopen("libc.so.6", symbols).symbols);

const [AF_INET, AF_INET6, SOCK_CLOEXEC, SOCK_NONBLOCK] = [2, 10, 0o2000000, 0o4000];
const [SOL_SOCKET, SO_TYPE, SOCK_DGRAM] = [1, 3, 2];
const [MSG_DONTWAIT, MSG_NOSIGNAL] = [0x40, 0x4000];
/** `struct sockaddr_in6`, the longer one. */
const ADDRESS = 28;

export interface Place {
  /** An IPv4 address as such, also when it came to an IPv6 socket. */
  readonly address: string;
  readonly port: number;
}

/** Reads a `struct sockaddr`; null for one that is no Internet address. */
export function readPlace(bytes: Uint8Array): Place | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const family = view.getUint16(0, true);
  const port = view.getUint16(2);
  if (family === AF_INET) return { address: bytes.subarray(4, 8).join("."), port };
  if (family !== AF_INET6) return null;
  const inside = bytes.subarray(8, 24);
  if (inside.subarray(0, 10).every((byte) => !byte) && inside[10] === 0xff && inside[11] === 0xff)
    return { address: inside.subarray(12).join("."), port };
  const words = Array.from({ length: 8 }, (_, i) => view.getUint16(8 + i * 2).toString(16));
  return { address: words.join(":"), port };
}

function writePlace({ address, port }: Place): Uint8Array {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, AF_INET, true);
  view.setUint16(2, port);
  bytes.set(address.split(".").map(Number), 4);
  return bytes;
}

const withSize = (size: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, size, true);
  return bytes;
};

export function isDatagram(socket: number): boolean {
  const type = new Uint8Array(4);
  c().getsockopt(socket, SOL_SOCKET, SO_TYPE, type, withSize(4));
  return type[0] === SOCK_DGRAM;
}

export function ownPlace(socket: number): Place | null {
  const address = new Uint8Array(ADDRESS);
  return c().getsockname(socket, address, withSize(ADDRESS)) === 0 ? readPlace(address) : null;
}

/** Takes the next connection that waits; null when none does. */
export function acceptNext(socket: number): { socket: number; from: Place } | null {
  const address = new Uint8Array(ADDRESS);
  const taken = c().accept4(socket, address, withSize(ADDRESS), SOCK_CLOEXEC | SOCK_NONBLOCK);
  if (taken < 0) return null;
  return { socket: taken, from: readPlace(address) ?? { address: "", port: 0 } };
}

/** What `socket` is the number of. The number itself is given out again as soon
 *  as it is closed; null for one that is. */
function openAs(socket: number): string | null {
  try {
    const { dev, ino } = fstatSync(socket);
    return `${String(dev)} ${String(ino)}`;
  } catch {
    return null;
  }
}

const packet = new Uint8Array(65536);
/** Takes the next datagram that waits; null when none does. */
export function receiveNext(socket: number): { bytes: Uint8Array; from: Place } | null {
  const address = new Uint8Array(ADDRESS);
  const size = Number(
    c().recvfrom(socket, packet, packet.length, MSG_DONTWAIT, address, withSize(ADDRESS)),
  );
  const from = size < 0 ? null : readPlace(address);
  return from && { bytes: packet.slice(0, size), from };
}

/** Sends a datagram to an IPv4 address; one that is lost is lost. */
export function sendTo(socket: number, bytes: Uint8Array, to: Place): void {
  const address = writePlace(to);
  c().sendto(socket, bytes, bytes.length, MSG_DONTWAIT | MSG_NOSIGNAL, address, address.length);
}

/** The first of the open files systemd gives (`sd_listen_fds`). */
const FIRST = 3;

/** The sockets systemd gave this process; none when it was started by hand. */
export function givenSockets(env: Readonly<Record<string, string | undefined>>): number[] {
  if (Number(env["LISTEN_PID"]) !== process.pid) return [];
  return Array.from({ length: Number(env["LISTEN_FDS"]) || 0 }, (_, i) => FIRST + i);
}

/** The two ends of a connection. */
export interface Ends {
  readonly from: Place;
  /** The address of this computer it was made to. */
  readonly to: Place;
}
export interface Connection extends Ends {
  readonly socket: Socket;
}
export interface Datagram {
  readonly bytes: Uint8Array;
  readonly from: Place;
  /** Which of our ports it came to. */
  readonly port: number;
  readonly reply: (bytes: Uint8Array) => void;
}

export type ListeningNews =
  | { readonly type: "connection"; readonly socket: number; readonly from: Place }
  | {
      readonly type: "datagram";
      readonly socket: number;
      readonly bytes: Uint8Array;
      readonly from: Place;
    };

export interface ListeningWorker {
  postMessage(sockets: readonly number[]): void;
  onmessage: ((event: { data: ListeningNews }) => void) | null;
  onerror: ((event: { message: string }) => void) | null;
  terminate(): void;
}

/** How a connection fails when the other side, or the way to it, is gone. */
const LEFT: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

/** Tells what comes to `sockets`, until it is stopped. */
export function listenOn(
  sockets: readonly number[],
  worker: ListeningWorker,
  heard: {
    /** Whether somebody may in at all. Who may not never gets a socket of the
     *  runtime: the connection is closed at once. */
    admits?(ends: Ends): boolean;
    connection(connection: Connection): void;
    datagram(datagram: Datagram): void;
    failed(reason: string): void;
  },
): () => void {
  worker.onerror = ({ message }) => {
    heard.failed(message);
  };
  worker.onmessage = ({ data }) => {
    if (data.type === "datagram") {
      heard.datagram({
        bytes: data.bytes,
        from: data.from,
        port: ownPlace(data.socket)?.port ?? 0,
        reply: (bytes) => {
          sendTo(data.socket, bytes, data.from);
        },
      });
      return;
    }
    const { from } = data;
    const to = ownPlace(data.socket);
    if (!to || heard.admits?.({ from, to }) === false) {
      c().close(data.socket);
      return;
    }
    const was = openAs(data.socket);
    // (`new Socket({ fd })` stays closed in the runtime we have, 1.4.5.)
    const taken: { fd: number } & Partial<TcpSocketConnectOpts> = { fd: data.socket };
    const socket = new Socket();
    // Who has it hears "close". That the other side left is no fault; anything
    // else is ours, and is said.
    socket.on("error", (error) => {
      const code = "code" in error ? String(error.code) : "";
      if (!LEFT.has(code)) console.warn("[listening] a connection failed:", error);
    });
    try {
      socket.connect(taken as TcpSocketConnectOpts);
    } catch (error) {
      // One connection that cannot be taken is no reason to end for the others.
      console.warn("[listening] a connection was not taken:", error);
      // The runtime may have closed it, and the number be somebody else's now.
      if (was !== null && openAs(data.socket) === was) c().close(data.socket);
      return;
    }
    heard.connection({ socket, from, to });
  };
  worker.postMessage(sockets);
  return () => {
    worker.terminate();
  };
}
