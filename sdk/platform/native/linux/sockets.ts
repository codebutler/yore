// The computer's own sockets, over the runtime's `net` and `dgram`. What
// listens is reached from this computer only: a script that opens a port must
// not put it on the network it happens to be on.
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { connect as connectTcp, createServer, isIPv6, type Socket } from "node:net";
import type { HostSocket, LocalReach, SocketHost } from "../../sockets.ts";
import { guardedFetch } from "./guarded-fetch.ts";
import { isInternetAddress } from "./internet-address.ts";

const LOOPBACK = "127.0.0.1";
const CONNECT_TIMEOUT_MS = 20_000;

/** A connection as a program holds it. It reads only once someone listens,
 *  so nothing that comes with the connection is lost. */
function tcp(socket: Socket): HostSocket {
  let ended = false;
  const held: HostSocket = {
    onData: null,
    onClose: null,
    send(bytes) {
      if (!ended) socket.write(bytes);
    },
    close() {
      if (ended) return;
      ended = true;
      // What was sent still goes out; what comes back is not read.
      socket.end();
      socket.resume();
      setTimeout(() => {
        socket.destroy();
      }, 2000).unref();
    },
  };
  // After the program has the connection and gave its listeners.
  queueMicrotask(() => {
    socket.on("data", (bytes) => {
      if (!ended) held.onData?.(new Uint8Array(Buffer.from(bytes)));
    });
  });
  let failed = false;
  socket.on("error", () => {
    failed = true;
  });
  socket.on("close", () => {
    if (ended) return;
    ended = true;
    held.onClose?.(failed);
  });
  return held;
}

const addressesOf = async (host: string) =>
  (await lookup(host, { all: true })).map((each) => each.address);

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

function connect(host: string, port: number): Promise<HostSocket> {
  return new Promise((resolve, reject) => {
    const socket = connectTcp({ host, port, noDelay: true });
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
      resolve(tcp(socket));
    });
  });
}

function connectUdp(host: string, port: number): Promise<HostSocket> {
  return new Promise((resolve, reject) => {
    const socket = createSocket(isIPv6(host) ? "udp6" : "udp4");
    let ended = false;
    const held: HostSocket = {
      onData: null,
      onClose: null,
      send(bytes) {
        if (!ended) socket.send(bytes);
      },
      close() {
        if (ended) return;
        ended = true;
        socket.close();
      },
    };
    socket.once("error", reject);
    socket.connect(port, host, () => {
      socket.removeAllListeners("error");
      socket.on("error", () => {
        if (ended) return;
        held.close();
        held.onClose?.(true);
      });
      socket.on("message", (bytes) => held.onData?.(new Uint8Array(bytes)));
      resolve(held);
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

export const linuxSocketHost: SocketHost = {
  async connect(host, port, mayReachLocal) {
    return firstOf(await resolved(host, mayReachLocal), (address) => connect(address, port));
  },
  fetch: (url, init, mayReachLocal) => guardedFetch(url, init, mayReachLocal, addressesOf),
  async connectUdp(host, port, mayReachLocal) {
    return firstOf(await resolved(host, mayReachLocal), (address) => connectUdp(address, port));
  },
  listen(port, onConnection) {
    const server = createServer((socket) => {
      onConnection(tcp(socket));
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
};
