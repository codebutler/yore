import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// proxy-http.ts — minimal HTTP/1.1 request/response over a byte duplex.
// Pure / headless-safe.
import { LastWrites, type SendingEnd } from "../../vnet/internal/last-writes.ts";

export interface HttpRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  /** The query as it was written, without its "?". */
  search: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface HttpResponse {
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
}

const MAX_HEADER_BYTES = 64 * 1024;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
// A full font (or other large asset) in one WritableStream write can stall
// concurrent lwIP self-connections. Keep each write below its send window and
// await backpressure before advancing to the next chunk.
const RESPONSE_CHUNK_BYTES = 2 * 1024;

export async function readHttpRequest(
  readable: ReadableStream<Uint8Array>,
  opts: { maxHeaderBytes?: number; maxBodyBytes?: number } = {},
): Promise<HttpRequest> {
  const maxHeader = opts.maxHeaderBytes ?? MAX_HEADER_BYTES;
  const maxBody = opts.maxBodyBytes ?? MAX_BODY_BYTES;
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let headerEnd = -1;

  try {
    while (headerEnd < 0) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      chunks.push(value);
      total += value.length;
      if (total > maxHeader) throw new Error("HTTP headers too large");
      headerEnd = indexOfHeaderEnd(concat(chunks));
    }
    if (headerEnd < 0) throw new Error("incomplete HTTP headers");

    const buf = concat(chunks);
    const headerText = new TextDecoder().decode(buf.subarray(0, headerEnd));
    let body = buf.subarray(headerEnd + 4);
    const lines = headerText.split(/\r?\n/);
    const requestLine = lines[0] || "";
    const m = /^([A-Z]+)\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(requestLine);
    if (!m) throw new Error("bad request line");
    const method = checkedInvariant(m[1], "required m[1]").toUpperCase();
    const rawUrl = checkedInvariant(m[2], "required m[2]");
    const headers: Record<string, string> = {};
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const val = line.slice(colon + 1).trim();
      headers[key] = val;
    }

    const { path, query, search } = splitUrl(rawUrl);
    const contentLength = parseInt(headers["content-length"] || "0", 10) || 0;
    if (contentLength > maxBody) throw new Error("HTTP body too large");

    const bodyChunks: Uint8Array[] = [body];
    let bodyLen = body.length;
    while (bodyLen < contentLength) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      bodyChunks.push(value);
      bodyLen += value.length;
      if (bodyLen > maxBody) throw new Error("HTTP body too large");
    }
    body = concat(bodyChunks);
    if (contentLength > 0) body = body.subarray(0, contentLength);
    else body = new Uint8Array(0);

    return { method, path, query, search, headers, body };
  } finally {
    reader.releaseLock();
  }
}

/** Writes `res` and closes this end of the connection. A client that takes
 *  nothing of it for a while is not waited for. */
export async function writeHttpResponse(conn: SendingEnd, res: HttpResponse): Promise<void> {
  const bodyBytes =
    res.body == null
      ? new Uint8Array(0)
      : typeof res.body === "string"
        ? new TextEncoder().encode(res.body)
        : res.body;
  const headers: Record<string, string> = {
    "content-length": String(bodyBytes.length),
    connection: "close",
    ...res.headers,
  };
  if (!headers["content-type"] && bodyBytes.length) {
    // What nobody called a page is not shown as one.
    headers["content-type"] = "text/plain; charset=utf-8";
    headers["x-content-type-options"] = "nosniff";
  }
  const statusText = res.statusText || statusTextFor(res.status);
  let head = `HTTP/1.1 ${String(res.status)} ${statusText}\r\n`;
  for (const [k, v] of Object.entries(headers)) {
    head += `${k}: ${v}\r\n`;
  }
  head += "\r\n";
  const writer = conn.writable.getWriter();
  const last = new LastWrites(writer, () => conn.abort?.());
  last.wait();
  try {
    await last.write(new TextEncoder().encode(head));
    for (let offset = 0; offset < bodyBytes.length; offset += RESPONSE_CHUNK_BYTES)
      await last.write(bodyBytes.subarray(offset, offset + RESPONSE_CHUNK_BYTES));
  } finally {
    try {
      await last.close();
    } catch {
      /* ignore */
    }
    writer.releaseLock();
  }
}

function statusTextFor(code: number): string {
  const map: Record<number, string> = {
    200: "OK",
    307: "Temporary Redirect",
    400: "Bad Request",
    403: "Forbidden",
    414: "URI Too Long",
    404: "Not Found",
    405: "Method Not Allowed",
    429: "Too Many Requests",
    421: "Misdirected Request",
    500: "Internal Server Error",
    503: "Service Unavailable",
    504: "Gateway Timeout",
  };
  return map[code] || "OK";
}

function splitUrl(raw: string): Pick<HttpRequest, "path" | "query" | "search"> {
  const q = raw.indexOf("?");
  const pathPart = q < 0 ? raw : raw.slice(0, q);
  const search = q < 0 ? "" : raw.slice(q + 1);
  const path = pathPart.startsWith("/") ? pathPart : "/" + pathPart;
  const query: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(search)) query[key] = value;

  return { path, query, search };
}

function indexOfHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
