// Real SSH (OpenSSH-compatible) on vnet :22 via vendored Go WASM
// (vendor/ssh-server/). Lazy-loads the engine on first enable.

import { promiseFrom } from "../../../std/promise.ts";
import { connSurface, registerService, type TcpConn } from "../../vnet/internal/services.ts";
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
      const surface = connSurface(conn);
      if (!getServingEnabledSync()) {
        surface.close();
        return;
      }
      void handleSshConn(surface).catch((err: unknown) => {
        console.warn("[shell-server] ssh accept failed:", err);
        surface.close();
      });
    },
  });
}

export function stopSshTcp(): void {
  handle?.unregister();
  handle = null;
}

export function isSshListening(): boolean {
  return !!handle;
}

async function handleSshConn(surface: ReturnType<typeof connSurface>): Promise<void> {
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
  // Before anything is loaded: what arrives until then is kept
  surface.onData(pushInbound);
  surface.onClose(() => {
    eof = true;
    pushInbound(null);
  });

  const engine = await loadSshServer();
  const hostKeyPem = getHostKeyPem(engine);
  const password = getPassword();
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
      surface.write(u8);
    },
    close: () => {
      surface.close();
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
