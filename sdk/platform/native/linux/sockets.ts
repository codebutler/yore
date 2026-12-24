// The computer's own sockets, over the runtime's `net` and `dgram`. What
// listens is reached from this computer only: a script that opens a port must
// not put it on the network it happens to be on.
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { connect as connectTcp, createServer, isIPv6, type Socket } from "node:net";
import type { HostSocket, LocalReach, SocketHost } from "../../sockets.ts";
import { addressesOf, guardedFetch } from "../guarded-fetch.ts";
import { isInternetAddress } from "../internet-address.ts";

const LOOPBACK = "127.0.0.1";
/** Without it the runtime ends this side with the other one, also with bytes
 *  that still wait. */
const HALF_OPEN = { allowHalfOpen: true };
const CONNECT_TIMEOUT_MS = 20_000;

/** How long the other end of a closed connection may take nothing of what it was
 *  sent: long enough for somebody who pauses a player, as in LAST_WRITES_MS
 *  (sdk/system/vnet/internal/last-writes.ts). */
const LAST_WRITES_MS = 10 * 60_000;
/** Written at a time, each once the one before it is with the computer: the
 *  runtime tells of writes that wait together only when all of them are out,
 *  and then a long answer is not seen to move. */
const WRITE_BYTES = 64 * 1024;
/** How long the other end has to hang up once it was sent everything. The
 *  computer goes on delivering what it holds after that. */
const HANG_UP_MS = 2000;

/** A socket as a program holds it, which may listen later than things come. */
function held(ways: Pick<HostSocket, "send" | "close">) {
  let onData: HostSocket["onData"] = null;
  let onClose: HostSocket["onClose"] = null;
  const early: Uint8Array[] = [];
  let ended: { error: boolean } | null = null;
  const socket: HostSocket = {
    ...ways,
    get onData() {
      return onData;
    },
    set onData(handler) {
      onData = handler;
      if (handler) for (const bytes of early.splice(0)) handler(bytes);
    },
    get onClose() {
      return onClose;
    },
    set onClose(handler) {
      onClose = handler;
      if (ended) handler?.(ended.error);
    },
  };
  return {
    socket,
    data(bytes: Uint8Array) {
      if (onData) onData(bytes);
      else early.push(bytes);
    },
    end(error: boolean) {
      ended = { error };
      onClose?.(error);
    },
  };
}

/** `socket`, which has to be made with HALF_OPEN, as a program holds it. */
function tcp(socket: Socket, lastWritesMs: number): HostSocket {
  /** The program is done with it, or was told that it is over. */
  let closed = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const stopIn = (ms: number, stop: () => void) => {
    clearTimeout(limit);
    limit = setTimeout(stop, ms);
    limit.unref();
  };
  const waiting: Uint8Array[] = [];
  let writing = false;
  /** From now on the other end has to take something. One that does not is told
   *  that bytes are missing. */
  const wait = () => {
    stopIn(lastWritesMs, () => {
      socket.resetAndDestroy();
    });
  };
  const goOn = () => {
    const piece = waiting.shift();
    if (piece) {
      writing = true;
      socket.write(piece, (error) => {
        writing = false;
        if (error) {
          waiting.length = 0;
          return;
        }
        if (closed) wait();
        goOn();
      });
    } else if (closed) {
      socket.end(() => {
        if (socket.destroyed) return;
        stopIn(HANG_UP_MS, () => {
          socket.destroy();
        });
      });
    }
  };
  // What was sent still goes out; what comes back is read and dropped, or the
  // other end may never get to its own end.
  const leave = () => {
    if (closed) return;
    closed = true;
    wait();
    if (!writing) goOn();
  };
  const program = held({
    send(bytes) {
      if (closed) return;
      for (let at = 0; at < bytes.length; at += WRITE_BYTES)
        waiting.push(bytes.subarray(at, at + WRITE_BYTES));
      if (!writing) goOn();
    },
    close: leave,
  });
  const over = (error: boolean) => {
    if (closed) return;
    leave();
    program.end(error);
  };
  let failed = false;
  socket.on("data", (bytes) => {
    if (!closed) program.data(new Uint8Array(Buffer.from(bytes)));
  });
  // The other end is done sending, and may still read what it was sent.
  socket.on("end", () => {
    over(false);
  });
  socket.on("error", () => {
    failed = true;
  });
  socket.on("close", () => {
    over(failed);
    clearTimeout(limit);
  });
  return program.socket;
}

/** The addresses of `host`, once `mayReachLocal` has agreed to them. Who
 *  connects uses these and never the name again: it could answer with
 *  another address the second time. */
async function resolved(host: string, mayReachLocal?: LocalReach): Promise<string[]> {
  const addresses = await addressesOf(host);
  if (mayReachLocal && !addresses.every(isInternetAddress)) await mayReachLocal();
  return addresses;
}

/** Tries each address in turn; the last failure is the one told. */
async function firstOf<T>(addresses: readonly string[], open: (address: string) => Promise<T>) {
  let failure: unknown = new Error("The name has no address");
  for (const address of addresses)
    try {
      return await open(address);
    } catch (error) {
      failure = error;
    }
  throw failure;
}

function connect(host: string, port: number, lastWritesMs: number): Promise<HostSocket> {
  return new Promise((resolve, reject) => {
    const socket = connectTcp({ ...HALF_OPEN, host, port, noDelay: true });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(new Error(`${host}:${String(port)} did not answer`));
    }, CONNECT_TIMEOUT_MS);
    socket.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.removeAllListeners("error");
      resolve(tcp(socket, lastWritesMs));
    });
  });
}

function connectUdp(host: string, port: number): Promise<HostSocket> {
  return new Promise((resolve, reject) => {
    const socket = createSocket(isIPv6(host) ? "udp6" : "udp4");
    let ended = false;
    const close = () => {
      if (ended) return;
      ended = true;
      socket.close();
    };
    const program = held({
      send(bytes) {
        if (!ended) socket.send(bytes);
      },
      close,
    });
    socket.once("error", reject);
    socket.connect(port, host, () => {
      socket.removeAllListeners("error");
      socket.on("error", () => {
        if (ended) return;
        close();
        program.end(true);
      });
      socket.on("message", (bytes) => {
        program.data(new Uint8Array(bytes));
      });
      resolve(program.socket);
    });
  });
}

function reply(socket: UdpSocket, host: string, port: number, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.send(bytes, port, host, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/** `lastWritesMs`: how long the other end of a closed connection may take nothing. */
export const linuxSockets = (lastWritesMs = LAST_WRITES_MS): SocketHost => ({
  async connect(host, port, mayReachLocal) {
    return firstOf(await resolved(host, mayReachLocal), (address) =>
      connect(address, port, lastWritesMs),
    );
  },
  fetch: (url, init, mayReachLocal) => guardedFetch(url, init, mayReachLocal, addressesOf),
  async connectUdp(host, port, mayReachLocal) {
    return firstOf(await resolved(host, mayReachLocal), (address) => connectUdp(address, port));
  },
  listen(port, onConnection) {
    const server = createServer(HALF_OPEN, (socket) => {
      onConnection(tcp(socket, lastWritesMs));
    });
    // Its reason comes after `listen` returns; that it failed shows at once.
    server.on("error", (error) => {
      console.warn(`[sockets] TCP port ${String(port)}: ${error.message}`);
    });
    server.listen(port, LOOPBACK);
    if (!server.listening) throw new Error(`Port ${String(port)} is in use or not yours to open`);
    return () => {
      server.close();
    };
  },
  listenUdp(port, onDatagram) {
    const socket = createSocket("udp4");
    socket.on("error", (error) => {
      console.warn(`[sockets] UDP port ${String(port)}: ${error.message}`);
    });
    socket.on("message", (bytes, from) => {
      onDatagram({
        host: from.address,
        port: from.port,
        data: new Uint8Array(bytes),
        reply: (answer) => reply(socket, from.address, from.port, answer),
      });
    });
    socket.bind(port, LOOPBACK);
    return () => {
      socket.close();
    };
  },
});

export const linuxSocketHost = linuxSockets();
