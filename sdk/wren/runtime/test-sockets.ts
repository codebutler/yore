// An in-memory virtual network for tests: Socket.listen / connect with no
// stack. A connect to a port something listens on (any host) makes a pair of
// connections, one per side; bytes sent on one arrive on the other on a
// microtask, like a real segment's arrival. A connect to a port nothing
// listens on is refused, as the stack refuses it. UDP listeners hear nothing
// (nothing here sends datagrams). Not imported by app code.

import { implement, stub } from "../bindings/define.ts";
import { Socket } from "../generated/net/socket/Socket.ts";
import { Connection } from "../generated/net/socket/Connection.ts";
import { Listener } from "../generated/net/socket/Listener.ts";
import { UdpListener } from "../generated/net/socket/UdpListener.ts";

type DataFire = (args: { e: { bytes: Uint8Array } }) => void;
type CloseFire = (args: { e: { error: boolean } }) => void;
type Made = ReturnType<typeof implement<typeof Connection>>;

interface End {
  open: boolean;
  readonly data: DataFire[];
  /** Bytes that arrived before a Data handler, as the real Connection keeps them. */
  early: Uint8Array[] | null;
  readonly closed: CloseFire[];
  /** How it closed, for a Close handler given after (as the real Connection). */
  closedWith: { error: boolean } | null;
  peer: End | null;
  /** A server end the test plays (serve): what the program sends is kept the
   *  moment it sends it, so a synchronous `received()` sees it. */
  record?: (bytes: Uint8Array) => void;
}

/** A server a test plays (createTestNetwork().serve). */
export interface TestServer {
  /** Every byte the program sent it, over all its connections, in order. */
  received(): Uint8Array;
  /** How many connections the program has opened to it. */
  connections(): number;
  /** Sends bytes to the program's latest open connection (false: none). */
  send(bytes: Uint8Array): boolean;
  /** Closes its connections (the program hears onClose) and stops listening. */
  close(): void;
}

/** The Socket binding over one fake network. */
export function createTestSockets(): ReturnType<typeof stub<typeof Socket>> {
  return createTestNetwork().binding;
}

/** One fake network: its Socket binding, and `reset` to close everything on
 *  it and stop every listener (a test run's next test starts empty). */
export function createTestNetwork(): {
  readonly binding: ReturnType<typeof stub<typeof Socket>>;
  /** A server the test itself plays, on the page: what the program sends
   *  it is kept (`received`), and it sends to the program's latest
   *  connection. */
  serve(port: number): TestServer;
  reset(): void;
} {
  const later = (fn: () => void) => {
    queueMicrotask(fn);
  };
  const listeners = new Map<number, ((connection: Made) => void)[]>();
  /** Ports a test's page-side server (serve) answers: it takes each new
   *  connection's server end. */
  const serving = new Map<number, (server: End) => void>();

  const connection = (end: End): Made => {
    const close = (error: boolean) => {
      if (!end.open) return;
      end.open = false;
      end.closedWith = { error };
      for (const fire of end.closed) fire({ e: { error } });
      const peer = end.peer;
      if (peer?.open) later(() => closeEnd(peer));
    };
    ends.set(end, close);
    return implement(Connection, {
      props: { open: { get: () => end.open } },
      methods: {
        send: ({ bytes }) => {
          const peer = end.peer;
          if (!end.open || !peer?.open) return;
          const copy = bytes.slice();
          if (peer.record) {
            peer.record(copy);
            return;
          }
          later(() => {
            if (peer.early) peer.early.push(copy);
            else for (const fire of peer.data) fire({ e: { bytes: copy } });
          });
        },
        close: () => {
          close(false);
        },
      },
      events: {
        Data: (fire) => {
          end.data.push(fire);
          const early = end.early;
          end.early = null;
          for (const bytes of early ?? []) fire({ e: { bytes } });
        },
        Close: (fire) => {
          end.closed.push(fire);
          if (end.closedWith) fire({ e: end.closedWith });
        },
      },
    });
  };
  const ends = new Map<End, (error: boolean) => void>();
  const closeEnd = (end: End) => ends.get(end)?.(false);
  const end = (): End => ({
    open: true,
    data: [],
    early: [],
    closed: [],
    closedWith: null,
    peer: null,
  });

  const binding = stub(Socket, {
    connect: ({ host, port }) => {
      const accept = listeners.get(port);
      // As the stack says it: the code is what a program reads it by.
      if (!accept?.length)
        throw Object.assign(new Error(`vnet: connection refused at ${host}:${String(port)}`), {
          code: "ECONNREFUSED",
        });
      const client = end();
      const server = end();
      client.peer = server;
      server.peer = client;
      const serverSide = connection(server);
      const page = serving.get(port);
      if (page) page(server);
      later(() => {
        for (const fn of accept) fn(serverSide);
      });
      return connection(client);
    },
    listen: ({ port }) => {
      if (listeners.has(port))
        throw new Error(`vnet service: port ${String(port)} already registered`);
      const accept: ((connection: Made) => void)[] = [];
      listeners.set(port, accept);
      let listening = true;
      return implement(Listener, {
        props: { port: { get: () => port }, listening: { get: () => listening } },
        methods: {
          close: () => {
            listening = false;
            listeners.delete(port);
          },
        },
        events: {
          Connection: (fire) => {
            accept.push((c) => {
              fire({ e: { connection: c } });
            });
          },
        },
      });
    },
    listenUdp: ({ port }) => {
      let listening = true;
      return implement(UdpListener, {
        props: { port: { get: () => port }, listening: { get: () => listening } },
        methods: {
          send: () => {
            throw new Error("the test network carries no datagrams");
          },
          close: () => {
            listening = false;
          },
        },
        events: { Datagram: () => {} },
      });
    },
  });
  const serve = (port: number): TestServer => {
    if (listeners.has(port))
      throw new Error(`vnet service: port ${String(port)} already registered`);
    const chunks: Uint8Array[] = [];
    const open: End[] = [];
    // Listening, as far as a connect is concerned; the page takes each
    // connection's server end itself (serving, below).
    listeners.set(port, [() => {}]);
    serving.set(port, (server) => {
      open.push(server);
      server.record = (bytes) => {
        chunks.push(bytes);
      };
      server.early = null;
    });
    return {
      received() {
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        return out;
      },
      connections: () => open.length,
      send(bytes) {
        const server = [...open].reverse().find((end) => end.open);
        const client = server?.peer;
        if (!server || !client?.open) return false;
        const copy = bytes.slice();
        later(() => {
          if (client.early) client.early.push(copy);
          else for (const fire of client.data) fire({ e: { bytes: copy } });
        });
        return true;
      },
      close() {
        for (const end of open) closeEnd(end);
        listeners.delete(port);
        serving.delete(port);
      },
    };
  };
  return {
    binding,
    serve,
    reset() {
      serving.clear();
      for (const [end, close] of ends) if (end.open) close(false);
      ends.clear();
      listeners.clear();
    },
  };
}
