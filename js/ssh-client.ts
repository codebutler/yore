// js/ssh-client.ts — OpenSSH client for the Yore Shell (`ssh user@host`).
// Lazy-loads vendor/ssh-client (Go x/crypto/ssh → GOOS=js wasm). JS dials via
// vnet.hostConnect; the Go engine runs the SSH handshake + PTY shell over that
// duplex. Companion to shell-server's vnet :22 sshd.
//
// DOM-free at module load (vnet + wasm_exec are dynamic) so parseSshArgv is
// bun-testable as a leaf.

import { loadSshClient } from "../sdk/platform/vendors/ssh.ts";

const enc = new TextEncoder();

type HostSocket = {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
};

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
      if (chunks.length) return Promise.resolve(chunks.shift()!);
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
 * Registers as a shell host command (ash + JS shell).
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
    const { hostConnect } = await import("./vnet/index.ts");
    sock = await hostConnect(host, port);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.stderr.write(enc.encode(`ssh: connect to host ${host} port ${port}: ${message}\n`));
    return 255;
  }

  const tcpQ = createSshReadQueue();
  sock.onData = (b) => tcpQ.feed(b);
  sock.onClose = () => tcpQ.eof();

  const ws = ctx.winsize?.() ?? { cols: 80, rows: 24 };
  try {
    const engine = await loadSshClient();
    await engine.dial({
      user,
      password,
      cols: ws.cols,
      rows: ws.rows,
      read: () => tcpQ.read(),
      write: (u8: Uint8Array) => sock.send(u8),
      close: () => sock.close(),
      onData: (u8: Uint8Array) => ctx.stdout.write(u8),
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
