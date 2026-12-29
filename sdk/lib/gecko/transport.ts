// gecko/transport.ts — Module.tcpTransport adapter onto vnet hostConnect.
//
// gecko.js (optional) Module.tcpTransport:
//   connect(host, port, { onData, onConnected, onEof, onError }) → { send, close }
//
// HostSocket is a callback duplex { send, close, onData, onClose }. This module
// bridges the two shapes. Connect itself returns the handle synchronously; the
// underlying hostConnect() is async and fires onConnected / onError when it
// settles — matching how WISP optimistically opens, but with a real ready edge.
//
// hostConnect is lazy-imported so bun tests that only inject a mock connect
// never pull the full vnet/tcpip graph (which has been flaky under CI's
// namespace-profile-sm with webstreams).

import type { HostSocket } from "../../system/vnet/internal/host-socket.ts";

export interface TcpTransportHandlers {
  onData: (chunk: Uint8Array) => void;
  onConnected: () => void;
  onEof: () => void;
  onError: (code?: number) => void;
}

export interface TcpTransportHandle {
  send: (chunk: Uint8Array) => void;
  close: () => void;
}

/** errno-ish code the engine's wisp_set_error understands (ECONNREFUSED). */
const ECONNREFUSED = 111;

type ConnectFn = (host: string, port: number) => Promise<HostSocket>;

async function defaultConnect(host: string, port: number): Promise<HostSocket> {
  const { hostConnect } = await import("../../system/vnet.ts");
  return hostConnect(host, port, "browser");
}

/**
 * Build a Module.tcpTransport factory. `connect` defaults to vnet.hostConnect;
 * inject a stub in tests.
 */
export function createTcpTransport(connect: ConnectFn = defaultConnect) {
  return function tcpTransport(
    host: string,
    port: number,
    handlers: TcpTransportHandlers,
  ): TcpTransportHandle {
    let sock: HostSocket | null = null;
    let closed = false;
    const pending: Uint8Array[] = [];

    void connect(host, port)
      .then((s) => {
        if (closed) {
          try {
            s.close();
          } catch {
            /* ignore */
          }
          return;
        }
        sock = s;
        s.onData = (bytes) => {
          if (closed) return;
          try {
            handlers.onData(bytes);
          } catch {
            /* embedder bugs must not tear the socket */
          }
        };
        s.onClose = (error) => {
          if (closed) return;
          closed = true;
          sock = null;
          if (error) handlers.onError(ECONNREFUSED);
          else handlers.onEof();
        };
        handlers.onConnected();
        // Flush anything the engine sent before the connect settled.
        for (const chunk of pending) {
          try {
            s.send(chunk);
          } catch {
            /* ignore */
          }
        }
        pending.length = 0;
      })
      .catch(() => {
        if (closed) return;
        closed = true;
        handlers.onError(ECONNREFUSED);
      });

    return {
      send(chunk: Uint8Array) {
        if (closed) return;
        if (!sock) {
          pending.push(chunk);
          return;
        }
        try {
          sock.send(chunk);
        } catch {
          /* ignore */
        }
      },
      close() {
        if (closed) return;
        closed = true;
        pending.length = 0;
        const s = sock;
        sock = null;
        try {
          s?.close();
        } catch {
          /* ignore */
        }
      },
    };
  };
}
