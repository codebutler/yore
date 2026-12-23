// sdk/net/ssh.ts — OpenSSH client for the Yore Shell (`ssh user@host`).
// Lazy-loads vendor/ssh-client (Go x/crypto/ssh → GOOS=js wasm). JS dials via
// the vnet's host socket; the Go engine runs the SSH handshake + PTY shell over that
// duplex. Companion to shell-server's vnet :22 sshd.
//
// DOM-free at module load (sockets + wasm_exec are dynamic) so parseSshArgv is
// bun-testable as a leaf.

import { loadSshClient } from "../platform/vendors/ssh.ts";
import type { HostSocket } from "../system/vnet/internal/host-socket.ts";

const enc = new TextEncoder();

export interface SshCtx {
  argv: string[];
  env?: Record<string, string>;
  stdin: { read: () => Promise<Uint8Array | null> };
  stdout: { write: (b: Uint8Array) => void };
  stderr: { write: (b: Uint8Array) => void };
  winsize?: () => { cols: number; rows: number };
}

/** Parse `ssh [-p PORT] [user@]host` — returns null + usage on bad argv. */
export function parseSshArgv(argv: string[]): {
  user: string;
  host: string;
  port: number;
  password: string;
} | null {
  let port = 22;
  let password = "";
  const rest: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) return null;
    if (a === "-p" || a === "-P") {
      port = parseInt(argv[++i] || "", 10);
      if (!Number.isFinite(port) || port <= 0) return null;
    } else if (a === "--help" || a === "-h") {
      return null;
    } else if (a.startsWith("-")) {
      return null;
    } else {
      rest.push(a);
    }
  }
  if (rest.length !== 1) return null;
  const target = rest[0];
  if (target === undefined) return null;
  const at = target.lastIndexOf("@");
  const user = at >= 0 ? target.slice(0, at) : "user";
  const host = at >= 0 ? target.slice(at + 1) : target;
  if (!host) return null;
  return { user, host, port, password };
}

/**
 * Bridge a HostSocket (push-based) into the pull-based Read the Go client wants.
 */
export function createSshReadQueue(): {
  read: () => Promise<Uint8Array | null>;
  feed: (b: Uint8Array) => void;
  eof: () => void;
} {
  const chunks: Uint8Array[] = [];
  let closed = false;
  let wait: ((v: Uint8Array | null) => void) | null = null;
  return {
    feed(b) {
      if (wait) {
        const w = wait;
        wait = null;
        w(b);
      } else chunks.push(b);
    },
    eof() {
      closed = true;
      if (wait) {
        const w = wait;
        wait = null;
        w(null);
      }
    },
    read() {
      const chunk = chunks.shift();
      if (chunk) return Promise.resolve(chunk);
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => {
        wait = resolve;
      });
    },
  };
}

const USAGE = "usage: ssh [-p PORT] [user@]host\n";

/**
 * Run an interactive SSH session against ctx.argv. Returns the process exit code.
 * Registers as a shell host command in ash.
 */
export async function runSsh(ctx: SshCtx): Promise<number> {
  const parsed = parseSshArgv(ctx.argv);
  if (!parsed) {
    ctx.stderr.write(enc.encode(USAGE));
    return 1;
  }
  const { user, host, port, password } = parsed;
  let sock: HostSocket;
  try {
    const { hostConnect } = await import("../system/vnet.ts");
    sock = await hostConnect(host, port, "terminal");
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.stderr.write(enc.encode(`ssh: connect to host ${host} port ${String(port)}: ${message}\n`));
    return 255;
  }

  const tcpQ = createSshReadQueue();
  sock.onData = (bytes) => {
    tcpQ.feed(bytes);
  };
  sock.onClose = () => {
    tcpQ.eof();
  };

  const ws = ctx.winsize?.() ?? { cols: 80, rows: 24 };
  try {
    const engine = await loadSshClient();
    await engine.dial({
      user,
      password,
      cols: ws.cols,
      rows: ws.rows,
      read: () => tcpQ.read(),
      write: (u8: Uint8Array) => {
        sock.send(u8);
      },
      close: () => {
        sock.close();
      },
      onData: (u8: Uint8Array) => {
        ctx.stdout.write(u8);
      },
      onClose: () => {},
      stdinRead: () => ctx.stdin.read(),
    });
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.stderr.write(enc.encode(`ssh: ${message}\n`));
    sock.close();
    return 255;
  }
}
