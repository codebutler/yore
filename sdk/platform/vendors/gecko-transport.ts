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

import { dbg } from "./gecko-chrome.ts";

let nextTransportId = 0;

export interface GeckoHostSocket {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
}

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

export type ConnectFn = (host: string, port: number) => Promise<GeckoHostSocket>;

/**
 * Build a Module.tcpTransport factory. `connect` defaults to vnet.hostConnect;
 * inject a stub in tests.
 */
export function createTcpTransport(connect: ConnectFn) {
  const transport = ++nextTransportId;
  let nextStream = 0;
  return function tcpTransport(
    host: string,
    port: number,
    handlers: TcpTransportHandlers,
  ): TcpTransportHandle {
    const stream = ++nextStream;
    const trace = (event: string, detail?: unknown) =>
      dbg("transport", JSON.stringify({ transport, stream, host, port, event, detail }));
    let sock: GeckoHostSocket | null = null;
    let closed = false;
    let callbacks: TcpTransportHandlers | null = handlers;
    const pending: Uint8Array[] = [];

    trace("connect");
    void connect(host, port)
      .then((s) => {
        trace("connected", { closed });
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
          trace("receive", bytes.byteLength);
          try {
            callbacks?.onData(bytes);
            trace("delivered", bytes.byteLength);
          } catch (error) {
            trace("delivery error", String(error));
            /* embedder bugs must not tear the socket */
          }
        };
        s.onClose = (error) => {
          if (closed) return;
          trace("remote close", { error });
          closed = true;
          sock = null;
          s.onData = s.onClose = null;
          pending.length = 0;
          const terminal = callbacks;
          callbacks = null;
          if (error) terminal?.onError(ECONNREFUSED);
          else terminal?.onEof();
        };
        callbacks?.onConnected();
        if (closed) return;
        trace("ready delivered");
        // Flush anything the engine sent before the connect settled.
        for (const chunk of pending) {
          trace("flush", chunk.byteLength);
          try {
            s.send(chunk);
          } catch {
            /* ignore */
          }
        }
        pending.length = 0;
      })
      .catch((error) => {
        trace("connect error", String(error));
        if (closed) return;
        closed = true;
        pending.length = 0;
        const terminal = callbacks;
        callbacks = null;
        const failedSocket = sock;
        sock = null;
        if (failedSocket) {
          failedSocket.onData = failedSocket.onClose = null;
          try {
            failedSocket.close();
          } catch {
            /* ignore */
          }
        }
        terminal?.onError(ECONNREFUSED);
      });

    return {
      send(chunk: Uint8Array) {
        trace("send", { bytes: chunk.byteLength, closed, pending: !sock });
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
        trace("local close");
        closed = true;
        pending.length = 0;
        // A pending hostConnect may outlive this engine. Release callbacks now
        // so its continuation cannot retain the terminated Wasm runtime.
        callbacks = null;
        const s = sock;
        sock = null;
        try {
          if (s) {
            s.onData = s.onClose = null;
            s.close();
          }
        } catch {
          /* ignore */
        }
      },
    };
  };
}
