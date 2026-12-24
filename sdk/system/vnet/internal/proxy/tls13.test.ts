import net from "node:net";
import tls from "node:tls";
import { describe, expect, test } from "bun:test";
import { createLocalCaStore } from "./local-ca.ts";
import { generateLocalCa, isAllowedTlsHostname, concatBytes, toBufferSource } from "./tls-x509.ts";
import {
  acceptTls13Connection,
  deriveSecret,
  hkdfExpandLabel,
  hkdfExtract,
  TLS_ALERT,
  TLS_AES_128_GCM_SHA256,
  GROUP_SECP256R1,
  GROUP_X25519,
  type TlsServerSession,
} from "./tls13.ts";
import type { TcpConn } from "../services.ts";
import { IDENTITY_YORE, toIpv6 } from "../yore6-addr.ts";
import { loadTcpipTestModule } from "../tcpip-test.ts";
import { enableWan, type WispClientLike, type WanDeps } from "../wan/wan.ts";
import {
  macBytes,
  ipBytes,
  ip6Bytes,
  WAN_ROUTER_MAC,
  WAN_ROUTER_IP,
  WAN_ROUTER_IP6,
} from "../../wan/config.ts";
import type { WispStream, WispStreamType } from "../wan/wisp-client.ts";
import {
  createEthEncoderBuf,
  makePacket,
  ETHERTYPE_IPV6,
  IPV6_NEXT_TCP,
  IPV6_NEXT_ICMPV6,
  ICMPV6_NEIGHBOR_SOLICIT,
} from "../wan/codecs.ts";

const PUBKEY_32 = "a1b2c3d4e5f6789012345678abcdef01";
const PUBKEY_64 = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";

function nodeSocketToTcpConn(sock: net.Socket): TcpConn {
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      sock.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      sock.on("end", () => {
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      });
      sock.on("error", (err) => {
        try {
          controller.error(err);
        } catch {
          /* ignore */
        }
      });
    },
    cancel() {
      sock.destroy();
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve, reject) => {
        sock.write(chunk, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        sock.end(() => {
          resolve();
        });
      });
    },
    abort() {
      sock.destroy();
    },
  });
  return { readable, writable, abort: () => sock.destroy() };
}

function makeMemoryStore() {
  const map = new Map<string, string>();
  return createLocalCaStore({
    storage: {
      get: (k) => map.get(k) ?? null,
      set: (k, v) => {
        map.set(k, v);
      },
    },
  });
}

async function withTlsEchoServer(
  opts: {
    store: ReturnType<typeof makeMemoryStore>;
    alpnProtocols?: readonly string[];
    onAlert?: (direction: "in" | "out", level: number, description: number) => void;
    onSession?: (session: TlsServerSession) => Promise<void>;
  },
  run: (port: number) => Promise<void>,
): Promise<void> {
  const server = net.createServer((sock) => {
    void (async () => {
      try {
        const session = await acceptTls13Connection(nodeSocketToTcpConn(sock), {
          alpnProtocols: opts.alpnProtocols ?? ["http/1.1"],
          onAlert: opts.onAlert,
          async selectCertificate(sni) {
            if (!isAllowedTlsHostname(sni)) return null;
            const leaf = await opts.store.getLeafCert(sni);
            return { certDer: leaf.certDer, privateKey: leaf.privateKey };
          },
        });
        if (opts.onSession) {
          await opts.onSession(session);
        } else {
          const reader = session.socket.readable.getReader();
          const writer = session.socket.writable.getWriter();
          try {
            const { value } = await reader.read();
            if (value) await writer.write(value);
          } finally {
            reader.releaseLock();
            await writer.close();
            writer.releaseLock();
          }
        }
      } catch {
        sock.destroy();
      }
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("expected TCP server address");
  try {
    await run(addr.port);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

describe("TLS 1.3 real client interop (node:tls)", () => {
  test("completes TLS 1.3 X25519 handshake with strict CA + SAN validation and ALPN http/1.1", async () => {
    const store = makeMemoryStore();
    const localCaPem = await store.getCaPem();
    const servername = `alice-${PUBKEY_32}.yore.internal`;
    let serverSni = "";
    let serverAlpn: string | null = null;
    let serverGroup = 0;

    await withTlsEchoServer(
      {
        store,
        async onSession(session) {
          serverSni = session.sni;
          serverAlpn = session.alpn;
          serverGroup = session.group;
          const reader = session.socket.readable.getReader();
          const writer = session.socket.writable.getWriter();
          const { value } = await reader.read();
          reader.releaseLock();
          await writer.write(
            new TextEncoder().encode(
              `HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n${value ? "ok" : "no"}`,
            ),
          );
          await writer.close();
          writer.releaseLock();
        },
      },
      async (port) => {
        const result = await new Promise<{
          authorized: boolean;
          protocol: string | null;
          cipherName: string;
          alpn: string | false | null;
          san: string | undefined;
          issuerCn: string | string[] | undefined;
          body: string;
        }>((resolve, reject) => {
          const client = tls.connect(
            {
              host: "127.0.0.1",
              port,
              ca: localCaPem,
              servername,
              ALPNProtocols: ["http/1.1"],
              rejectUnauthorized: true,
            },
            () => {
              const peer = client.getPeerCertificate();
              const info = {
                authorized: client.authorized,
                protocol: client.getProtocol(),
                cipherName: client.getCipher().name,
                alpn: client.alpnProtocol,
                san: peer.subjectaltname,
                issuerCn: peer.issuer.CN,
              };
              let body = "";
              client.on("data", (d: Buffer) => {
                body += d.toString("utf8");
              });
              client.on("end", () => {
                resolve({ ...info, body });
              });
              client.write(`GET / HTTP/1.1\r\nHost: ${servername}\r\n\r\n`);
            },
          );
          client.on("error", reject);
        });

        expect(result.authorized).toBe(true);
        expect(result.protocol).toBe("TLSv1.3");
        expect(result.cipherName).toBe("TLS_AES_128_GCM_SHA256");
        expect(result.alpn).toBe("http/1.1");
        expect(result.san).toBe(`DNS:${servername}`);
        expect(result.issuerCn).toBe("Yore Local CA");
        expect(result.body).toContain("HTTP/1.1 200 OK");
        expect(result.body.endsWith("\r\n\r\nok")).toBe(true);
        expect(serverSni).toBe(servername);
        expect(serverAlpn).toBe("http/1.1");
        expect(serverGroup).toBe(GROUP_X25519);
      },
    );
  });

  test("supports P-256 ECDHE direct key_share and HelloRetryRequest fallback", async () => {
    const store = makeMemoryStore();
    const localCaPem = await store.getCaPem();
    const servername = `alice-${PUBKEY_64.slice(0, 32)}.${PUBKEY_64.slice(32)}.yore.internal`;
    const groupsSeen: number[] = [];

    await withTlsEchoServer(
      {
        store,
        async onSession(session) {
          groupsSeen.push(session.group);
          const reader = session.socket.readable.getReader();
          const writer = session.socket.writable.getWriter();
          const { value } = await reader.read();
          reader.releaseLock();
          if (value) await writer.write(value);
          await writer.close();
          writer.releaseLock();
        },
      },
      async (port) => {
        for (const ecdhCurve of ["P-256", "P-384:P-256"]) {
          const echoed = await new Promise<string>((resolve, reject) => {
            const client = tls.connect(
              {
                host: "127.0.0.1",
                port,
                ca: localCaPem,
                servername,
                ecdhCurve,
                rejectUnauthorized: true,
              },
              () => {
                expect(client.authorized).toBe(true);
                expect(client.getProtocol()).toBe("TLSv1.3");
                client.write(`hello-${ecdhCurve}`);
              },
            );
            let buf = "";
            client.on("data", (d: Buffer) => {
              buf += d.toString("utf8");
            });
            client.on("end", () => {
              resolve(buf);
            });
            client.on("error", reject);
          });
          expect(echoed).toBe(`hello-${ecdhCurve}`);
        }
        expect(groupsSeen).toEqual([GROUP_SECP256R1, GROUP_SECP256R1]);
      },
    );
  });

  test("transfers multi-record payloads (> 40 KiB) cleanly across TLS record boundaries", async () => {
    const store = makeMemoryStore();
    const localCaPem = await store.getCaPem();
    const servername = `big-${PUBKEY_32}.yore.internal`;
    const payload = new Uint8Array(45_000);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff;

    await withTlsEchoServer(
      {
        store,
        async onSession(session) {
          const writer = session.socket.writable.getWriter();
          await writer.write(payload);
          await writer.close();
          writer.releaseLock();
        },
      },
      async (port) => {
        const received = await new Promise<Uint8Array>((resolve, reject) => {
          const chunks: Uint8Array[] = [];
          const client = tls.connect(
            { host: "127.0.0.1", port, ca: localCaPem, servername, rejectUnauthorized: true },
            () => {
              expect(client.authorized).toBe(true);
            },
          );
          client.on("data", (d: Buffer) => {
            chunks.push(new Uint8Array(d));
          });
          client.on("end", () => {
            resolve(concatBytes(...chunks));
          });
          client.on("error", reject);
        });
        expect(received.length).toBe(payload.length);
        expect(Buffer.compare(received, payload)).toBe(0);
      },
    );
  });

  test("breaking a session off breaks the connection off", async () => {
    const store = makeMemoryStore();
    const localCaPem = await store.getCaPem();
    const servername = `off-${PUBKEY_32}.yore.internal`;
    await withTlsEchoServer(
      {
        store,
        onSession(session) {
          session.socket.abort?.();
          return Promise.resolve();
        },
      },
      async (port) => {
        // Closed by the server, with nothing said and nothing asked
        await new Promise<void>((resolve) => {
          const client = tls.connect({ host: "127.0.0.1", port, ca: localCaPem, servername });
          client.on("error", () => {});
          client.on("close", () => {
            resolve();
          });
        });
      },
    );
  });

  test("rejects untrusted CA when rejectUnauthorized is true", async () => {
    const store = makeMemoryStore();
    const wrongCa = await generateLocalCa();
    const servername = `alice-${PUBKEY_32}.yore.internal`;

    await withTlsEchoServer({ store }, async (port) => {
      const err = await new Promise<Error | null>((resolve) => {
        const client = tls.connect(
          {
            host: "127.0.0.1",
            port,
            ca: wrongCa.certPem,
            servername,
            rejectUnauthorized: true,
          },
          () => {
            client.destroy();
            resolve(null);
          },
        );
        client.on("error", (e) => {
          resolve(e);
        });
      });
      expect(err).not.toBeNull();
    });
  });

  test("rejects non-.yore.internal SNI with unrecognized_name alert and mints zero certs", async () => {
    const store = makeMemoryStore();
    const localCaPem = await store.getCaPem();
    const alertsOut: number[] = [];

    await withTlsEchoServer(
      {
        store,
        onAlert(dir, _level, desc) {
          if (dir === "out") alertsOut.push(desc);
        },
      },
      async (port) => {
        for (const badHost of ["example.com", "yore.internal.attacker.test"]) {
          const err = await new Promise<Error | null>((resolve) => {
            const client = tls.connect(
              {
                host: "127.0.0.1",
                port,
                ca: localCaPem,
                servername: badHost,
                rejectUnauthorized: true,
              },
              () => {
                client.destroy();
                resolve(null);
              },
            );
            client.on("error", (e) => {
              resolve(e);
            });
          });
          expect(err).not.toBeNull();
        }
      },
    );

    expect(alertsOut).toEqual([TLS_ALERT.UNRECOGNIZED_NAME, TLS_ALERT.UNRECOGNIZED_NAME]);
    expect(store.cacheSize()).toBe(0);
  });

  test("rejects unsupported ALPN with no_application_protocol alert", async () => {
    const store = makeMemoryStore();
    const localCaPem = await store.getCaPem();
    const alertsOut: number[] = [];

    await withTlsEchoServer(
      {
        store,
        alpnProtocols: ["http/1.1"],
        onAlert(dir, _level, desc) {
          if (dir === "out") alertsOut.push(desc);
        },
      },
      async (port) => {
        const err = await new Promise<Error | null>((resolve) => {
          const client = tls.connect(
            {
              host: "127.0.0.1",
              port,
              ca: localCaPem,
              servername: `alpn-${PUBKEY_32}.yore.internal`,
              ALPNProtocols: ["h2"],
              rejectUnauthorized: true,
            },
            () => {
              client.destroy();
              resolve(null);
            },
          );
          client.on("error", (e) => {
            resolve(e);
          });
        });
        expect(err).not.toBeNull();
      },
    );
    expect(alertsOut).toEqual([TLS_ALERT.NO_APPLICATION_PROTOCOL]);
  });
});

// ---------------------------------------------------------------------------
// Post-handshake KeyUpdate (RFC 8446 §4.6.3) verification
// ---------------------------------------------------------------------------

describe("TLS 1.3 post-handshake KeyUpdate & close_notify", () => {
  test("rotates read & write traffic keys on KeyUpdate(update_requested=1)", async () => {
    const store = makeMemoryStore();
    const sni = `keyupd-${PUBKEY_32}.yore.internal`;
    const leaf = await store.getLeafCert(sni);

    // Pair two buffered TransformStreams (avoid HWM=1 bidirectional deadlock).
    const c2s = new TransformStream<Uint8Array, Uint8Array>(
      undefined,
      { highWaterMark: 16 },
      { highWaterMark: 16 },
    );
    const s2c = new TransformStream<Uint8Array, Uint8Array>(
      undefined,
      { highWaterMark: 16 },
      { highWaterMark: 16 },
    );

    const serverPromise = acceptTls13Connection(
      { readable: c2s.readable, writable: s2c.writable },
      {
        selectCertificate: (name) =>
          Promise.resolve(
            name === sni ? { certDer: leaf.certDer, privateKey: leaf.privateKey } : null,
          ),
      },
    );

    const clientWriter = c2s.writable.getWriter();
    const clientReader = s2c.readable.getReader();

    // Minimal WebCrypto TLS 1.3 client handshake (X25519 + TLS_AES_128_GCM_SHA256)
    const clientKp = await crypto.subtle.generateKey("X25519", true, ["deriveBits"]);
    const clientPub = new Uint8Array(await crypto.subtle.exportKey("raw", clientKp.publicKey));
    const u16 = (n: number) => Uint8Array.of((n >> 8) & 0xff, n & 0xff);
    const u24 = (n: number) => Uint8Array.of((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
    const ext = (type: number, data: Uint8Array) => concatBytes(u16(type), u16(data.length), data);
    const sniBytes = new TextEncoder().encode(sni);
    const sniEntry = concatBytes(Uint8Array.of(0), u16(sniBytes.length), sniBytes);
    const exts = concatBytes(
      ext(0x0000, concatBytes(u16(sniEntry.length), sniEntry)),
      ext(0x002b, Uint8Array.of(2, 0x03, 0x04)),
      ext(0x000a, concatBytes(u16(2), u16(GROUP_X25519))),
      ext(0x000d, concatBytes(u16(2), u16(0x0403))),
      ext(
        0x0033,
        concatBytes(u16(4 + clientPub.length), u16(GROUP_X25519), u16(clientPub.length), clientPub),
      ),
    );
    const chBody = concatBytes(
      u16(0x0303),
      crypto.getRandomValues(new Uint8Array(32)),
      Uint8Array.of(0), // empty session_id
      u16(2),
      u16(TLS_AES_128_GCM_SHA256),
      Uint8Array.of(1, 0), // null compression
      u16(exts.length),
      exts,
    );
    const chMsg = concatBytes(Uint8Array.of(1), u24(chBody.length), chBody);
    await clientWriter.write(concatBytes(Uint8Array.of(22, 0x03, 0x03), u16(chMsg.length), chMsg));

    // Read helper
    let rbuf = new Uint8Array(0);
    const readExact = async (n: number): Promise<Uint8Array> => {
      while (rbuf.length < n) {
        const { value, done } = await clientReader.read();
        if (done) throw new Error("unexpected EOF");
        rbuf = concatBytes(rbuf, value);
      }
      const out = rbuf.slice(0, n);
      rbuf = rbuf.slice(n);
      return out;
    };
    const readRec = async () => {
      const hdr = await readExact(5);
      const len = ((hdr[3] ?? 0) << 8) | (hdr[4] ?? 0);
      const payload = await readExact(len);
      return { type: hdr[0] ?? 0, hdr, payload };
    };

    // Receive ServerHello
    const shRec = await readRec();
    expect(shRec.type).toBe(22);
    const shMsg = shRec.payload;
    // Extract server X25519 pubkey (last 32 bytes of ServerHello)
    const serverPub = shMsg.subarray(shMsg.length - 32);
    const importedServerPub = await crypto.subtle.importKey(
      "raw",
      toBufferSource(serverPub),
      "X25519",
      false,
      [],
    );
    const shared = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "X25519", public: importedServerPub },
        clientKp.privateKey,
        256,
      ),
    );
    const sha256 = async (b: Uint8Array) =>
      new Uint8Array(await crypto.subtle.digest("SHA-256", toBufferSource(b)));
    const emptyHash = await sha256(new Uint8Array(0));
    const early = await hkdfExtract(new Uint8Array(32), new Uint8Array(32));
    const hsSecret = await hkdfExtract(await deriveSecret(early, "derived", emptyHash), shared);
    const chShHash = await sha256(concatBytes(chMsg, shMsg));
    const cHs = await deriveSecret(hsSecret, "c hs traffic", chShHash);
    const sHs = await deriveSecret(hsSecret, "s hs traffic", chShHash);

    const makeKey = async (secret: Uint8Array<ArrayBuffer>) => {
      const keyRaw = await hkdfExpandLabel(secret, "key", new Uint8Array(0), 16);
      const iv = await hkdfExpandLabel(secret, "iv", new Uint8Array(0), 12);
      const key = await crypto.subtle.importKey("raw", keyRaw, { name: "AES-GCM" }, false, [
        "encrypt",
        "decrypt",
      ]);
      return { secret, key, iv, seq: 0n };
    };
    const nonceOf = (iv: Uint8Array, seq: bigint) => {
      const n = new Uint8Array(iv);
      for (let i = 0; i < 8; i++)
        n[4 + i] = (n[4 + i] ?? 0) ^ Number((seq >> BigInt((7 - i) * 8)) & 0xffn);
      return n;
    };
    const decRec = async (
      st: { key: CryptoKey; iv: Uint8Array; seq: bigint },
      rec: { hdr: Uint8Array; payload: Uint8Array },
    ) => {
      const n = nonceOf(st.iv, st.seq);
      st.seq += 1n;
      const plain = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: n, additionalData: toBufferSource(rec.hdr), tagLength: 128 },
          st.key,
          toBufferSource(rec.payload),
        ),
      );
      return {
        innerType: plain[plain.length - 1] ?? 0,
        content: plain.subarray(0, plain.length - 1),
      };
    };
    const encRec = async (
      st: { key: CryptoKey; iv: Uint8Array; seq: bigint },
      innerType: number,
      data: Uint8Array,
    ) => {
      const inner = concatBytes(data, Uint8Array.of(innerType));
      const hdr = concatBytes(Uint8Array.of(23, 0x03, 0x03), u16(inner.length + 16));
      const n = nonceOf(st.iv, st.seq);
      st.seq += 1n;
      const ct = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: n, additionalData: hdr, tagLength: 128 },
          st.key,
          inner,
        ),
      );
      return concatBytes(hdr, ct);
    };

    const sHsKey = await makeKey(sHs);
    const cHsKey = await makeKey(cHs);
    const flightRec = await readRec();
    const flight = await decRec(sHsKey, flightRec);
    expect(flight.innerType).toBe(22);

    const sfHash = await sha256(concatBytes(chMsg, shMsg, flight.content));
    const master = await hkdfExtract(
      await deriveSecret(hsSecret, "derived", emptyHash),
      new Uint8Array(32),
    );
    const cApp = await deriveSecret(master, "c ap traffic", sfHash);
    const sApp = await deriveSecret(master, "s ap traffic", sfHash);

    const cFinKey = await hkdfExpandLabel(cHs, "finished", new Uint8Array(0), 32);
    const hmacKey = await crypto.subtle.importKey(
      "raw",
      cFinKey,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const cFinVerify = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, sfHash));
    const cFinMsg = concatBytes(Uint8Array.of(20), u24(32), cFinVerify);
    await clientWriter.write(await encRec(cHsKey, 22, cFinMsg));

    const session = await serverPromise;
    let cAppKey = await makeKey(cApp);
    let sAppKey = await makeKey(sApp);

    // Server reads 2 messages and replies after the KeyUpdate!
    const srvDone = (async () => {
      const r = session.socket.readable.getReader();
      const w = session.socket.writable.getWriter();
      const got: string[] = [];
      for (let i = 0; i < 2; i++) {
        const { value } = await r.read();
        if (value) got.push(new TextDecoder().decode(value));
      }
      r.releaseLock();
      await w.write(new TextEncoder().encode(got.join("+")));
      await w.close();
      w.releaseLock();
    })();

    // 1. Send pre-update application data
    await clientWriter.write(await encRec(cAppKey, 23, new TextEncoder().encode("before")));
    // 2. Send KeyUpdate(request_update=1), then rotate client write key
    await clientWriter.write(await encRec(cAppKey, 22, Uint8Array.of(24, 0, 0, 1, 1)));
    cAppKey = await makeKey(
      await hkdfExpandLabel(cAppKey.secret, "traffic upd", new Uint8Array(0), 32),
    );
    // 3. Send post-update application data under rotated key
    await clientWriter.write(await encRec(cAppKey, 23, new TextEncoder().encode("after")));

    // 4. Receive server's KeyUpdate(0) under OLD server write key, then rotate server read key
    const kuRec = await readRec();
    const ku = await decRec(sAppKey, kuRec);
    expect(ku.innerType).toBe(22);
    expect([...ku.content]).toEqual([24, 0, 0, 1, 0]);
    sAppKey = await makeKey(
      await hkdfExpandLabel(sAppKey.secret, "traffic upd", new Uint8Array(0), 32),
    );

    // 5. Receive server's application response under ROTATED server key
    const replyRec = await readRec();
    const reply = await decRec(sAppKey, replyRec);
    expect(reply.innerType).toBe(23);
    expect(new TextDecoder().decode(reply.content)).toBe("before+after");

    // 6. Receive server's encrypted close_notify alert
    const closeRec = await readRec();
    const closeAlert = await decRec(sAppKey, closeRec);
    expect(closeAlert.innerType).toBe(21);
    expect([...closeAlert.content]).toEqual([1, TLS_ALERT.CLOSE_NOTIFY]);

    await clientWriter.close();
    await srvDone;
  });
});

// ---------------------------------------------------------------------------
// Zero wan0 egress leakage for yore6 :443 destinations
// ---------------------------------------------------------------------------

class FakeWispStream implements WispStream {
  readonly streamId = 1;
  onData: ((d: Uint8Array) => void) | null = null;
  onClose: ((r: number) => void) | null = null;
  send(): void {}
  close(): void {}
}

class SpyWispClient implements WispClientLike {
  connected = true;
  phase = "ready" as const;
  dialFailed = false;
  opened: { type: WispStreamType; host: string; port: number }[] = [];
  open(type: WispStreamType, host: string, port: number): WispStream {
    this.opened.push({ type, host, port });
    return new FakeWispStream();
  }
  destroy(): void {}
}

const noTimers: WanDeps = {
  setInterval: () => 0,
  clearInterval: () => {},
};

describe("yore6 :443 zero wan0 egress leakage", () => {
  test("TCP SYN to a yore6 destination on port 443 never egresses wan0 Wisp", async () => {
    const tcpip = await loadTcpipTestModule();
    const stack = await tcpip.createStack();
    const guestTap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:09" });
    const yoreTun = await stack.interfaces.createTun({});
    await yoreTun.setMtu(1280);
    stack.routes.add({ destination: "fdcb:0:9::/48", via: yoreTun });

    const wanTun = await stack.interfaces.createTun({});
    await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
    await wanTun.addAddress(`${WAN_ROUTER_IP6}/128`);
    stack.routes.add({ destination: "0.0.0.0/0", via: wanTun });
    stack.routes.add({ destination: "::/0", via: wanTun });

    const bridge = await stack.interfaces.createBridge({
      ports: [guestTap],
      mac: "52:54:00:cb:00:01",
      ip: "10.0.2.1/24",
    });
    if (!bridge) throw new Error("expected bridge");
    await bridge.addAddress("fdcb:0:0:2::1/64");

    const spy = new SpyWispClient();
    const wan = enableWan(
      wanTun,
      {
        url: "wss://wisp.example/",
        routerMac: macBytes(WAN_ROUTER_MAC),
        routerIp: ipBytes(WAN_ROUTER_IP),
        routerIp6: ip6Bytes(WAN_ROUTER_IP6),
        lan: { network: ipBytes("10.0.2.0"), mask: ipBytes("255.255.255.0") },
        lan6: { network: ip6Bytes("fdcb:0:0:2::"), prefixLen: 64 },
      },
      { createClient: () => spy, ...noTimers },
    );

    const enc = createEthEncoderBuf();
    const w = guestTap.writable.getWriter();
    const guestMac = macBytes("52:54:00:cb:02:09");
    const gwMac = macBytes("52:54:00:cb:00:01");
    const guestIp6 = ip6Bytes("fdcb:0:0:2::109");
    const gwIp6 = ip6Bytes("fdcb:0:0:2::1");
    const yoreDest = ip6Bytes(toIpv6(IDENTITY_YORE, PUBKEY_64));
    const publicDest = ip6Bytes("2001:db8::443");

    // Seed neighbor cache with NS for gateway ULA
    const nsBody = new Uint8Array(32);
    nsBody.set(gwIp6, 4);
    nsBody[24] = 1;
    nsBody[25] = 1;
    nsBody.set(guestMac, 26);
    await w.write(
      makePacket(enc, {
        eth: { ethertype: ETHERTYPE_IPV6, src: guestMac, dest: gwMac },
        ipv6: { nextHeader: IPV6_NEXT_ICMPV6, src: guestIp6, dest: gwIp6, hopLimit: 255 },
        icmp: { type: ICMPV6_NEIGHBOR_SOLICIT, code: 0, data: nsBody },
      }),
    );
    await new Promise((r) => setTimeout(r, 50));

    // 1. SYN to yore6 dest on port 443 -> MUST NOT egress wan0!
    await w.write(
      makePacket(enc, {
        eth: { ethertype: ETHERTYPE_IPV6, src: guestMac, dest: gwMac },
        ipv6: { nextHeader: IPV6_NEXT_TCP, src: guestIp6, dest: yoreDest, hopLimit: 64 },
        tcp: { sport: 52443, dport: 443, seq: 1000, ackn: 0, winsize: 64240, syn: true },
      }),
    );
    await new Promise((r) => setTimeout(r, 150));
    expect(spy.opened).toEqual([]);

    // 2. Control: SYN to public IPv6 on port 443 DOES egress wan0
    await w.write(
      makePacket(enc, {
        eth: { ethertype: ETHERTYPE_IPV6, src: guestMac, dest: gwMac },
        ipv6: { nextHeader: IPV6_NEXT_TCP, src: guestIp6, dest: publicDest, hopLimit: 64 },
        tcp: { sport: 52444, dport: 443, seq: 1000, ackn: 0, winsize: 64240, syn: true },
      }),
    );
    await new Promise((r) => setTimeout(r, 150));
    expect(spy.opened).toEqual([{ type: "tcp", host: "2001:db8::443", port: 443 }]);

    w.releaseLock();
    wan.disable();
  });
});
