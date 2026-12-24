// An HTTP request that goes straight to who it is for. Bun's `fetch` sends one
// for this very computer, or a printer beside it, to the proxy the user has set
// (`http_proxy` and its kind), which is somebody else's computer: what is meant
// to stay here would leave. Whoever asks a server on this computer over a port
// asks it by this; one that listens on a Unix socket `fetch` reaches directly.
import { request as plain, type IncomingMessage } from "node:http";
import { request as secure } from "node:https";

export interface DirectRequest {
  readonly method?: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly signal?: AbortSignal;
  /** The longest answer that is read, in bytes. */
  readonly most?: number;
  /** Whether a certificate nobody vouches for will do. */
  readonly anyCertificate?: boolean;
}

export interface DirectAnswer {
  readonly status: number;
  /** Not when it sends the asker on to another address: that is not followed. */
  readonly ok: boolean;
  readonly bytes: Uint8Array;
}

export async function askDirectly(url: string, options: DirectRequest = {}): Promise<DirectAnswer> {
  const { method = "GET", headers = {}, body, signal, most = Infinity, anyCertificate } = options;
  const { protocol } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:")
    throw new Error(`${protocol} is not asked over HTTP`);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Refused here first: an answer that came in one go is at its end before
    // the request says that it was broken off.
    const fail = (why: Error) => {
      reject(why);
      asked.destroy(why);
    };
    const hear = (answer: IncomingMessage) => {
      const parts: Uint8Array[] = [];
      let length = 0;
      answer.on("data", (part: Uint8Array) => {
        length += part.length;
        parts.push(part);
        if (length > most) fail(new Error("The answer is longer than it may be."));
      });
      answer.on("error", reject);
      answer.on("end", () => {
        const status = answer.statusCode ?? 0;
        resolve({ status, ok: status >= 200 && status < 300, bytes: Buffer.concat(parts) });
      });
    };
    const size = body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(body)) };
    // A connection of its own: the next question may come much later.
    const how = { method, headers: { ...headers, ...size }, agent: false as const };
    const asked =
      protocol === "https:"
        ? secure(url, { ...how, rejectUnauthorized: !anyCertificate }, hear)
        : plain(url, how, hear);
    const stop = () => {
      const reason: unknown = signal?.reason;
      fail(reason instanceof Error ? reason : new Error("It was not waited for."));
    };
    signal?.addEventListener("abort", stop, { once: true });
    asked.on("error", reject);
    asked.on("close", () => {
      signal?.removeEventListener("abort", stop);
      // Without an answer that came to its end this is the first to say so.
      reject(new Error("The connection was closed."));
    });
    asked.end(body);
  });
}
