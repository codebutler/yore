// guest-connect engine: protocol round-trip with fake transports, two-sided
// splice, policy refusal, resolveName TTL. Real two-browser P2P is out of
// scope for the sandbox (no relays) — the L10 e2e covers it on a deploy.
import { describe, expect, test } from "bun:test";
import {
  createGuestConnectEngine,
  bytesToB64,
  b64ToBytes,
  type GuestConnectEngine,
  type GcDuplex,
} from "./guest-connect-engine.ts";

const A_KEY = "00112233445566778899aabbccddeeff";
const B_KEY = "a1b2c3d4e5f6789012345678abcdef01";

/** Wire two engines back-to-back over an in-process message pair. */
function makePair(opts: {
  serveB?: (requester: string, open: { destAddr: string; destPort: number }) => Promise<GcDuplex>;
  resolveB?: (label: string) => Promise<string | null>;
  now?: () => number;
}): { a: GuestConnectEngine; b: GuestConnectEngine } {
  // Async delivery (queueMicrotask) mirrors the real channel's ordering.
  const b: GuestConnectEngine = createGuestConnectEngine({
    send: (msg) => queueMicrotask(() => a.handleMessage(msg, "peerB")),
    pubkeyOf: (peerId) => (peerId === "peerA" ? A_KEY : null),
    serveConnect: opts.serveB ?? (async () => Promise.reject(new Error("ECONNREFUSED"))),
    resolveLocalVmName: opts.resolveB ?? (async () => null),
    now: opts.now,
  });
  const a: GuestConnectEngine = createGuestConnectEngine({
    send: (msg) => queueMicrotask(() => b.handleMessage(msg, "peerA")),
    pubkeyOf: (peerId) => (peerId === "peerB" ? B_KEY : null),
    serveConnect: async () => Promise.reject(new Error("ECONNREFUSED")),
    resolveLocalVmName: async () => null,
    now: opts.now,
    openTimeoutMs: 200,
  });
  return { a, b };
}

/** An echo duplex: everything written comes back on the readable. */
function echoDuplex(): GcDuplex {
  const t = new TransformStream<Uint8Array, Uint8Array>();
  return { readable: t.readable, writable: t.writable };
}

const flush = () => new Promise((r) => setTimeout(r, 20));

describe("base64 helpers", () => {
  test("round-trip incl. binary", () => {
    const bytes = new Uint8Array(300).map((_, i) => i % 256);
    expect([...b64ToBytes(bytesToB64(bytes))]).toEqual([...bytes]);
  });
});

describe("guest-connect engine", () => {
  test("open → serveConnect on the peer with the requester's pubkey; bytes splice both ways", async () => {
    let served: { requester: string; destAddr: string; destPort: number } | null = null;
    const { a } = makePair({
      serveB: async (requester, open) => {
        served = { requester, destAddr: open.destAddr, destPort: open.destPort };
        return echoDuplex();
      },
    });
    const duplex = await a.open("peerB", "peerB", {
      destAddr: "fdcb:a1a1:b2c3:d4e5::42",
      destPort: 80,
    });
    expect(served).toEqual({
      requester: A_KEY,
      destAddr: "fdcb:a1a1:b2c3:d4e5::42",
      destPort: 80,
    });

    const w = duplex.writable.getWriter();
    const r = duplex.readable.getReader();
    const payload = new Uint8Array(40000).fill(7); // > GC_CHUNK → multiple frames
    await w.write(payload);
    let got = 0;
    while (got < payload.length) {
      const { value, done } = await r.read();
      if (done) break;
      got += value!.length;
      expect(value!.every((x) => x === 7)).toBe(true);
    }
    expect(got).toBe(payload.length);
  });

  test("serveConnect refusal surfaces as an open rejection with the E-code", async () => {
    const { a } = makePair({ serveB: async () => Promise.reject(new Error("ECONNREFUSED")) });
    await expect(a.open("peerB", "peerB", { destAddr: "::", destPort: 81 })).rejects.toThrow(
      "ECONNREFUSED",
    );
  });

  test("open times out without a peer answer", async () => {
    const silent = createGuestConnectEngine({
      send: () => {},
      pubkeyOf: () => null,
      serveConnect: async () => Promise.reject(new Error("x")),
      resolveLocalVmName: async () => null,
      openTimeoutMs: 30,
    });
    await expect(silent.open("peerB", "peerB", { destAddr: "::", destPort: 1 })).rejects.toThrow(
      "ETIMEDOUT",
    );
  });

  test("close from the remote side ends the local readable", async () => {
    let guestWritableClosed = false;
    const { a } = makePair({
      serveB: async () => {
        return {
          readable: new ReadableStream<Uint8Array>({
            start(c) {
              c.close(); // guest immediately EOFs
            },
          }),
          writable: new WritableStream<Uint8Array>({
            close() {
              guestWritableClosed = true;
            },
          }),
        };
      },
    });
    const duplex = await a.open("peerB", "peerB", { destAddr: "::", destPort: 82 });
    const r = duplex.readable.getReader();
    const { done } = await r.read();
    expect(done).toBe(true);
    await flush();
    // Full close propagation: the guest EOF ends the wire stream, which in
    // turn closes the guest-facing writable (pipeTo closes its destination).
    expect(guestWritableClosed).toBe(true);
  });

  test("resolveName answers and caches for the TTL, times out to null", async () => {
    let t = 0;
    let calls = 0;
    const { a } = makePair({
      now: () => t,
      resolveB: async (label) => {
        calls++;
        return label === "devbox" ? "fdcb:a1a1:b2c3:d4e5::10" : null;
      },
    });
    expect(await a.resolveName("peerB", "peerB", "devbox")).toBe("fdcb:a1a1:b2c3:d4e5::10");
    expect(await a.resolveName("peerB", "peerB", "DEVBOX")).toBe("fdcb:a1a1:b2c3:d4e5::10");
    expect(calls).toBe(1); // 30s TTL cache hit (case-insensitive)
    t = 31_000;
    expect(await a.resolveName("peerB", "peerB", "devbox")).toBe("fdcb:a1a1:b2c3:d4e5::10");
    expect(calls).toBe(2); // expired → re-asked
    expect(await a.resolveName("peerB", "peerB", "nope")).toBeNull();
  });

  test("unknown requester pubkey is refused with EINVAL", async () => {
    const b = createGuestConnectEngine({
      send: (msg) => queueMicrotask(() => a.handleMessage(msg, "peerB")),
      pubkeyOf: () => null, // not in roster
      serveConnect: async () => echoDuplex(),
      resolveLocalVmName: async () => null,
    });
    const a = createGuestConnectEngine({
      send: (msg) => queueMicrotask(() => b.handleMessage(msg, "peerA")),
      pubkeyOf: () => B_KEY,
      serveConnect: async () => Promise.reject(new Error("x")),
      resolveLocalVmName: async () => null,
      openTimeoutMs: 200,
    });
    await expect(a.open("peerB", "peerB", { destAddr: "::", destPort: 1 })).rejects.toThrow(
      "EINVAL",
    );
  });

  test("ping round-trips and reports a non-negative RTT", async () => {
    const { a } = makePair({});
    const rtt = await a.ping("peerB", "peerB");
    expect(rtt).not.toBeNull();
    expect(rtt!).toBeGreaterThanOrEqual(0);
  });

  test("ping times out to null when the peer never answers", async () => {
    const silent = createGuestConnectEngine({
      send: () => {},
      pubkeyOf: () => null,
      serveConnect: async () => Promise.reject(new Error("x")),
      resolveLocalVmName: async () => null,
    });
    expect(await silent.ping("peerB", "peerB", 50)).toBeNull();
  });

  test("closeAll settles pending pings to null", async () => {
    const silent = createGuestConnectEngine({
      send: () => {},
      pubkeyOf: () => null,
      serveConnect: async () => Promise.reject(new Error("x")),
      resolveLocalVmName: async () => null,
    });
    const p = silent.ping("peerB", "peerB", 5_000);
    silent.closeAll();
    expect(await p).toBeNull();
  });

  test("closeAll rejects pending opens", async () => {
    const silent = createGuestConnectEngine({
      send: () => {},
      pubkeyOf: () => null,
      serveConnect: async () => Promise.reject(new Error("x")),
      resolveLocalVmName: async () => null,
      openTimeoutMs: 5_000,
    });
    const p = silent.open("peerB", "peerB", { destAddr: "::", destPort: 1 });
    silent.closeAll();
    await expect(p).rejects.toThrow("ECANCELLED");
  });
});
