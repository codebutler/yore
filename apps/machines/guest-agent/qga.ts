// qga.js — a host-side qemu-guest-agent (QGA) client (apps/machines/guest-agent).
//
// qemu-ga is the standard in-guest management agent: packaged on every Linux
// distro (Windows builds exist), it speaks line-delimited JSON (QMP-style,
// no ids) over any byte channel. Machines guests run it against an emulated
// serial port (`qemu-ga -m isa-serial -p /dev/ttyS1` — v86 emulates 4 UARTs,
// so no new device model), and this client drives it from the host side:
// clean shutdown before a snapshot, guest-exec, file injection, guest-info.
//
// Transport-agnostic: the channel is anything with `write(bytes)` +
// `onData(cb)` (the same conn surface sdk/system/vnet/internal/services.js adapts TCP streams
// onto, and what the v86 serial bridge exposes) — so the SAME client works
// over a future vsock or virtio-serial transport unchanged (#428-B).
//
// Protocol notes (qemu-ga has NO request ids — this shapes the client):
//   • Requests are serialized: one in flight; the next JSON object on the
//     wire is the response to the head request.
//   • `guest-sync-delimited` is the resync handshake: send 0xFF + the request
//     with a unique integer token; the agent replies 0xFF + {"return": token}.
//     Everything before the matching token is discarded — this is how a fresh
//     client binds to a channel with stale bytes (boot noise, a half-read
//     earlier response) on it. Call sync() before the first command.
//   • `guest-shutdown` returns NO success response (the guest is going down);
//     it's issued with expectResponse:false — resolve after a short error
//     window unless the agent rejects it (e.g. unsupported mode).
//
// Pure leaf module (no DOM/storage) — bun-tested with a scripted channel.

interface ByteChannel {
  write(bytes: Uint8Array): void;
  onData(cb: (b: Uint8Array) => void): void;
}

/** guest-info's `return` payload. */
interface QgaGuestInfo {
  version: string;
  supported_commands: unknown[];
}

/** guest-exec-status's raw `return` payload (base64 fields, wire-cased). */
interface QgaExecStatusRaw {
  exited?: boolean;
  exitcode?: number;
  "out-data"?: string;
  "err-data"?: string;
}

/** guest-file-read's raw `return` payload. */
interface QgaFileReadRaw {
  "buf-b64"?: string;
  eof?: boolean;
  count?: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** How long guest-shutdown style no-response commands wait for an error. */
const NO_RESPONSE_ERROR_WINDOW_MS = 500;

export class QgaError extends Error {
  /** the QGA error class */
  qgaClass: string;
  /** @param {string} message @param {string} [cls] the QGA error class */
  constructor(message: string, cls: string) {
    super(message);
    this.name = "QgaError";
    this.qgaClass = cls;
  }
}

export class QgaTimeoutError extends Error {
  /** @param {string} what */
  constructor(what: string) {
    super(`qemu-ga: timed out waiting for ${what}`);
    this.name = "QgaTimeoutError";
  }
}

/** The QGA wire envelope — either a success `return` or an `error`; the
 *  `return` payload's shape depends entirely on which command was issued
 *  (genuinely dynamic per-command JSON, hence `unknown`). */
interface QgaEnvelope {
  return?: unknown;
  error?: { desc?: string; class?: string };
}

function isQgaEnvelope(v: unknown): v is QgaEnvelope {
  return typeof v === "object" && v !== null;
}

/**
 * Create a QGA client over a byte channel. Takes over the channel's onData.
 * @param {ByteChannel} channel
 * @param {{ defaultTimeoutMs?: number }} [opts]
 */
export function createQgaClient(
  channel: ByteChannel,
  { defaultTimeoutMs = 5000 }: { defaultTimeoutMs?: number } = {},
) {
  let disposed = false;
  let textBuf = "";
  /** Head-of-line pending request, or null. QGA has no ids → strictly one in
   *  flight; execute() chains on `chain` to serialize. */
  let pending: {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    syncToken?: number;
  } | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  channel.onData((bytes: Uint8Array) => {
    if (disposed) return;
    // 0xFF is guest-sync-delimited's sentinel — it never appears in JSON
    // output, so treating it as a line break is safe and resyncs the splitter.
    let s = "";
    for (const b of bytes) s += b === 0xff ? "\n" : String.fromCharCode(b);
    // Re-decode as UTF-8-ish: the byte-wise path above only mangles multibyte
    // chars inside strings (file contents are base64, so this stays correct
    // for the whole QGA surface); decode properly when no sentinel present.
    if (!bytes.includes(0xff)) s = decoder.decode(bytes, { stream: true });
    textBuf += s;
    let nl;
    while ((nl = textBuf.indexOf("\n")) !== -1) {
      const line = textBuf.slice(0, nl).trim();
      textBuf = textBuf.slice(nl + 1);
      if (!line) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // boot noise / partial garbage — the sync dance skips it
      }
      dispatch(msg);
    }
  });

  function dispatch(msg: unknown) {
    const p = pending;
    if (!p) return; // unsolicited (e.g. a late response after a timeout) — drop
    const envelope = isQgaEnvelope(msg) ? msg : undefined;
    if (p.syncToken !== undefined) {
      // Waiting on a sync: ONLY the matching token completes it; anything
      // else on the wire is pre-sync residue and is discarded.
      if (envelope && envelope.return === p.syncToken) {
        pending = null;
        p.resolve(envelope.return);
      }
      return;
    }
    pending = null;
    if (envelope && "error" in envelope) {
      const e = envelope.error || {};
      p.reject(new QgaError(e.desc || "guest agent error", e.class || "unknown"));
    } else {
      p.resolve(envelope?.return);
    }
  }

  /** @param {Uint8Array} bytes */
  function send(bytes: Uint8Array) {
    channel.write(bytes);
  }

  /**
   * Low-level: run one QGA command (serialized with every other call). The
   * response's `return` member is genuinely per-command JSON with no shared
   * schema — callers that know the shape pass it as the type parameter T;
   * everything else stays `unknown` at the wire boundary.
   * @param {string} cmd
   * @param {Record<string, unknown>} [args]
   * @param {{ timeoutMs?: number, expectResponse?: boolean, syncToken?: number }} [opts]
   * @returns {Promise<T>} the response's `return` member
   */
  function execute<T = unknown>(
    cmd: string,
    args?: Record<string, unknown>,
    {
      timeoutMs = defaultTimeoutMs,
      expectResponse = true,
      syncToken,
    }: { timeoutMs?: number; expectResponse?: boolean; syncToken?: number } = {},
  ): Promise<T> {
    const run = () =>
      new Promise<T>((resolve, reject) => {
        if (disposed) {
          reject(new Error("qemu-ga client disposed"));
          return;
        }
        const req = { execute: cmd, ...(args ? { arguments: args } : {}) };
        const payload = encoder.encode(JSON.stringify(req) + "\n");
        if (!expectResponse) {
          // No success response is coming (guest-shutdown). Hold the pending
          // slot briefly so an immediate {"error": …} still rejects, then
          // resolve.
          const timer = setTimeout(() => {
            if (pending?.reject === wrappedReject) pending = null;
            resolve(undefined as T);
          }, NO_RESPONSE_ERROR_WINDOW_MS);
          const wrappedReject = (e: Error) => {
            clearTimeout(timer);
            reject(e);
          };
          pending = { resolve: () => {}, reject: wrappedReject };
          send(payload);
          return;
        }
        const timer = setTimeout(() => {
          if (pending?.reject === wrappedReject) pending = null;
          reject(new QgaTimeoutError(cmd));
        }, timeoutMs);
        const wrappedResolve = (v: unknown) => {
          clearTimeout(timer);
          resolve(v as T);
        };
        const wrappedReject = (e: Error) => {
          clearTimeout(timer);
          reject(e);
        };
        pending = { resolve: wrappedResolve, reject: wrappedReject, syncToken };
        if (syncToken !== undefined) send(Uint8Array.of(0xff));
        send(payload);
      });
    // Serialize: even a rejected head must not block the tail.
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    return next;
  }

  return {
    /**
     * Resync the channel (guest-sync-delimited) and prove an agent is there.
     * MUST be the first call on a fresh channel. Rejects (QgaTimeoutError)
     * when no agent responds — the "is qemu-ga running?" probe.
     * @param {{ timeoutMs?: number }} [opts]
     */
    sync({ timeoutMs = 2000 }: { timeoutMs?: number } = {}) {
      const token = Math.floor(Math.random() * 0x7fffffff) + 1;
      return execute<number>(
        "guest-sync-delimited",
        { id: token },
        { timeoutMs, syncToken: token },
      );
    },
    /** guest-ping → resolves undefined when the agent answers. */
    ping(opts?: { timeoutMs?: number; expectResponse?: boolean; syncToken?: number }) {
      return execute<undefined>("guest-ping", undefined, opts);
    },
    /** guest-info → { version, supported_commands: [...] } */
    info(opts?: { timeoutMs?: number; expectResponse?: boolean; syncToken?: number }) {
      return execute<QgaGuestInfo>("guest-info", undefined, opts);
    },
    /**
     * Clean guest shutdown. No success response — resolves once sent (after a
     * short error window); the guest then powers down on its own schedule.
     * @param {"powerdown" | "reboot" | "halt"} [mode]
     */
    shutdown(mode: "powerdown" | "reboot" | "halt" = "powerdown") {
      return execute("guest-shutdown", { mode }, { expectResponse: false });
    },
    /**
     * Run a program in the guest. capture-output is on by default; poll
     * execStatus(pid) for completion + output.
     * @param {string} path @param {string[]} [argv] @param {{ input?: Uint8Array, env?: string[] }} [opts]
     * @returns {Promise<{ pid: number }>}
     */
    exec(
      path: string,
      argv: string[] = [],
      opts: { input?: Uint8Array; env?: string[] } = {},
    ): Promise<{ pid: number }> {
      const args: Record<string, unknown> = { path, arg: argv, "capture-output": true };
      if (opts.env) args.env = opts.env;
      if (opts.input) args["input-data"] = toBase64(opts.input);
      return execute<{ pid: number }>("guest-exec", args);
    },
    /**
     * Poll a guest-exec pid. out-data/err-data are decoded from base64.
     * @param {number} pid
     * @returns {Promise<{ exited: boolean, exitcode?: number, outData?: Uint8Array, errData?: Uint8Array }>}
     */
    async execStatus(
      pid: number,
    ): Promise<{ exited: boolean; exitcode?: number; outData?: Uint8Array; errData?: Uint8Array }> {
      const r = await execute<QgaExecStatusRaw | undefined>("guest-exec-status", { pid });
      return {
        exited: !!r?.exited,
        exitcode: r?.exitcode,
        outData: r?.["out-data"] !== undefined ? fromBase64(r["out-data"]) : undefined,
        errData: r?.["err-data"] !== undefined ? fromBase64(r["err-data"]) : undefined,
      };
    },
    /**
     * Read a whole guest file (guest-file-open/read/close).
     * @param {string} path @returns {Promise<Uint8Array>}
     */
    async readFile(path: string): Promise<Uint8Array> {
      const handle = await execute<number>("guest-file-open", { path, mode: "r" });
      try {
        const chunks: Uint8Array[] = [];
        for (;;) {
          const r = await execute<QgaFileReadRaw | undefined>("guest-file-read", {
            handle,
            count: 48 * 1024,
          });
          if (r?.["buf-b64"]) chunks.push(fromBase64(r["buf-b64"]));
          if (!r || r.eof || !r.count) break;
        }
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const out = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) {
          out.set(c, off);
          off += c.length;
        }
        return out;
      } finally {
        await execute("guest-file-close", { handle }).catch(() => {});
      }
    },
    /**
     * Write a whole guest file (guest-file-open/write/close) — file injection.
     * @param {string} path @param {Uint8Array} data
     */
    async writeFile(path: string, data: Uint8Array) {
      const handle = await execute<number>("guest-file-open", { path, mode: "w" });
      try {
        for (let off = 0; off < data.length || off === 0; off += 48 * 1024) {
          const chunk = data.subarray(off, Math.min(off + 48 * 1024, data.length));
          await execute("guest-file-write", { handle, "buf-b64": toBase64(chunk) });
          if (data.length === 0) break;
        }
      } finally {
        await execute("guest-file-close", { handle }).catch(() => {});
      }
    },
    /**
     * Set the guest clock. With no argument the guest re-reads its RTC —
     * useful after a restored snapshot whose in-guest clock is stale.
     * @param {number} [timeNs] ns since the epoch
     */
    setTime(timeNs?: number) {
      return execute("guest-set-time", timeNs !== undefined ? { time: timeNs } : undefined);
    },
    /** Raw escape hatch for verbs without a wrapper. */
    execute,
    /** Stop dispatching; in-flight requests reject on their own timers. */
    dispose() {
      disposed = true;
      pending = null;
    },
  };
}

/** @param {Uint8Array} bytes */
function toBase64(bytes: Uint8Array) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
/** @param {string} b64 */
function fromBase64(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
