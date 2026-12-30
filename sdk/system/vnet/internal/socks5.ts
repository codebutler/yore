// socks5.ts — RFC 1928 SOCKS5 proxy (CONNECT) on the virtual LAN gateway (:1080).
//
// Routes every guest CONNECT through the injected `connect(host, port)` seam
// (defaults to vnet's `hostConnect`), so proxy zones (*.yore.internal,
// *.files.internal, *.mail.internal, *.buzz.internal), yore6 literals, LAN
// hosts, and opt-in wan0 clearnet all flow through the ordinary lwIP FIB.
// Pure and headless-testable.

import { registerService, type TcpConn } from "./services.ts";
import type { HostSocket } from "./host-socket.ts";
import { LastWrites } from "./last-writes.ts";
import { formatIp } from "./wan/codecs.ts";

export const SOCKS5_PORT = 1080;

const SOCKS_VER = 0x05;
const AUTH_NONE = 0x00;
const AUTH_NO_ACCEPTABLE = 0xff;
const CMD_CONNECT = 0x01;
const ATYP_IPV4 = 0x01;
const ATYP_DOMAIN = 0x03;
const ATYP_IPV6 = 0x04;

export const SOCKS5_REP = {
  SUCCEEDED: 0x00,
  GENERAL_FAILURE: 0x01,
  HOST_UNREACHABLE: 0x04,
  CONNECTION_REFUSED: 0x05,
  CMD_NOT_SUPPORTED: 0x07,
  ATYP_NOT_SUPPORTED: 0x08,
} as const;

export type Socks5Connector = (host: string, port: number) => Promise<HostSocket>;

const dec = new TextDecoder();

function replyPacket(rep: number): Uint8Array {
  // VER REP RSV ATYP(IPv4) BND.ADDR(0.0.0.0) BND.PORT(0)
  return Uint8Array.of(SOCKS_VER, rep, 0x00, ATYP_IPV4, 0, 0, 0, 0, 0, 0);
}

/** Buffered reader over a ReadableStreamDefaultReader<Uint8Array> that preserves trailing bytes. */
class ByteReader {
  private buf: Uint8Array = new Uint8Array(0);
  private eof = false;

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  async readExact(n: number): Promise<Uint8Array | null> {
    while (this.buf.length < n) {
      if (this.eof) return null;
      const { value, done } = await this.reader.read();
      if (done) {
        this.eof = true;
        return null;
      }
      if (value.length === 0) continue;
      if (this.buf.length === 0) {
        this.buf = value;
      } else {
        const next = new Uint8Array(this.buf.length + value.length);
        next.set(this.buf, 0);
        next.set(value, this.buf.length);
        this.buf = next;
      }
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  takeBuffered(): Uint8Array {
    const out = this.buf;
    this.buf = new Uint8Array(0);
    return out;
  }

  async readChunk(): Promise<Uint8Array | null> {
    if (this.buf.length > 0) return this.takeBuffered();
    if (this.eof) return null;
    const { value, done } = await this.reader.read();
    if (done) {
      this.eof = true;
      return null;
    }
    return value;
  }
}

function byteAt(bytes: Uint8Array, idx: number): number {
  const b = bytes[idx];
  if (b === undefined) throw new RangeError(`socks5: missing byte at ${String(idx)}`);
  return b;
}

/** Handle one RFC 1928 SOCKS5 TCP connection. */
export async function handleSocks5Connection(
  conn: TcpConn,
  connect: Socks5Connector,
): Promise<void> {
  const reader = conn.readable.getReader();
  const writer = conn.writable.getWriter();
  const br = new ByteReader(reader);
  let upstream: HostSocket | null = null;
  const last = new LastWrites(writer, () => {
    conn.abort?.();
    upstream?.close();
  });

  const closeAll = async () => {
    try {
      upstream?.close();
    } catch {
      /* ignore */
    }
    try {
      await last.close();
    } catch {
      /* ignore */
    }
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    reader.releaseLock();
    writer.releaseLock();
  };
  const refuse = async (answer: Uint8Array) => {
    // A client that does not take it is not waited for: closeAll() has a limit
    last.write(answer).catch(() => {});
    await closeAll();
  };

  try {
    // 1. Method selection greeting: VER(1) NMETHODS(1) METHODS(1..255)
    const greetHdr = await br.readExact(2);
    if (!greetHdr || byteAt(greetHdr, 0) !== SOCKS_VER) {
      await closeAll();
      return;
    }
    const nMethods = byteAt(greetHdr, 1);
    const methods = await br.readExact(nMethods);
    if (!methods) {
      await closeAll();
      return;
    }
    if (!methods.includes(AUTH_NONE)) {
      await refuse(Uint8Array.of(SOCKS_VER, AUTH_NO_ACCEPTABLE));
      return;
    }
    await last.write(Uint8Array.of(SOCKS_VER, AUTH_NONE));

    // 2. Request: VER(1) CMD(1) RSV(1) ATYP(1) DST.ADDR DST.PORT(2)
    const reqHdr = await br.readExact(4);
    if (!reqHdr || byteAt(reqHdr, 0) !== SOCKS_VER) {
      await closeAll();
      return;
    }
    const cmd = byteAt(reqHdr, 1);
    const atyp = byteAt(reqHdr, 3);

    let host: string;
    if (atyp === ATYP_IPV4) {
      const addr = await br.readExact(4);
      if (!addr) {
        await closeAll();
        return;
      }
      host = `${String(byteAt(addr, 0))}.${String(byteAt(addr, 1))}.${String(byteAt(addr, 2))}.${String(byteAt(addr, 3))}`;
    } else if (atyp === ATYP_DOMAIN) {
      const lenBuf = await br.readExact(1);
      if (!lenBuf) {
        await closeAll();
        return;
      }
      const domLen = byteAt(lenBuf, 0);
      const domBytes = await br.readExact(domLen);
      if (!domBytes) {
        await closeAll();
        return;
      }
      host = dec.decode(domBytes);
    } else if (atyp === ATYP_IPV6) {
      const addr = await br.readExact(16);
      if (!addr) {
        await closeAll();
        return;
      }
      host = formatIp(addr);
    } else {
      await refuse(replyPacket(SOCKS5_REP.ATYP_NOT_SUPPORTED));
      return;
    }

    const portBytes = await br.readExact(2);
    if (!portBytes) {
      await closeAll();
      return;
    }
    const port = (byteAt(portBytes, 0) << 8) | byteAt(portBytes, 1);

    if (cmd !== CMD_CONNECT) {
      await refuse(replyPacket(SOCKS5_REP.CMD_NOT_SUPPORTED));
      return;
    }

    if (!host || port <= 0 || port > 65535) {
      await refuse(replyPacket(SOCKS5_REP.GENERAL_FAILURE));
      return;
    }

    // 3. Dial upstream via vnet's FIB.
    try {
      upstream = await connect(host, port);
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      const rep = msg.includes("refused")
        ? SOCKS5_REP.CONNECTION_REFUSED
        : SOCKS5_REP.HOST_UNREACHABLE;
      await refuse(replyPacket(rep));
      return;
    }

    await last.write(replyPacket(SOCKS5_REP.SUCCEEDED));

    const activeUpstream = upstream;
    // 4. Relay in both directions, each until its sender is done.
    let over = false;
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    /** The client is gone: nothing it asked for is of use any more. */
    const giveUp = () => {
      over = true;
      activeUpstream.close();
      finish();
    };
    // Heard also while nothing is being written to it
    writer.closed.catch(giveUp);

    let writing = Promise.resolve();
    activeUpstream.onData = (data: Uint8Array) => {
      if (over || data.length === 0) return;
      const copy = new Uint8Array(data);
      writing = writing.then(() => (over ? undefined : last.write(copy))).catch(giveUp);
    };
    activeUpstream.onClose = finish;

    // Forward any bytes pipelined right after the CONNECT request.
    const trailing = br.takeBuffered();
    if (trailing.length > 0) {
      activeUpstream.send(trailing);
    }

    const passOn = async () => {
      for (;;) {
        const chunk = await br.readChunk();
        if (over) return;
        if (chunk === null) break;
        if (chunk.length > 0) activeUpstream.send(chunk);
      }
      if (activeUpstream.end) {
        // Its answer may still come. A quiet one is not waited for forever,
        // since a client that has gone altogether looks the same. While what
        // the client sent is still going out, it cannot be expected yet.
        last.wait();
        activeUpstream.end(() => {
          if (!over) last.wait();
        });
      } else {
        activeUpstream.close();
        finish();
      }
    };
    passOn().catch(giveUp);

    await finished;
    // What came from upstream goes to the client first
    last.wait();
    await writing;
    over = true;
    await closeAll();
  } catch {
    await closeAll();
  }
}

/** Register the gateway SOCKS5 proxy on TCP port 1080. */
export function serveSocks5Tcp(
  connect: Socks5Connector,
  opts: { port?: number } = {},
): { port: number; unregister: () => void } {
  const port = opts.port ?? SOCKS5_PORT;
  return registerService({
    port,
    label: "SOCKS5 proxy",
    service: "socks5",
    onConnection(conn: TcpConn) {
      void handleSocks5Connection(conn, connect).catch((err: unknown) => {
        console.warn("socks5: connection failed:", err);
      });
    },
  });
}
