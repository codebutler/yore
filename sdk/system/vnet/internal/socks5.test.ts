import { describe, expect, test } from "bun:test";
import type { TcpConn } from "./services.ts";
import { adaptByteStream, type HostSocket } from "./host-socket.ts";
import { handleSocks5Connection, SOCKS5_PORT, SOCKS5_REP } from "./socks5.ts";
import { parseIpv6Text } from "./wan/codecs.ts";
import { IDENTITY_YORE, toIpv6 } from "./yore6-addr.ts";

const KEY_ALICE = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";

function makeClientPair(connect: (host: string, port: number) => Promise<HostSocket>) {
  let c2sCtrl!: ReadableStreamDefaultController<Uint8Array>;
  const c2s = new ReadableStream<Uint8Array>({
    start(ctrl) {
      c2sCtrl = ctrl;
    },
  });

  const received: number[] = [];
  const waiters: Array<() => void> = [];
  const wake = () => {
    for (const w of waiters.splice(0)) w();
  };

  let s2cCtrl!: WritableStreamDefaultController;
  const s2c = new WritableStream<Uint8Array>({
    start(ctrl) {
      s2cCtrl = ctrl;
    },
    write(chunk) {
      for (const b of chunk) received.push(b);
      wake();
    },
    close() {
      wake();
    },
  });

  const conn: TcpConn = {
    readable: c2s,
    writable: s2c,
    local: { address: "10.0.2.1", port: SOCKS5_PORT },
    remote: { address: "10.0.2.15", port: 53000 },
  };

  const done = handleSocks5Connection(conn, connect);

  function write(bytes: Uint8Array) {
    c2sCtrl.enqueue(bytes);
  }

  async function readBytes(n: number): Promise<Uint8Array> {
    const deadline = Date.now() + 1500;
    while (received.length < n) {
      const rem = deadline - Date.now();
      if (rem <= 0) {
        throw new Error(
          `Timed out reading ${String(n)} bytes, only got ${String(received.length)}`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(rem, 50));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return new Uint8Array(received.splice(0, n));
  }

  /** The client is done sending, and still reads. */
  function end() {
    c2sCtrl.close();
  }

  async function close() {
    try {
      end();
    } catch {
      /* ignore */
    }
    await done;
  }

  /** The client is gone, and the network says so. */
  function reset() {
    s2cCtrl.error(new Error("connection reset"));
  }

  return { write, readBytes, end, close, reset, done };
}

function makeEchoHostSocket(): { socket: HostSocket; received: Uint8Array[] } {
  const received: Uint8Array[] = [];
  const sock: HostSocket = {
    send(data: Uint8Array) {
      const copy = new Uint8Array(data);
      received.push(copy);
      // Echo back uppercased bytes.
      const text = new TextDecoder().decode(copy).toUpperCase();
      queueMicrotask(() => sock.onData?.(new TextEncoder().encode(text)));
    },
    close() {
      queueMicrotask(() => sock.onClose?.());
    },
    onData: null,
    onClose: null,
  };
  return { socket: sock, received };
}

describe("SOCKS5 gateway proxy (M8.4)", () => {
  test("relays DOMAINNAME CONNECT (including pipelined payload) through connector", async () => {
    const dials: { host: string; port: number }[] = [];
    const echo = makeEchoHostSocket();
    const client = makeClientPair((host, port) => {
      dials.push({ host, port });
      return Promise.resolve(echo.socket);
    });

    // Greeting: VER=5, NMETHODS=1, METHOD=NO_AUTH(0)
    client.write(Uint8Array.of(0x05, 0x01, 0x00));
    expect([...(await client.readBytes(2))]).toEqual([0x05, 0x00]);

    // CONNECT to alice.yore.internal:80 + pipelined "ping" bytes in the same chunk!
    const domain = new TextEncoder().encode("alice.yore.internal");
    const pipelined = new TextEncoder().encode("ping");
    const req = new Uint8Array(4 + 1 + domain.length + 2 + pipelined.length);
    req.set([0x05, 0x01, 0x00, 0x03, domain.length], 0);
    req.set(domain, 5);
    req[5 + domain.length] = 0x00;
    req[5 + domain.length + 1] = 80;
    req.set(pipelined, 5 + domain.length + 2);
    client.write(req);

    const rep = await client.readBytes(10);
    expect(rep[0]).toBe(0x05);
    expect(rep[1]).toBe(SOCKS5_REP.SUCCEEDED);
    expect(dials).toEqual([{ host: "alice.yore.internal", port: 80 }]);

    // Pipelined "ping" echoed back as "PING".
    expect(new TextDecoder().decode(await client.readBytes(4))).toBe("PING");

    // Subsequent writes relay cleanly.
    client.write(new TextEncoder().encode("hello"));
    expect(new TextDecoder().decode(await client.readBytes(5))).toBe("HELLO");

    await client.close();
  });

  test("hands over all that came before the other side closed", async () => {
    // A real socket: all of it may come before the proxy listens
    const upstream = adaptByteStream({
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < 50; i++) controller.enqueue(new Uint8Array(1000).fill(i));
          controller.close();
        },
      }),
      writable: new WritableStream<Uint8Array>(),
    });
    const client = makeClientPair(() => Promise.resolve(upstream));
    client.write(Uint8Array.of(0x05, 0x01, 0x00));
    await client.readBytes(2);
    client.write(Uint8Array.of(0x05, 0x01, 0x00, 0x01, 10, 0, 2, 1, 0, 80));
    await client.readBytes(10);

    const received = await client.readBytes(50_000);
    expect(received[49_999]).toBe(49);
    await client.done;
  });

  /** A connected client, and the other side as the proxy has it. */
  async function connected() {
    let said!: ReadableStreamDefaultController<Uint8Array>;
    const heard: string[] = [];
    const upstream = adaptByteStream({
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          said = controller;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write: (chunk) => void heard.push(new TextDecoder().decode(chunk)),
        close: () => void heard.push("end"),
      }),
      close: () => void heard.push("released"),
    });
    const client = makeClientPair(() => Promise.resolve(upstream));
    client.write(Uint8Array.of(0x05, 0x01, 0x00));
    await client.readBytes(2);
    client.write(Uint8Array.of(0x05, 0x01, 0x00, 0x01, 10, 0, 2, 1, 0, 80));
    await client.readBytes(10);
    return { client, said, heard };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  test("a client that is done sending still gets its answer", async () => {
    const { client, said, heard } = await connected();
    client.write(new TextEncoder().encode("question"));
    client.end();
    await settled();
    expect(heard).toEqual(["question", "end"]);

    said.enqueue(new TextEncoder().encode("answer"));
    said.close();
    expect(new TextDecoder().decode(await client.readBytes(6))).toBe("answer");
    await client.done;
    expect(heard).toEqual(["question", "end", "released"]);
  });

  test("the other side is let go when the client is gone, also while nothing is said", async () => {
    const { client, heard } = await connected();
    client.reset();
    await client.done;
    expect(heard).toEqual(["released"]);
  });

  test("supports IPv4 and IPv6 (yore6) destinations even with 1-byte chunk splits", async () => {
    const dials: { host: string; port: number }[] = [];
    const v6Addr = toIpv6(IDENTITY_YORE, KEY_ALICE);
    const v6Bytes = parseIpv6Text(v6Addr);

    // IPv6 test with 1-byte fragmentation.
    const client6 = makeClientPair((host, port) => {
      dials.push({ host, port });
      return Promise.resolve(makeEchoHostSocket().socket);
    });
    const full = new Uint8Array(3 + 4 + 16 + 2);
    full.set([0x05, 0x01, 0x00], 0);
    full.set([0x05, 0x01, 0x00, 0x04], 3);
    full.set(v6Bytes, 7);
    full[23] = (5640 >> 8) & 0xff;
    full[24] = 5640 & 0xff;
    for (const b of full) {
      client6.write(Uint8Array.of(b));
    }

    expect([...(await client6.readBytes(2))]).toEqual([0x05, 0x00]);
    const rep6 = await client6.readBytes(10);
    expect(rep6[1]).toBe(SOCKS5_REP.SUCCEEDED);
    expect(dials).toEqual([{ host: v6Addr, port: 5640 }]);
    await client6.close();

    // IPv4 test.
    const dials4: { host: string; port: number }[] = [];
    const client4 = makeClientPair((host, port) => {
      dials4.push({ host, port });
      return Promise.resolve(makeEchoHostSocket().socket);
    });
    client4.write(Uint8Array.of(0x05, 0x01, 0x00));
    await client4.readBytes(2);
    client4.write(Uint8Array.of(0x05, 0x01, 0x00, 0x01, 10, 0, 2, 1, 0x00, 0x50));
    const rep4 = await client4.readBytes(10);
    expect(rep4[1]).toBe(SOCKS5_REP.SUCCEEDED);
    expect(dials4).toEqual([{ host: "10.0.2.1", port: 80 }]);
    await client4.close();
  });

  test("returns proper RFC 1928 error codes for unsupported auth, cmd, atyp, and connect errors", async () => {
    // Unsupported auth method -> 0xFF.
    const cAuth = makeClientPair(() => Promise.resolve(makeEchoHostSocket().socket));
    cAuth.write(Uint8Array.of(0x05, 0x01, 0x02)); // username/password only
    expect([...(await cAuth.readBytes(2))]).toEqual([0x05, 0xff]);
    await cAuth.done;

    // Unsupported command (BIND = 0x02) -> CMD_NOT_SUPPORTED (0x07).
    const cCmd = makeClientPair(() => Promise.resolve(makeEchoHostSocket().socket));
    cCmd.write(Uint8Array.of(0x05, 0x01, 0x00));
    await cCmd.readBytes(2);
    cCmd.write(Uint8Array.of(0x05, 0x02, 0x00, 0x01, 10, 0, 2, 1, 0x00, 0x50));
    expect((await cCmd.readBytes(10))[1]).toBe(SOCKS5_REP.CMD_NOT_SUPPORTED);
    await cCmd.done;

    // Unsupported ATYP (0x09) -> ATYP_NOT_SUPPORTED (0x08).
    const cAtyp = makeClientPair(() => Promise.resolve(makeEchoHostSocket().socket));
    cAtyp.write(Uint8Array.of(0x05, 0x01, 0x00));
    await cAtyp.readBytes(2);
    cAtyp.write(Uint8Array.of(0x05, 0x01, 0x00, 0x09));
    expect((await cAtyp.readBytes(10))[1]).toBe(SOCKS5_REP.ATYP_NOT_SUPPORTED);
    await cAtyp.done;

    // Upstream refused -> CONNECTION_REFUSED (0x05).
    const cRefused = makeClientPair(() => Promise.reject(new Error("Connection refused")));
    cRefused.write(Uint8Array.of(0x05, 0x01, 0x00));
    await cRefused.readBytes(2);
    cRefused.write(Uint8Array.of(0x05, 0x01, 0x00, 0x01, 10, 0, 2, 1, 0x00, 0x19));
    expect((await cRefused.readBytes(10))[1]).toBe(SOCKS5_REP.CONNECTION_REFUSED);
    await cRefused.done;
  });
});
