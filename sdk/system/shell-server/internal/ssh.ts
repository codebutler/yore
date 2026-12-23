// Real SSH (OpenSSH-compatible) on vnet :22 via vendored Go WASM
// (vendor/ssh-server/). Lazy-loads the engine on first enable.

import { promiseFrom } from "../../../std/promise.ts";
import { registerService, type TcpConn } from "../../vnet/internal/services.ts";
import { acceptConnection } from "./sessions.ts";
import { getServingEnabledSync } from "../config.ts";
import {
  loadSshServer,
  type SshServerEngine,
  type SshServerSession,
} from "../../../platform/vendors/ssh.ts";
import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";

export const SSH_PORT = 22;
const HOST_KEY_LS = "yore.shellServer.sshHostKeyPem";
const PASSWORD_LS = "yore.shellServer.sshPassword"; // empty = NoClientAuth

let handle: { port: number; unregister: () => void } | null = null;

function getHostKeyPem(engine: SshServerEngine): string {
  const existing = readLocalStorage(HOST_KEY_LS);
  if (existing?.includes("PRIVATE KEY")) return existing;
  const gen = engine.generateHostKey();
  if (gen.error || !gen.pem) throw new Error(gen.error || "ssh: host key gen failed");
  writeLocalStorage(HOST_KEY_LS, gen.pem);
  return gen.pem;
}

function getPassword(): string {
  return readLocalStorage(PASSWORD_LS) || "";
}

/** Optional password for SSH auth. Empty = NoClientAuth (LAN-trust). */
export function setSshPassword(password: string) {
  if (password) writeLocalStorage(PASSWORD_LS, password);
  else removeLocalStorage(PASSWORD_LS);
}

export function startSshTcp(opts: { port?: number } = {}): void {
  if (handle) return;
  const port = opts.port ?? SSH_PORT;
  handle = registerService({
    port,
    label: "sshd (Yore Shell)",
    service: "shell",
    onConnection(conn: TcpConn) {
      if (!getServingEnabledSync()) {
        try {
          conn.readable.cancel().catch(() => {});
        } catch {
          /* */
        }
        try {
          conn.writable
            .getWriter()
            .close()
            .catch(() => {});
        } catch {
          /* */
        }
        return;
      }
      void handleSshConn(conn).catch((err: unknown) => {
        console.warn("[shell-server] ssh accept failed:", err);
        try {
          conn.readable.cancel().catch(() => {});
          conn.writable
            .getWriter()
            .close()
            .catch(() => {});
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
  const engine = await loadSshServer();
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

  // The reader owns stream failures in its catch below and runs alongside serve().
  // oxlint-disable-next-line typescript/no-floating-promises
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          eof = true;
          pushInbound(null);
          break;
        }
        if (value.length) pushInbound(value instanceof Uint8Array ? value : new Uint8Array(value));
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
        const chunk = inbound.shift();
        if (chunk) {
          resolve(chunk);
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
    onShell: (session: SshServerSession) => {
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
        peer: `vnet:${String(SSH_PORT)}`,
        cols: session.cols || 80,
        rows: session.rows || 24,
        wrapSurface: (surf, ash) => {
          return promiseFrom(() => {
            session.onResize((cols: number, rows: number) => {
              ash.resize(cols, rows);
            });
            return surf;
          });
        },
      }).catch((err: unknown) => {
        console.warn("[shell-server] ssh shell bridge failed:", err);
        session.close();
      });
    },
  });
}
