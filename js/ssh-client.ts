// js/ssh-client.ts — OpenSSH client for the Yore Shell (`ssh user@host`).
// Lazy-loads vendor/ssh-client (Go x/crypto/ssh → GOOS=js wasm). JS dials via
// vnet.hostConnect; the Go engine runs the SSH handshake + PTY shell over that
// duplex. Companion to shell-server's vnet :22 sshd.
//
// DOM-free at module load (vnet + wasm_exec are dynamic) so parseSshArgv is
// bun-testable as a leaf.

const enc = new TextEncoder();

type HostSocket = {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
};

type SshEngine = {
  dial: (opts: Record<string, unknown>) => Promise<unknown>;
};

declare global {
  // eslint-disable-next-line no-var
  var __cbSshClient: SshEngine | undefined;
}

let enginePromise: Promise<SshEngine> | null = null;

async function loadEngine(): Promise<SshEngine> {
  if (globalThis.__cbSshClient) return globalThis.__cbSshClient;
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const execUrl = new URL("../vendor/ssh-client/wasm_exec.js", import.meta.url);
    const wasmUrl = new URL("../vendor/ssh-client/ssh-client.wasm", import.meta.url);
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = execUrl.href;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("ssh: failed to load wasm_exec.js"));
      document.head.appendChild(s);
    });
    // Go's wasm_exec.js defines globalThis.Go
    const Go = (
      globalThis as unknown as {
        Go: new () => {
          importObject: WebAssembly.Imports;
          run: (i: WebAssembly.Instance) => Promise<void>;
        };
      }
    ).Go;
    const go = new Go();
    const result = await WebAssembly.instantiateStreaming(fetch(wasmUrl.href), go.importObject);
    // run() blocks forever (select {} in main); don't await.
    void go.run(result.instance);
    for (let i = 0; i < 50 && !globalThis.__cbSshClient; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!globalThis.__cbSshClient) throw new Error("ssh: engine did not export __cbSshClient");
    return globalThis.__cbSshClient;
  })();
  return enginePromise;
}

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
function socketReadQueue(): {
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
    ctx.stderr.write(
      enc.encode(`ssh: connect to host ${host} port ${port}: ${(e as Error)?.message ?? e}\n`),
    );
    return 255;
  }

  const tcpQ = socketReadQueue();
  sock.onData = (b) => tcpQ.feed(b);
  sock.onClose = () => tcpQ.eof();

  const ws = ctx.winsize?.() ?? { cols: 80, rows: 24 };
  try {
    const engine = await loadEngine();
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
    ctx.stderr.write(enc.encode(`ssh: ${(e as Error)?.message ?? e}\n`));
    sock.close();
    return 255;
  }
}
