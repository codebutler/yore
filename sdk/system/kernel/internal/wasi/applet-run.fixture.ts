// Test harness for the WASI runners (makeWorkerBinRunner, makeBinRunner): the
// context a shell hands a spawned applet — argv, env, cwd, stdin/stdout/stderr
// and an abort signal for ^C — without a shell. ash's spawn bridge builds the
// same shape in sh-session.ts.
import type { TerminalIO } from "../../futex.ts";

/** A byte pipe: written by one side, read in chunks until it is ended. */
export class Pipe {
  #chunks: Uint8Array[] = [];
  #ended = false;
  #waiting: ((chunk: Uint8Array | null) => void) | null = null;

  write(bytes: Uint8Array) {
    if (this.#waiting) {
      const resolve = this.#waiting;
      this.#waiting = null;
      resolve(bytes);
    } else this.#chunks.push(bytes);
  }

  end() {
    this.#ended = true;
    if (this.#waiting) {
      const resolve = this.#waiting;
      this.#waiting = null;
      resolve(null);
    }
  }

  /** The next chunk, or null once the pipe has ended and is empty. */
  read(): Promise<Uint8Array | null> {
    const chunk = this.#chunks.shift();
    if (chunk) return Promise.resolve(chunk);
    if (this.#ended) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.#waiting = resolve;
    });
  }

  /** Everything still unread, once the pipe has ended. */
  async readAll(): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for (let chunk = await this.read(); chunk; chunk = await this.read()) parts.push(chunk);
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return all;
  }
}

/** Pipe text into a new ended pipe. */
export function pipeOf(text = ""): Pipe {
  const pipe = new Pipe();
  if (text) pipe.write(new TextEncoder().encode(text));
  pipe.end();
  return pipe;
}

type Runner = (ctx: never) => Promise<number>;

/** Spawn argv on a runner. `interrupt()` is ^C; `done` is the exit code. */
export function spawn(
  runner: Runner,
  opts: {
    argv: string[];
    cwd?: string;
    env?: Record<string, string>;
    stdin?: Pipe;
    stdinIsTty?: boolean;
    terminal?: TerminalIO;
  },
) {
  const stdin = opts.stdin ?? pipeOf();
  const stdout = new Pipe();
  const stderr = new Pipe();
  const abort = new AbortController();
  const ctx = {
    argv: opts.argv,
    env: opts.env ?? {},
    cwd: opts.cwd ?? "/",
    stdin: { read: () => stdin.read(), readAll: () => stdin.readAll() },
    stdout,
    stderr,
    signal: abort.signal,
    stdinIsTty: opts.stdinIsTty,
    terminal: opts.terminal,
  };
  const done = (runner as (c: typeof ctx) => Promise<number>)(ctx).then((code) => {
    stdout.end();
    stderr.end();
    return code;
  });
  return {
    stdin,
    stdout,
    stderr,
    done,
    interrupt: () => {
      abort.abort();
    },
  };
}

/** Run argv to completion and collect its output as text. */
export async function run(runner: Runner, opts: Parameters<typeof spawn>[1]) {
  const p = spawn(runner, opts);
  const code = await p.done;
  const dec = new TextDecoder();
  return {
    code,
    out: dec.decode(await p.stdout.readAll()),
    err: dec.decode(await p.stderr.readAll()),
  };
}
