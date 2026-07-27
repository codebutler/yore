// framing.ts — IRC line codec over byte streams. Pure leaf.

const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_LINE = 512;

export interface IrcMessage {
  raw: string;
  prefix: string | null;
  command: string;
  params: string[];
}

/** Parse one IRC line (no trailing CRLF). */
export function parseIrcLine(line: string): IrcMessage {
  const raw = line;
  let rest = line;
  let prefix: string | null = null;
  if (rest.startsWith(":")) {
    const sp = rest.indexOf(" ");
    if (sp < 0) return { raw, prefix: rest.slice(1), command: "", params: [] };
    prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1).trimStart();
  }
  const parts: string[] = [];
  while (rest.length) {
    if (rest.startsWith(":")) {
      parts.push(rest.slice(1));
      break;
    }
    const sp = rest.indexOf(" ");
    if (sp < 0) {
      parts.push(rest);
      break;
    }
    parts.push(rest.slice(0, sp));
    rest = rest.slice(sp + 1).trimStart();
  }
  const command = (parts.shift() || "").toUpperCase();
  return { raw, prefix, command, params: parts };
}

export function formatIrcLine(command: string, params: string[] = [], prefix?: string): string {
  let out = prefix ? `:${prefix} ` : "";
  out += command;
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    // Always colon-prefix the final parameter (RFC 1459 "trailing"). Comic
    // Chat's GetLastString ASSERTs on a missing colon — a 353 names list of
    // one nick (no spaces) used to be emitted without ":", so SingleJoin
    // never ran, puiSelf stayed null, and every PRIVMSG was ignored.
    if (i === params.length - 1) {
      out += " :" + p;
    } else {
      out += " " + p;
    }
  }
  return out;
}

export function encodeIrcLine(command: string, params?: string[], prefix?: string): Uint8Array {
  return enc.encode(formatIrcLine(command, params || [], prefix) + "\r\n");
}

/** Incremental CRLF line splitter. */
export function createLineBuffer(onLine: (line: string) => void): {
  push(chunk: Uint8Array): void;
  reset(): void;
} {
  let buf = "";
  return {
    push(chunk: Uint8Array) {
      buf += dec.decode(chunk);
      for (;;) {
        const crlf = buf.indexOf("\r\n");
        const lf = buf.indexOf("\n");
        let idx = -1;
        let skip = 0;
        if (crlf >= 0 && (lf < 0 || crlf <= lf)) {
          idx = crlf;
          skip = 2;
        } else if (lf >= 0) {
          idx = lf;
          skip = 1;
        }
        if (idx < 0) break;
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + skip);
        if (line.length > MAX_LINE) continue;
        if (line.length) onLine(line);
      }
      if (buf.length > MAX_LINE * 2) buf = "";
    },
    reset() {
      buf = "";
    },
  };
}
