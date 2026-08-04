// Real SSH (OpenSSH-compatible) on vnet :22 via vendored Go WASM
// (vendor/ssh-server/). Lazy-loads the engine on first enable.

import { registerService, type TcpConn } from "../vnet/services.ts";
import { acceptConnection } from "./sessions.ts";
import { getServingEnabledSync } from "./config.ts";

export const SSH_PORT = 22;
const HOST_KEY_LS = "yore.shellServer.sshHostKeyPem";
const PASSWORD_LS = "yore.shellServer.sshPassword"; // empty = NoClientAuth

let handle: { port: number; unregister: () => void } | null = null;
let enginePromise: Promise<SshEngine> | null = null;

interface SshEngine {
  serve(opts: Record<string, unknown>): Promise<unknown>;
  generateHostKey(): { pem?: string; error?: string };
}

interface GoWasm {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): void;
}

declare global {
  // eslint-disable-next-line no-var
  var __cbSshServer: SshEngine | undefined;
  // eslint-disable-next-line no-var
  var Go: (new () => GoWasm) | undefined;
}

async function loadEngine(): Promise<SshEngine> {
  if (globalThis.__cbSshServer) return globalThis.__cbSshServer;
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const execUrl = new URL("../../vendor/ssh-server/wasm_exec.js", import.meta.url);
    const wasmUrl = new URL("../../vendor/ssh-server/ssh-server.wasm", import.meta.url);
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = String(execUrl);
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("ssh: failed to load wasm_exec.js"));
      document.head.appendChild(s);
    });
    if (!globalThis.Go) throw new Error("ssh: Go runtime missing");
    const go = new globalThis.Go();
    const result = await WebAssembly.instantiateStreaming(fetch(String(wasmUrl)), go.importObject);
    go.run(result.instance);
    for (let i = 0; i < 50 && !globalThis.__cbSshServer; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!globalThis.__cbSshServer) throw new Error("ssh: engine did not export __cbSshServer");
    return globalThis.__cbSshServer;
  })();
  return enginePromise;
}

function getHostKeyPem(engine: SshEngine): string {
  try {
    const existing = localStorage.getItem(HOST_KEY_LS);
    if (existing && existing.includes("PRIVATE KEY")) return existing;
  } catch {
    /* */
  }
  const gen = engine.generateHostKey();
  if (gen.error || !gen.pem) throw new Error(gen.error || "ssh: host key gen failed");
  try {
    localStorage.setItem(HOST_KEY_LS, gen.pem);
  } catch {
    /* */
  }
  return gen.pem;
}

function getPassword(): string {
  try {
    return localStorage.getItem(PASSWORD_LS) || "";
  } catch {
    return "";
  }
}

/** Optional password for SSH auth. Empty = NoClientAuth (LAN-trust). */
export function setSshPassword(password: string) {
  try {
    if (password) localStorage.setItem(PASSWORD_LS, password);
    else localStorage.removeItem(PASSWORD_LS);
  } catch {
    /* */
  }
}

export function startSshTcp(opts: { port?: number } = {}): void {
  if (handle) return;
  const port = opts.port ?? SSH_PORT;
  handle = registerService({
    port,
    label: "sshd (Yore Shell)",
    onConnection(conn: TcpConn) {
      if (!getServingEnabledSync()) {
        try {
          conn.readable.cancel();
        } catch {
          /* */
        }
        try {
          conn.writable.getWriter().close();
        } catch {
          /* */
        }
        return;
      }
      void handleSshConn(conn).catch((err) => {
        console.warn("[shell-server] ssh accept failed:", err);
        try {
          conn.readable.cancel();
          conn.writable.getWriter().close();
        } catch {
          /* */
        }
      });
    },
  });
}

export function stopSshTcp(): void {
  if (!handle) return;
  try {
    handle.unregister();
  } catch {
    /* */
  }
  handle = null;
}

export function isSshListening(): boolean {
  return !!handle;
}

async function handleSshConn(conn: TcpConn): Promise<void> {
  const engine = await loadEngine();
  const hostKeyPem = getHostKeyPem(engine);
  const password = getPassword();
  const writer = conn.writable.getWriter();
  const reader = conn.readable.getReader();

  const inbound: Uint8Array[] = [];
  let inboundWait: ((b: Uint8Array | null) => void) | null = null;
  let eof = false;

  const pushInbound = (b: Uint8Array | null) => {
    if (inboundWait) {
      const w = inboundWait;
      inboundWait = null;
      w(b);
    } else if (b) inbound.push(b);
  };

  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          eof = true;
          pushInbound(null);
          break;
        }
        if (value?.length) pushInbound(value instanceof Uint8Array ? value : new Uint8Array(value));
      }
    } catch {
      eof = true;
      pushInbound(null);
    }
  })();

  await engine.serve({
    hostKeyPem,
    password,
    read: () =>
      new Promise<Uint8Array | null>((resolve) => {
        if (inbound.length) {
          resolve(inbound.shift()!);
          return;
        }
        if (eof) {
          resolve(null);
          return;
        }
        inboundWait = resolve;
      }),
    write: (u8: Uint8Array) => {
      writer.write(u8).catch(() => {});
    },
    close: () => {
      writer.close().catch(() => {});
      reader.cancel().catch(() => {});
    },
    onShell: (session: {
      cols: number;
      rows: number;
      write: (u8: Uint8Array) => void;
      onData: (cb: (u8: Uint8Array) => void) => void;
      onResize: (cb: (cols: number, rows: number) => void) => void;
      close: () => void;
    }) => {
      const shellSurface = {
        onData(cb: (b: Uint8Array) => void) {
          session.onData(cb);
        },
        onClose(_cb: () => void) {
          /* channel EOF ends the ash session via bridge when write fails */
        },
        write(bytes: Uint8Array) {
          session.write(bytes);
        },
        close() {
          session.close();
        },
      };
      acceptConnection({
        surface: shellSurface,
        transport: "ssh",
        peer: `vnet:${SSH_PORT}`,
        cols: session.cols || 80,
        rows: session.rows || 24,
        wrapSurface: async (surf, ash) => {
          session.onResize((cols: number, rows: number) => ash.resize(cols, rows));
          return surf;
        },
      }).catch((err) => {
        console.warn("[shell-server] ssh shell bridge failed:", err);
        session.close();
      });
    },
  });
}
